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
