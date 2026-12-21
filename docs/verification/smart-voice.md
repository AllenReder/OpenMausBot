# Selective Pi voice notes

[Codex smart voice notes](codex-replies.md) have a separate switch and require an explicit final answer.

In desktop or web settings, open AI → Other services → Voice and calls and find Smart voice notes
beside Voice note with every reply. This administrator setting applies across
the host. Switches and selections save immediately. Text fields save on blur.
Clear a prompt or model to restore the default. Check by reopening settings.
Turning off a bot's voice notes disables smart notes for that bot. Every-reply
playback keeps its own switch and takes priority. Changing voice, provider or
permissions during generation discards the pending note.

With auto (also the default for existing configurations) the helper can
return SKIP. Always asks for a separate script on every eligible success.
Malformed output, SKIP in always mode, timeouts and synthesis failures leave
the text alone. No full-answer fallback. Diagnostic states are invalid, skip,
filtered, timeout and tts-error. The script body is limited to 320 characters
after the literal `SAY: ` prefix.

Alternatively, edit config.json on an isolated host and restart that host.

```json
{ "smartVoice": { "enabled": true, "mode": "auto", "prompt": "", "effort": "low", "timeoutMs": 12000 } }
```

This opt-in applies to direct human turns. Set an optional `model` to a Pi
`provider/model` only if that provider may receive the complete conversation,
including system instructions, tools, images and tool results. Omit it to follow
the current model. Effort accepts low, medium or high. Timeout is 500–30000 ms.
An empty prompt restores the default. With MiniMax try "Use (laughs) sparingly."
Every-reply voice takes precedence. Turn off automatic readout during playback tests.
Existing voice attachments suppress generation. The helper needs a kept Pi process
and a supported Chat Completions, Responses, Codex Responses, Anthropic Messages or Gemini Generative
AI adapter. Unsupported engines and managed hosted models skip it.

Run `node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)"`
with Pi 1.10.0. This exercises the real driver against a disposable loopback
Responses endpoint. Run the pi-reply, reply-voice-notes and reply-wire Vitest
suites for policy, attachment and transport checks.

## Paired-device acceptance

Use an isolated host with a test voice and approved test provider. Pair the official
iOS client and open the same bot task in desktop and Notch. Send from each in turn.
For a useful spoken result, compare the original text, message ID, attachment URL
and transcript across clients. Play, pause and expand captions without refreshing.
Check that expression controls are audible only on compatible providers and absent
from captions. Disconnect before the patch, reconnect, page back and verify one
clip on the original message. Send a new turn during synthesis and switch branches.
Check SKIP, explicit voice, failure and Stop, then inspect replay for one original
answer and only explicit voice transcripts. Check notification and readout settings.
Repeat on Android where available. Transport tests cannot establish device playback.

## Cache checks

Pi 1.10.0 uses sessionId both for routing and, in Codex Responses, WebSocket
state. The helper passes no sessionId, disables continuation and retains Pi's
default cacheRetention resolution (including PI_CACHE_RETENTION). Only for the
same provider and model, it copies an observed Responses prompt_cache_key onto
the outgoing payload. It never supplies a previous response ID. The fixture
compares instructions, complete input prefix, tools, retention and cache key,
then checks simulated cache reads against the helper ledger row.

[OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching) requires
a matching rendered prefix. Reasoning effort and provider tool policy can
affect that prefix. [Anthropic](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
documents that changing tool_choice invalidates message blocks even when system
and tool blocks remain eligible. [Gemini](https://ai.google.dev/gemini-api/docs/caching)
uses implicit caching on eligible models. A parallel request may precede cache
population. For an approved live benchmark, repeat a fixed synthetic long task,
measure elapsed time to first text delta from stream creation and compare median
and p95 against cold runs, grouped by provider, model and effort. Compare
cachedInput/input per helper job and account for cache writes. Record only
timings and token counts. Never log prompts, payloads, keys or session IDs.

## Inspecting a provider step

Use `--chat` with the same script for Pi's openai-completions adapter. Both
fixtures use the host's full tool menu, long synthetic identity and input.
The loopback server compares actual wire objects. Its artificial usage scales
with serialized bytes and exercises cache reads and Chat Completions cache
writes. These numbers test accounting only. The ledger's input includes fresh,
cache-read and cache-write tokens. Never add cachedInput to it again.

The host emits [pi-reply] events with a short turn correlation tag and job.
For one normal, approved test turn start the host with
`OMB_PI_REPLY_DIAGNOSTICS=1`. Compare the main and helper usage at the same
turn and step. Look for sameSystem, sameTools, samePrefix, sameRetention,
keyPresent and sameKey. No prompt, key, session ID or content hash is logged.
The check compares Pi's before_provider_request with the helper's onPayload
before transport. It cannot see a gateway's subsequent tool processing or pricing.
If counts differ despite equal prefixes, compare the gateway's per-request
accounting and treatment of tool_choice=none. Do not enable tools to improve
cache reuse. Disable diagnostics after the check.
