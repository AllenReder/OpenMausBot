import { parseReply } from "./pi-reply-format.ts";
import { replyLog, replyOutcome, replyOutputLog, type ReplyOutputLog } from "./pi-reply-log.ts";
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
  outputLog?: ReplyOutputLog;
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
  const outputLog = process.env.OMB_PI_REPLY_LOG_OUTPUT === "1" ? policy.outputLog : undefined;
  let client: Socket | undefined;
  let pending: { id: number; job: ReplyJob; optional: boolean; resolve(value?: string): void; timer: NodeJS.Timeout } | undefined;
  const outstanding = new Map<number, ReplyJob>();
  let drain: NodeJS.Timeout | undefined;
  let sequence = 0;
  let settled = false;
  const finish = (text?: string) => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.resolve(text);
    pending = undefined;
  };
  const cancelUpdate = (reason: "timeout" | "main-started" | "main-ended" | "cancelled" = "cancelled") => {
    if (!pending || (pending.job === "smart-voice" && reason !== "timeout")) return;
    const { id, job } = pending;
    replyLog(turnId, job, reason);
    finish();
    client?.write(JSON.stringify({ cancel: id }) + "\n");
  };
  const close = () => {
    clearTimeout(drain);
    outstanding.clear();
    if (server.listening) server.close();
    client?.destroy();
    finish();
  };
  const closeUnlessSpeaking = () => {
    if (pending) return;
    if (!outstanding.size) return close();
    // Pi can return usage with an aborted result. Give in-flight frames a bounded
    // grace period without holding up turn completion or the next prompt.
    drain ??= setTimeout(close, 1000).unref();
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
        cancelUpdate("timeout");
        if (settled) closeUnlessSpeaking();
      }, timeoutMs) };
      outstanding.set(id, job);
      client.write(JSON.stringify({ id, model, effort, task, timeoutMs, expectedStep, diagnostics: process.env.OMB_PI_REPLY_DIAGNOSTICS === "1", ...(outputLog ? { captureOutput: true } : {}) }) + "\n");
    } catch {
      if (!pending) {
        replyLog(turnId, job, "budget");
        return resolve(undefined);
      }
      outstanding.delete(pending.id);
      replyLog(turnId, job, "error");
      finish();
    }
  });
  const receive = (line: string) => {
    const { id, ready, model, usage, text, status, step, mainStep, comparison, output } = JSON.parse(line) as {
      status?: unknown; comparison?: unknown; output?: unknown; step?: number; mainStep?: number; id?: number; ready?: UpdateKind; model?: string; usage?: PiUsage; text?: string;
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
    if (id === undefined) return;
    const job = outstanding.get(id);
    if (!job) return;
    outstanding.delete(id);
    const run = new PiRunUsage();
    run.add(usage);
    if (comparison) replyLog(turnId, job, "prefix", undefined, comparison, step);
    if (run.usage && (run.usage.input || run.usage.output || run.cost)) {
      replyLog(turnId, job, "usage", run.usage, undefined, step);
      if (typeof model === "string" && model.length <= 256) policy.book(model, run.usage, run.cost, job);
    }
    if (!pending || pending.id !== id) {
      if (outputLog) replyOutputLog(outputLog, turnId, job, step, "discarded", output);
      if (settled) closeUnlessSpeaking();
      return;
    }
    const result = status ? { status: replyOutcome(status) } : parseReply(text, pending.job === "smart-voice" ? 320 : 160, pending.optional);
    const outcome = "body" in result ? "accepted-format" : status === "stale" ? "cancelled" : result.status;
    if (outputLog) replyOutputLog(outputLog, turnId, job, step, outcome, output);
    if (outcome !== "accepted-format") replyLog(turnId, job, outcome);
    finish("body" in result ? result.body : undefined);
    if (settled) closeUnlessSpeaking();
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
    closeUnlessSpeaking,
  };
}
