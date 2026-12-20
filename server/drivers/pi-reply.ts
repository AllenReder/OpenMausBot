import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { PiRunUsage, type PiUsage, type TurnUsage } from "./pi-usage.ts";

export interface ReplyOptions {
  model?: string;
  prompt?: string;
  effort?: "low" | "medium" | "high";
  timeoutMs?: number;
}

export interface ReplyPolicy {
  check(): void;
  book(model: string, usage: TurnUsage, cost?: number): void;
}

export type ReplyRequest = (options: ReplyOptions, task: string) => Promise<string | undefined>;

// The socket lives inside the same private directory as Pi's MCP credentials. Only the
// host chooses a turn, a target message and the instruction sent to this process.
export function openPiReply(directory: string, policy: ReplyPolicy, register: (request: ReplyRequest) => void) {
  let client: Socket | undefined;
  let pending: ((value?: string) => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  const close = () => {
    clearTimeout(timer);
    if (server.listening) server.close();
    client?.destroy();
    pending?.();
    pending = undefined;
  };
  const server = createServer((socket) => {
    client = socket;
    server.close();
    let buffer = "";
    socket.on("error", close).on("close", close).setEncoding("utf8").on("data", (data) => {
      buffer += data;
      if (buffer.length > 8192) return close();
      if (!buffer.endsWith("\n") || !pending) return;
      try {
        const { model, usage, text } = JSON.parse(buffer) as { model: string; usage?: PiUsage; text?: string };
        const run = new PiRunUsage();
        run.add(usage);
        if (run.usage && typeof model === "string" && model.length <= 256) policy.book(model, run.usage, run.cost);
        if (typeof text === "string" && /^SAY: [^\r\n]{1,320}$/u.test(text)) pending(text.slice(5).trim());
      } catch { /* Invalid replies are discarded. */ }
      close();
    });
  });
  server.on("error", close);
  try {
    server.listen(join(directory, "reply.sock"));
    register(({ model, effort = "low", timeoutMs = 12000 }, task) => new Promise((resolve) => {
      if (!client || client.destroyed || pending) return resolve(undefined);
      pending = resolve;
      try {
        policy.check();
        timer = setTimeout(close, timeoutMs);
        client.write(JSON.stringify({ model, effort, task, timeoutMs }) + "\n");
      } catch { close(); }
    }));
  } catch { close(); }
  return () => { if (!pending) close(); };
}
