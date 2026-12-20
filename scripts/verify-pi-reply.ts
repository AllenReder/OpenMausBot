import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const spoken: string[] = [];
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
  if (chat) payload.input = payload.messages;
  requests.push(payload);
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));
  console.log({ tools: payload.tools?.length, toolBytes: bytes(payload.tools), inputBytes: bytes(payload.input ?? payload.messages), instructions: bytes(payload.instructions), parts: payload.input?.map((x: {role?:string}) => [x.role, bytes(x)]).slice(0,6) });
  const text = payload.tool_choice === "none" ? "SAY: A short note." : "Fixture completed.";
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
    return res.end(frame({ role: "assistant", content: text }, null) + frame({}, "stop", usage) + "data: [DONE]\n\n");
  }
  const item = { type: "message", id: "msg_fixture", role: "assistant", content: [] };
  const part = { type: "output_text", text: "", annotations: [] };
  const events = [
    { type: "response.created", response: { id: "resp_fixture" } },
    { type: "response.output_item.added", item, output_index: 0 },
    { type: "response.content_part.added", part, output_index: 0, content_index: 0 },
    { type: "response.output_text.delta", delta: text, output_index: 0, content_index: 0 },
    { type: "response.output_item.done", item: { ...item, content: [{ ...part, text }] }, output_index: 0 },
    { type: "response.completed", response: { id: "resp_fixture", status: "completed", usage: { input_tokens: total, input_tokens_details: { cached_tokens: cached }, output_tokens: 5, total_tokens: total + 5 } } },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join(""));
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
  instances: { pi: { driver: "piAgent", config: { cli: resolve(process.argv[2]) } } },
  smartVoice: { enabled: true },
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
  assert.equal(initial.smartVoice.enabled, true);
  await assert.rejects(api("config", "PUT", { smartVoice: { mode: "wrong" } }), /400/);
  await api("config", "PUT", { smartVoice: { prompt: "Brief", timeoutMs: 12000, model: "fixture/fixture" } });
  await api("config", "PUT", { smartVoice: { enabled: false } });
  assert.equal((await api("config")).smartVoice.prompt, "Brief");
  await api("config", "PUT", { smartVoice: { enabled: true, prompt: " ", model: "", mode: "always" } });
  const refreshed = await api("config");
  assert.deepEqual(refreshed.smartVoice, { enabled: true, prompt: "", mode: "always", timeoutMs: 12000 });
  assert.deepEqual(refreshed.tts, initial.tts);
  const { bot } = await api("bots", "POST", { name: "Fixture", settings: { soul: "Synthetic identity. ".repeat(500) } });
  await api("bots/" + bot.id, "PATCH", { modelSelection: { instanceId: "pi", model: "fixture/fixture" } });
  await api("bots/" + bot.id + "/messages", "POST", { text: "Synthetic context. ".repeat(1100) + "Finish the synthetic example." });
  let messages: Message[] = [];
  while (Date.now() < deadline) {
    messages = (await api("threads/" + bot.threadId + "/messages")).messages;
    if (messages.some(line => line.turnTerminal && line.attachments?.length)) break;
    await delay(200);
  }
  const final = messages.find(line => line.turnTerminal);
  if (!final?.attachments?.length) {
    console.error({ errors, requests: requests.length, spoken, lines: messages.map(line => [line.kind, line.text?.slice(0, 80), line.tool?.name, line.turnTerminal]) });
    throw new Error("Missing final reply or voice attachment");
  }
  assert.equal(final.text, "Fixture completed.");
  const note = spoken[0];
  assert.deepEqual(final.attachments?.map(file => file.kind === "audio" && file.derived && file.text), [note]);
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
  assert.equal(requests.length, 2);
  assert.equal(note, "A short note.");
  assert.equal(booked, expectedTokens);
  assert.equal(cached, expectedCached);
  const [main, helper] = requests;
  assert.doesNotMatch(JSON.stringify(helper.input.at(-1)), /SKIP|optional voice/);
  assert.equal(helper.tool_choice, "none");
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
  assert.match(JSON.stringify(helper.input), /Fixture completed/);
  for (const metric of ["samePrefix", "sameTools", "sameSystem", "sameKey", "sameRetention"]) {
    assert.ok(logs.includes('"' + metric + '":true'), metric);
  }
  console.log({ requests: requests.length, booked, cached, note });
} finally {
  await waitForExit(child, { signal: "SIGTERM" });
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
