import { firstToolBatch } from "./pi-first-tools.ts";
import { expect, it, vi } from "vitest";
import { generateReply } from "./pi-reply-extension.ts";
import { parseStoredConfig } from "../config.ts";

it("leaves voice disabled unless configured on the host", () => {
  expect(parseStoredConfig({}).smartVoice).toBeUndefined();
  expect(parseStoredConfig({ smartVoice: { enabled: true, prompt: "  ", model: "fixture/small" } }).smartVoice)
    .toEqual({ enabled: true, prompt: "", model: "fixture/small" });
});

it.each(["openai-completions", "openai-responses", "openai-codex-responses", "anthropic-messages", "google-generative-ai"])("keeps %s context intact and prohibits tools", async api => {
  const model = { provider: "fixture", id: "main", api };
  const messages = [{ role: "system", toolsAdded: [{ name: "read" }] }, { role: "user", content: "Question" }, { role: "system", sections: { plan: "Patch" } }];
  const streamSimple = vi.fn(() => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "SKIP" }] }) }));
  const ctx = { model, modelRegistry: { streamSimple, find: () => undefined } };
  const signal = new AbortController().signal;
  await generateReply(ctx, messages, "Instruction", undefined, "low", signal, m => m);
  expect(streamSimple).toHaveBeenCalledWith(model, { messages: [...messages, expect.objectContaining({ content: "Instruction" })] },
    expect.objectContaining({ reasoning: "low", toolChoice: "none", disableContinuation: true, maxTokens: 512, signal }));
  expect(messages).toHaveLength(3);
});

it("drops unsupported adapters and rejects calls even with plausible text", async () => {
  const streamSimple = vi.fn(() => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "SAY: Hi" }, { type: "toolCall" }] }) }));
  const ctx = { model: { provider: "fixture", id: "main", api: "unknown" }, modelRegistry: {
    streamSimple, find: (provider: string, id: string) => ({ provider, id, api: "anthropic-messages" }),
  } };
  const run = (model?: string) => generateReply(ctx, [], "Instruction", model, "low", new AbortController().signal, m => m);
  expect(await run()).toEqual({ status: "unsupported" });
  expect(streamSimple).not.toHaveBeenCalled();
  expect(await run("fixture/other")).toEqual({ model: "fixture/other", usage: undefined, text: undefined });
});

it("keeps cache routing isolated from provider session and continuation state", async () => {
  const model = { provider: "fixture", id: "main", api: "openai-codex-responses" };
  const options: Record<string, unknown>[] = [];
  const ctx = { model, modelRegistry: {
    find: (provider: string, id: string) => ({ ...model, provider, id }),
    streamSimple: (_model: unknown, _context: unknown, opts: Record<string, unknown>) => {
      options.push(opts);
      return { result: async () => ({ stopReason: "stop", content: [] }) };
    },
  } };
  for (const id of [undefined, "fixture/other", "different/main"]) {
    await generateReply(ctx, [], "Task", id, "low", new AbortController().signal, m => m, { prompt_cache_key: "synthetic" });
  }
  for (const opts of options) {
    expect(opts).not.toHaveProperty("sessionId");
    expect(opts.disableContinuation).toBe(true);
  }
  expect((options[0].onPayload as (value: object) => object)({ tool_choice: "none" }))
    .toEqual({ prompt_cache_key: "synthetic", tool_choice: "none" });
  expect(options[1]).not.toHaveProperty("onPayload");
  expect(options[2]).not.toHaveProperty("onPayload");
});

it("rejects a Chat Completions tool call and never continues it", async () => {
  const streamSimple = vi.fn(() => ({ result: async () => ({ stopReason: "toolUse", content: [{ type: "toolCall" }] }) }));
  const ctx = { model: { provider: "fixture", id: "main", api: "openai-completions" }, modelRegistry: { streamSimple, find: () => undefined } };
  const result = await generateReply(ctx, [], "Task", undefined, "low", new AbortController().signal, m => m);
  expect(result).toMatchObject({ text: undefined });
  expect(streamSimple).toHaveBeenCalledTimes(1);
});

it("accepts only complete, textless Pi tool responses", () => {
  const call = { type: "toolCall", name: "read", id: "one", arguments: {} };
  const second = { ...call, id: "two" };
  const batch = firstToolBatch({ stopReason: "toolUse", content: [{ type: "thinking" }, call, second] })!;
  expect(batch.running()).toBe(false);
  expect(batch.start("one")).toBe(true);
  expect(batch.start("two")).toBe(true);
  expect(batch.end("two")).toBe(true);
  expect(batch.running()).toBe(true);
  expect(batch.end("one")).toBe(false);
  expect(batch.running()).toBe(false);
  for (const stopReason of ["stop", "length", "aborted", "error", undefined]) {
    expect(firstToolBatch({ stopReason, content: [call] })).toBeUndefined();
  }
  for (const content of [undefined, [], [call, call], [call, { type: "text", text: "Wait" }],
    [{ ...call, argumentsError: "invalid" }], [{ ...call, arguments: [] }], [{ ...call, name: "" }], [{ ...call, id: "" }]]) {
    expect(firstToolBatch({ stopReason: "toolUse", content })).toBeUndefined();
  }
});

it("requires an explicit no-tools choice on the actual Completions payload", async () => {
  const model = { api: "openai-completions", provider: "fixture", id: "main" };
  const streamSimple = vi.fn((_model: unknown, _context: unknown, opts: Record<string, unknown>) => {
    const guard = opts.onPayload as (body: object) => object;
    expect(() => guard({})).toThrow("Unsafe tool choice");
    expect(() => guard({ tool_choice: "auto" })).toThrow("Unsafe tool choice");
    expect(guard({ tool_choice: "none" })).toEqual({ tool_choice: "none" });
    return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "SAY: Ready." }] }) };
  });
  const ctx = { model, modelRegistry: { streamSimple, find: () => undefined } };
  expect(await generateReply(ctx, [], "Task", undefined, "low", new AbortController().signal, m => m)).toMatchObject({ text: "SAY: Ready." });
});

it("captures only model-visible text for diagnosis even when completion is cut off", async () => {
  const model = { provider: "fixture", id: "small", api: "openai-responses" };
  const streamSimple = vi.fn(() => ({ result: async () => ({
    stopReason: "length", content: [
      { type: "thinking", text: "private reasoning" },
      { type: "text", text: "SAY: Partial" },
      { type: "toolCall", text: "private arguments" },
    ],
  }) }));
  const ctx = { model, modelRegistry: { streamSimple, find: () => undefined } };
  const run = (capture: boolean) => generateReply(ctx, [], "Task", undefined, "low", new AbortController().signal, m => m, undefined, false, capture);
  expect(await run(false)).not.toHaveProperty("output");
  expect(await run(true)).toMatchObject({ text: undefined, output: { stopReason: "length", excerpt: "SAY: Partial", truncated: false } });
});
