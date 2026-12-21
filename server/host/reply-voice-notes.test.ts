import { contextText } from "../delta-context.ts";
import { expect, it, vi } from "vitest";
import type { AppConfig } from "../config.ts";
import type { BotRecord, Message } from "../store.ts";
import { failedTurnTool } from "../../shared/failed-turn.ts";
import { createReplyVoiceNotes, endedTurnNoteWords, replyNoteWords, wantsReplyVoiceNote, VOICE_NOTE_MAX_CHARS } from "./reply-voice-notes.ts";

it("follows the Voice setting unless the bot made its own choice", () => {
  const on = { tts: { everyReply: true } } as AppConfig;
  const off = {} as AppConfig;
  expect(wantsReplyVoiceNote({}, on)).toBe(true);
  expect(wantsReplyVoiceNote({}, off)).toBe(false);
  expect(wantsReplyVoiceNote({ voiceNoteEveryReply: false }, on)).toBe(false);
  expect(wantsReplyVoiceNote({ voiceNoteEveryReply: true }, off)).toBe(true);
});

it("speaks a long reply up to the last sentence that fits the note limit", () => {
  const sentence = "This sentence is exactly fifty characters long ok. ";
  const words = replyNoteWords(sentence.repeat(40));
  expect(words.length).toBeLessThanOrEqual(VOICE_NOTE_MAX_CHARS);
  expect(words.length).toBeGreaterThan(VOICE_NOTE_MAX_CHARS - sentence.length);
  expect(words.endsWith("ok.")).toBe(true);
  const unbroken = replyNoteWords("word ".repeat(400));
  expect(unbroken.length).toBeLessThanOrEqual(VOICE_NOTE_MAX_CHARS + 1);
  expect(unbroken.endsWith("word…")).toBe(true);
  expect(replyNoteWords("The **report** is [here](https://example.com).")).toBe("The report is here.");
});

function harness(messages: Message[], cfg: AppConfig = { tts: { everyReply: true } } as AppConfig) {
  const appended: Array<Omit<Message, "id" | "at">> = [];
  const deps = {
    store: {
      bot: vi.fn((): BotRecord | null => bot),
      messagesFor: () => messages,
      activePath: () => messages,
      insertMessageAfter: vi.fn((_thread: string, after: string | undefined, message: Omit<Message, "id" | "at">) => {
        const at = messages.findIndex((m) => m.id === after) + 1;
        messages.splice(at, 0, { id: `inserted${at}`, at: 0, ...message } as Message);
        return messages[at]!;
      }),
      patchMessage: vi.fn((_thread: string, id: string, patch: Partial<Message>) => { Object.assign(messages.find((m) => m.id === id)!, patch); return messages.find(m => m.id === id); }),
      appendMessage: vi.fn((_thread: string, message: Omit<Message, "id" | "at">) => { appended.push(message); return message as Message; }),
    },
    config: () => cfg,
    voiceReady: vi.fn(() => true),
    speak: vi.fn(async () => ({ bytes: Buffer.from("mp3"), mime: "audio/mpeg" })),
    save: vi.fn(() => ({ path: "/a/note.mp3", mime: "audio/mpeg" })),
    remove: vi.fn(),
    redact: (text: string) => text,
    language: () => undefined,
  };
  return { deps, appended, notes: createReplyVoiceNotes(deps as any) };
}

const bot = { id: "b1", name: "Bot" } as BotRecord;
const reply = (text: string, extra: Partial<Message> = {}): Message => ({ id: "m1", at: 1, role: "bot", kind: "text", text, turnId: "t1", turnTerminal: true, ...extra });

it("skips a turn the person stopped, an internal or note-carrying turn and an empty reply", async () => {
  for (const [turn, messages] of [
    [{ stoppedByPerson: true, internal: false, ending: { stop: undefined, cause: "stopped", interrupted: true } }, [reply("Hi.")]],
    [{ stoppedByPerson: false, internal: true }, [reply("Hi.")]],
    [{ stoppedByPerson: false, internal: false, ending: { stop: undefined, cause: "the step crashed", interrupted: false } }, [reply("Hi.", { attachments: [{ kind: "audio", path: "/a/own.mp3", mime: "audio/mpeg" }] })]],
    [{ stoppedByPerson: false, internal: false }, [reply("  ")]],
  ] as const) {
    const { deps, notes } = harness([...messages] as Message[]);
    await notes.turnSettled({ bot, threadId: "th", turnId: "t1", ...turn });
    expect(deps.speak).not.toHaveBeenCalled();
  }
});

it("attaches the spoken reply to the turn's last line, words as its transcript", async () => {
  const messages = [reply("Hi there.")];
  const { deps, notes } = harness(messages);
  await notes.turnSettled({ bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false });
  expect(deps.speak).toHaveBeenCalledWith(expect.anything(), "Hi there.", undefined);
  expect(messages[0]!.attachments).toEqual([{ kind: "audio", path: "/a/note.mp3", mime: "audio/mpeg", text: "Hi there." }]);
});

it("tells once, quietly, when the bot has no voice to speak with", async () => {
  const { deps, appended, notes } = harness([reply("Hi.")]);
  deps.voiceReady.mockReturnValue(false);
  await notes.turnSettled({ bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false });
  await notes.turnSettled({ bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false });
  expect(appended).toHaveLength(1);
  expect(appended[0]!.tool?.name).toMatch(/^notice: /);
  expect(deps.speak).not.toHaveBeenCalled();
});

it("speaks how a failed or harness-stopped turn ended, from its error, on a line above that error", async () => {
  const messages: Message[] = [
    { id: "u1", at: 0, role: "user", kind: "text", text: "Go." },
    { id: "e1", at: 2, role: "bot", kind: "activity", tool: failedTurnTool("the same call failed 10 times in a row — the turn was stopped") },
  ];
  const { deps, notes } = harness(messages);
  const stop = { turnId: "t1", cause: "the same call failed 10 times in a row — the turn was stopped" };
  await notes.turnSettled({ bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false, ending: { stop, cause: "interrupted", interrupted: true } });
  const words = "I stopped before finishing: the same call failed 10 times in a row — the turn was stopped";
  expect(deps.speak).toHaveBeenCalledWith(expect.anything(), words, undefined);
  expect(messages.map((m) => m.id)).toEqual(["u1", "inserted1", "e1"]);
  expect(messages[1]).toMatchObject({ role: "bot", kind: "text", text: "", turnId: "t1", attachments: [{ kind: "audio", path: "/a/note.mp3", mime: "audio/mpeg", text: words }] });
});

it("speaks a failed turn's progress first and its ending whole", async () => {
  const messages = [reply("Half the export is done.")];
  const { deps, notes } = harness(messages);
  await notes.turnSettled({ bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false, ending: { stop: undefined, cause: "Error: the export step crashed", interrupted: false } });
  expect(deps.speak).toHaveBeenCalledWith(expect.anything(), "Half the export is done. I stopped before finishing: the export step crashed", undefined);
  expect(messages[0]!.attachments).toHaveLength(1);
  const ending = "I stopped before finishing: it broke.";
  const long = endedTurnNoteWords("word ".repeat(400), ending);
  expect(long.length).toBeLessThanOrEqual(VOICE_NOTE_MAX_CHARS);
  expect(long.endsWith(ending)).toBe(true);
});

it("stays quiet about a turn the harness continues, and about one stopped without an error line, and speaks its reply", async () => {
  for (const ending of [
    { stop: { handoffPath: "/h/next.json", error: "out of steps" }, cause: "out of steps", interrupted: false },
    { stop: { cause: "your new message went first" }, cause: "interrupted", interrupted: true },
  ]) {
    const { deps, notes } = harness([reply("Working on it.")]);
    await notes.turnSettled({ bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false, ending });
    expect(deps.speak).toHaveBeenCalledWith(expect.anything(), "Working on it.", undefined);
  }
});

const settled = { bot, threadId: "th", turnId: "t1", stoppedByPerson: false, internal: false };
function smartFixture(provider = "minimax") {
  const messages: Message[] = [{ id: "final", role: "bot", at: 1, kind: "text", turnId: "t1", text: "Complete report", turnTerminal: true, turnSucceeded: true }];
  return { ...harness(messages, { tts: { provider }, smartVoice: { enabled: true, prompt: "Be succinct" } } as AppConfig), messages };
}

it.each([
  [undefined, " "], ["auto", "Say absolutely everything verbatim"], ["always", "Skip whenever you like"],
] as const)("keeps fixed voice rules in mode %s even with a custom style", async (mode, prompt) => {
  const { notes, deps } = smartFixture();
  deps.config().smartVoice = { enabled: true, mode, prompt };
  const generate = vi.fn(async (_options: unknown, _task: string) => undefined);
  notes.register("t1", generate);
  await notes.turnSettled(settled);
  const task = generate.mock.calls[0][1];
  expect(task.includes("SKIP")).toBe(mode !== "always");
  expect(task.includes("Choose voice")).toBe(mode !== "always");
  expect(task).toContain("one or two conversational sentences");
  expect(task).toContain("Do not read the answer verbatim or add facts that are not in it.");
  expect(task).toContain("Do not call any tools.");
  if (prompt.trim()) expect(task).toContain("It does not override any other rule: " + JSON.stringify(prompt));
  if (mode === "always") expect(task).toContain("do not skip.");
  expect(deps.speak).not.toHaveBeenCalled();
});

it.each(["minimax", "openai"])("keeps derived speech visible but out of replay for %s", async provider => {
  const { notes, deps, messages } = smartFixture(provider);
  const generate = vi.fn(async () => "(laughs) Done.");
  notes.register("t1", generate);
  await Promise.all([notes.turnSettled(settled), notes.turnSettled(settled)]);
  expect(generate).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/Complete report[\s\S]*Be succinct/));
  expect(deps.speak).toHaveBeenCalledTimes(1);
  expect(deps.speak).toHaveBeenCalledWith(expect.anything(), provider === "minimax" ? "(laughs) Done." : "Done.", undefined);
  expect(messages[0].attachments?.[0]).toMatchObject({ text: "Done.", derived: true });
  expect(contextText(messages[0])).toBe("Complete report");
  messages[0].attachments!.push({ kind: "audio", path: "/manual", mime: "audio/mpeg", text: "Manual note" });
  expect(contextText(messages[0])).toBe("Complete report\n\nManual note");
});

it("honors a bot opt-out for smart notes without changing every-reply playback", async () => {
  const { notes, deps, messages } = smartFixture();
  const muted = { ...bot, voiceNotes: false };
  deps.store.bot.mockReturnValue(muted);
  const request = vi.fn(async () => "Note.");
  notes.register("t1", request);
  await notes.turnSettled(settled);
  expect(request).not.toHaveBeenCalled();
  expect(deps.speak).not.toHaveBeenCalled();
  await notes.turnSettled({ ...settled, bot: { ...muted, voiceNoteEveryReply: true } });
  expect(deps.speak).toHaveBeenCalledWith(expect.anything(), "Complete report", undefined);
  expect(messages[0].attachments).toHaveLength(1);
});

it.each(["provider", "voice", "default voice", "permission", "every reply", "disabled", "not ready", "deleted"])("drops a pending script after a change to %s", async change => {
  const { notes, deps } = smartFixture();
  notes.register("t1", async () => {
    if (change === "provider") deps.config().tts!.provider = "openai";
    if (change === "voice") deps.store.bot.mockReturnValue({ ...bot, voice: "new" });
    if (change === "default voice") deps.config().tts!.voice = "new";
    if (change === "permission") deps.store.bot.mockReturnValue({ ...bot, voiceNotes: false });
    if (change === "every reply") deps.config().tts!.everyReply = true;
    if (change === "disabled") deps.config().smartVoice!.enabled = false;
    if (change === "not ready") deps.voiceReady.mockReturnValue(false);
    if (change === "deleted") deps.store.bot.mockReturnValue(null);
    return "(laughs) Done.";
  });
  await notes.turnSettled(settled);
  expect(deps.speak).not.toHaveBeenCalled();
  expect(deps.save).not.toHaveBeenCalled();
});

it("discards speech synthesized after permission was withdrawn", async () => {
  const { notes, deps } = smartFixture();
  notes.register("t1", async () => "Done.");
  deps.speak.mockImplementationOnce(async () => {
    deps.store.bot.mockReturnValue({ ...bot, voiceNotes: false });
    return { bytes: Buffer.from("mp3"), mime: "audio/mpeg" };
  });
  await notes.turnSettled(settled);
  expect(deps.speak).toHaveBeenCalledOnce();
  expect(deps.save).not.toHaveBeenCalled();
});

it.each(["stop", "internal", "skip", "failure", "branch", "manual", "new turn"])("handles smart voice %s", async mode => {
  const { notes, deps, messages } = smartFixture();
  notes.register("t1", async () => mode === "skip" ? undefined : "Done.");
  deps.speak.mockImplementationOnce(async () => {
    if (mode === "failure") throw new Error("offline");
    if (mode === "branch") messages.pop();
    if (mode === "manual") messages[0].attachments = [{ kind: "audio", path: "manual", mime: "audio/mpeg" }];
    if (mode === "new turn") messages.push({ ...messages[0], id: "next", turnId: "t2" });
    return { bytes: Buffer.from("mp3"), mime: "audio/mpeg" };
  });
  await notes.turnSettled({ ...settled, stoppedByPerson: mode === "stop", internal: mode === "internal" });
  if (mode === "new turn") {
    expect(messages[0].attachments).toHaveLength(1);
    expect(messages[1].attachments).toBeUndefined();
  } else expect(deps.save).not.toHaveBeenCalled();
});

it.each(["valid", "wrong item", "wrong text", "unpersisted", "failed", "display only", "Pi only", "internal", "disabled during TTS", "oversize"])(
  "binds Codex speech to its settled, persisted final item (%s)", async scenario => {
    const { notes, deps, messages } = smartFixture();
    const target = messages[0];
    target.itemId = "t1:m2";
    deps.config().smartVoice = { enabled: scenario === "Pi only", codexEnabled: scenario !== "Pi only" };
    if (scenario === "unpersisted") messages.pop();
    if (scenario === "failed") target.turnSucceeded = false;
    if (scenario === "display only") target.displayOnly = true;
    if (scenario === "oversize") target.text = "X".repeat(8001);
    if (scenario === "disabled during TTS") deps.speak.mockImplementationOnce(async () => {
      deps.config().smartVoice!.codexEnabled = false;
      return { bytes: Buffer.from("mp3"), mime: "audio/mpeg" };
    });
    const request = vi.fn(async () => "Spoken.");
    notes.register("t1", request, {
      itemId: scenario === "wrong item" ? "t1:m1" : "t1:m2",
      text: scenario === "wrong text" ? "Earlier text" : target.text!,
    });
    const turn = { ...settled, internal: scenario === "internal" };
    await Promise.all([notes.turnSettled(turn), notes.turnSettled(turn)]);
    expect(request).toHaveBeenCalledTimes(["valid", "disabled during TTS"].includes(scenario) ? 1 : 0);
    if (scenario === "valid") {
      expect(request).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("Complete report"));
      expect(target.attachments).toMatchObject([{ kind: "audio", text: "Spoken.", derived: true }]);
      expect(contextText(target)).toBe("Complete report");
    } else expect(deps.save).not.toHaveBeenCalled();
  },
);
