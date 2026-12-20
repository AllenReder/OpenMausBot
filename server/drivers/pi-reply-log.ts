import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, ftruncateSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReplyJob } from "./pi-reply.ts";
import type { TurnUsage } from "./pi-usage.ts";
import type { prefixComparison } from "./pi-reply-wire.ts";

export type ReplyStatus = "trigger" | "unsupported" | "filtered" | "skip" | "invalid" | "timeout" | "budget" | "error" |
  "main-started" | "main-ended" | "cancelled" | "sent" | "usage" | "tts-unavailable" | "tts-error" | "prefix";
const fields: (keyof ReturnType<typeof prefixComparison>)[] = [
  "mainSystemBytes", "helperSystemBytes", "sameSystem", "mainTools", "helperTools", "mainToolBytes", "helperToolBytes",
  "sameTools", "mainItems", "helperItems", "mainInputBytes", "helperInputBytes", "samePrefix", "keyPresent", "sameKey", "sameRetention",
];

function turnTag(turnId: string) {
  return createHash("sha256").update(turnId).digest("hex").slice(0, 10);
}

export function replyLog(turnId: string, job: "main" | "smart-voice" | "acknowledge" | "progress", status: ReplyStatus, usage?: TurnUsage, comparison?: unknown, step?: number) {
  try {
    const turn = turnTag(turnId);
    const metrics: Record<string, number | boolean> = {};
    if (process.env.OMB_PI_REPLY_DIAGNOSTICS === "1" && comparison && typeof comparison === "object") {
      for (const key of fields) {
        const value = (comparison as Record<string, unknown>)[key];
        if (typeof value === "boolean" || (typeof value === "number" && Number.isSafeInteger(value))) metrics[key] = value;
      }
    }
    console.info("[pi-reply]", JSON.stringify({ turn, job, status, step: Number.isSafeInteger(step) ? step : undefined, input: usage?.input, cached: usage?.cachedInput, output: usage?.output, ...metrics }));
  } catch { /* Logging cannot interrupt a turn. */ }
}

export function replyOutcome(status: unknown): ReplyStatus {
  if (status === "unsupported" || status === "error" || status === "timeout") return status;
  return "invalid";
}

export const PI_REPLY_OUTPUT_FILE = "pi-reply-output.jsonl";

export interface ReplyOutputLog {
  directory: string;
  redact(text: string): string;
}

/** Debug only. Keep auxiliary output out of console logs and out of chat storage. */
export function replyOutputLog(log: ReplyOutputLog, turnId: string, job: ReplyJob, step: number | undefined,
  outcome: ReplyStatus | "accepted-format" | "discarded", value: unknown): void {
  if (!value || typeof value !== "object") return;
  const { stopReason, excerpt, truncated } = value as Record<string, unknown>;
  if (typeof excerpt !== "string") return;
  try {
    const record = JSON.stringify({
      at: new Date().toISOString(), turn: turnTag(turnId), job, step: Number.isSafeInteger(step) ? step : undefined, outcome,
      stopReason: typeof stopReason === "string" && /^[a-zA-Z_-]{1,24}$/.test(stopReason) ? stopReason : undefined,
      excerpt: excerpt.length <= 480 ? log.redact(excerpt).slice(0, 480) : "", truncated: truncated === true || excerpt.length > 480,
    }) + "\n";
    const fd = openSync(join(log.directory, PI_REPLY_OUTPUT_FILE),
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || (stat.mode & 0o077) !== 0) return;
      if (stat.size + Buffer.byteLength(record) > 256 * 1024) ftruncateSync(fd, 0);
      writeFileSync(fd, record);
    } finally { closeSync(fd); }
  } catch { /* Diagnostics must not interrupt a reply. */ }
}
