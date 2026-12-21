import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { verificationServerArgs, verificationServerEnvironment } from "./control-omb.ts";
import { waitForExit } from "../server/testing/cleanup.ts";
import { freePortBlock } from "../server/testing/ports.ts";
import { replyFormat } from "../server/drivers/pi-reply-format.ts";
import type { Message } from "../server/store.ts";

const cli = resolve(process.argv[2]);
const model = process.argv[3] ?? "gpt-6-luna";
let sessionHeader: string | undefined, threadHeader: string | undefined;
const spoken: string[] = [], helpers: string[] = [];
const problems: string[] = [];
const mode = process.argv[4] ?? "hot";
assert.ok(["hot", "cold", "tool", "invalid"].includes(mode));
assert.ok(["gpt-6-luna", "gpt-6.2-astra"].includes(model));
const home = mkdtempSync(join(tmpdir(), "cr-"));
const directText = "Return only the finished short text directly in the exact format above. Do not call tools, ask questions, outline a plan, or describe your process.";
const marker = join(home, "sample-must-never-execute");
const metrics: { label: string; input: number; cached: number; from: string; prefixItems: number }[] = [];
interface Prefix { settings: unknown; items: unknown[]; label: string; input: number }
let active: Prefix | undefined, committed: Prefix | undefined;
let main = 0, serial = 0, delivered = 0;
const provider = createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end('{"models":[]}');
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (req.url?.endsWith("/audio/speech")) {
    spoken.push(body.input);
    res.writeHead(200, { "content-type": "audio/mpeg" });
    return res.end("ID3 fixture audio");
  }
  const n = ++serial;
  const tail = JSON.stringify(body.input?.at(-1) ?? "");
  const progress = tail.includes("Optional progress update");
  const voice = tail.includes("Write a voice note");
  const branch = progress || voice;
  const session = req.headers["session-id"], thread = req.headers["thread-id"];
  if (typeof session === "string" && typeof thread === "string") {
    sessionHeader ??= session;
    threadHeader ??= thread;
    if (sessionHeader !== session || (threadHeader === thread) === branch) problems.push("unexpected session/thread routing");
  } else problems.push("missing session/thread headers");
  const label = voice ? "voice" : progress ? "progress-" + main : "main-" + ++main;
  const input = 2048 * (main + 1) + (branch ? 512 : 0);
  const tools = [...body.tools ?? [], ...body.input.filter((t: { type: string }) => t.type === "additional_tools")
    .flatMap((t: { tools: unknown[] }) => t.tools)];
  const coded = JSON.stringify(tools).includes('"name":"exec"');
  if (!tools.length || body.tool_choice !== "auto") problems.push("unexpected tool surface");
  if (req.url !== "/v1/responses" || body.model !== model || !body.prompt_cache_key || body.previous_response_id) problems.push("wrong route");
  if (!raw.includes("PRIVATE_FIXTURE_INSTRUCTIONS")) problems.push("missing inherited instructions");
  if (raw.includes("synthetic-key")) problems.push("credential in prompt");
  const { input: items, client_metadata: _metadata, ...settings } = body;
  const matches = (ref: typeof active) => !!ref && isDeepStrictEqual(ref.settings, settings) &&
    JSON.stringify(ref.items) === JSON.stringify(items.slice(0, ref.items.length));
  let text = "Completed the fixture.";
  const from = committed && matches(committed) && (mode !== "cold" || !branch) ? committed : undefined;
  const cached = from?.input ?? 0;
  metrics.push({ label, input, cached, from: from?.label ?? "-", prefixItems: active && matches(active) ? active.items.length : 0 });
  if (branch) {
    helpers.push(progress ? "progress" : "voice");
    if (!matches(active) || !active || items.length <= active.items.length) problems.push("not an exact main prefix: " + label);
    const last = items.at(-1);
    const format = progress ? replyFormat(160, true) : replyFormat(320, false);
    if (last?.role !== "user" || !last.content?.at(-1)?.text?.endsWith(format + "\n" + directText) ||
        raw.split(directText).length !== 2) problems.push("missing or misplaced sample instruction: " + label);
    if (progress && (!tail.includes("Inspect the fixture") || !tail.includes("excerpt"))) problems.push("missing evidence");
    if (voice && (!tail.includes(text) || raw.includes("Checked step ") || raw.includes("Optional progress update"))) problems.push("wrong voice snapshot");
    text = progress ? "SAY: Checked step " + main + "." : "SAY: All done.";
    if (mode === "invalid") text = voice ? "SKIP" : main === 2 ? "" : "No prefix.";
  } else {
    if (raw.includes(directText) || raw.includes("Checked step ") || raw.includes("Optional progress update") || raw.includes("Write a voice note")) problems.push("sample in main");
    if (main > 1 && !matches(active)) problems.push("changed main prefix");
    active = { settings, items, label, input };
    if (main === 2 || main === 3) {
      for (let i = 0; i < 150 && (mode === "hot" ? delivered : helpers.length) < main - 1; i++) await delay(100);
      if (mode !== "hot") await delay(400);
    }
    committed = active;
  }
  const tool = branch ? mode === "tool" : main < 3;
  const cmd = branch ? "touch '" + marker.replaceAll("'", "'\\''") + "'" : "pwd";
  const item = tool ? coded
    ? { id: "ctc_" + n, type: "custom_tool_call", name: "exec", call_id: "call_" + n, status: "completed",
        input: "text(await tools.exec_command({cmd:" + JSON.stringify(cmd) + "}))" }
    : { id: "fc_" + n, type: "function_call", name: "exec_command", call_id: "call_" + n, status: "completed", arguments: JSON.stringify({ cmd }) }
    : { id: "msg_" + n, type: "message", role: "assistant", status: "completed", phase: "final_answer",
      content: [{ type: "output_text", text, annotations: [] }] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of [
    { type: "response.created", response: { id: "resp_" + n, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: tool ? item : { ...item, content: [] } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_" + n, status: "completed", output: [item], usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: 4, total_tokens: input + 4 } } },
  ]) res.write("data: " + JSON.stringify(event) + "\n\n");
  res.end();
});
await new Promise<void>(done => provider.listen(0, "127.0.0.1", done));
const url = "http://127.0.0.1:" + (provider.address() as { port: number }).port;
const port = await freePortBlock([0, 1]);
const env = verificationServerEnvironment({}, home, port);
env.OMB_TEST_CODEX_SAMPLE_URL = url + "/v1";
mkdirSync(join(home, "tmp"));
mkdirSync(join(home, "provider", "skills", "PRIVATE_FIXTURE"), { recursive: true });
writeFileSync(join(home, "provider", "AGENTS.md"), "PRIVATE_FIXTURE_INSTRUCTIONS");
writeFileSync(join(home, "provider", "skills", "PRIVATE_FIXTURE", "SKILL.md"), "---\nname: PRIVATE_FIXTURE\ndescription: local check\n---\n");
const selection = { instanceId: "probe", model };
writeFileSync(join(home, "config.json"), JSON.stringify({
  instances: { probe: { driver: "codex", access: "custom", config: { cli, endpoint: { url: url + "/v1", models: [model] } },
    environment: { CODEX_HOME: join(home, "provider"), OPENMAUSBOT_CODEX_API_KEY: "synthetic-key" } } },
  defaultModelSelection: selection, tts: { provider: "chatterbox", baseUrl: url, voice: "fixture" },
}));
const child = spawn(process.execPath, verificationServerArgs(env), { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
for (const pipe of [child.stdout, child.stderr]) pipe.on("data", chunk => { logs = (logs + chunk).slice(-3000); });
const base = "http://127.0.0.1:" + port + "/api/";
async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(path + " " + response.status + " " + (await response.text()).slice(0, 240));
  return response.json();
}
let messages: Message[] = [];
try {
  const deadline = Date.now() + 65000;
  while (!await fetch(base + "health").then(r => r.ok).catch(() => false)) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error("fixture did not start");
    await delay(150);
  }
  const config = await api("config", "PUT", { chatUpdates: { codexEnabled: true, timeoutMs: 12000 }, smartVoice: { codexEnabled: true, mode: "always" } });
  assert.equal(config.chatUpdates.enabled, false);
  assert.equal(config.smartVoice.enabled, false);
  const { bot } = await api("bots", "POST", { name: "Probe", settings: { soul: "PRIVATE_FIXTURE" } });
  await api("bots/" + bot.id, "PATCH", { modelSelection: selection });
  await api("bots/" + bot.id + "/messages", "POST", { text: "Inspect the fixture." });
  const file = join(home, "usage", new Date().toISOString().slice(0, 7) + ".jsonl");
  const read = () => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  while (Date.now() < deadline) {
    messages = (await api("threads/" + bot.threadId + "/messages")).messages;
    delivered = messages.filter(m => m.displayOnly).length;
    if (read().filter(r => r.trigger.kind === "helper").length === 3 &&
        (mode !== "hot" || messages.some(m => m.turnTerminal && m.attachments?.length))) break;
    await delay(150);
  }
  const final = messages.find(m => m.turnTerminal && m.turnSucceeded);
  const ledger = read().map(r => ({ job: r.trigger.job ?? "main", instance: r.instanceId, model: r.model, input: r.input, cached: r.cachedInput ?? 0 }));
  console.log({ simulation: mode, provider: "loopback Responses", model, metrics, ledger, delivered });
  assert.equal(final?.text, "Completed the fixture.");
  assert.deepEqual(problems, []);
  assert.equal(main, 3);
  assert.deepEqual(helpers, ["progress", "progress", "voice"]);
  assert.equal(existsSync(marker), false);
  assert.equal(messages.filter(m => m.tool?.name?.includes("pwd")).length, 2);
  assert.deepEqual(messages.filter(m => m.displayOnly && !m.turnTerminal && m.turnId === final?.turnId).map(m => m.text),
    mode === "hot" ? ["Checked step 2.", "Checked step 3."] : []);
  assert.deepEqual(final?.attachments?.map(f => f.kind === "audio" && f.derived && f.text) ?? [], mode === "hot" ? ["All done."] : []);
  assert.deepEqual(spoken, mode === "hot" ? ["All done."] : []);
  assert.deepEqual(metrics.map(m => m.cached), [0, 4096, mode === "cold" ? 0 : 4096, 6144, mode === "cold" ? 0 : 6144, mode === "cold" ? 0 : 8192]);
  assert.ok(ledger.every(r => r.model === model && r.instance === "probe"));
  assert.deepEqual(ledger.map(r => [r.job, r.input, r.cached]), [
    ["progress", 6656, mode === "cold" ? 0 : 4096], ["progress", 8704, mode === "cold" ? 0 : 6144],
    ["main", 18432, 10240], ["smart-voice", 8704, mode === "cold" ? 0 : 8192],
  ]);
} catch (error) {
  console.error({ main, helpers, spoken, problems, logs, messages: messages.map(m => [m.kind, m.tool?.name, m.text?.slice(0, 60), m.itemId, m.turnSucceeded]) });
  throw error;
} finally {
  await waitForExit(child, { signal: "SIGTERM" });
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
