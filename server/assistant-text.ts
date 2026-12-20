export function isAssistantText(line: { role?: string; kind?: string; displayOnly?: true }): boolean {
  return line.role === "bot" && line.kind === "text" && !line.displayOnly;
}
