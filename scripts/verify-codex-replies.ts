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
import type { Message } from "../server/store.ts";

const cli = resolve(process.argv[2]);
const model = process.argv[3] ?? "gpt-6-luna";
const home = mkdtempSync(join(tmpdir(), "cr-"));
const spoken: string[] = [], helpers: string[] = [];
const problems: string[] = [];
let main = 0, serial = 0, delivered = false;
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
  let text = "Completed the fixture.";
  if (body.model !== model) problems.push("unexpected model");
  if (progress || voice) {
    helpers.push(progress ? "progress" : "voice");
    if (body.tools?.length || body.previous_response_id) problems.push("tools or continuation");
    if (raw.includes("PRIVATE_FIXTURE") || raw.includes("synthetic-key")) problems.push("private context");
    if (progress && (!tail.includes("Inspect the fixture") || !tail.includes("excerpt"))) problems.push("missing progress evidence");
    if (voice && (!tail.includes(text) || tail.includes("excerpt"))) problems.push("wrong voice context");
    text = progress ? "SAY: Folder checked." : "SAY: All done.";
  } else {
    if (raw.includes("Folder checked.") || raw.includes("Optional progress update")) problems.push("helper in main");
    main++;
    if (main === 2) {
      for (let i = 0; i < 200 && !delivered; i++) await delay(100);
    }
  }
  const tool = main === 1 && !progress && !voice;
  const coded = body.tools?.some((t: { name?: string }) => t.name === "exec");
  const item = tool ? coded
    ? { id: "ctc_1", type: "custom_tool_call", name: "exec", call_id: "call_1", status: "completed", input: 'text(await tools.exec_command({cmd:"pwd"}))' }
    : { id: "fc_1", type: "function_call", name: "exec_command", call_id: "call_1", status: "completed", arguments: JSON.stringify({ cmd: "pwd" }) }
    : { id: "msg_" + n, type: "message", role: "assistant", status: "completed", phase: "final_answer",
      content: [{ type: "output_text", text, annotations: [] }] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of [
    { type: "response.created", response: { id: "resp_" + n, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: tool ? item : { ...item, content: [] } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_" + n, status: "completed", output: [item], usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } },
  ]) res.write("data: " + JSON.stringify(event) + "\n\n");
  res.end();
});
await new Promise<void>(done => provider.listen(0, "127.0.0.1", done));
const url = "http://127.0.0.1:" + (provider.address() as { port: number }).port;
const port = await freePortBlock([0, 1]);
const env = verificationServerEnvironment({}, home, port);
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
  while (Date.now() < deadline) {
    messages = (await api("threads/" + bot.threadId + "/messages")).messages;
    delivered = messages.some(m => m.displayOnly);
    if (messages.some(m => m.turnTerminal && m.attachments?.length)) break;
    await delay(150);
  }
  const final = messages.find(m => m.turnTerminal && m.turnSucceeded);
  assert.equal(final?.text, "Completed the fixture.");
  assert.deepEqual(messages.filter(m => m.displayOnly && !m.turnTerminal && m.turnId === final?.turnId).map(m => m.text), ["Folder checked."]);
  assert.deepEqual(final?.attachments?.map(f => f.kind === "audio" && f.derived && f.text), ["All done."]);
  assert.deepEqual(spoken, ["All done."]);
  assert.deepEqual(helpers, ["progress", "voice"]);
  assert.deepEqual(problems, []);
  assert.equal(main, 2);
  const file = join(home, "usage", new Date().toISOString().slice(0, 7) + ".jsonl");
  assert.ok(existsSync(file));
  const jobs = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(r => r.trigger.kind === "helper");
  assert.deepEqual(jobs.map(r => [r.trigger.job, r.model, r.input, r.output]), [["progress", model, 10, 4], ["smart-voice", model, 10, 4]]);
  console.log({ model, main, helpers, delivered, spoken });
} catch (error) {
  console.error({ main, helpers, spoken, problems, logs, messages: messages.map(m => [m.kind, m.tool?.name, m.text?.slice(0, 60), m.itemId, m.turnSucceeded]) });
  throw error;
} finally {
  await waitForExit(child, { signal: "SIGTERM" });
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
