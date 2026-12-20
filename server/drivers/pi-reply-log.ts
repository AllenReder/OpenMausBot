import { createHash } from "node:crypto";
import type { TurnUsage } from "./pi-usage.ts";
import type { prefixComparison } from "./pi-reply-wire.ts";

export type ReplyStatus = "trigger" | "unsupported" | "skip" | "invalid" | "timeout" | "budget" | "error" |
  "main-started" | "main-ended" | "cancelled" | "sent" | "usage" | "tts-unavailable" | "tts-error" | "prefix" | "duplicate";
const fields: (keyof ReturnType<typeof prefixComparison>)[] = [
  "mainSystemBytes", "helperSystemBytes", "sameSystem", "mainTools", "helperTools", "mainToolBytes", "helperToolBytes",
  "sameTools", "mainItems", "helperItems", "mainInputBytes", "helperInputBytes", "samePrefix", "keyPresent", "sameKey", "sameRetention",
];

export function replyLog(turnId: string, job: "main" | "smart-voice" | "acknowledge" | "progress", status: ReplyStatus, usage?: TurnUsage, comparison?: unknown, step?: number) {
  try {
    const turn = createHash("sha256").update(turnId).digest("hex").slice(0, 10);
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

export function replyOutcome(status: unknown, text: unknown): ReplyStatus {
  if (status === "unsupported" || status === "error" || status === "timeout") return status;
  return text === "SKIP" ? "skip" : "invalid";
}
