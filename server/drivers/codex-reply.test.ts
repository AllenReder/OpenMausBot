import { existsSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SendTurnInput } from "../contracts.ts";
import { FAKE_CLI, useCodexTurns } from "../testing/codex-driver-turns.ts";
import { CODEX_REPLY_VERSION } from "../../shared/codex-reply.ts";
import { codexReplyRequest, createCodexReplies } from "./codex-reply.ts";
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
  const route = {
    cli: FAKE_CLI, model: "gpt-6-luna", providerArgs: [], lifetime: lifetime.signal,
    env: { ...process.env, FAKE_CODEX_VERSION: CODEX_REPLY_VERSION, FAKE_CODEX_TEXT_PHASE: "final_answer", FAKE_CODEX_TEXT_REPLY: "SAY: Done." } as NodeJS.ProcessEnv,
  };
  return { helpers, route, lifetime, updates, replies: createCodexReplies(helpers, "t", route) };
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
  it.each(["model", "version", "budget", "acknowledge", "cancel"])("does not launch exec for %s", async reason => {
    const { helpers, route, lifetime } = fixture();
    const log = route.env.FAKE_CODEX_TEXT_LOG = join(fx.scratch, "calls");
    if (reason === "model") route.model = "gpt-5.4-mini";
    if (reason === "version") route.env.FAKE_CODEX_VERSION = "codex-cli 0.180.0";
    if (reason === "budget") helpers.policy.check.mockImplementation(() => { throw new Error("cap"); });
    if (reason === "cancel") lifetime.abort();
    expect(await codexReplyRequest(helpers, "t", route)({}, "prompt", reason === "acknowledge" ? "acknowledge" : "progress")).toBeUndefined();
    expect(existsSync(log)).toBe(false);
    expect(helpers.policy.book).not.toHaveBeenCalled();
  });

  it.each(["tool", "fail", "hang", "no phase", "commentary", "spaces", "skip always"])("rejects helper %s", async reason => {
    const { helpers, route } = fixture();
    if (reason === "spaces") route.env.FAKE_CODEX_TEXT_REPLY = " SAY: Done.";
    if (reason === "skip always") route.env.FAKE_CODEX_TEXT_REPLY = "SKIP";
    if (reason === "no phase") delete route.env.FAKE_CODEX_TEXT_PHASE;
    if (reason === "commentary") route.env.FAKE_CODEX_TEXT_PHASE = reason;
    route.env.FAKE_CODEX_TEXT_MODE = reason;
    const request = codexReplyRequest(helpers, "t", route);
    expect(await request({ mode: "always", timeoutMs: reason === "hang" ? 500 : 5000 }, "prompt")).toBeUndefined();
    if (reason === "spaces" || reason === "skip always") expect(helpers.policy.book).toHaveBeenCalledOnce();
  });

  it("books one independent call on the selected model, disregarding the Pi model override", async () => {
    const { helpers, route, replies, updates } = fixture();
    const log = route.env.FAKE_CODEX_TEXT_LOG = join(fx.scratch, "calls");
    replies.item(true, tool);
    replies.item(false, tool);
    expect(await updates.ready.mock.calls[0][1]({ model: "other/pi", effort: "medium" }, "progress")).toBe("Done.");
    const { argv, prompt, env } = JSON.parse(readFileSync(log, "utf8"));
    expect(env.HOME).not.toBe(route.env.HOME);
    expect(env.CODEX_HOME).toBe(join(env.HOME, ".codex"));
    expect(existsSync(env.HOME)).toBe(false);
    expect(argv).toContain("--ephemeral");
    expect(argv).toContain("--ignore-user-config");
    expect(argv).toContain("features.tool_search=false");
    expect(argv).toContain('model_reasoning_effort="medium"');
    expect(argv[argv.indexOf("--model") + 1]).toBe(route.model);
    expect(argv).not.toContain("resume");
    expect(prompt).toBe("Visible evidence\nprogress");
    expect(helpers.policy.book).toHaveBeenCalledWith(route.model, { input: 120, cachedInput: 20, output: 7 }, undefined, "progress");
  });

  it.runIf(process.platform !== "win32")("isolates native login files, excluding home instructions and ambient API keys", async () => {
    const { helpers, route, lifetime } = fixture();
    const log = route.env.FAKE_CODEX_TEXT_LOG = join(fx.scratch, "calls");
    route.env.FAKE_CODEX_TEXT_MODE = "hang";
    route.env.OPENAI_API_KEY = "synthetic-ambient";
    const login = join(fx.scratch, "auth.json");
    writeFileSync(login, "{}");
    writeFileSync(join(fx.scratch, "AGENTS.md"), "private instructions");
    const result = codexReplyRequest(helpers, "t", { ...route, loginHome: fx.scratch })({ timeoutMs: 30000 }, "test");
    try {
      await vi.waitFor(() => expect(existsSync(log)).toBe(true), { timeout: 4000 });
      const { env } = JSON.parse(readFileSync(log, "utf8"));
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(readlinkSync(join(env.CODEX_HOME, "auth.json"))).toBe(login);
      expect(existsSync(join(env.CODEX_HOME, "AGENTS.md"))).toBe(false);
    } finally {
      lifetime.abort();
      await result;
    }
    expect(readFileSync(login, "utf8")).toBe("{}");
    expect(existsSync(JSON.parse(readFileSync(log, "utf8")).env.HOME)).toBe(false);
  }, 8000);

  it("aborts an in-flight child on main text", async () => {
    const { route, replies, updates } = fixture();
    const log = route.env.FAKE_CODEX_TEXT_LOG = join(fx.scratch, "calls");
    route.env.FAKE_CODEX_TEXT_MODE = "hang";
    replies.item(true, tool);
    replies.item(false, tool);
    const result = updates.ready.mock.calls[0][1]({ timeoutMs: 30000 }, "progress");
    await vi.waitFor(() => expect(existsSync(log)).toBe(true), { timeout: 4000 });
    replies.mainText();
    expect(await result).toBeUndefined();
  }, 8000);

  it.each(["final_answer", "partial_answer", undefined])("only registers the scoped final after a real tool and phase %s", async phase => {
    const { helpers, route, updates } = fixture();
    const scripts = join(fx.scratch, "stream.json");
    writeFileSync(scripts, JSON.stringify({ "#reply": [{ say: "Working", phase: "commentary" }, { tool: "pwd" }, { say: "Final", phase }] }));
    await fx.create({ environment: { FAKE_CODEX_STARTED_MODEL: route.model, FAKE_STREAM_SCRIPT: scripts, FAKE_STREAM_CADENCE: "20:0" } });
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
    await fx.create({ mode: "helper-events", environment: {
      FAKE_CODEX_DUMP: dump, FAKE_CODEX_STARTED_MODEL: route.model,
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
