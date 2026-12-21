import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../contracts.ts";
import { useCodexTurns } from "../testing/codex-driver-turns.ts";
import { canSample, codexReplyRequest, createCodexReplies } from "./codex-reply.ts";
import { replyFormat } from "./pi-reply-format.ts";
import type { ReplyRequest, UpdateKind } from "./pi-reply.ts";

function fixture() {
  const updates = {
    ready: vi.fn<(kind: UpdateKind, request: ReplyRequest) => void>(),
    firstTools: vi.fn(), mainText: vi.fn(), cancelPending: vi.fn(), end: vi.fn(),
  };
  const helpers = {
    driver: "codex", register: vi.fn(), policy: { check: vi.fn(), book: vi.fn() },
    updates: () => updates, progressContext: vi.fn(() => "Visible evidence"),
  } satisfies NonNullable<SendTurnInput["replyHelpers"]>;
  const lifetime = new AbortController();
  const sample = { text: "SAY: Done.", sourceTurnId: "native-turn", inputTokens: 120, outputTokens: 7, cachedInputTokens: 20 };
  const route = {
    model: "gpt-6-luna", lifetime: lifetime.signal, threadId: "native", turnId: (): string | null => "native-turn",
    connection: { sample: vi.fn<(params: unknown, signal: AbortSignal) => Promise<unknown>>().mockResolvedValue(sample) },
  };
  return { sample, helpers, route, lifetime, updates, replies: createCodexReplies(helpers, "t", route) };
}

const final = { type: "agentMessage", phase: "final_answer", id: "m", text: "Answer" };
const tool = { type: "commandExecution", id: "c", status: "completed" };
it.each([
  { phase: "commentary" }, { phase: "partial_answer" }, { phase: undefined }, { phase: null }, { id: "" },
  { status: "failed" }, { text: " " }, { delivery: "async" }, { questions: [{ title: "Question" }] },
])("does not speak an ambiguous answer %j", fields => {
  const { replies } = fixture();
  replies.item(false, { ...final, ...fields });
  expect(replies.finish(true)).toBeUndefined();
});

it.each(["failure", "cancel", "text", "tools", "dispose", "late commentary"])("invalidates a declared final on %s", action => {
  const { replies, lifetime } = fixture();
  replies.item(false, final);
  if (action === "cancel") replies.end();
  if (action === "text") replies.mainText();
  if (action === "tools") replies.item(true, tool);
  if (action === "dispose") lifetime.abort();
  if (action === "late commentary") replies.item(false, { ...final, phase: "commentary" });
  expect(replies.finish(action !== "failure")).toBeUndefined();
});

it("scopes the final to one publish, including cleanup on exceptions", () => {
  const { helpers, replies } = fixture();
  replies.item(false, final);
  const wrapper = replies.finish(true);
  expect(helpers.register).not.toHaveBeenCalled();
  expect(() => wrapper!(() => {
    expect(helpers.register).toHaveBeenCalledWith("t", expect.any(Function), { itemId: "t:m", text: "Answer" });
    throw new Error("fixture");
  })).toThrow("fixture");
  expect(helpers.register).toHaveBeenLastCalledWith("t");
  expect(replies.finish(true)).toBeUndefined();
});

it("coalesces real tools, rejects incomplete results, ignores plans, and never asks for an opening", () => {
  const { replies, updates } = fixture();
  for (const item of [{ ...tool, type: "plan" }, { ...tool, id: "" }, { ...tool, id: "denied", status: "declined" }]) {
    replies.item(true, item);
    replies.item(false, item);
  }
  replies.item(false, tool);
  const other = { type: "mcpToolCall", id: "mcp", status: "failed" };
  replies.item(true, tool);
  replies.item(true, other);
  replies.item(false, tool);
  expect(updates.ready).not.toHaveBeenCalled();
  replies.item(false, other);
  updates.cancelPending.mockClear();
  replies.item(true, other);
  replies.item(false, other);
  expect(updates.cancelPending).not.toHaveBeenCalled();
  expect(updates.ready.mock.calls.map(([kind]) => kind)).toEqual(["progress"]);
  expect(updates.firstTools).not.toHaveBeenCalled();
});

it.each(["main", "end", "new tool", "settle"])("drops delayed progress when superseded by %s", async action => {
  const { replies, updates, helpers } = fixture();
  replies.item(true, tool);
  replies.item(false, tool);
  const request = updates.ready.mock.calls[0][1];
  if (action === "main") replies.mainText();
  if (action === "end") replies.end();
  if (action === "new tool") replies.item(true, { ...tool, id: "c2" });
  if (action === "settle") replies.finish(true);
  expect(await request({}, "prompt")).toBeUndefined();
  expect(helpers.progressContext).not.toHaveBeenCalled();
});

describe("Codex helper CLI and main driver", () => {
  const fx = useCodexTurns();
  it("requires the tested CLI, explicit loopback provider and isolated test environment", () => {
    const endpoint = "http://127.0.0.1:1234/v1";
    const ua = "openmausbot/0.179.0 (test)";
    vi.stubEnv("OMB_TEST_CODEX_SAMPLE_URL", endpoint);
    vi.stubEnv("OMB_TEST_SEALED_PATH", "0");
    expect(canSample(ua, "gpt-6-luna", endpoint)).toBe(false);
    vi.stubEnv("OMB_TEST_SEALED_PATH", "1");
    expect(canSample(ua, "gpt-6-luna", endpoint)).toBe(true);
    expect(canSample(ua, "gpt-6-luna")).toBe(false);
    expect(canSample(ua, "gpt-6-luna", "https://example.invalid/v1")).toBe(false);
    expect(canSample(ua, "other", endpoint)).toBe(false);
    expect(canSample("openmausbot/0.167.0", "gpt-6-luna", endpoint)).toBe(false);
  });

  it.each(["missing turn", "budget", "acknowledge", "cancel"])("skips sampling for %s", async reason => {
    const { helpers, route, lifetime } = fixture();
    if (reason === "missing turn") route.turnId = () => null;
    if (reason === "budget") helpers.policy.check.mockImplementation(() => { throw new Error("cap"); });
    if (reason === "cancel") lifetime.abort();
    expect(await codexReplyRequest(helpers, "t", route)({}, "prompt", reason === "acknowledge" ? "acknowledge" : "progress")).toBeUndefined();
    expect(route.connection.sample).not.toHaveBeenCalled();
    expect(helpers.policy.book).not.toHaveBeenCalled();
  });

  it.each([{ text: null }, { text: "" }, { text: "Plan: check." }, { sourceTurnId: "other" }, { cachedInputTokens: null }, { cachedInputTokens: 0 },
    { cachedInputTokens: 121 }, { text: " SAY: Done." }, { text: "SKIP" }])("drops unusable samples and books reported usage %j", async fields => {
    const { helpers, route, sample } = fixture();
    route.connection.sample.mockResolvedValue({ ...sample, ...fields });
    expect(await codexReplyRequest(helpers, "t", route)({ mode: "always" }, "prompt")).toBeUndefined();
    expect(helpers.policy.book).toHaveBeenCalledOnce();
  });

  it.each([
    ["progress", "auto", 160, true],
    ["smart-voice", "auto", 320, true],
    ["smart-voice", "always", 320, false],
  ] as const)("appends the direct-text rule after the %s format in %s mode", async (job, mode, limit, optional) => {
    const { helpers, route, sample } = fixture();
    const task = "Visible context\n" + replyFormat(limit, optional);
    const request = codexReplyRequest(helpers, "t", route);
    const rule = "Return only the finished short text directly in the exact format above. Do not call tools, ask questions, outline a plan, or describe your process.";
    expect(await request({ mode }, task, job)).toBe("Done.");
    expect(route.connection.sample.mock.calls[0][0]).toMatchObject({ prompt: task + "\n" + rule });
    route.connection.sample.mockResolvedValue({ ...sample, text: "SKIP" });
    expect(await request({ mode }, task, job)).toBeUndefined();
  });

  it("counts the added rule against the existing sample prompt limit", async () => {
    const { helpers, route } = fixture();
    expect(await codexReplyRequest(helpers, "t", route)({}, "x".repeat(32000))).toBeUndefined();
    expect(route.connection.sample).not.toHaveBeenCalled();
  });

  it("inherits native settings and books the sample separately from the main turn", async () => {
    const { helpers, route, replies, updates } = fixture();
    replies.item(true, tool);
    replies.item(false, tool);
    expect(await updates.ready.mock.calls[0][1]({ model: "other/pi", effort: "medium" }, "progress")).toBe("Done.");
    expect(route.connection.sample).toHaveBeenCalledWith({
      threadId: "native", expectedTurnId: "native-turn", prompt: expect.stringMatching(/^Visible evidence\nprogress\n/),
      disableMcp: true, stream: false, allowInProgressTurn: true,
    }, expect.any(AbortSignal));
    expect(helpers.policy.book).toHaveBeenCalledWith(route.model, { input: 120, cachedInput: 20, output: 7 }, undefined, "progress");
    await codexReplyRequest(helpers, "t", route)({}, "voice");
    expect(route.connection.sample.mock.calls[1][0]).toMatchObject({ allowInProgressTurn: false });
  });

  it.each(["main", "timeout", "dispose"])("cancels an active sample on %s", async scenario => {
    const { route, replies, updates, lifetime } = fixture();
    route.connection.sample.mockImplementation((_params, signal) => new Promise(resolve =>
      signal.addEventListener("abort", () => resolve(undefined), { once: true })));
    replies.item(true, tool);
    replies.item(false, tool);
    const result = updates.ready.mock.calls[0][1]({ timeoutMs: scenario === "timeout" ? 50 : 30000 }, "progress");
    if (scenario === "main") replies.mainText();
    if (scenario === "dispose") lifetime.abort();
    expect(await result).toBeUndefined();
    expect(route.connection.sample.mock.calls[0][1].aborted).toBe(true);
  });

  it.each(["final_answer", "partial_answer", undefined])("only registers the scoped final after a real tool and phase %s", async phase => {
    const { helpers, route, updates } = fixture();
    const scripts = join(fx.scratch, "stream.json");
    writeFileSync(scripts, JSON.stringify({ "#reply": [{ say: "Working", phase: "commentary" }, { tool: "pwd" }, { say: "Final", phase }] }));
    vi.stubEnv("OMB_TEST_SEALED_PATH", "1");
    await fx.create({ environment: { FAKE_CODEX_USER_AGENT: "fixture/0.179.0", FAKE_CODEX_STARTED_MODEL: route.model, FAKE_STREAM_SCRIPT: scripts, FAKE_STREAM_CADENCE: "20:0" } });
    const { turnId } = await fx.instance.adapter.sendTurn({ threadId: "t", model: route.model, text: "#reply", replyHelpers: helpers });
    await fx.recorder.until(e => e.type === "turn.completed");
    expect(updates.ready.mock.calls.map(([kind]) => kind)).toEqual(["progress"]);
    if (phase === "final_answer") {
      expect(helpers.register).toHaveBeenCalledWith(turnId, expect.any(Function), { itemId: turnId + ":m3", text: "Final" });
      expect(helpers.register).toHaveBeenLastCalledWith(turnId);
    } else expect(helpers.register).not.toHaveBeenCalled();
  });

  it("keeps the main approval policy, ignores synthetic updates and child threads", async () => {
    const { helpers, route, updates } = fixture();
    const dump = join(fx.scratch, "seen.json");
    vi.stubEnv("OMB_TEST_SEALED_PATH", "1");
    await fx.create({ mode: "helper-events", environment: {
      FAKE_CODEX_DUMP: dump, FAKE_CODEX_USER_AGENT: "fixture/0.179.0", FAKE_CODEX_STARTED_MODEL: route.model,
      FAKE_CODEX_PLANS: JSON.stringify([[{ step: "Test", status: "completed" }]]),
    } });
    await fx.instance.adapter.sendTurn({ threadId: "p", text: "Go", approvalMode: "ask", model: route.model, replyHelpers: helpers });
    const ask = await fx.recorder.until(e => e.type === "request.opened");
    expect(ask).toMatchObject({ summary: "echo parent continues" });
    await fx.instance.adapter.respondToRequest("p", ask.requestId!, { behavior: "allow" });
    await fx.recorder.until(e => e.type === "turn.completed");
    const calls = JSON.parse(readFileSync(dump, "utf8")).calls as Array<{ method: string; params: Record<string, unknown> }>;
    const start = calls.find(c => c.method === "thread/start")!.params;
    expect(start.experimentalRawEvents).toBeUndefined();
    expect(start.approvalPolicy).toBe("on-request");
    expect(fx.recorder.events.some(e => e.type === "item.started" && e.title === "update_plan")).toBe(true);
    expect(updates.ready).not.toHaveBeenCalled();
    expect(helpers.register).not.toHaveBeenCalled();
  });
});
