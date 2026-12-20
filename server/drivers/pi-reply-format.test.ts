import { expect, it } from "vitest";
import { parseReply, replyFormat } from "./pi-reply-format.ts";

it.each([160, 320] as const)("counts only the single-line body up to %i characters", limit => {
  const body = "🌐".repeat(limit);
  expect(parseReply("SAY: " + body, limit, true)).toEqual({ body });
  for (const value of ["SAY: " + body + "a", "SAY:", "SAY: ", "SAY:  hello", "SAY: x\n", "SAY: a\rb",
    "SAY: a\u2028b", "SAY: \"hi\"", "SAY: ```text```", "SAY: SKIP", "SAY: SAY: hi", "hello", "", "SKIP\n"]) {
    expect(parseReply(value, limit, true)).toEqual({ status: "invalid" });
  }
  expect(parseReply("SKIP", limit, true)).toEqual({ status: "skip" });
  expect(replyFormat(limit, true)).toContain("SKIP");
});

it("requires an original voice line in always mode", () => {
  expect(replyFormat(320, false)).not.toContain("SKIP");
  expect(parseReply("SKIP", 320, false)).toEqual({ status: "invalid" });
  expect(parseReply("SAY: (laughs) Hello", 320, false)).toEqual({ body: "(laughs) Hello" });
});
