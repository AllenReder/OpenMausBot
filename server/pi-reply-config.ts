import { z } from "zod";
import type { JsonObject } from "./schema.ts";

const replyOptionsSchema = z.object({
  enabled: z.boolean(),
  codexEnabled: z.boolean().optional(),
  model: z.string().trim().regex(/^[^/\s]+\/\S+$/).max(256).optional(),
  prompt: z.string().trim().max(4000).optional(),
  effort: z.enum(["low", "medium", "high"]).optional(),
  timeoutMs: z.number().int().min(500).max(30000).optional(),
});
const smartVoiceSchema = replyOptionsSchema.extend({ mode: z.enum(["auto", "always"]).optional() });
const chatUpdatesSchema = replyOptionsSchema.omit({ prompt: true }).extend({
  acknowledgementPrompt: replyOptionsSchema.shape.prompt,
  progressPrompt: replyOptionsSchema.shape.prompt,
  intervalMs: z.number().int().min(5000).max(600000).optional(),
});
export const replyPatch = {
  chatUpdates: chatUpdatesSchema.partial().extend({ model: replyOptionsSchema.shape.model.or(z.literal("")) }).strict().optional(),
  smartVoice: smartVoiceSchema.partial().extend({ model: replyOptionsSchema.shape.model.or(z.literal("")) }).strict().optional(),
};
export const replyStored = {
  chatUpdates: chatUpdatesSchema.optional(),
  smartVoice: smartVoiceSchema.optional(),
};
const replySchema = z.object(replyStored);
export type ReplySettings = z.output<typeof replySchema>;
export const replyKeys = replySchema.keyof().options;

export function normalizeReply(section: JsonObject) {
  section.enabled ??= false;
  if (section.model === "") delete section.model;
}
