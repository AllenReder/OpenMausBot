import { afterEach, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { parseStoredConfig } from "../config.ts";
import { contextText, isContextMessage, modelLine } from "../delta-context.ts";
import { readMessageText, recallMessages, searchMessages } from "../message-db.ts";
import { reviewTranscript } from "../skill-review.ts";
import { Store } from "../store.ts";
import { threadWaitState } from "../wait-thread.ts";
import { titleConversationExcerpt } from "../thread-title.ts";
import { messagePages } from "./message-pages.ts";
import { createChatUpdates, repeatsOpening } from "./chat-updates.ts";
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
  return { store, bot, threadId, question, turn: update, update: update.ready, current };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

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

it("keeps the original assistant opening for replay and the acknowledgement for clients", async () => {
  const { threadId, turn, question } = fixture();
  const main = "我先查一下 Easydict 的 PR。";
  await turn.ready("acknowledge", async () => "我来看看 Easydict PR。");
  await setImmediate();
  expect(turn.acknowledged()).toBe(true);
  expect(turn.hideOpening(main)).toBe(true);
  const store = new Store(selection);
  const path = store.activePath(threadId);
  expect(path.at(-1)?.parentId).toBe(question.id);
  expect(path.map(modelLine).filter(isContextMessage).map(contextText).slice(-2)).toEqual(["Question", main]);
  const visible = messagePages(store).messagePage(threadId, 2).messages.at(-1);
  expect(visible).toMatchObject({ text: "我来看看 Easydict PR。", displayOnly: true });
  expect(visible).not.toHaveProperty("piOpening");
  store.branchMessage(threadId, question.id, "Different request");
  expect(store.activePath(threadId).map(modelLine).map(contextText)).not.toContain(main);
});

it.each(["我先查一下其他项目。", "我先查一下 Easydict 的 PR？", "我需要你批准。", "查不到这个 PR。", "有风险，先别合并。",
  "我查了 Easydict PR，测试通过。", "Checking the example failed.", "Please approve access."])("preserves uncertain text %s", text => {
  expect(repeatsOpening("我来看看 Easydict PR。", text)).toBe(false);
});

it("delays the latest confirmed result and cancels on tool start, text and settlement", async () => {
  vi.useFakeTimers();
  const { turn, store, threadId } = fixture();
  const ask = vi.fn(async () => "Updated.");
  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(4999);
  expect(ask).not.toHaveBeenCalled();
  turn.toolStarted();
  await vi.advanceTimersByTimeAsync(2000);
  expect(ask).not.toHaveBeenCalled();
  turn.mainText();
  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(1000);
  turn.mainText();
  await vi.advanceTimersByTimeAsync(6000);
  expect(ask).not.toHaveBeenCalled();
  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(1);
  expect(ask).toHaveBeenCalledTimes(1);
  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(3000);
  turn.end();
  await vi.advanceTimersByTimeAsync(10000);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(store.activePath(threadId).filter(line => line.displayOnly)).toHaveLength(1);
});

it("drops a late acknowledgement as soon as main text starts", async () => {
  const { turn, store, threadId } = fixture();
  turn.ready("acknowledge", async () => "Checking the example.");
  turn.mainText();
  await setImmediate();
  expect(turn.acknowledged()).toBe(false);
  expect(store.activePath(threadId).some(m => m.displayOnly)).toBe(false);
});
