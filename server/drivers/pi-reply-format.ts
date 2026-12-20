export function replyFormat(limit: 160 | 320, optional: boolean) {
  const say = 'Output the literal prefix "SAY: " immediately followed by a single line of text, at most ' + limit + ' characters excluding the prefix. No explanations, enclosing quotes or code fences.';
  return optional ? "If there is nothing worth sending, output only the literal SKIP.\nOtherwise: " + say : say;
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
