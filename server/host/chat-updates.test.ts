import { afterEach, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { parseStoredConfig } from "../config.ts";
import { contextText, isContextMessage, modelLine } from "../delta-context.ts";
import type { ReplyRequest } from "../drivers/pi-reply.ts";
import { readMessageText, recallMessages, searchMessages } from "../message-db.ts";
import { reviewTranscript } from "../skill-review.ts";
import { Store } from "../store.ts";
import { threadWaitState } from "../wait-thread.ts";
import { titleConversationExcerpt } from "../thread-title.ts";
import { messagePages } from "./message-pages.ts";
import { codexProgressContext, createChatUpdates } from "./chat-updates.ts";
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
  const { store, bot, threadId, question, turn, update } = fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const ask = vi.fn().mockResolvedValueOnce("Acknowledgedfixture").mockResolvedValueOnce("Progressfixture");
  update("acknowledge", ask);
  update("acknowledge", ask);
  await setImmediate();
  expect(store.activePath(threadId).some(m => m.displayOnly)).toBe(false);
  turn.firstTools(() => false);
  expect(store.activePath(threadId).at(-1)?.text).toBe("Acknowledgedfixture");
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

it("tells only the progress helper what this turn has already shown", async () => {
  vi.useFakeTimers();
  const { turn, store, threadId } = fixture();
  const ask = vi.fn<ReplyRequest>()
    .mockResolvedValueOnce("Checking now.")
    .mockResolvedValueOnce("Mail client installed.")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("Archive test passed.");
  turn.ready("acknowledge", ask);
  turn.firstTools(() => true);
  await vi.advanceTimersByTimeAsync(0);
  expect(ask.mock.calls[0]?.[1]).toContain("Skip casual chat and requests that can be answered right away");
  expect(ask.mock.calls[0]?.[1]).toContain('tone, and length. It does not override any other rule: "Warm"');
  expect(ask.mock.calls[0]?.[1]).not.toContain("were already shown to the user");

  store.appendMessage(threadId, { role: "bot", kind: "text", text: "Unrelated turn", turnId: "other" });
  store.appendMessage(threadId, { role: "bot", kind: "text", text: "Mailbox setup started. secret", turnId });
  turn.mainText();
  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(5000);
  expect(ask.mock.calls[1]?.[1]).toContain("Use what is known across the current turn");
  expect(ask.mock.calls[1]?.[1]).toContain('tone, and length. It does not override any other rule: "Direct"');
  expect(ask.mock.calls[1]?.[1]).toContain('"Checking now."\n"Mailbox setup started. ***"');
  expect(ask.mock.calls[1]?.[1]).not.toMatch(/Unrelated turn|\bsecret\b|Mail client installed/);

  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(5000);
  expect(ask.mock.calls[2]?.[1]).toContain('"Mail client installed."');
  expect(ask.mock.calls[2]?.[1]).toContain("Do not restate an earlier fact in different words");
  expect(store.activePath(threadId).filter(line => line.displayOnly)).toHaveLength(2);

  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(5000);
  expect(store.activePath(threadId).filter(line => line.displayOnly).map(line => line.text))
    .toEqual(["Checking now.", "Mail client installed.", "Archive test passed."]);
});

it.each([false, true])("blocks an exact repeat of a main bubble even if it appeared during generation (%s)", async late => {
  vi.useFakeTimers();
  const { turn, store, threadId } = fixture();
  const text = "校验已通过。";
  const addMain = () => store.appendMessage(threadId, { role: "bot", kind: "text", text, turnId });
  if (!late) addMain();
  turn.ready("progress", async () => {
    if (late) addMain();
    return text;
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(store.activePath(threadId).filter(line => line.text === text)).toHaveLength(1);
  expect(store.activePath(threadId).some(line => line.displayOnly)).toBe(false);
  turn.ready("progress", async () => "归档也通过了。");
  await vi.advanceTimersByTimeAsync(5000);
  expect(store.activePath(threadId).filter(line => line.displayOnly).map(line => line.text)).toEqual(["归档也通过了。"]);
});

it.each(["stop", "branch", "answer", "new message", "skip", "secret", "timeout"])("drops updates after %s", async mode => {
  const { store, threadId, question, current, turn, update } = fixture();
  update("acknowledge", async () => {
    if (mode === "timeout") throw new Error("timeout");
    return mode === "skip" ? undefined : mode;
  });
  turn.firstTools(() => true);
  if (mode === "stop") current.mockReturnValue(false);
  if (mode === "branch") store.branchMessage(threadId, question.id, "Changed");
  if (mode === "new message") store.appendMessage(threadId, { role: "user", kind: "text", text: "Next" });
  if (mode === "answer") store.appendMessage(threadId, { role: "bot", kind: "text", text: "Answered", turnId });
  await setImmediate();
  expect(store.messagesFor(threadId).some(line => line.displayOnly)).toBe(false);
});

it("reads historical openings without exposing their replay field to clients", () => {
  const { threadId, question, store: writer } = fixture();
  const main = "Original opening";
  writer.appendMessage(threadId, { role: "bot", kind: "text", text: "Legacy note", displayOnly: true, piOpening: main, turnId });
  const store = new Store(selection);
  const path = store.activePath(threadId);
  expect(path.at(-1)?.parentId).toBe(question.id);
  expect(path.map(modelLine).filter(isContextMessage).map(contextText).slice(-2)).toEqual(["Question", main]);
  const pages = messagePages(store);
  for (const page of [pages.messagePage(threadId, 2), pages.messagePage(threadId, undefined), pages.messageWindow(threadId, path.at(-1)!.id, 2)]) {
    const visible = page?.messages.at(-1);
    expect(visible).toMatchObject({ text: "Legacy note", displayOnly: true });
    expect(visible).not.toHaveProperty("piOpening");
  }
  expect(store.messagesFor(threadId).at(-1)?.piOpening).toBe(main);
  store.branchMessage(threadId, question.id, "Different request");
  expect(store.activePath(threadId).map(modelLine).map(contextText)).not.toContain(main);
});

it.each([5999, 6000, 30000])("checks a held acknowledgement at tool confirmation after %i ms", async elapsed => {
  vi.useFakeTimers();
  const { turn, store, threadId } = fixture();
  turn.ready("acknowledge", async () => "Ready.");
  await vi.advanceTimersByTimeAsync(elapsed);
  turn.firstTools(() => false);
  expect(store.activePath(threadId).filter(m => m.displayOnly)).toHaveLength(elapsed < 6000 ? 1 : 0);
});

it.each(["running", "idle", "closed", "cancelled", "text", "timeout"])("handles a pending candidate when %s", async scenario => {
  vi.useFakeTimers();
  const { turn, store, threadId } = fixture();
  let resolve!: (text: string) => void;
  turn.ready("acknowledge", () => new Promise(done => { resolve = done; }));
  turn.firstTools(() => scenario !== "idle");
  if (scenario === "closed") turn.cancelPending();
  if (scenario === "cancelled") turn.end();
  if (scenario === "text") turn.mainText();
  if (scenario === "timeout") await vi.advanceTimersByTimeAsync(6001);
  resolve("On it.");
  await vi.advanceTimersByTimeAsync(0);
  turn.firstTools(() => true);
  expect(store.activePath(threadId).filter(m => m.displayOnly)).toHaveLength(scenario === "running" ? 1 : 0);
});

it("delays the latest confirmed result and cancels on tool start, text and settlement", async () => {
  vi.useFakeTimers();
  const { turn, store, threadId } = fixture();
  const ask = vi.fn(async () => "Updated.");
  turn.ready("progress", ask);
  await vi.advanceTimersByTimeAsync(4999);
  expect(ask).not.toHaveBeenCalled();
  turn.cancelPending();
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
  turn.firstTools(() => true);
  expect(store.activePath(threadId).some(m => m.displayOnly)).toBe(false);
});

it("quotes only bounded redacted evidence from completed, matched tools in the current request", () => {
  const { store, threadId, question } = fixture();
  const read = (ids: string[]) => codexProgressContext(store.activePath(threadId), question.id, turnId, ids, s => s.replaceAll("secret", "***"));
  const add = (id: string, output: string, turn = turnId, ok?: boolean) => store.appendMessage(threadId, {
    role: "bot", kind: "activity", turnId: turn, tool: { name: "private command", itemId: id, input: "private args", output, ok },
  });
  add("a", "foreign", "other", true);
  add("b", "unsettled");
  add("plan", "synthetic", turnId, true);
  expect(read(["a"])).toBeUndefined();
  expect(read(["b"])).toBeUndefined();
  add("c", "secret " + "x".repeat(5000) + "omitted", turnId, false);
  const context = read(["a", "b", "c"]);
  expect(context).toContain("Question");
  expect(context).toContain('"ok":false,"excerpt":"***');
  expect(context).not.toMatch(/foreign|private|unsettled|synthetic|secret|omitted/);
  expect(context!.length).toBeLessThan(1200);
  store.appendMessage(threadId, { role: "user", kind: "text", text: "New" });
  expect(read(["c"])).toBeUndefined();
});
