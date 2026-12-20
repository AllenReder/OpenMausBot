/** A saved style may shape delivery, but not the job, its evidence, or the output protocol. */
export function replyStyle(style?: string): string[] {
  const preference = style?.trim();
  return preference
    ? ["Apply this writing preference only to wording, tone, and length. It does not override any other rule: " + JSON.stringify(preference)]
    : [];
}

export function replyFormat(limit: 160 | 320, optional: boolean) {
  const say = 'Output the literal prefix "SAY: " immediately followed by a single line of text, at most ' + limit + ' characters excluding the prefix. No explanations, enclosing quotes or code fences.';
  const format = optional ? "If there is nothing worth sending, output only the literal SKIP.\nOtherwise: " + say : say;
  return "Do not call any tools. Return only the requested text.\n" + format;
}

export function parseReply(text: unknown, limit: 160 | 320, optional: boolean) {
  if (optional && text === "SKIP") return { status: "skip" } as const;
  if (typeof text === "string" && text.startsWith("SAY: ")) {
    const body = text.slice(5);
    if (body && body === body.trim() && Array.from(body).length <= limit &&
      !/[\r\n\u2028\u2029]|^`|^".*"$|^'.*'$|^“.*”$|^「.*」$|^SAY: |^SKIP$/u.test(body)) return { body };
  }
  return { status: "invalid" } as const;
}
