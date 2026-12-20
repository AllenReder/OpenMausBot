import { parseReply } from "./pi-reply-format.ts";
import { replyLog, replyOutcome } from "./pi-reply-log.ts";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { PiRunUsage, type PiUsage, type TurnUsage } from "./pi-usage.ts";

export interface ReplyOptions {
  model?: string;
  mode?: "auto" | "always";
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
export interface ChatUpdateTurn {
  ready(kind: UpdateKind, request: ReplyRequest): void;
  firstTools(running: () => boolean): void;
  mainText(): void;
  cancelPending(): void;
  end(): void;
}

// The socket lives inside the same private directory as Pi's MCP credentials. Only the
// host chooses a turn, a target message and the instruction sent to this process.
export function openPiReply(directory: string, turnId: string, policy: ReplyPolicy, register: (request: ReplyRequest) => void, update?: ChatUpdateTurn["ready"]) {
  let client: Socket | undefined;
  let pending: { id: number; job: ReplyJob; optional: boolean; resolve(value?: string): void; timer: NodeJS.Timeout } | undefined;
  let sequence = 0;
  let settled = false;
  const finish = (text?: string) => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.resolve(text);
    pending = undefined;
  };
  const cancelUpdate = (reason: "timeout" | "main-started" | "main-ended" | "cancelled" = "cancelled") => {
    if (!pending || pending.job === "smart-voice") return;
    replyLog(turnId, pending.job, reason);
    client?.write(JSON.stringify({ cancel: pending.id }) + "\n");
    finish();
  };
  const close = () => {
    if (server.listening) server.close();
    client?.destroy();
    finish();
  };
  const requestAt = (expectedStep?: number): ReplyRequest => ({ model, mode, effort = "low", timeoutMs = 12000 }, task, job = "smart-voice") => new Promise(resolve => {
    replyLog(turnId, job, "trigger", undefined, undefined, expectedStep);
    if (!client || client.destroyed || pending || (settled && job !== "smart-voice")) {
      replyLog(turnId, job, "filtered");
      return resolve(undefined);
    }
    try {
      policy.check();
      const id = ++sequence;
      pending = { id, job, optional: job !== "smart-voice" || mode !== "always", resolve, timer: setTimeout(() => {
        if (job !== "smart-voice") return cancelUpdate("timeout");
        replyLog(turnId, job, "timeout");
        close();
      }, timeoutMs) };
      client.write(JSON.stringify({ id, model, effort, task, timeoutMs, expectedStep, diagnostics: process.env.OMB_PI_REPLY_DIAGNOSTICS === "1" }) + "\n");
    } catch { replyLog(turnId, job, "budget"); if (pending) finish(); else resolve(undefined); }
  });
  const receive = (line: string) => {
    const { id, ready, model, usage, text, status, step, mainStep, comparison } = JSON.parse(line) as {
      status?: unknown; comparison?: unknown; step?: number; mainStep?: number; id?: number; ready?: UpdateKind; model?: string; usage?: PiUsage; text?: string;
    };
    if (mainStep) {
      if (process.env.OMB_PI_REPLY_DIAGNOSTICS === "1") {
        const main = new PiRunUsage();
        main.add(usage);
        replyLog(turnId, "main", "usage", main.usage, undefined, mainStep);
      }
      return;
    }
    if (step && (ready === "progress" || ready === "acknowledge")) {
      if (ready === "progress" && pending?.job === "acknowledge") cancelUpdate();
      if (!settled) update?.(ready, requestAt(step));
      return;
    }
    if (!pending || pending.id !== id) return;
    const run = new PiRunUsage();
    run.add(usage);
    if (comparison) replyLog(turnId, pending.job, "prefix", undefined, comparison, step);
    if (run.usage) replyLog(turnId, pending.job, "usage", run.usage, undefined, step);
    if (run.usage && typeof model === "string" && model.length <= 256) policy.book(model, run.usage, run.cost, pending.job);
    const result = status ? { status: replyOutcome(status) } : parseReply(text, pending.job === "smart-voice" ? 320 : 160, pending.optional);
    if (!("body" in result)) replyLog(turnId, pending.job, status === "stale" ? "cancelled" : result.status);
    finish("body" in result ? result.body : undefined);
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
    register(requestAt());
  } catch { close(); }
  return {
    cancelUpdate,
    settle() { settled = true; cancelUpdate("main-ended"); },
    closeUnlessSpeaking() { if (!pending) close(); },
  };
}
