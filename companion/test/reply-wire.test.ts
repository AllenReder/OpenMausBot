import { expect, it } from "vitest";
import { createJsonScrubber } from "../src/json-scrub.ts";
import { createSseScrubber } from "../src/wire.ts";

const reply = { id: "final", parentId: "request", role: "bot", kind: "text", text: "Report", turnId: "turn", at: 100 };

it("keeps the late voice patch and reconnect history on the same reply", () => {
  const message = { ...reply, attachments: [{ kind: "audio", path: "/api/attachments/note.mp3", mime: "audio/mpeg", text: "Done.", derived: true }] };
  const frame = { kind: "message.patch", threadId: "thread", message };
  const sse = createSseScrubber();
  const event = "id: fixture:2\ndata: " + JSON.stringify(frame) + "\n\n";
  expect(sse(event.slice(0, 30)) + sse(event.slice(30))).toEqual(event);
  const history = createJsonScrubber();
  const body = JSON.stringify({ messages: [message] });
  expect(JSON.parse(history.write(body) + history.end())).toEqual({ messages: [message] });
});

it("retains ordinary display-only bubbles, ordering and parents in SSE and reconnect history", () => {
  const ack = { ...reply, id: "ack", displayOnly: true, text: "Checking." };
  const progress = { ...ack, id: "progress", parentId: ack.id, text: "Checked.", at: 101 };
  const messages = [ack, progress, { ...reply, parentId: progress.id, turnTerminal: true, at: 102 }];
  const events = messages.map((message, i) => "id: stream:" + i + "\ndata: " + JSON.stringify({ kind: "message", threadId: "thread", message }) + "\n\n").join("");
  const sse = createSseScrubber();
  expect(Array.from(events, char => sse(char)).join("")).toEqual(events);
  const body = JSON.stringify({ messages, activeLeafId: "final" });
  const json = createJsonScrubber();
  expect(Array.from(body, char => json.write(char)).join("") + json.end()).toEqual(body);
});
