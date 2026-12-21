# Codex progress and smart voice notes

Enable Codex progress in Settings → Bots and Codex smart voice notes in
Settings → AI → Other services → Voice and calls. Both default to off, even
when the corresponding Pi switch is on. To exercise both on an isolated
host with a working voice provider, its config.json can include

```json
{
  "chatUpdates": { "enabled": false, "codexEnabled": true },
  "smartVoice": { "enabled": false, "codexEnabled": true, "mode": "always" }
}
```

The Pi and Codex switches share the progress and voice prompts, effort,
interval, timeouts and voice mode. The model override and opening prompt
only apply to Pi. Each Codex helper runs a fresh ephemeral text request on
the selected base model and provider, subject to host budgets. Expect extra
latency and usage. There is no guarantee of cache reuse or usage reporting
for an interrupted request.

Only direct human turns qualify. Delegated work, automated turns, rooms and
managed providers are excluded. The driver accepts OpenAI, ChatGPT plan and
explicit Responses endpoints for the exact CLI version and model IDs in
`shared/codex-reply.ts`. Custom config.toml providers and unknown versions
or models skip both helpers. The repository's 0.167.0 CLI does not qualify.
Each request gets an empty temporary home. For a native login the driver
links only the login file, without reading or copying it. Keyring-only logins
and machines that cannot link the file may skip the helpers. Account access
must be checked separately from the offline tool exposure checks.

* Codex CLI 0.179.0 can complete a command before emitting text from the same
  model step. An opening reply cannot be timed reliably. Progress waits for
  matched native command, file change, MCP or search results with visible
  output and for the [quiet interval](chat-updates.md). A plan update cannot
  trigger a bubble. New tools, main text, steering and settlement cancel
  pending work. The helper receives the redacted current request (1,500
  characters), up to four redacted tool excerpts (800 each) and the bounded
  history of visible replies this turn. Progress is display-only.
* [Smart voice](smart-voice.md) requires a successful terminal message on the
  active path with the same scoped ID and text as a non-question
  `final_answer`. Missing phase, commentary, partial answers, mismatches,
  redaction changes and answers over 8,000 characters skip it. The helper
  receives only the persisted answer and voice instructions. The derived
  clip attaches to that message. Every-reply voice notes retain priority.

## Offline check

With the matching Codex executable, run from the repository root

```sh
node --experimental-strip-types scripts/verify-codex-replies.ts "$(command -v codex)" gpt-6-luna
```

The script uses a disposable server and home, a synthetic API key and
loopback Responses and speech fixtures. It enables only the Codex switches
through the settings API, gives progress 12 seconds on a busy host, posts
a normal message and runs a harmless
`pwd` command on the main turn. It checks the actual requests for tools,
continuation IDs, model selection and prompt leakage. It expects two main
requests, one progress bubble, one derived voice attachment and separate
usage records for both helpers. Repeat with each supported model when
changing the CLI or helper arguments. Reject any combination that offers
a tool even if the model ignores it. With 0.179.0, gpt-5.5 offered
`apply_patch` and `tool_search`, and gpt-5.4-mini offered `message_user`.
This fixture does not establish live account, hardware or audio quality.
