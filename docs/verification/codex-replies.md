# Codex reply cache experiment

**Offline prototype only.** The production driver does not enable either helper.
The previous short, independent `codex exec` request changed the prompt and
cache key. Its check of top-level `tools` also missed tools inside
`input[].additional_tools`. There is no fallback to that request. No
production login or chargeable endpoint has passed acceptance.

## Run the isolated checks

Use codex-cli 0.179.0 with repository dependencies present. Each command starts
a disposable OpenMausBot server, a synthetic Responses provider and a speech
fixture. The server gets a temporary home and a synthetic API key. The script
posts a normal bot message through the host API. A local command returns
`pwd` twice on the main turn. No model service or installed app is needed.

```sh
for model in gpt-6-luna gpt-6.2-astra
do
  for mode in hot cold tool invalid
  do
    node --experimental-strip-types scripts/verify-codex-replies.ts "$(command -v codex)" "$model" "$mode" || exit 1
  done
done
```

The only eligible targets are the sealed verification server's exact loopback
endpoint and its in-repository fake App Server. The fixture sets
`chatUpdates.codexEnabled` and `smartVoice.codexEnabled` through the settings
API. It leaves both Pi switches off. No Codex switch is exposed in the app.

## What to check

The HTTP fixture compares the entire ordered main input against the start of
every sample, including message IDs, developer messages, tool definitions,
tool calls and outputs. It compares all remaining JSON settings except
`client_metadata`, checks the model, provider route, cache key, session and
thread headers, and rejects sample text in subsequent main requests. A fixture
instruction marker must survive in the inherited prefix. The synthetic key
must never enter the prompt. The check prints only metrics on success.

Each sample ends with an instruction to return short text directly, without
tool calls, questions, plans or process narration. It follows the shared
format rules. Progress and automatic voice still allow `SKIP`.
Always-on voice requires a single line prefixed with `SAY: `.
The added line counts toward the 32,000-character sample prompt limit.

Only a completed main response can populate the simulated cache. Samples
never write to it. The fixture holds M2 and M3 open until a sample arrives.
P1 matches all 9 items of M2 but can only reuse M1 in this simulation.
P2 matches all 11 items of M3 but can only reuse M2. The voice request
follows M3 and includes the completed answer. The cache source for an
in-flight request can differ on a real provider.

The following are **synthetic usage counts**, assigned by the loopback
provider to exercise propagation and accounting. Both model names use the
same numbers. These are neither measured token lengths nor live hits.

| Request | Input | Hot cached | Cold-control cached | Hot source |
| --- | ---: | ---: | ---: | --- |
| M1 | 4096 | 0 | 0 | None |
| M2 | 6144 | 4096 | 4096 | M1 |
| P1 | 6656 | 4096 | 0 | M1 |
| M3 | 8192 | 6144 | 6144 | M2 |
| P2 | 8704 | 6144 | 0 | M2 |
| Voice | 8704 | 8192 | 0 | M3 |

The host ledger must show main totals of 18432 input and 10240 cached,
plus three separate helper entries with the same model and instance.
Hot mode expects two display-only bubbles and one derived voice attachment
on the successful, persisted, non-question final answer. Cold mode forces
only the helper cache counts to zero and must deliver nothing. Tool mode
returns a valid command instead of text on every sample. It must produce no
marker file, extra main activity, follow-up request, bubble or audio.
Invalid mode returns empty text, text missing the required prefix and SKIP
for always-on voice. None should reach the user. The prompt guides the model
and cannot enforce server-side tool policy.

## Protocol and limits

Generate both schemas with `codex app-server generate-json-schema --out DIR`
and a second time with `--experimental` in a different directory.
In 0.179.0 only the experimental schema contains `thread/sample` and
`thread/sample/cancel`. The source must be loaded and the expected native
turn must still be the latest. Only progress allows an in-flight turn.
Cancellation targets the sample's own RPC ID. There is no raw event
subscription, second login, credential copy, or injected history item.

* Sampling inherits the model, effort and full native history. Only the
  appended evidence is bounded and redacted. Isolating the entire inherited
  history to visible excerpts would change the prefix. This needs explicit
  privacy review before deployment. A prompt or format rule cannot restrict
  what the service receives.
* In the HTTP test, session ID and cache key stayed equal. Thread ID, turn
  metadata and JSON client metadata changed. Both native requests carried
  the rendered developer context in input. Neither used `previous_response_id`.
  The App Server schema gives the caller no direct control of that field,
  the prompt cache key or `tool_choice`. No live WebSocket route was tested.
* The request retains `tool_choice: auto`. The sample protocol discards
  attempted tool calls and returns null text in the local negative control.
  `disableMcp` only covers specific incremental MCP windows. It cannot
  guarantee suppression of every hosted tool. An ephemeral `thread/fork`
  preserved the prefix and key in a separate probe, but its ordinary
  `turn/start` has a tool execution loop. Resuming the source would write
  the helper into the main history.
* A warm App Server can accept voice sampling after settlement. When the
  process is retired, sampling cannot rely on it. ChatGPT plan token bridges
  close at settlement. Plan, hosted and native account routes remain disabled.
  The repository's target CLI 0.167.0 is outside this experiment.
* The response counts are available after a request. A zero or missing
  cached count suppresses delivery and cannot prevent a charge for that call.
  An interrupted call may lack usage. A positive count alone cannot identify
  who warmed the prefix.

## Before any live acceptance

Keep the existing permissions and local execution restrictions. Obtain
approval for real usage and full inherited context. Use only synthetic long test data,
one provider, account, model, transport and effort at a time. Use a fresh
unique marker early in a cacheable prefix per run. Include a main-only
cold start and a repeated main baseline. Run progress-only and voice-only
trials with no earlier helper, then combined trials. Compare against a
changed-prefix cold control with the same key. Compare at least the first
and later main steps and capture the order of their completion relative to
each helper. Record per-step input, cached input, available cache writes,
provider, model and job, without recording prompts, credentials or raw IDs.
Require repeatable reuse of the long distinctive main prefix beyond the
common static baseline for both jobs. Use provider tracing if attribution
is ambiguous. Reject missing counts or hits explainable by a previous helper.

See [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching),
[App Server](https://learn.chatgpt.com/docs/app-server),
[tool choice](https://developers.openai.com/api/docs/guides/function-calling)
and [Responses WebSocket mode](https://developers.openai.com/api/docs/guides/websocket-mode).
