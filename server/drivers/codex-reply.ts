import type { CodexFinalAnswer, SendTurnInput } from "../contracts.ts";
import { scopedTextId } from "../harness/text-items.ts";
import type { CodexConnection } from "./codex-warm.ts";
import type { ReplyRequest } from "./pi-reply.ts";
import { parseReply } from "./pi-reply-format.ts";
import { replyLog } from "./pi-reply-log.ts";

type Helpers = NonNullable<SendTurnInput["replyHelpers"]>;
interface Route {
  connection: Pick<CodexConnection, "sample">;
  threadId: string;
  turnId(): string | null;
  model: string;
  lifetime: AbortSignal;
}

// codex-cli 0.179.0 thread/sample retains tool_choice=auto and input.additional_tools.
// Only the isolated fixtures can attest that the provider has no server-side tools.
export function canSample(userAgent: unknown, model: string, endpoint?: string): boolean {
  if (process.env.OMB_TEST_SEALED_PATH !== "1" || typeof userAgent !== "string") return false;
  if (!["gpt-6-luna", "gpt-6.2-astra"].includes(model)) return false;
  if (userAgent === "fixture/0.179.0") return true;
  return /^openmausbot\/0\.179\.0(?: |$)/.test(userAgent) && !!endpoint &&
    /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(endpoint) && endpoint === process.env.OMB_TEST_CODEX_SAMPLE_URL;
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function codexReplyRequest(helpers: Helpers, turnId: string, route: Route, cancel?: AbortSignal): ReplyRequest {
  return async ({ timeoutMs = 12000, mode }, task, job = "smart-voice") => {
    const prompt = task + "\nReturn only the finished short text directly in the exact format above. Do not call tools, ask questions, outline a plan, or describe your process.";
    const expectedTurnId = route.turnId();
    if (job === "acknowledge" || !expectedTurnId || prompt.length > 32000) return;
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([timer, route.lifetime, ...(cancel ? [cancel] : [])]);
    if (signal.aborted) return;
    try { helpers.policy.check(); } catch { replyLog(turnId, job, "budget"); return; }
    try {
      const result = await route.connection.sample({
        threadId: route.threadId, expectedTurnId, prompt,
        allowInProgressTurn: job === "progress", disableMcp: true, stream: false,
      }, signal);
      if (!result || typeof result !== "object") return;
      const { sourceTurnId, inputTokens: input, cachedInputTokens: cached, outputTokens: output, text } = result as Record<string, unknown>;
      const cachedInput = count(cached) && count(input) && cached <= input ? cached : undefined;
      if (count(input) && count(output)) helpers.policy.book(route.model, { input, output, cachedInput }, undefined, job);
      if (!cachedInput || !count(output) || sourceTurnId !== expectedTurnId || signal.aborted || route.turnId() !== expectedTurnId) return;
      const parsed = parseReply(text, job === "progress" ? 160 : 320, job === "progress" || mode !== "always");
      if ("body" in parsed) return parsed.body;
      replyLog(turnId, job, parsed.status);
    } catch {
      replyLog(turnId, job, timer.aborted ? "timeout" : signal.aborted ? "cancelled" : "error");
    }
  };
}

interface NativeItem {
  type?: string;
  id?: string;
  status?: string;
  phase?: string | null;
  text?: string;
  questions?: unknown;
  delivery?: unknown;
  action?: unknown;
}

const tools = new Set(["commandExecution", "fileChange", "mcpToolCall", "webSearch"]);

export function createCodexReplies(helpers: Helpers, turnId: string, route: Route) {
  const updates = helpers.updates?.(turnId);
  const running = new Map<string, string>();
  const seen = new Set<string>();
  const results: string[] = [];
  let finalAnswer: CodexFinalAnswer | undefined;
  let pending: AbortController | undefined;
  let ended = false;

  function interrupt() {
    finalAnswer = undefined;
    pending?.abort();
    pending = undefined;
    updates?.cancelPending();
  }
  function end() {
    ended = true;
    interrupt();
    updates?.end();
  }
  function mainText() {
    interrupt();
    updates?.mainText();
  }
  function item(start: boolean, item: NativeItem) {
    if (ended) return;
    const { type, id } = item;
    if (type === "agentMessage") {
      mainText();
      if (start || typeof id !== "string" || !id.trim() || typeof item.text !== "string" || !item.text.trim() || item.delivery != null || item.questions != null) return;
      if (item.phase === "final_answer" && (item.status == null || item.status === "completed") && !running.size) {
        finalAnswer = { itemId: scopedTextId(turnId, id), text: item.text };
      }
      return;
    }
    if (type === "reasoning" || type === "userMessage") return;
    if (!type || !tools.has(type) || typeof id !== "string" || !id.trim()) return interrupt();
    if (start) {
      if (seen.has(id)) return;
      interrupt();
      seen.add(id);
      running.set(id, type);
      return;
    }
    if (running.get(id) !== type) {
      if (!seen.has(id)) interrupt();
      return;
    }
    interrupt();
    running.delete(id);
    if (item.status !== "completed" && item.status !== "failed" && !(type === "webSearch" && item.status == null && item.action)) return;
    results.push(id);
    if (results.length > 4) results.shift();
    if (running.size || !updates) return;
    const controller = pending = new AbortController();
    updates.ready("progress", async (options, task) => {
      if (controller.signal.aborted) return;
      const evidence = helpers.progressContext?.(turnId, results);
      if (!evidence) return;
      return codexReplyRequest(helpers, turnId, route, controller.signal)(options, evidence + "\n" + task, "progress");
    });
  }
  return {
    item, mainText, end,
    finish(success: boolean) {
      const answer = success && !ended && !route.lifetime.aborted ? finalAnswer : undefined;
      end();
      if (!answer) return;
      return (publish: () => void) => {
        helpers.register(turnId, codexReplyRequest(helpers, turnId, route), answer);
        try { publish(); } finally { helpers.register(turnId); }
      };
    },
  };
}
