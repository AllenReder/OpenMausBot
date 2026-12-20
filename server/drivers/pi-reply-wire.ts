import { createHash } from "node:crypto";

type Body = Record<string, unknown>;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const input = (p: Body) => list(p.input ?? p.messages ?? p.contents);
const system = (p: Body) => p.instructions ?? p.system ?? p.systemInstruction ?? input(p).filter(m => {
  const role = (m as { role?: string })?.role;
  return role === "system" || role === "developer";
});
function measure(value: unknown) {
  const json = JSON.stringify(value ?? null);
  return { bytes: Buffer.byteLength(json), hash: createHash("sha256").update(json).digest("hex") };
}

export function inspectRequest(p: Body) {
  return {
    key: typeof p.prompt_cache_key === "string" ? p.prompt_cache_key : undefined,
    retention: p.prompt_cache_retention,
    system: measure(system(p)), tools: measure(p.tools), toolCount: list(p.tools).length,
    input: measure(input(p)), count: input(p).length,
  };
}

export function prefixComparison(main: ReturnType<typeof inspectRequest>, payload: Body) {
  const helper = inspectRequest(payload);
  const prefix = measure(input(payload).slice(0, main.count));
  return {
    mainSystemBytes: main.system.bytes, helperSystemBytes: helper.system.bytes, sameSystem: main.system.hash === helper.system.hash,
    mainTools: main.toolCount, helperTools: helper.toolCount, mainToolBytes: main.tools.bytes, helperToolBytes: helper.tools.bytes,
    sameTools: main.tools.hash === helper.tools.hash,
    mainItems: main.count, helperItems: helper.count, mainInputBytes: main.input.bytes, helperInputBytes: helper.input.bytes,
    samePrefix: main.input.hash === prefix.hash, keyPresent: !!main.key, sameKey: main.key === helper.key,
    sameRetention: main.retention === helper.retention,
  };
}
