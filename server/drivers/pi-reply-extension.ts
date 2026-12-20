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
  reasoning: string, signal: AbortSignal, convert: (messages: unknown[]) => unknown[], main?: Record<string, unknown>, diagnostics = false) {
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
  const text = result.stopReason === "stop" && result.content.every(part => part.type === "text" || part.type === "thinking")
    ? result.content.filter(part => part.type === "text").map(part => part.text).join("").trim() : undefined;
  const status = signal.aborted ? "timeout" : result.stopReason === "error" ? "error" : undefined;
  return { status, comparison, model: model.provider + "/" + model.id, usage: result.usage, text: text && text.length <= 330 ? text : undefined };
}

export function installPiReplies(pi: { on(name: string, handler: (event?: Record<string, unknown>, ctx?: unknown) => void): void }, configPath: string) {
  const path = join(dirname(configPath), "reply.sock");
  let socket: Socket | undefined;
  let snapshot: unknown[] = [];
  let context: Context | undefined;
  let step = 0;
  pi.on("message_end", event => {
    const message = event?.message as { role?: string; usage?: PiUsage } | undefined;
    if (!socket || socket.destroyed || !step || message?.role !== "assistant") return;
    const usage = message.usage;
    socket.write(JSON.stringify({ mainStep: step, usage: { input: usage?.input, output: usage?.output,
      cacheRead: usage?.cacheRead, cacheWrite: usage?.cacheWrite } }) + "\n");
  });
  let main: Record<string, unknown> | undefined;
  pi.on("before_provider_request", event => {
    if (!socket || socket.destroyed) return;
    step++;
    main = event?.payload as Record<string, unknown> | undefined;
  });
  pi.on("agent_start", () => {
    step = 0;
    socket = undefined;
    main = undefined;
    snapshot = [];
    context = undefined;
    if (!existsSync(path)) return;
    const channel = createConnection(path);
    socket = channel;
    const controller = new AbortController();
    let buffer = "";
    channel.on("error", () => channel.destroy()).on("close", () => {
      controller.abort();
      if (socket === channel) { snapshot = []; main = undefined; context = undefined; socket = undefined; }
    }).setEncoding("utf8").on("data", async (chunk) => {
      buffer += chunk;
      if (!buffer.endsWith("\n")) return;
      try {
        const { task, model, effort, timeoutMs, diagnostics } = JSON.parse(buffer);
        const ctx = context, messages = snapshot, payload = main, sourceStep = step;
        if (!ctx || !messages.length || channel !== socket) return channel.end("{}\n");
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
        const { convertToLlm } = await import(piSdk);
        const result = await generateReply(ctx, messages, task, model, effort, signal, convertToLlm, payload, diagnostics);
        channel.end(JSON.stringify({ ...result, step: sourceStep }) + "\n");
      } catch { channel.destroy(); }
    });
  });
  pi.on("context_with_system", (event, ctx) => {
    if (!socket || socket.destroyed || !Array.isArray(event?.messages)) return;
    try {
      main = undefined;
      snapshot = structuredClone(event.messages);
      context = ctx as Context;
    } catch { snapshot = []; }
  });
}
