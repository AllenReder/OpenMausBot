# Selective Pi voice notes

In the isolated host's config.json, add a top-level field and restart the host.

```json
{ "smartVoice": { "enabled": true, "prompt": "", "effort": "low", "timeoutMs": 12000 } }
```

This opt-in applies to direct human turns. Set an optional `model` to a Pi
`provider/model` only if that provider may receive the complete conversation,
including system instructions, tools, images and tool results. Omit it to follow
the current model. Effort accepts low, medium or high. Timeout is 500–30000 ms.
An empty prompt restores the default. With MiniMax try "Use (laughs) sparingly."
Every-reply voice takes precedence. Turn off automatic readout during playback tests.
Existing voice attachments suppress generation. The helper needs a kept Pi process
and a supported Responses, Codex Responses, Anthropic Messages or Gemini Generative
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
then checks 20 simulated cached tokens out of 30 input tokens in the helper row.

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
