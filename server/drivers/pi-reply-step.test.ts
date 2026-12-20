import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { installPiReplies } from "./pi-reply-extension.ts";
import { openPiReply, type ReplyRequest } from "./pi-reply.ts";

it("drops a delayed step A request after step B replaces its context", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pi-step-"));
  const handlers = new Map<string, (event?: Record<string, unknown>, ctx?: unknown) => void>();
  const streamSimple = vi.fn();
  const book = vi.fn();
  let stepA: ReplyRequest | undefined;
  const host = openPiReply(directory, "test", { check() {}, book }, () => {}, (kind, request) => {
    if (kind === "acknowledge") stepA = request;
  });
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    installPiReplies({ on: (name, handler) => { handlers.set(name, handler); } }, join(directory, "mcp.json"));
    handlers.get("agent_start")!();
    const context = { model: { provider: "fixture", id: "fixture", api: "openai-responses" }, modelRegistry: { streamSimple } };
    for (const step of ["A", "B"]) {
      handlers.get("context_with_system")!({ messages: [{ role: "user", content: step }] }, context);
      handlers.get("before_provider_request")!({ payload: { prompt_cache_key: "private-key-" + step } });
      if (step === "A") await vi.waitFor(() => expect(stepA).toBeDefined());
    }
    expect(await stepA!({ timeoutMs: 1000 }, "private task", "acknowledge")).toBeUndefined();
    expect(streamSimple).not.toHaveBeenCalled();
    expect(book).not.toHaveBeenCalled();
    const output = JSON.stringify(log.mock.calls);
    expect(output).toContain("cancelled");
    expect(output).not.toContain("private");
  } finally {
    host.settle();
    host.closeUnlessSpeaking();
    log.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each([false, true])("captures only opt-in, redacted helper text before validation (%s)", async enabled => {
  vi.stubEnv("OMB_PI_REPLY_LOG_OUTPUT", enabled ? "1" : "");
  const directory = mkdtempSync(join(tmpdir(), "pi-output-"));
  const file = join(directory, "pi-reply-output.jsonl");
  let next: ReplyRequest | undefined;
  let peer: Socket | undefined;
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const host = openPiReply(directory, "private-turn", {
    check() {}, book() {}, outputLog: { directory, redact: text => text.replace("private-token", "[redacted]") },
  }, () => {}, (_kind, request) => { next = request; });
  try {
    await vi.waitFor(() => expect(existsSync(join(directory, "reply.sock"))).toBe(true));
    peer = createConnection(join(directory, "reply.sock")).setEncoding("utf8");
    await new Promise<void>((resolve, reject) => peer!.once("connect", resolve).once("error", reject));
    peer.write(JSON.stringify({ ready: "acknowledge", step: 1 }) + "\n");
    peer.once("data", line => {
      const { id, captureOutput } = JSON.parse(line as string);
      peer!.write(JSON.stringify({
        id, step: 1,
        ...(captureOutput ? { output: { stopReason: "length", excerpt: "Malformed private-token", truncated: false } } : {}),
      }) + "\n");
    });
    await vi.waitFor(() => expect(next).toBeDefined());
    expect(await next!({ timeoutMs: 2000 }, "private instruction", "acknowledge")).toBeUndefined();
    expect(log.mock.calls.flat().join(" ")).not.toContain("Malformed");
    expect(existsSync(file)).toBe(enabled);
    if (enabled) {
      const raw = readFileSync(file, "utf8");
      expect(JSON.parse(raw)).toMatchObject({
        job: "acknowledge", step: 1, outcome: "invalid", stopReason: "length",
        excerpt: "Malformed [redacted]", truncated: false,
      });
      expect(raw).not.toContain("private");
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  } finally {
    host.settle();
    host.closeUnlessSpeaking();
    log.mockRestore();
    peer?.destroy();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
