import { mkdtempSync, rmSync } from "node:fs";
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
