import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_REPLY_MODELS, CODEX_REPLY_VERSION } from "../../shared/codex-reply.ts";
import { stripCredentialEnv } from "../credential-env.ts";
import type { CodexFinalAnswer, SendTurnInput } from "../contracts.ts";
import { scopedTextId } from "../harness/text-items.ts";
import { execCli, killCliTree, spawnCli } from "../procs.ts";
import { runCodexOneShot } from "./codex-background-text.ts";
import type { ReplyOptions, ReplyRequest } from "./pi-reply.ts";
import { parseReply } from "./pi-reply-format.ts";
import { replyLog } from "./pi-reply-log.ts";

type Helpers = NonNullable<SendTurnInput["replyHelpers"]>;
interface Route {
  cli: string;
  env: Record<string, string | undefined>;
  model: string;
  providerArgs: readonly string[];
  lifetime: AbortSignal;
  loginHome?: string;
}

// codex-cli 0.179.0 reads home AGENTS.md and skill names even with --ignore-user-config.
// Only link a native login. Never copy refresh tokens or share the main thread's catalog.
function replyEnvironment(route: Route, home: string) {
  const codex = join(home, ".codex");
  mkdirSync(codex, { mode: 0o700 });
  const login = route.loginHome && join(route.loginHome, "auth.json");
  if (login && existsSync(login)) symlinkSync(login, join(codex, "auth.json"), "file");
  const env = { ...route.env, HOME: home, USERPROFILE: home, CODEX_HOME: codex, CODEX_SQLITE_HOME: codex };
  stripCredentialEnv(env, ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"]);
  return env;
}

function verifiedCli(route: Route, signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    execCli(route.cli, ["--version"], { env: route.env, timeout: 2000, signal },
      (error, text) => resolve(!error && text.trim() === CODEX_REPLY_VERSION));
  });
}

export function codexReplyRequest(helpers: Helpers, turnId: string, route: Route, cancel?: AbortSignal): ReplyRequest {
  return async ({ effort = "low", timeoutMs = 12000, mode }: ReplyOptions, task, job = "smart-voice") => {
    if (job === "acknowledge" || !CODEX_REPLY_MODELS.includes(route.model) || task.length > 32000) return;
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([timer, route.lifetime, ...(cancel ? [cancel] : [])]);
    let home: string | undefined;
    try {
      if (signal.aborted || !await verifiedCli(route, signal) || signal.aborted) { replyLog(turnId, job, "unsupported"); return; }
      try { helpers.policy.check(); } catch { replyLog(turnId, job, "budget"); return; }
      home = mkdtempSync(join(tmpdir(), "omb-reply-"));
      const answer = await runCodexOneShot({
        spawn: spawnCli, kill: killCliTree, cli: route.cli, env: replyEnvironment(route, home), model: route.model,
        providerArgs: route.providerArgs, prompt: task, replyEffort: effort,
        options: {
          signal, timeoutMs,
          onUsage({ input, output, cachedInput }) {
            if (input !== undefined || output !== undefined) {
              helpers.policy.book(route.model, { input: input ?? 0, output: output ?? 0, cachedInput }, undefined, job);
            }
          },
        },
      });
      if (signal.aborted) return;
      const result = parseReply(answer, job === "progress" ? 160 : 320, job === "progress" || mode !== "always");
      if ("body" in result) return result.body;
      replyLog(turnId, job, result.status);
    } catch {
      replyLog(turnId, job, timer.aborted ? "timeout" : signal.aborted ? "cancelled" : "error");
    } finally {
      if (home) {
        try { rmSync(home, { recursive: true, force: true, maxRetries: 3 }); }
        catch { replyLog(turnId, job, "error"); }
      }
    }
  };
}

interface NativeItem {
  type?: string;
  id?: string;
  status?: string;
  phase?: string | null;
  text?: string;
  questions?: unknown;
  delivery?: unknown;
  action?: unknown;
}

const tools = new Set(["commandExecution", "fileChange", "mcpToolCall", "webSearch"]);

export function createCodexReplies(helpers: Helpers, turnId: string, route: Route) {
  const updates = helpers.updates?.(turnId);
  const running = new Map<string, string>();
  const seen = new Set<string>();
  const results: string[] = [];
  let finalAnswer: CodexFinalAnswer | undefined;
  let pending: AbortController | undefined;
  let ended = false;

  function interrupt() {
    finalAnswer = undefined;
    pending?.abort();
    pending = undefined;
    updates?.cancelPending();
  }
  function end() {
    ended = true;
    interrupt();
    updates?.end();
  }
  function mainText() {
    interrupt();
    updates?.mainText();
  }
  function item(start: boolean, item: NativeItem) {
    if (ended) return;
    const { type, id } = item;
    if (type === "agentMessage") {
      mainText();
      if (start || typeof id !== "string" || !id.trim() || typeof item.text !== "string" || !item.text.trim() || item.delivery != null || item.questions != null) return;
      if (item.phase === "final_answer" && (item.status == null || item.status === "completed") && !running.size) {
        finalAnswer = { itemId: scopedTextId(turnId, id), text: item.text };
      }
      return;
    }
    if (type === "reasoning" || type === "userMessage") return;
    if (!type || !tools.has(type) || typeof id !== "string" || !id.trim()) return interrupt();
    if (start) {
      if (seen.has(id)) return;
      interrupt();
      seen.add(id);
      running.set(id, type);
      return;
    }
    if (running.get(id) !== type) {
      if (!seen.has(id)) interrupt();
      return;
    }
    interrupt();
    running.delete(id);
    if (item.status !== "completed" && item.status !== "failed" && !(type === "webSearch" && item.status == null && item.action)) return;
    results.push(id);
    if (results.length > 4) results.shift();
    if (running.size || !updates) return;
    const controller = pending = new AbortController();
    updates.ready("progress", async (options, task) => {
      if (controller.signal.aborted) return;
      const evidence = helpers.progressContext?.(turnId, results);
      if (!evidence) return;
      return codexReplyRequest(helpers, turnId, route, controller.signal)(options, evidence + "\n" + task, "progress");
    });
  }
  return {
    item, mainText, end,
    finish(success: boolean) {
      const answer = success && !ended && !route.lifetime.aborted ? finalAnswer : undefined;
      end();
      if (!answer) return;
      return (publish: () => void) => {
        helpers.register(turnId, codexReplyRequest(helpers, turnId, route), answer);
        try { publish(); } finally { helpers.register(turnId); }
      };
    },
  };
}
