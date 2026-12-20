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
const requests: { tool_choice?: string; reasoning?: { effort: string }; tools?: unknown[]; input: unknown[]; instructions?: string; prompt_cache_key?: string; previous_response_id?: string; prompt_cache_retention?: string }[] = [];
const updates = process.argv.includes("--updates");
const voice = !updates || process.argv.includes("--voice");
const calls = Number(voice) + (updates ? 2 : 0);
const spoken: string[] = [];
const file = join(home, "sample.txt");
writeFileSync(file, "Synthetic read result");
let mainCalls = 0;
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
  requests.push(payload);
  const isHelper = payload.tool_choice === "none";
  const step = isHelper ? 0 : ++mainCalls;
  const text = !isHelper ? "Fixture completed." : JSON.stringify(payload.input.at(-1)).includes("optional voice note") ? "SAY: A short note."
    : JSON.stringify(payload.input).includes("Synthetic read result") ? "SAY: File checked." : "SAY: Checking the example.";
  if (updates && step) await delay(step === 1 ? 5500 : 1500);
  const item = { type: "message", id: "msg_fixture", role: "assistant", content: [] };
  const part = { type: "output_text", text: "", annotations: [] };
  const events = [
    { type: "response.created", response: { id: "resp_fixture" } },
    { type: "response.output_item.added", item, output_index: 0 },
    { type: "response.content_part.added", part, output_index: 0, content_index: 0 },
    { type: "response.output_text.delta", delta: text, output_index: 0, content_index: 0 },
    { type: "response.output_item.done", item: { ...item, content: [{ ...part, text }] }, output_index: 0 },
    { type: "response.completed", response: { id: "resp_fixture", status: "completed", usage: { input_tokens: 30, input_tokens_details: { cached_tokens: 20 }, output_tokens: 5, total_tokens: 35 } } },
  ];
  const call = { type: "function_call", call_id: "call_001", id: "fc_001", name: "read", arguments: JSON.stringify({ path: file }) };
  const frames = updates && step === 1 ? [
    events[0], { type: "response.output_item.added", output_index: 0, item: { ...call, arguments: "" } },
    { type: "response.function_call_arguments.delta", delta: call.arguments, output_index: 0 },
    { type: "response.output_item.done", output_index: 0, item: call }, events.at(-1),
  ] : events;
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(frames.map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join(""));
});
await new Promise<void>(done => provider.listen(0, "127.0.0.1", done));
const port = (provider.address() as { port: number }).port;
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
  baseUrl: "http://127.0.0.1:" + port + "/v1", api: "openai-responses", apiKey: "synthetic-fixture-key",
  models: [{ id: "fixture", name: "Fixture", reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
} } }));
const hostPort = await freePortBlock([0, 1]);
const base = "http://127.0.0.1:" + hostPort;
const env = verificationServerEnvironment({}, home, hostPort);
mkdirSync(join(home, "tmp"), { recursive: true });
writeFileSync(join(home, "config.json"), JSON.stringify({
  instances: { pi: { driver: "piAgent", config: { cli: resolve(process.argv[2]) } } },
  chatUpdates: { enabled: updates, intervalMs: 5000 },
  smartVoice: { enabled: voice },
  tts: { provider: "chatterbox", baseUrl: "http://127.0.0.1:" + port, voice: "fixture" },
}));
const child = spawn(process.execPath, verificationServerArgs(env), { env, stdio: ["ignore", "ignore", "pipe"] });
let errors = "";
child.stderr.on("data", chunk => { errors = (errors + chunk).slice(-1500); });
async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(base + "/api/" + path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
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
  const { bot } = await api("bots", "POST", { name: "Fixture" });
  await api("bots/" + bot.id, "PATCH", { modelSelection: { instanceId: "pi", model: "fixture/fixture" }, toolScope: { allow: ["native:read"] } });
  await api("bots/" + bot.id + "/messages", "POST", { text: "Finish the synthetic example." });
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
      if (booked >= 35 * calls) break;
    }
    await delay(100);
  }
  assert.equal(requests.length, calls + (updates ? 2 : 1));
  if (updates) assert.deepEqual(delivered, ["Checking the example.", "File checked."]);
  else assert.deepEqual(delivered, []);
  assert.equal(booked, 35 * calls);
  assert.equal(cached, 20 * calls);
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
    assert.equal(helper.reasoning?.effort, "low");
    assert.ok(main.tools?.length);
    assert.deepEqual(main.tools, helper.tools);
    assert.doesNotMatch(JSON.stringify(main.input), /Checking the example|Optional initial acknowledgement/);
    if (voice && index === calls - 1) assert.match(JSON.stringify(helper.input.at(-1)), /Fixture completed/);
  }
  console.log({ requests: requests.length, booked, cached, note, delivered });
} finally {
  await waitForExit(child, { signal: "SIGTERM" });
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
