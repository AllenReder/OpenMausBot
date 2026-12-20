import { inspectRequest, prefixComparison } from "./pi-reply-wire.ts";
import { existsSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, join } from "node:path";
import type { PiUsage } from "./pi-usage.ts";

type Model = { provider: string; id: string; api: string };
type Result = { stopReason: string; content: { type: string; text?: string }[]; usage?: PiUsage };
interface Context {
  model?: Model;
  modelRegistry: {
    find(provider: string, id: string): Model | undefined;
    streamSimple(model: Model, context: { messages: unknown[] }, options: Record<string, unknown>): { result(): Promise<Result> };
  };
}
const supported = new Set(["openai-completions", "openai-responses", "openai-codex-responses", "anthropic-messages", "google-generative-ai"]);
const piSdk = "@earendil-works/pi-coding-agent";

export async function generateReply(ctx: Context, snapshot: unknown[], instruction: string, modelId: string | undefined,
  reasoning: string, signal: AbortSignal, convert: (messages: unknown[]) => unknown[], main?: Record<string, unknown>, diagnostics = false, captureOutput = false) {
  const split = modelId?.indexOf("/") ?? -1;
  const model = modelId ? ctx.modelRegistry.find(modelId.slice(0, split), modelId.slice(split + 1)) : ctx.model;
  if (!model || !supported.has(model.api)) return { status: "unsupported" };
  if (signal.aborted) return { status: "timeout" };
  const messages = [...convert(snapshot), { role: "user", content: instruction, timestamp: Date.now() }];
  // Pi 1.10 also keys transport and continuation state by sessionId. Reuse only
  // the wire cache hint observed on this exact model's original request.
  const cacheKey = typeof main?.prompt_cache_key === "string" ? main.prompt_cache_key : undefined;
  const reuseKey = cacheKey && model.provider === ctx.model?.provider && model.id === ctx.model.id
    && (model.api === "openai-completions" || model.api === "openai-responses" || model.api === "openai-codex-responses");
  let comparison: ReturnType<typeof prefixComparison> | undefined;
  const onPayload = (payload: Record<string, unknown>) => {
    if (model.api === "openai-completions" && payload.tool_choice !== "none") throw new Error("Unsafe tool choice");
    const body = reuseKey ? { ...payload, prompt_cache_key: cacheKey } : payload;
    if (diagnostics && main) {
      try { comparison = prefixComparison(inspectRequest(main), body); } catch { /* A diagnostic is optional. */ }
    }
    return body;
  };
  const result = await ctx.modelRegistry.streamSimple(model, { messages }, {
    ...(reuseKey || diagnostics || model.api === "openai-completions" ? { onPayload } : {}),
    reasoning, signal, toolChoice: "none", disableContinuation: true, maxTokens: 512,
  }).result();
  const output = result.content.filter(part => part.type === "text").map(part => part.text).join("");
  const text = result.stopReason === "stop" && result.content.every(part => part.type === "text" || part.type === "thinking")
    ? output : undefined;
  const status = signal.aborted ? "timeout" : result.stopReason === "error" ? "error" : undefined;
  return { status, comparison, model: model.provider + "/" + model.id, usage: result.usage, text: text && text.length <= 650 ? text : undefined,
    ...(captureOutput ? { output: { stopReason: result.stopReason, excerpt: output.length > 480 ? "" : output, truncated: output.length > 480 } } : {}) };
}

export function installPiReplies(pi: { on(name: string, handler: (event?: Record<string, unknown>, ctx?: unknown) => void): void }, configPath: string) {
  const path = join(dirname(configPath), "reply.sock");
  let socket: Socket | undefined;
  let snapshot: unknown[] = [];
  let context: Context | undefined;
  let ready: "acknowledge" | "progress" | undefined;
  let step = 0, finishedStep = 0;
  pi.on("message_end", event => {
    const message = event?.message as { role?: string; usage?: PiUsage } | undefined;
    if (!socket || socket.destroyed || !step || message?.role !== "assistant") return;
    finishedStep = step;
    const usage = message.usage;
    socket.write(JSON.stringify({ mainStep: step, usage: { input: usage?.input, output: usage?.output,
      cacheRead: usage?.cacheRead, cacheWrite: usage?.cacheWrite } }) + "\n");
  });
  let main: Record<string, unknown> | undefined;
  pi.on("before_provider_request", event => {
    if (!socket || socket.destroyed) return;
    step++;
    main = event?.payload as Record<string, unknown> | undefined;
    if (ready) socket.write(JSON.stringify({ ready, step }) + "\n");
    ready = undefined;
  });
  let first = true;
  let completedTool: string | undefined;
  pi.on("agent_start", () => {
    ready = undefined;
    first = true;
    completedTool = undefined;
    step = 0;
    finishedStep = 0;
    socket = undefined;
    main = undefined;
    snapshot = [];
    context = undefined;
    if (!existsSync(path)) return;
    const channel = createConnection(path);
    socket = channel;
    let active: { id: number; controller: AbortController } | undefined;
    const handle = async (line: string) => {
      const { id, cancel, expectedStep, task, model, effort, timeoutMs, diagnostics, captureOutput } = JSON.parse(line);
      if (cancel) {
        if (active?.id === cancel) active?.controller.abort();
        return;
      }
      const ctx = context, messages = snapshot, payload = main, sourceStep = step;
      if (!ctx || !messages.length || !payload || channel !== socket || (expectedStep !== undefined && (expectedStep !== step || expectedStep === finishedStep))) return channel.write(JSON.stringify({ id, status: "stale" }) + "\n");
      const controller = new AbortController();
      active = { id, controller };
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
      try {
        const { convertToLlm } = await import(piSdk);
        const result = await generateReply(ctx, messages, task, model, effort, signal, convertToLlm, payload, diagnostics, captureOutput === true);
        channel.write(JSON.stringify({ id, ...result, step: sourceStep }) + "\n");
      } catch { channel.write(JSON.stringify({ id }) + "\n"); }
      finally { if (active?.id === id) active = undefined; }
    };
    let buffer = "";
    channel.on("error", () => channel.destroy()).on("close", () => {
      active?.controller.abort();
      if (socket === channel) { snapshot = []; main = undefined; context = undefined; socket = undefined; }
    }).setEncoding("utf8").on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) void handle(line).catch(() => channel.destroy());
    });
  });
  pi.on("context_with_system", (event, ctx) => {
    if (!socket || socket.destroyed || !Array.isArray(event?.messages)) return;
    try {
      ready = undefined;
      main = undefined;
      snapshot = structuredClone(event.messages);
      context = ctx as Context;
      const tool = event.messages.findLast(message => message.role === "toolResult");
      if (first || (tool?.toolCallId && tool.toolCallId !== completedTool)) {
        ready = first ? "acknowledge" : "progress";
      }
      completedTool = tool?.toolCallId;
      first = false;
    } catch { snapshot = []; }
  });
}
