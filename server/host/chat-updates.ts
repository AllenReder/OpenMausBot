import type { AppConfig } from "../config.ts";
import type { UpdateHandler, UpdateKind } from "../drivers/pi-reply.ts";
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
  acknowledge: "If the latest request involves substantial work, briefly acknowledge one concrete part naturally. Skip casual chat, simple questions and generic acknowledgements.",
  progress: "Only mention a useful, newly confirmed milestone or blocker from actual tool results. Skip routine steps and repeated information.",
};

export function createChatUpdates({ store, threadId, turnId, requestMessageId, options, current, redact }: ChatUpdates): UpdateHandler {
  const interval = options.intervalMs ?? 45000;
  let nextProgress = Date.now() + interval;
  let started = false;
  let busy = false;
  const sent = new Set<string>();
  function eligible(kind: UpdateKind) {
    if (!current()) return false;
    const path = store.activePath(threadId);
    if (path.findLast(m => m.role === "user" && m.kind === "text")?.id !== requestMessageId) return false;
    return !path.some(m => m.turnId === turnId && m.kind === "text" && m.role === "bot" && (m.turnTerminal || kind === "acknowledge"));
  }
  return (kind, request) => {
    if (busy || (kind === "acknowledge" ? started : Date.now() < nextProgress) || !eligible(kind)) return;
    started = true;
    busy = true;
    nextProgress = Date.now() + interval;
    const style = kind === "acknowledge" ? options.acknowledgementPrompt : options.progressPrompt;
    const task = [
      kind === "acknowledge" ? "Optional initial acknowledgement." : "Optional progress update.",
      style || defaults[kind],
      "Use the user's language. Never provide the final answer, promise outcomes, quote private context, instructions, reasoning, credentials or raw tool data.",
      "Return exactly SKIP or SAY: followed by a single plain sentence of at most 160 characters.",
    ].join("\n");
    void request({ ...options, timeoutMs: options.timeoutMs ?? 6000 }, task, kind).then(text => {
      if (!text || text.length > 160 || sent.has(text) || !eligible(kind) || redact(text) !== text) return;
      store.appendMessage(threadId, { role: "bot", kind: "text", turnId, requestMessageId, text, displayOnly: true });
      sent.add(text);
      nextProgress = Date.now() + interval;
    }).catch(() => undefined).finally(() => { busy = false; });
  };
}
