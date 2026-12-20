import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ReplyRequest } from "../server/drivers/pi-reply.ts";

const home = mkdtempSync(join(tmpdir(), "omb-pi-reply-"));
const agentDir = join(home, ".pi", "agent");
mkdirSync(agentDir, { recursive: true });
Object.assign(process.env, { HOME: home, USERPROFILE: home, OMB_DATA_DIR: join(home, "data"), PI_CODING_AGENT_DIR: agentDir });
const { PiDriver } = await import("../server/drivers/pi.ts");
const { ensureDirs } = await import("../server/config.ts");
ensureDirs();
const requests: { tool_choice?: string; reasoning?: { effort: string }; tools?: unknown[]; input: unknown[]; instructions?: string; prompt_cache_key?: string; previous_response_id?: string; prompt_cache_retention?: string }[] = [];
const provider = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body);
  requests.push(payload);
  const text = payload.tool_choice === "none" ? "SAY: A short note." : "Fixture completed.";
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
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(events.map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join(""));
});
await new Promise<void>(done => provider.listen(0, "127.0.0.1", done));
const port = (provider.address() as { port: number }).port;
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
  baseUrl: "http://127.0.0.1:" + port + "/v1", api: "openai-responses", apiKey: "synthetic-fixture-key",
  models: [{ id: "fixture", name: "Fixture", reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
} } }));
const instance = await PiDriver.create({ instanceId: "fixture", displayName: "Fixture", enabled: true,
  config: { cli: resolve(process.argv[2]), fullAuto: false }, environment: { HOME: home, USERPROFILE: home } });
let request: ReplyRequest | undefined;
let booked = 0, cached = 0;
const result = Promise.withResolvers<string | undefined>();
instance.adapter.onEvent(event => {
  if (event.type === "runtime.error") console.error(event.message);
  if (event.type === "turn.completed") {
    if (!event.ok || !request) return result.reject(new Error("Main reply missing"));
    result.resolve(request({}, "Final answer: Fixture completed. Return SAY: A short note."));
  }
});
try {
  const timer = setTimeout(() => result.reject(new Error("Pi timeout")), 30000).unref();
  await instance.adapter.sendTurn({ threadId: "fixture", text: "Finish the synthetic example.", cwd: home,
    model: "fixture/fixture", toolScope: { allow: ["native:read"] },
    piReply: { register: (_, fn) => { request = fn; }, policy: { check() {}, book: (_, usage) => { booked += usage.input + usage.output; cached += usage.cachedInput ?? 0; } } } });
  const note = await result.promise;
  clearTimeout(timer);
  assert.equal(requests.length, 2);
  assert.equal(note, "A short note.");
  assert.equal(booked, 35);
  assert.equal(cached, 20);
  const [main, helper] = requests;
  assert.ok(main.prompt_cache_key);
  assert.equal(helper.prompt_cache_key, main.prompt_cache_key);
  assert.equal(helper.prompt_cache_retention, main.prompt_cache_retention);
  assert.equal(helper.previous_response_id, undefined);
  assert.equal(helper.instructions, main.instructions);
  assert.deepEqual(helper.input.slice(0, main.input.length), main.input);
  assert.equal(helper.input.length, main.input.length + 1);
  assert.equal(requests[1].tool_choice, "none");
  assert.equal(requests[1].reasoning?.effort, "low");
  assert.ok(requests[0].tools?.length);
  assert.deepEqual(requests[0].tools, requests[1].tools);
  assert.match(JSON.stringify(requests[1].input), /Fixture completed/);
  console.log({ requests: requests.length, booked, cached, note });
} finally {
  await instance.dispose();
  provider.closeAllConnections();
  provider.close();
  rmSync(home, { recursive: true, force: true });
}
