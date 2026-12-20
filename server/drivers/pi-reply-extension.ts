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
const supported = new Set(["openai-responses", "openai-codex-responses", "anthropic-messages", "google-generative-ai"]);
const piSdk = "@earendil-works/pi-coding-agent";

export async function generateReply(ctx: Context, snapshot: unknown[], instruction: string, modelId: string | undefined,
  reasoning: string, signal: AbortSignal, convert: (messages: unknown[]) => unknown[], cacheKey?: string) {
  const split = modelId?.indexOf("/") ?? -1;
  const model = modelId ? ctx.modelRegistry.find(modelId.slice(0, split), modelId.slice(split + 1)) : ctx.model;
  if (!model || !supported.has(model.api) || signal.aborted) return {};
  const messages = [...convert(snapshot), { role: "user", content: instruction, timestamp: Date.now() }];
  // Pi 1.10 also keys transport and continuation state by sessionId. Reuse only
  // the wire cache hint observed on this exact model's original request.
  const reuseKey = cacheKey && model.provider === ctx.model?.provider && model.id === ctx.model.id
    && (model.api === "openai-responses" || model.api === "openai-codex-responses");
  const result = await ctx.modelRegistry.streamSimple(model, { messages }, {
    ...(reuseKey ? { onPayload: (payload: Record<string, unknown>) => ({ ...payload, prompt_cache_key: cacheKey }) } : {}),
    reasoning, signal, toolChoice: "none", disableContinuation: true, maxTokens: 512,
  }).result();
  const text = result.stopReason === "stop" && result.content.every(part => part.type === "text" || part.type === "thinking")
    ? result.content.filter(part => part.type === "text").map(part => part.text).join("").trim() : undefined;
  return { model: model.provider + "/" + model.id, usage: result.usage, text: text && text.length <= 330 ? text : undefined };
}

export function installPiReplies(pi: { on(name: string, handler: (event?: Record<string, unknown>, ctx?: unknown) => void): void }, configPath: string) {
  const path = join(dirname(configPath), "reply.sock");
  let socket: Socket | undefined;
  let snapshot: unknown[] = [];
  let context: Context | undefined;
  let ready: "acknowledge" | "progress" | undefined;
  let cacheKey: string | undefined;
  pi.on("before_provider_request", event => {
    if (!socket || socket.destroyed) return;
    const payload = event?.payload as { prompt_cache_key?: unknown } | undefined;
    cacheKey = typeof payload?.prompt_cache_key === "string" ? payload.prompt_cache_key : undefined;
    if (ready) socket.write(JSON.stringify({ ready }) + "\n");
    ready = undefined;
  });
  let first = true;
  let completedTool: string | undefined;
  pi.on("agent_start", () => {
    ready = undefined;
    first = true;
    completedTool = undefined;
    socket = undefined;
    snapshot = [];
    context = undefined;
    if (!existsSync(path)) return;
    const channel = createConnection(path);
    socket = channel;
    let active: { id: number; controller: AbortController } | undefined;
    const handle = async (line: string) => {
      const { id, cancel, task, model, effort, timeoutMs } = JSON.parse(line);
      if (cancel) {
        if (active?.id === cancel) active?.controller.abort();
        return;
      }
      const ctx = context, messages = snapshot, key = cacheKey;
      if (!ctx || !messages.length || channel !== socket) return channel.write(JSON.stringify({ id }) + "\n");
      const controller = new AbortController();
      active = { id, controller };
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
      try {
        const { convertToLlm } = await import(piSdk);
        const result = await generateReply(ctx, messages, task, model, effort, signal, convertToLlm, key);
        channel.write(JSON.stringify({ id, ...result }) + "\n");
      } catch { channel.write(JSON.stringify({ id }) + "\n"); }
      finally { if (active?.id === id) active = undefined; }
    };
    let buffer = "";
    channel.on("error", () => channel.destroy()).on("close", () => {
      active?.controller.abort();
      if (socket === channel) { snapshot = []; context = undefined; socket = undefined; }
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
      cacheKey = undefined;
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
