# Optional Pi chat updates

With Advanced mode on, in desktop or web Settings → Bots, enable Instant replies and progress.
The switch applies across the host. Edit the two instructions separately.
Blur to save and clear to restore defaults. Advanced settings include the
minimum silence, model, reasoning effort and timeout. Check the values after
reopening settings. Paired phones receive ordinary messages from this host.
Both jobs may return SKIP, or a single line starting with `SAY: ` followed by
up to 160 characters. Invalid output is dropped.

Alternatively, edit the isolated test host's config.json and restart it.

```json
{
  "chatUpdates": {
    "enabled": true,
    "acknowledgementPrompt": "",
    "progressPrompt": "",
    "effort": "low",
    "timeoutMs": 6000,
    "intervalMs": 5000
  }
}
```

Omit the object to disable. Blank prompts restore the individual defaults.
An optional model uses Pi's provider/model format. Use only a destination trusted
with the entire system prompt, tool definitions, tool output and conversation.
By default both requests use the active model and the same cache policy as
[selective voice notes](smart-voice.md). Effort accepts low, medium or high.
Timeout is 500–30000 ms. The progress interval of 5000–600000 ms is a minimum.
The default is 5000 ms. A saved 45000 still means 45 seconds. To test the
new timing set intervalMs to 5000 or omit it in the isolated host.
Only new tool results qualify. Text from the main model and delivered bubbles
restart the quiet period. A pending result is superseded on tool start, a
newer step, steering or settlement. There is no periodic polling. Ordinary direct human turns are eligible.
Automations, rooms and managed hosted models are excluded. [Codex progress](codex-replies.md) has its own switch and no instant opening reply.

## Offline checks

Run with Pi 1.10.0 on macOS and synthetic loopback Responses and Chat Completions servers.

```sh
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates --races
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates --voice
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates --chat --races
```

The script creates a temporary home and host, sends a message via the bot API,
reads a synthetic file with Pi and checks history, usage and cache prefix integrity.
The first and third runs exercise the real Pi adapters at /v1/responses and
/v1/chat/completions. Both check main-first and helper-first races, mixed text
and calls in either order, timeouts, late results, truncation, invalid arguments
and SKIP. A temporary Pi extension delays a real read and signals when it starts.
The Chat Completions run also interleaves content with split arguments, puts
both in a single chunk, and returns a forbidden tool call to a helper.
The server checks that only helpers send tool_choice=none. An expired candidate
must stay silent even if its text was ready before the deadline. The Pi usage
tests cover provider usage arriving after cancellation and duplicate frames.
The host waits up to one second for in-flight accounting frames after the last
job ends, without delaying the main reply. Usage never reported by the
provider or lost on disconnect cannot be recovered. The second run
verifies only the final answer gets one derived clip.

Generation starts alongside the first provider request. The host holds the
candidate until Pi's first assistant message_end confirms toolUse with complete
calls and no visible text. Main text streams immediately and always wins.
The original deadline applies even to a candidate already waiting for confirmation.
A later candidate also needs at least one call in the first batch still running. Nothing waits for it. Errors, cancellation,
steering and subsequent steps discard a pending candidate. Older saved opening
anchors are still readable for replay. New messages never hide main text.

Use OMB_PI_REPLY_DIAGNOSTICS=1 on an isolated host for turn/step prefix checks
as described in the voice note guide. Delayed requests for older steps skip.
Vitest suites chat-updates and reply-wire cover server storage, replay and Companion.

For a synthetic or isolated run, start the host with `OMB_PI_REPLY_LOG_OUTPUT=1`
to write `pi-reply-output.jsonl` in its data directory. This independent,
default-off switch records each returned helper's visible text before validation,
its stop reason and whether its output passed format validation. It does not log
reasoning, prompts, tool output, or main responses. The host redacts known secrets;
the file may still contain private text, so do not share it without reviewing the
contents. The file is not included in workspace exports or installed on restore.
Oversize text is omitted. The file is owner-only and is cleared when it
reaches 256 KiB. Disable the switch and remove the file when finished.

## Paired-device checks still required

1. Pair official iOS to the isolated modified host. Open the same bot task on
   desktop and Notch. Record client versions. Enable desktop readout.
2. Send a long multi-step request from each client. Compare ordinary bubble
   text, IDs, parents and order in history and live updates. Check only the final
   response completes the task, triggers notification/readout and can get a note.
3. Disconnect after acknowledgement and reconnect after progress. Scroll back,
   restart and resume on another client. Check for missing or duplicate bubbles.
4. Try casual chat, Stop during generation, a new request and a branch switch.
   Verify no late updates, incorrect speech or premature termination.
5. Check replay after a model change or compaction. Updates should appear only
   when explicitly quoted. Repeat on Android where available. If any client
   handles these messages differently, capture sanitized evidence before making
   client changes.
