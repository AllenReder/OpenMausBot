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
