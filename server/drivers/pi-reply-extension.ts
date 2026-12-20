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
  reasoning: string, signal: AbortSignal, convert: (messages: unknown[]) => unknown[]) {
  const split = modelId?.indexOf("/") ?? -1;
  const model = modelId ? ctx.modelRegistry.find(modelId.slice(0, split), modelId.slice(split + 1)) : ctx.model;
  if (!model || !supported.has(model.api) || signal.aborted) return {};
  const messages = [...convert(snapshot), { role: "user", content: instruction, timestamp: Date.now() }];
  const result = await ctx.modelRegistry.streamSimple(model, { messages }, {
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
  pi.on("agent_start", () => {
    socket = undefined;
    snapshot = [];
    context = undefined;
    if (!existsSync(path)) return;
    const channel = createConnection(path);
    socket = channel;
    const controller = new AbortController();
    let buffer = "";
    channel.on("error", () => channel.destroy()).on("close", () => {
      controller.abort();
      if (socket === channel) { snapshot = []; context = undefined; socket = undefined; }
    }).setEncoding("utf8").on("data", async (chunk) => {
      buffer += chunk;
      if (!buffer.endsWith("\n")) return;
      try {
        const { task, model, effort, timeoutMs } = JSON.parse(buffer);
        const ctx = context, messages = snapshot;
        if (!ctx || !messages.length || channel !== socket) return channel.end("{}\n");
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
        const { convertToLlm } = await import(piSdk);
        const result = await generateReply(ctx, messages, task, model, effort, signal, convertToLlm);
        channel.end(JSON.stringify(result) + "\n");
      } catch { channel.destroy(); }
    });
  });
  pi.on("context_with_system", (event, ctx) => {
    if (!socket || socket.destroyed || !Array.isArray(event?.messages)) return;
    try {
      snapshot = structuredClone(event.messages);
      context = ctx as Context;
    } catch { snapshot = []; }
  });
}
