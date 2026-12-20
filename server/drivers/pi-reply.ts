import { parseReply } from "./pi-reply-format.ts";
import { replyLog, replyOutcome } from "./pi-reply-log.ts";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { PiRunUsage, type TurnUsage } from "./pi-usage.ts";

export interface ReplyOptions {
  model?: string;
  mode?: "auto" | "always";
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
export function openPiReply(directory: string, turnId: string, policy: ReplyPolicy, register: (request: ReplyRequest) => void) {
  let client: Socket | undefined;
  let pending: ((value?: string) => void) | undefined;
  let optional = true;
  let timer: NodeJS.Timeout | undefined;
  const close = () => {
    clearTimeout(timer);
    if (server.listening) server.close();
    client?.destroy();
    pending?.();
    pending = undefined;
  };
  const receive = (line: string) => {
    const { model, usage, text, comparison, status, mainStep, step } = JSON.parse(line);
    const run = new PiRunUsage();
    run.add(usage);
    if (mainStep) {
      if (process.env.OMB_PI_REPLY_DIAGNOSTICS === "1") replyLog(turnId, "main", "usage", run.usage, undefined, mainStep);
      return;
    }
    if (!pending) return;
    if (comparison) replyLog(turnId, "smart-voice", "prefix", undefined, comparison, step);
    if (run.usage) replyLog(turnId, "smart-voice", "usage", run.usage, undefined, step);
    if (run.usage && typeof model === "string" && model.length <= 256) policy.book(model, run.usage, run.cost);
    const result = status ? { status: replyOutcome(status) } : parseReply(text, 320, optional);
    if ("body" in result) pending(result.body);
    else replyLog(turnId, "smart-voice", result.status);
    close();
  };
  const server = createServer((socket) => {
    client = socket;
    server.close();
    let buffer = "";
    socket.on("error", close).on("close", close).setEncoding("utf8").on("data", (data) => {
      buffer += data;
      if (buffer.length > 8192) return close();
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      try { for (const line of lines) receive(line); } catch { close(); }
    });
  });
  server.on("error", close);
  try {
    server.listen(join(directory, "reply.sock"));
    register(({ model, mode, effort = "low", timeoutMs = 12000 }, task) => new Promise((resolve) => {
      replyLog(turnId, "smart-voice", "trigger");
      if (!client || client.destroyed || pending) {
        replyLog(turnId, "smart-voice", "unsupported");
        return resolve(undefined);
      }
      optional = mode !== "always";
      pending = resolve;
      try {
        policy.check();
        timer = setTimeout(() => { replyLog(turnId, "smart-voice", "timeout"); close(); }, timeoutMs);
        client.write(JSON.stringify({ model, effort, task, timeoutMs, diagnostics: process.env.OMB_PI_REPLY_DIAGNOSTICS === "1" }) + "\n");
      } catch { replyLog(turnId, "smart-voice", "budget"); close(); }
    }));
  } catch { close(); }
  return () => { if (!pending) close(); };
}
