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
Automations, rooms, managed hosted models and other engines are excluded.

## Offline checks

Run with Pi 1.10.0 on macOS and a synthetic loopback Responses server.

```sh
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates --voice
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates --chat --races
```

The script creates a temporary home and host, sends a message via the bot API,
reads a synthetic file with Pi and checks history, usage and cache prefix integrity.
The second run also verifies only the final answer gets one derived clip.
The third uses Chat Completions and exercises main-first, timeout, SKIP,
terminal-only, substantive text before a tool and rejected tool calls.
The acknowledgement starts in parallel with the first provider request.
Only a successfully delivered acknowledgement can cause a short matching
first opening to be held until a tool actually starts. The original Pi words
remain in native history and the server's replay projection after restart.
Use OMB_PI_REPLY_DIAGNOSTICS=1 on an isolated host for turn/step prefix checks
as described in the voice note guide. Delayed requests for older steps skip.
Vitest suites chat-updates and reply-wire cover server storage, replay and Companion.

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
