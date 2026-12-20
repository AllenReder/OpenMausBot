# Optional Pi chat updates

In the test host's config.json add a top-level object, then restart that host.

```json
{
  "chatUpdates": {
    "enabled": true,
    "acknowledgementPrompt": "",
    "progressPrompt": "",
    "effort": "low",
    "timeoutMs": 6000,
    "intervalMs": 45000
  }
}
```

Omit the object to disable. Blank prompts restore the individual defaults.
An optional model uses Pi's provider/model format. Use only a destination trusted
with the entire system prompt, tool definitions, tool output and conversation.
By default both requests use the active model and the same cache policy as
[selective voice notes](smart-voice.md). Effort accepts low, medium or high.
Timeout is 500–30000 ms. The progress interval of 5000–600000 ms is a minimum.
Only new tool results qualify. Ordinary direct human turns are eligible.
Automations, rooms, managed hosted models and other engines are excluded.

## Offline checks

Run with Pi 1.10.0 on macOS and a synthetic loopback Responses server.

```sh
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates
node --experimental-strip-types scripts/verify-pi-reply.ts "$(command -v pi)" --updates --voice
```

The script creates a temporary home and host, sends a message via the bot API,
reads a synthetic file with Pi and checks history, usage and cache prefix integrity.
The second run also verifies only the final answer gets one derived clip.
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
