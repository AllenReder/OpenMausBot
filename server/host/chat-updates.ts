import type { AppConfig } from "../config.ts";
import { replyFormat } from "../drivers/pi-reply-format.ts";
import { replyLog } from "../drivers/pi-reply-log.ts";
import type { ChatUpdateTurn, ReplyRequest, UpdateKind } from "../drivers/pi-reply.ts";
import type { Message, Store } from "../store.ts";

interface ChatUpdates {
  store: Pick<Store, "activePath" | "appendMessage" | "patchMessage">;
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

function openingSubject(text: string): string | undefined {
  if (text.length > 84 || /[?？!！:：;；\n]|警告|注意|需要|失败|风险|错误|不能|但是|不过|请|确认一下是否|授权|审批|\b(?:error|failed|warning|need|please|but|cannot|risk|approval|if|whether)\b/i.test(text)) return;
  const clean = text.trim().toLowerCase().replace(/[。.～~]$/, "");
  const match = clean.match(/^(?:好(?:的|嘞)?[，, ]*)?我(?:来|先|这就|马上|帮你|去|给你)*(?:查一查|看一看|查查|看看|看下|查下|检查|查看|查询|找找|搜搜|查|看|搜)(?:一下|下)?\s*([^，,。；]+)$/u)
    ?? clean.match(/^(?:i(?:'ll|’ll| will) |let me )?(?:checking|check|look into|looking into|take a look at|looking at) (?:the )?([\w #/-]+)$/u);
  if (!match || /是否|有没有|怎么|哪里|谁|吗|了|已经|[\u0000-\u001f]/u.test(match[1])) return;
  const subject = match[1].replace(/\s+/g, "").replace(/的(?=pr|拉取请求)/u, "");
  return subject.length >= 2 ? subject : undefined;
}

export function repeatsOpening(acknowledgement: string, text: string): boolean {
  const subject = openingSubject(text);
  return !!subject && subject === openingSubject(acknowledgement);
}

export function createChatUpdates({ store, threadId, turnId, requestMessageId, options, current, redact }: ChatUpdates): ChatUpdateTurn {
  const interval = options.intervalMs ?? 5000;
  let quietUntil = Date.now() + interval;
  let started = false, ended = false, version = 0;
  let timer: NodeJS.Timeout | undefined;
  let acknowledgement: Message | undefined;
  const sent = new Set<string>();
  function eligible(kind: UpdateKind) {
    if (ended || !current()) return false;
    const path = store.activePath(threadId);
    if (path.findLast(m => m.role === "user" && m.kind === "text")?.id !== requestMessageId) return false;
    return !path.some(m => m.turnId === turnId && m.kind === "text" && m.role === "bot" && (m.turnTerminal || kind === "acknowledge"));
  }
  function invalidate() {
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
    const text = await request({ ...options, timeoutMs: options.timeoutMs ?? 6000 }, task, kind);
    if (!text) return;
    if (token !== version || sent.has(text) || !eligible(kind) || redact(text) !== text) return replyLog(turnId, kind, "filtered");
    const line = store.appendMessage(threadId, { role: "bot", kind: "text", turnId, requestMessageId, text, displayOnly: true });
    if (kind === "acknowledge") acknowledgement = line;
    sent.add(text);
    quietUntil = Date.now() + interval;
    replyLog(turnId, kind, "sent");
  }
  return {
    ready(kind, request) {
      if (ended || (started && kind === "acknowledge")) return;
      started = true;
      invalidate();
      const token = version;
      const run = () => void send(kind, request, token).catch(() => replyLog(turnId, kind, "error"));
      const wait = quietUntil - Date.now();
      if (kind === "progress" && wait > 0) timer = setTimeout(run, wait);
      else run();
    },
    acknowledged: () => !!acknowledgement && !ended,
    mainText() { invalidate(); quietUntil = Date.now() + interval; },
    toolStarted: invalidate,
    hideOpening(text) {
      try {
        if (!acknowledgement?.text || !repeatsOpening(acknowledgement.text, text) || !eligible("progress") || redact(text) !== text) return false;
        if (!store.activePath(threadId).some(m => m.id === acknowledgement?.id)) return false;
        if (!store.patchMessage(threadId, acknowledgement.id, { piOpening: text })) return false;
        replyLog(turnId, "acknowledge", "duplicate");
        return true;
      } catch { return false; }
    },
    end() { ended = true; invalidate(); },
  };
}
