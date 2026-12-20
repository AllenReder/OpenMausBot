import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { PiRunUsage, type PiUsage, type TurnUsage } from "./pi-usage.ts";

export interface ReplyOptions {
  model?: string;
  prompt?: string;
  effort?: "low" | "medium" | "high";
  timeoutMs?: number;
}

export type UpdateKind = "acknowledge" | "progress";
export type ReplyJob = UpdateKind | "smart-voice";
export interface ReplyPolicy {
  check(): void;
  book(model: string, usage: TurnUsage, cost: number | undefined, job: ReplyJob): void;
}

export type ReplyRequest = (options: ReplyOptions, task: string, job?: ReplyJob) => Promise<string | undefined>;
export type UpdateHandler = (kind: UpdateKind, request: ReplyRequest) => void;

// The socket lives inside the same private directory as Pi's MCP credentials. Only the
// host chooses a turn, a target message and the instruction sent to this process.
export function openPiReply(directory: string, policy: ReplyPolicy, register: (request: ReplyRequest) => void, update?: UpdateHandler) {
  let client: Socket | undefined;
  let pending: { id: number; job: ReplyJob; resolve(value?: string): void; timer: NodeJS.Timeout } | undefined;
  let sequence = 0;
  let settled = false;
  const finish = (text?: string) => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.resolve(text);
    pending = undefined;
  };
  const cancelUpdate = () => {
    if (!pending || pending.job === "smart-voice") return;
    client?.write(JSON.stringify({ cancel: pending.id }) + "\n");
    finish();
  };
  const close = () => {
    if (server.listening) server.close();
    client?.destroy();
    finish();
  };
  const request: ReplyRequest = ({ model, effort = "low", timeoutMs = 12000 }, task, job = "smart-voice") => new Promise(resolve => {
    if (!client || client.destroyed || pending || (settled && job !== "smart-voice")) return resolve(undefined);
    try {
      policy.check();
      const id = ++sequence;
      pending = { id, job, resolve, timer: setTimeout(job === "smart-voice" ? close : cancelUpdate, timeoutMs) };
      client.write(JSON.stringify({ id, model, effort, task, timeoutMs }) + "\n");
    } catch { if (pending) finish(); else resolve(undefined); }
  });
  const receive = (line: string) => {
    const { id, ready, model, usage, text } = JSON.parse(line) as {
      id?: number; ready?: UpdateKind; model?: string; usage?: PiUsage; text?: string;
    };
    if (ready === "progress" || ready === "acknowledge") {
      if (!settled) update?.(ready, request);
      return;
    }
    if (!pending || pending.id !== id) return;
    const run = new PiRunUsage();
    run.add(usage);
    if (run.usage && typeof model === "string" && model.length <= 256) policy.book(model, run.usage, run.cost, pending.job);
    finish(typeof text === "string" && /^SAY: [^\r\n]{1,320}$/u.test(text) ? text.slice(5).trim() : undefined);
    if (settled) close();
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
    register(request);
  } catch { close(); }
  return {
    cancelUpdate,
    settle() { settled = true; cancelUpdate(); },
    closeUnlessSpeaking() { if (!pending) close(); },
  };
}
