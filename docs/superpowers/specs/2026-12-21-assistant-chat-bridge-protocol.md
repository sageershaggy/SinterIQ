# Assistant chat bridge protocol (v1)

Contract between the IMT app (`server/assistant/live.ts`) and each bridge (`services/agy-bridge`,
engine `agy` or `codex`) for live Assistant chat. Part of design
`2026-12-21-imt-assistant-live-engine-design.md` (v3). Both sides build against this text.

## Transport

- Same origin, networks and bearer tokens as `/imt/lease` and `/imt/run` (caller = production or
  sandbox from the token). The app always calls the bridge; the bridge never calls the app.
- JSON request bodies; `step` responds with NDJSON (`application/x-ndjson`, one JSON object per
  line, flushed as produced). All other responses are JSON.

## Endpoints

### `POST /imt/chat/open`

Request: `{ "turn": "<app turn id, 8-64 [A-Za-z0-9-]>", "model": "<optional model>",
"system": "<system prompt>", "tools": [ { "name", "description", "parameters" } ],
"max_tokens": 4000, "deadline": <epoch ms>, "reserve": { "weekly": 0.2, "fiveHour": 0.15 } }`

- `reserve` is optional. As on `/imt/lease`, both values are required when supplied and must
  be numbers from 0 to 0.9 inclusive. Invalid reserves return HTTP 400 (`bad_request`).
  agy defaults to 0.2 weekly and 0.15 for five hours and applies the bridge floor to each
  threshold. Admission requires the remaining fraction in each window to exceed its threshold.
  Codex uses its own cooldown and has no quota windows.
- Admission: one open chat session per caller (`CHAT_SLOTS_PRODUCTION=1`,
  `CHAT_SLOTS_SANDBOX=1`), independent of the job queue. No waiting: when full, refuse at once.
- Refusals use the existing error shape and status codes (`{ "error": "<code>" }`): `busy`,
  `signed_out`, `quota_exhausted` (incl. Codex 15-minute cooldown), `quota_reserved`
  (agy reserve), `unreachable`/`agy_failed` (engine failed to start), `input_too_large`.
- Success: `{ "session": "<64 hex, random>", "engine": "agy|codex", "model": "<model or default>" }`.
  The session is bound to the caller and the turn; every later call must present both.

### `POST /imt/chat/step`

Request: `{ "session", "turn", "seq": <1,2,3…>, "messages": [...] }` where for `seq=1` `messages`
is the conversation so far (`role` user/assistant, plain text) ending with the user's question,
and for `seq>1` `messages` is exactly the tool results for the previous `tool_calls` event:
`[{ "role": "tool", "tool_call_id", "content" }]`, one per call, in any order. `seq` must be
the previous `seq + 1`; one step in flight per session; a repeated or out-of-order `seq` is
refused with `{ "error": "bad_step" }` (HTTP 409).

Optional `"final": true` on a step means: no more tools; any tool call the model makes ends the
turn with `{"type":"error","code":"agy_failed"}`.

Response stream events (NDJSON), in order:

- `{"type":"delta","text":"..."}` answer text as the model writes it (may be absent for short
  answers; never contains tool-call markup).
- `{"type":"tool_calls","calls":[{"id","name","arguments":"<json string>"}]}` the model wants
  these tools; the step ends after this event. All calls the model issued before waiting are
  included, at most 4; extra calls are refused by the bridge with a tool error to the model.
- The bridge sends one usage event immediately before each step's terminal event, including
  tool calls and errors. `{"type":"usage","model":"<model>","input_tokens":n,"output_tokens":n}`
  gives the engine's cumulative counters for this step. An absent `reported` flag means both
  counters were reported, including explicit zeros. If the engine did not supply both counters
  for this step, the bridge sends `{"type":"usage","model":"<model>","reported":false}` without
  counters. The app should charge a conservative estimate for that step.
- Terminal, exactly one: `{"type":"done","text":"<full answer>"}` (the step ended with an
  answer; the session is finished) or `{"type":"error","code":"<code>"}` with codes `timeout`,
  `cancelled`, `quota_exhausted`, `signed_out`, `agy_failed`, `bad_output`.
  A `tool_calls` event is also terminal for the step (not the session).

Secret-shaped strings are redacted by the bridge across chunk boundaries (hold back up to 200
characters until a boundary is safe). Tool names and arguments are never logged.

### `POST /imt/chat/cancel` and `POST /imt/chat/close`

`{ "session", "turn" }` → `{ "ok": true }`. Cancel interrupts the running engine turn (Codex:
interrupt that turn; agy: kill that worker) and ends any open step stream with
`{"type":"error","code":"cancelled"}`. Close frees the slot. Sessions also close on `done`,
terminal error, the request deadline, or 90 s idle. Closing an unknown session is `ok`.

## Engine adapters (bridge side)

- Tools reach the model only through a local stdio MCP relay process started per session
  (`services/agy-bridge/mcp-relay.ts`) that declares the session's tools; it forwards each
  `tools/call` to the bridge over a private pipe/socket and waits for the app's result.
  Native engine tools (shell, file read/write, web, images) are removed by the locked configuration
  (agy chat agent with `tools: []` and deny rules; Codex shell, web and image features off). Neither
  CLI can list its effective tools before input (spike, 21 Dec 2026), so the adapter enforces at
  runtime instead: any tool use other than an `imt` relay call ends the session (`agy_failed`).
- agy: `agy -p --output-format stream-json --input-format stream-json` with the relay as its only
  MCP server and the locked permissions; a per-session working folder outside job cleanup.
- Codex: `codex exec --json` (or app-server, decided by the spike) with the relay as its only
  `mcp_servers` entry, ChatGPT login, `web_search="disabled"`, shell/image features off, read-only
  sandbox, ephemeral; per-session folder outside job cleanup.
- Job cleanup and status probes never touch chat session folders; the shared CLI home is only
  rewritten when no chat session is open.
- If the spike shows one engine cannot meet this contract, that engine's `open` returns
  `{ "error": "agy_failed" }` permanently (feature flag `CHAT_ENABLED=0`) and the app falls back
  per the rules.

## App rules (app side)

- In-house project, source `agy`, Assistant on and person allowed: open agy; on a refusal from
  `open` (any code above) open Codex; if both refuse, "AI unavailable right now". Never a key.
- Once a `step` has been sent, no engine switch for that turn (no replay).
- Each tool call is run by the app exactly as today (`runTool`, role/skill checks, cache, 4 calls,
  `remaining`, one plan). Pass 8 sends `final: true`.
- Usage rows per model: `agy/<model>` or `agy/codex-<model>`, funding `agy`, cost 0; tokens count
  against the in-house Assistant monthly token cap.
