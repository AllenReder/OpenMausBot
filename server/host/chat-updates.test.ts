import { afterEach, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { parseStoredConfig } from "../config.ts";
import { contextText, isContextMessage } from "../delta-context.ts";
import { readMessageText, recallMessages, searchMessages } from "../message-db.ts";
import { reviewTranscript } from "../skill-review.ts";
import { Store } from "../store.ts";
import { threadWaitState } from "../wait-thread.ts";
import { titleConversationExcerpt } from "../thread-title.ts";
import { messagePages } from "./message-pages.ts";
import { createChatUpdates } from "./chat-updates.ts";
import { turnReply } from "./brief.ts";

const selection = () => ({ instanceId: "fixture", model: "fixture/main" });
const turnId = "turn";
function fixture() {
  const store = new Store(selection);
  const bot = store.createBot({ name: "Probe" });
  const { threadId } = bot;
  const question = store.appendMessage(threadId, { role: "user", kind: "text", text: "Question" });
  const current = vi.fn(() => true);
  const options = parseStoredConfig({ chatUpdates: { enabled: true, intervalMs: 5000, acknowledgementPrompt: "Warm", progressPrompt: "Direct" } }).chatUpdates!;
  const update = createChatUpdates({ store, threadId, turnId, requestMessageId: question.id, options, current, redact: s => s.replace("secret", "***") });
  return { store, bot, threadId, question, update, current };
}
afterEach(() => vi.restoreAllMocks());

it("persists ordered native bubbles across restart and pagination without semantic effects", async () => {
  const { store, bot, threadId, question, update } = fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const ask = vi.fn().mockResolvedValueOnce("Acknowledgedfixture").mockResolvedValueOnce("Progressfixture");
  update("acknowledge", ask);
  update("acknowledge", ask);
  await setImmediate();
  update("acknowledge", ask);
  update("progress", ask);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Warm"), "acknowledge");
  clock.mockReturnValue(now + 6000);
  update("progress", ask);
  await setImmediate();
  expect(ask).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Direct"), "progress");
  expect(store.markTerminalAssistantMessage(threadId, turnId)).toBeNull();
  expect(threadWaitState(store.activePath(threadId), question.id, question.id, true)).toBe("working");
  const final = store.appendMessage(threadId, { role: "bot", kind: "text", text: "Final", turnId });
  expect(store.markTerminalAssistantMessage(threadId, turnId)?.id).toBe(final.id);
  const reopened = new Store(selection);
  const path = reopened.activePath(threadId);
  const [ack, progress, end] = path.slice(-3);
  expect(ack).toMatchObject({ parentId: question.id, displayOnly: true, text: "Acknowledgedfixture" });
  expect(progress).toMatchObject({ parentId: ack.id, displayOnly: true, text: "Progressfixture" });
  expect(end).toMatchObject({ parentId: progress.id, id: final.id, turnTerminal: true });
  expect(messagePages(reopened).messagePageBefore(threadId, final.id, 2)?.messages).toEqual([ack, progress]);
  expect(contextText(progress)).toBe("");
  expect(path.filter(isContextMessage)).not.toContain(ack);
  expect(turnReply(path, turnId)).toBe("Final");
  expect(reviewTranscript(path, bot, false)).not.toMatch(/fixture/);
  expect(titleConversationExcerpt(path)).not.toMatch(/fixture/);
  expect(recallMessages("Progressfixture", [threadId])).toEqual([]);
  expect(searchMessages("Progressfixture", 10, threadId)).toEqual([]);
  expect(readMessageText(threadId, progress.id)).toBeNull();
});

it.each(["stop", "branch", "answer", "new message", "skip", "secret", "timeout"])("drops updates after %s", async mode => {
  const { store, threadId, question, current, update } = fixture();
  update("acknowledge", async () => {
    if (mode === "timeout") throw new Error("timeout");
    return mode === "skip" ? undefined : mode;
  });
  if (mode === "stop") current.mockReturnValue(false);
  if (mode === "branch") store.branchMessage(threadId, question.id, "Changed");
  if (mode === "new message") store.appendMessage(threadId, { role: "user", kind: "text", text: "Next" });
  if (mode === "answer") store.appendMessage(threadId, { role: "bot", kind: "text", text: "Answered", turnId });
  await setImmediate();
  expect(store.messagesFor(threadId).some(line => line.displayOnly)).toBe(false);
});
