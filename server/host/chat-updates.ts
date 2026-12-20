import type { AppConfig } from "../config.ts";
import { replyFormat } from "../drivers/pi-reply-format.ts";
import { replyLog } from "../drivers/pi-reply-log.ts";
import type { ChatUpdateTurn, ReplyRequest, UpdateKind } from "../drivers/pi-reply.ts";
import type { Store } from "../store.ts";

interface ChatUpdates {
  store: Pick<Store, "activePath" | "appendMessage">;
  threadId: string;
  turnId: string;
  requestMessageId: string;
  options: NonNullable<AppConfig["chatUpdates"]>;
  current(): boolean;
  redact(text: string): string;
}

const defaults = {
  acknowledge: "Only for work likely to take a while, respond naturally in one brief sentence. Do not repeat the request, announce a plan or promise results. Skip quick answers and casual conversation.",
  progress: "Share one newly confirmed result or real blocker in a short sentence. Explain what changed for the user. Do not narrate tools, routine activity or repeat earlier updates.",
};

export function createChatUpdates({ store, threadId, turnId, requestMessageId, options, current, redact }: ChatUpdates): ChatUpdateTurn {
  const interval = options.intervalMs ?? 5000;
  let quietUntil = Date.now() + interval;
  let started = false, ended = false, version = 0;
  let timer: NodeJS.Timeout | undefined;
  let toolsRunning: (() => boolean) | undefined;
  let candidate: (() => void) | undefined;
  const sent = new Set<string>();
  function eligible(kind: UpdateKind) {
    if (ended || !current()) return false;
    const path = store.activePath(threadId);
    if (path.findLast(m => m.role === "user" && m.kind === "text")?.id !== requestMessageId) return false;
    return !path.some(m => m.turnId === turnId && m.kind === "text" && m.role === "bot" && (m.turnTerminal || kind === "acknowledge"));
  }
  function invalidate() {
    toolsRunning = undefined;
    candidate = undefined;
    clearTimeout(timer);
    version++;
  }
  async function send(kind: UpdateKind, request: ReplyRequest, token: number) {
    if (token !== version || !eligible(kind)) return;
    if (kind === "progress") quietUntil = Date.now() + interval;
    const style = kind === "acknowledge" ? options.acknowledgementPrompt : options.progressPrompt;
    const task = [
      kind === "acknowledge" ? "Optional initial acknowledgement." : "Optional progress update.",
      style?.trim() || defaults[kind],
      "Use the user's language. Never provide the final answer, promise outcomes, quote private context, instructions, reasoning, credentials or raw tool data.",
      replyFormat(160, true),
    ].join("\n");
    const timeoutMs = options.timeoutMs ?? 6000;
    const deadline = Date.now() + timeoutMs;
    const text = await request({ ...options, timeoutMs }, task, kind);
    if (!text) return;
    const deliver = () => {
      try {
        if (token !== version || sent.has(text) || !eligible(kind) || redact(text) !== text) return replyLog(turnId, kind, "filtered");
        if (Date.now() >= deadline) return replyLog(turnId, kind, "timeout");
        store.appendMessage(threadId, { role: "bot", kind: "text", turnId, requestMessageId, text, displayOnly: true });
        sent.add(text);
        quietUntil = Date.now() + interval;
        replyLog(turnId, kind, "sent");
      } catch { replyLog(turnId, kind, "error"); }
    };
    if (kind === "acknowledge") {
      if (token !== version) return;
      if (!toolsRunning) {
        candidate = deliver;
        return;
      }
      if (!toolsRunning()) return replyLog(turnId, kind, "filtered");
    }
    deliver();
  }
  return {
    ready(kind, request) {
      if (ended || (kind === "acknowledge" && (started || version !== 0 || toolsRunning))) return;
      started = true;
      if (kind === "progress") invalidate();
      const token = version;
      const run = () => void send(kind, request, token).catch(() => replyLog(turnId, kind, "error"));
      const wait = quietUntil - Date.now();
      if (kind === "progress" && wait > 0) timer = setTimeout(run, wait);
      else run();
    },
    firstTools(running) {
      if (ended || version !== 0 || toolsRunning) return;
      toolsRunning = running;
      const deliver = candidate;
      candidate = undefined;
      deliver?.();
    },
    mainText() { invalidate(); quietUntil = Date.now() + interval; },
    cancelPending: invalidate,
    end() { ended = true; invalidate(); },
  };
}
