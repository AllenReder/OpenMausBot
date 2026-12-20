import assert from "node:assert/strict";
import { symlinkSync, existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { verificationServerEnvironment, verificationServerArgs } from "./control-omb.ts";
import { waitForExit } from "../server/testing/cleanup.ts";
import { freePortBlock } from "../server/testing/ports.ts";
import type { Message } from "../server/store.ts";

const home = mkdtempSync(join(tmpdir(), "pr-"));
const agentDir = join(home, ".pi", "agent");
mkdirSync(agentDir, { recursive: true });
const chat = process.argv.includes("--chat");
let expectedTokens = 0, expectedCached = 0;
const requests: { reasoning_effort?: string; tool_choice?: string; reasoning?: { effort: string }; tools?: unknown[]; input: unknown[]; instructions?: string; prompt_cache_key?: string; previous_response_id?: string; prompt_cache_retention?: string }[] = [];
const updates = process.argv.includes("--updates");
const voice = !updates || process.argv.includes("--voice");
const calls = Number(voice) + (updates ? 2 : 0);
const spoken: string[] = [];
let probe = "";
const duplicateText = "I'll check the example.";
const executable = resolve(process.argv[2]);
const wrapper = join(home, "pi");
const waitExtension = wrapper + ".ts";
const races = process.argv.includes("--races");
if (races) {
  writeFileSync(waitExtension, `import { writeFileSync } from "node:fs";
    export default function (pi) {
      pi.on("tool_call", async event => {
        if (event.toolName !== "read" || !["running.txt", "timeout.txt"].includes(event.input.path?.split("/").at(-1))) return;
        writeFileSync(event.input.path + ".started", "");
        await new Promise(resolve => setTimeout(resolve, 1400));
      });
    }`);
  symlinkSync(executable, wrapper + ".real");
  writeFileSync(wrapper, `#!/bin/sh\nexec "$0.real" -e "$0.ts" "$@"\n`, { mode: 0o700 });
}
const marker = join(home, "unwanted-tool");
const file = join(home, "sample.txt");
writeFileSync(file, "Synthetic read result");
let mainCalls = 0;
let helperStarted = false;
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (!body) return res.writeHead(404).end();
  const payload = JSON.parse(body);
  if (req.url?.endsWith("/audio/speech")) {
    spoken.push(payload.input);
    res.writeHead(200, { "content-type": "audio/mpeg" });
    return res.end(Buffer.from("ID3 fixture audio"));
  }
  assert.equal(req.url, chat ? "/v1/chat/completions" : "/v1/responses");
  if (chat) payload.input = payload.messages;
  const tail = JSON.stringify(payload.input.at(-1));
  const helperTask = /Optional initial acknowledgement|Optional progress update|Write a voice note/.test(tail);
  assert.equal(payload.tool_choice === "none", helperTask);
  assert.ok(payload.tools.length);
  requests.push(payload);
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));
  console.log({ tools: payload.tools?.length, toolBytes: bytes(payload.tools), inputBytes: bytes(payload.input ?? payload.messages), instructions: bytes(payload.instructions), parts: payload.input?.map((x: {role?:string}) => [x.role, bytes(x)]).slice(0,6) });
  const isHelper = payload.tool_choice === "none";
  const step = isHelper ? 0 : ++mainCalls;
  const scenario = probe;
  const opening = updates && step === 1 && !["main-first", "terminal"].includes(scenario);
  const mixed = ["substantive", "after-tool", "same-frame", "interleaved"].includes(scenario);
  const text = isHelper ? scenario === "skip" ? "SKIP" : tail.includes("Write a voice note") ? "SAY: A short note."
    : tail.includes("Optional progress") ? "SAY: File checked." : "SAY: Checking the example."
    : opening ? (mixed ? duplicateText : "") : scenario ? "Done." : "Fixture completed.";
  const slow = opening && (scenario === "running" || scenario === "timeout");
  const path = slow ? join(home, scenario + ".txt") : file;
  const args = scenario === "bad" ? '{"path":' : JSON.stringify({ path });
  const truncated = opening && scenario === "length";
  if (scenario) {
    // Race the responses only after both requests have reached this fixture.
    // Otherwise a cold Pi import can be cancelled before this probe even starts.
    if (isHelper) helperStarted = true;
    if (step === 1) {
      for (let i = 0; i < 100 && !helperStarted; i++) await delay(15);
      assert.ok(helperStarted, scenario);
    }
    if (isHelper && scenario === "running") {
      for (let i = 0; i < 100 && !existsSync(join(home, "running.txt.started")); i++) await delay(15);
      assert.ok(existsSync(join(home, "running.txt.started")));
    }
    if (isHelper && scenario === "late") {
      for (let i = 0; i < 100 && mainCalls < 2; i++) await delay(15);
    }
    if (isHelper && ["main-first", "timeout"].includes(scenario)) await delay(1800);
    if (step) await delay(opening && scenario === "expired" ? 1800 : scenario === "main-first" ? 250 : 450);
  } else if (updates && step) await delay(step === 1 ? 1400 : 6800);
  if (slow) writeFileSync(path, "Synthetic read result");
  const total = Math.ceil((bytes(payload.tools) + bytes(payload.input)) / 4);
  const cached = Math.floor(total / 3);
  if (payload.tool_choice === "none") {
    expectedTokens += total + 5;
    expectedCached += cached;
  }
  if (chat) {
    const frame = (delta: unknown, finish_reason: string | null, usage?: unknown) => "data: " + JSON.stringify({
      id: "fixture", object: "chat.completion.chunk", model: "fixture", created: 0,
      choices: [{ index: 0, delta, finish_reason }], usage,
    }) + "\n\n";
    const usage = { prompt_tokens: total, completion_tokens: 5, total_tokens: total + 5,
      prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: 128 } };
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (probe === "tool" && isHelper) {
      const tool_calls = [{ index: 0, id: "call_forbidden", type: "function", function: {
        name: "write", arguments: JSON.stringify({ path: marker, content: "blocked" }) } }];
      return res.end(frame({ role: "assistant", content: text, tool_calls }, null) + frame({}, "tool_calls", usage) + "data: [DONE]\n\n");
    }
    const call = { index: 0, id: "call_001", type: "function", function: { name: "read", arguments: args.slice(0, 3) } };
    const start = frame({ tool_calls: [call] }, null);
    const rest = frame({ tool_calls: [{ index: 0, function: { arguments: args.slice(3) } }] }, null);
    const content = frame({ content: text }, null);
    const chunks = !opening ? content
      : scenario === "same-frame" ? frame({ content: text, tool_calls: [call] }, null) + rest
      : scenario === "after-tool" ? start + rest + content
      : scenario === "interleaved" ? start + content + rest
      : (text ? content : "") + start + rest;
    return res.end(frame({ role: "assistant" }, null) + chunks + frame({}, truncated ? "length" : opening ? "tool_calls" : "stop", usage) + "data: [DONE]\n\n");
  }
  const item = { type: "message", id: "msg_fixture", role: "assistant", content: [] };
  const part = { type: "output_text", text: "", annotations: [] };
  const events = [
    { type: "response.created", response: { id: "resp_fixture" } },
    { type: "response.output_item.added", item, output_index: 0 },
    { type: "response.content_part.added", part, output_index: 0, content_index: 0 },
    { type: "response.output_text.delta", delta: text, output_index: 0, content_index: 0 },
    { type: "response.output_item.done", item: { ...item, content: [{ ...part, text }] }, output_index: 0 },
    { type: "response.completed", response: { id: "resp_fixture", status: truncated ? "incomplete" : "completed", ...(truncated ? { incomplete_details: { reason: "max_output_tokens" } } : {}), usage: { input_tokens: total, input_tokens_details: { cached_tokens: cached }, output_tokens: 5, total_tokens: total + 5 } } },
  ];
  const call = { type: "function_call", call_id: "call_001", id: "fc_001", name: "read", arguments: args };
  const firstTool = scenario === "after-tool" || !text;
  const output_index = firstTool ? 0 : 1;
  const toolFrames = [
    { type: "response.output_item.added", output_index, item: { ...call, arguments: "" } },
    { type: "response.function_call_arguments.delta", delta: args.slice(0, 3), output_index },
    { type: "response.function_call_arguments.delta", delta: args.slice(3), output_index },
    { type: "response.output_item.done", output_index, item: call },
  ];
  const words = text ? events.slice(1, -1).map(event => ({ ...event, output_index: firstTool ? 1 : 0 })) : [];
  const frames = opening ? [events[0], ...(firstTool ? [...toolFrames, ...words] : [...words, ...toolFrames]), events.at(-1)] : events;
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(frames.map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join(""));
});
await new Promise<void>(done => provider.listen(0, "127.0.0.1", done));
const port = (provider.address() as { port: number }).port;
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
  baseUrl: "http://127.0.0.1:" + port + "/v1", api: chat ? "openai-completions" : "openai-responses", apiKey: "synthetic-fixture-key",
  models: [{ id: "fixture", name: "Fixture", ...(chat ? { compat: { promptCacheKeyMode: "enabled", supportsReasoningEffort: true } } : {}), reasoning: true, input: ["text"], contextWindow: 262144, maxTokens: 4096 }],
} } }));
const hostPort = await freePortBlock([0, 1]);
const base = "http://127.0.0.1:" + hostPort;
const env = verificationServerEnvironment({}, home, hostPort);
env.OMB_PI_REPLY_DIAGNOSTICS = "1";
mkdirSync(join(home, "tmp"), { recursive: true });
writeFileSync(join(home, "config.json"), JSON.stringify({
  instances: { pi: { driver: "piAgent", config: { cli: races ? wrapper : executable } } },
  chatUpdates: { enabled: updates, ...(races ? { timeoutMs: 3000 } : {}) },
  smartVoice: { enabled: voice },
  tts: { provider: "chatterbox", baseUrl: "http://127.0.0.1:" + port, voice: "fixture" },
}));
const child = spawn(process.execPath, verificationServerArgs(env), { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
child.stdout.on("data", chunk => { logs += chunk; });
let errors = "";
child.stderr.on("data", chunk => { errors = (errors + chunk).slice(-1500); });
async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(base + "/api/" + path, {
    method, headers: { "content-type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(path + " " + response.status + " " + (await response.text()).slice(0, 300));
  return response.json();
}
try {
  const deadline = Date.now() + 45000;
  while (!await fetch(base + "/api/health").then(r => r.ok).catch(() => false)) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(errors);
    await delay(150);
  }
  const initial = await api("config");
  assert.equal(initial.smartVoice.enabled, voice);
  await assert.rejects(api("config", "PUT", { chatUpdates: { intervalMs: 4999 } }), /400/);
  await api("config", "PUT", { chatUpdates: { acknowledgementPrompt: "Warm", progressPrompt: "Brief" } });
  await api("config", "PUT", { chatUpdates: { acknowledgementPrompt: "" } });
  assert.equal((await api("config")).chatUpdates.progressPrompt, "Brief");
  await api("config", "PUT", { chatUpdates: { progressPrompt: "", intervalMs: 5000 } });
  await assert.rejects(api("config", "PUT", { smartVoice: { mode: "wrong" } }), /400/);
  await api("config", "PUT", { smartVoice: { prompt: "Brief", timeoutMs: 12000, model: "fixture/fixture" } });
  await api("config", "PUT", { smartVoice: { enabled: false } });
  assert.equal((await api("config")).smartVoice.prompt, "Brief");
  await api("config", "PUT", { smartVoice: { enabled: voice, prompt: " ", model: "", mode: "always" } });
  const refreshed = await api("config");
  assert.deepEqual(refreshed.smartVoice, { enabled: voice, prompt: "", mode: "always", timeoutMs: 12000 });
  assert.deepEqual(refreshed.tts, initial.tts);
  const { bot } = await api("bots", "POST", { name: "Fixture", settings: { soul: "Synthetic identity. ".repeat(500) } });
  await api("bots/" + bot.id, "PATCH", { modelSelection: { instanceId: "pi", model: "fixture/fixture" } });
  await api("bots/" + bot.id + "/messages", "POST", { text: "Synthetic context. ".repeat(1100) + "Finish the synthetic example." });
  let messages: Message[] = [];
  while (Date.now() < deadline) {
    messages = (await api("threads/" + bot.threadId + "/messages")).messages;
    if (messages.some(line => line.turnTerminal && (!voice || line.attachments?.length))) break;
    await delay(200);
  }
  const final = messages.find(line => line.turnTerminal);
  if (!final || (voice && !final.attachments?.length)) {
    console.error({ errors, requests: requests.length, spoken, lines: messages.map(line => [line.kind, line.text?.slice(0, 80), line.tool?.name, line.turnTerminal]) });
    throw new Error("Missing final reply or voice attachment");
  }
  assert.equal(final.text, "Fixture completed.");
  if (updates) {
    assert.ok(!messages.some(line => "piOpening" in line));
    assert.match(JSON.stringify(requests.filter(item => item.tool_choice !== "none")[1].input), /Synthetic read result/);
  }
  const delivered = messages.filter(line => line.displayOnly).map(line => line.text);
  const note = spoken[0];
  assert.deepEqual(spoken, voice ? ["A short note."] : []);
  if (voice) assert.deepEqual(final.attachments?.map(file => file.kind === "audio" && file.derived && file.text), [note]);
  assert.ok(messages.filter(line => line.displayOnly).every(line => !line.turnTerminal && !line.attachments && line.turnId === final.turnId));
  const ledger = join(home, "usage", new Date().toISOString().slice(0, 7) + ".jsonl");
  let booked = 0, cached = 0;
  for (let i = 0; i < 30; i++) {
    if (existsSync(ledger)) {
      booked = cached = 0;
      for (const line of readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean)) {
        const row = JSON.parse(line);
        if (row.botId !== bot.id || row.trigger?.kind !== "helper") continue;
        booked += row.input + row.output;
        cached += row.cachedInput ?? 0;
      }
      if (booked >= expectedTokens) break;
    }
    await delay(100);
  }
  assert.equal(requests.length, calls + (updates ? 2 : 1));
  if (updates) assert.deepEqual(delivered, ["Checking the example.", "File checked."]);
  else assert.deepEqual(delivered, []);
  assert.equal(booked, expectedTokens);
  assert.equal(cached, expectedCached);
  const mains = requests.filter(item => item.tool_choice !== "none");
  const helpers = requests.filter(item => item.tool_choice === "none");
  assert.equal(helpers.length, calls);
  for (const [index, helper] of helpers.entries()) {
    const main = mains[Math.min(index, mains.length - 1)];
    assert.ok(main.prompt_cache_key);
    assert.equal(helper.prompt_cache_key, main.prompt_cache_key);
    assert.equal(helper.prompt_cache_retention, main.prompt_cache_retention);
    assert.equal(helper.previous_response_id, undefined);
    assert.equal(helper.instructions, main.instructions);
    assert.deepEqual(helper.input.slice(0, main.input.length), main.input);
    assert.equal(helper.input.length, main.input.length + 1);
    assert.equal(chat ? helper.reasoning_effort : helper.reasoning?.effort, "low");
    assert.ok(main.tools?.length);
    assert.deepEqual(main.tools, helper.tools);
    assert.doesNotMatch(JSON.stringify(main.input), /Checking the example|Optional initial acknowledgement/);
    const task = JSON.stringify(helper.input.at(-1));
    if (voice && index === calls - 1) {
      assert.match(task, /Fixture completed/);
      assert.doesNotMatch(task, /SKIP|optional voice/);
    } else assert.match(task, /SKIP.*160 characters/);
  }
  for (const metric of ["samePrefix", "sameTools", "sameSystem", "sameKey", "sameRetention"]) {
    assert.equal(logs.split('"' + metric + '":true').length - 1, calls, metric);
  }
  console.log({ requests: requests.length, booked, cached, note, delivered });
  if (races) {
    assert.ok(updates && !voice, "Use --updates without --voice for race checks");
    await api("config", "PUT", { chatUpdates: { timeoutMs: 1000 } });
    for (const scenario of ["main-first", "terminal", "expired", "substantive", "after-tool", "running", "timeout", "late", "length", "bad", "skip", ...(chat ? ["same-frame", "interleaved", "tool"] : [])]) {
      const offset = logs.length;
      probe = scenario;
      helperStarted = false;
      mainCalls = 0;
      const before = requests.length;
      const { bot: next } = await api("bots", "POST", { name: "Probe " + scenario });
      await api("bots/" + next.id, "PATCH", { modelSelection: { instanceId: "pi", model: "fixture/fixture" } });
      await api("bots/" + next.id + "/messages", "POST", { text: "Check the synthetic example." });
      const until = Date.now() + 25000;
      let rows: Message[] = [];
      do {
        await delay(150);
        rows = (await api("threads/" + next.threadId + "/messages")).messages;
      } while (!rows.some(row => row.turnTerminal) && Date.now() < until);
      if (scenario === "running" || scenario === "timeout") assert.ok(existsSync(join(home, scenario + ".txt.started")));
      if (scenario === "timeout" || scenario === "expired") assert.match(logs.slice(offset), /"status":"timeout"/);
      assert.equal(rows.find(row => row.turnTerminal)?.text, "Done.", scenario);
      const mixed = ["substantive", "after-tool", "same-frame", "interleaved"].includes(scenario);
      assert.deepEqual(rows.filter(row => row.displayOnly).map(row => row.text), scenario === "running" ? ["Checking the example."] : [], scenario);
      assert.equal(rows.filter(row => row.text === duplicateText && !row.displayOnly).length, mixed ? 1 : 0, scenario);
      assert.equal(mainCalls, ["main-first", "terminal"].includes(scenario) ? 1 : 2, scenario);
      assert.equal(requests.slice(before).filter(row => row.tool_choice === "none").length, 1);
      assert.ok(!existsSync(marker));
      console.log({ passed: scenario });
    }
  }
} finally {
  await waitForExit(child, { signal: "SIGTERM" });
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
