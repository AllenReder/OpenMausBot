import type { PiEvent } from "./pi-process.ts";

export function firstToolBatch(message: NonNullable<PiEvent["message"]>) {
  if (message.stopReason !== "toolUse" || message.errorMessage || !Array.isArray(message.content)) return;
  const ids = new Set<string>();
  for (const part of message.content) {
    if (part?.type === "thinking" || (part?.type === "text" && typeof part.text === "string" && !part.text.trim())) continue;
    if (part?.type !== "toolCall" || typeof part.id !== "string" || !part.id.trim() || ids.has(part.id)
      || typeof part.name !== "string" || !part.name.trim() || part.argumentsError !== undefined
      || !part.arguments || typeof part.arguments !== "object" || Array.isArray(part.arguments)) return;
    ids.add(part.id);
  }
  if (!ids.size) return;
  const active = new Set<string>();
  return {
    running: () => active.size > 0,
    start(id: string | undefined) {
      if (!id || !ids.has(id) || active.has(id)) return false;
      active.add(id);
      return true;
    },
    end(id: string | undefined) {
      return !!id && active.delete(id) && ids.delete(id) && ids.size > 0;
    },
  };
}
