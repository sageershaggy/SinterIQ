# Assistant on agy and Codex (P3): live chat for in-house projects

Status: v3, owner decisions taken 21 Dec 2026 (section 6). v2: Claude draft v1, reviewed by Codex and agy separately on 21 Dec 2026; their findings are
folded in below). Builds on `2026-12-20-imt-agy-route-design.md` (D10 named this P3) and the Codex
fallback shipped in `f11d158`.

## 1. Goal and scope

- In-house projects on the `agy` source run Assistant chat on a subscription engine instead of the
  workspace API key. Client projects keep their own key (D4). Workspace-mode installs unchanged.
- Live feel: acknowledgement within 1 s, a visible step per tool, the answer streaming in.
- Fail closed: an in-house `agy` project never uses a paid key for chat, including when no engine
  is tested or both refuse (consistent with D6).

## 2. Facts (measured on production and checked in code)

- `codex exec`: 3.3-3.8 s for a one-word reply, about 9,100 input tokens of Codex instructions per
  call, no text streaming, no function calling. Too slow for a multi-pass chat turn.
- `codex app-server` 0.178.0 (experimental): long-lived JSON-RPC, `thread/start` with
  `baseInstructions`, `item/agentMessage/delta` streaming, dynamic tools via `item/tool/call`
  requests, which need capability negotiation. Behaviour under the ChatGPT login is unproven.
- agy stream-json: multi-turn stdin, but no native tools; short answers may arrive as one event.
- Today the Assistant is held on the paid key in five places: `ai-dispatch.ts:189`, `app.ts:1013`,
  `agy.ts:153`, `assistant/settings.ts:112-115`, and metering's model check (`metering.ts:58`).
- The bridge wipes every job folder and the CLI home after each job and health probe
  (`services/agy-bridge/server.ts:179-221`), so a concurrent chat session would lose its state.
- Some answers are rewritten or refused after generation (`turn.ts:165-232`, `305-312`), so raw
  token streaming can disclose text the app would reject.

## 3. Decisions taken from the reviews

1. **agy first, Codex as fallback, for chat too (owner, overriding both reviewers' "Codex only").**
   Neither engine emulates tool calls in prompt text: each bridge runs a small local stdio **MCP
   relay** that both CLIs support natively (`agy mcp`, Codex `mcp_servers`). The relay declares
   the IMT tools; a tool call reaching it ends the current step with a `tool_calls` event, and the
   app's result is returned through it. Tool results stay in the MCP tool-result channel, never in
   user text. This replaces the experimental Codex dynamic tools; the spike (B0) must prove it on
   both engines, and only the engine that passes is enabled.
2. **Live UX is built first and on every route**, independent of the engine, so the SSE plumbing,
   Stop and idempotency are proven on the known-good API route before the experimental engine.
3. **Fresh ephemeral Codex thread per IMT turn**; history is passed the way `threads.ts` allows
   today; engine state is never reused between turns or for isolated calls.
4. **Fallback only on definitive pre-dispatch refusal** (lease refused, signed out, unreachable
   before the step was sent). Never replay after a model call has run. No paid fallback.
5. **Isolated Assistant calls** (coach, email prep, brief, fill details) stay one-shot JSON and go
   through the existing job route (`exec`, batch queue), never the chat lane. Their output is
   buffered and validated as today.

## 4. Design

### 4.1 Phase A: live chat on any route (no change to who pays)

- `POST /assistant/messages` with `Accept: text/event-stream` and a client turn id
  (`client_turn_id`, stored with the turn, unique per account and project). Events: `ack`
  (immediately), `step` (per tool: started, cached, refused, done; tool name label only, no
  arguments), `delta`, `final` (the committed message, links and plan), `error`, `cancelled`.
  Without the header the route is unchanged.
- Safe streaming rule: only ordinary chat answers stream. Deltas pass through a holdback filter
  that stops releasing text at the first citation-like or JSON-like marker and redacts
  secret-shaped strings across chunk boundaries; the remainder comes only in `final` after the
  existing validation. Isolated skills (coach, email, brief) send steps only, then `final`.
- `converse.ts` gains `stream: true` for OpenAI-compatible providers.
- One `AbortSignal` from the request (`res.on('close')`) reaches admission, every model call and
  tool run; the 60 s deadline aborts the provider call rather than racing it.
- Finalisation is shared: quality metrics (`assistant-quality.ts:679-744`), telemetry status, and
  the active-turn lock release happen there for JSON and SSE alike.
- Client (`src/api.ts`, `src/assistant/Chat.tsx`): fetch-stream reader with the existing CSRF and
  session-expiry handling; the question renders at once; provisional text is replaced by `final`;
  Stop aborts; after a lost connection the client asks `GET .../turns/:client_turn_id` instead of
  resending. Nginx: `X-Accel-Buffering: no` and no gzip on this response.

### 4.2 Phase B: Codex chat lane (in-house `agy` projects)

- Engines: agy (`--input-format/--output-format stream-json`, the relay as its only tool source,
  built-in tools denied and checked in the init event) first; Codex (`exec` or app-server, the
  relay as its only MCP server, shell, web and image off) as fallback.
- Bridge chat endpoints on the existing networks and tokens: `open`, `step` (NDJSON stream),
  `cancel`, `close`. Opaque random session handle bound to caller, engine and IMT turn; one
  in-flight step; monotonic step numbers; ownership checked on every call.
- Step state machine: the bridge collects every `item/tool/call` the model issues until it waits,
  returns them together as one `tool_calls` event (one IMT pass), queues late requests, and maps
  RPC ids to call ids. The final pass is sent with tools disabled by instruction and any tool call
  on it is refused. Output allowlist: text deltas, tool calls, usage, terminal status.
- Isolation inside the bridge: chat sessions get their own runtime folders, outside the job
  cleanup; job cleanup and probes never touch them; the app-server process is restarted only when
  no chat is open. Locked config as for jobs (ChatGPT login only; shell, web, image tools off).
- Slots per caller: production 1, sandbox 1 to start (raise after a load test); memory limit
  reviewed after the spike (today 1 GB).
- Quota: the Codex 15-minute cooldown after a usage-limit refusal applies to chat too.
- App: `server/assistant/live.ts` implements the same transport contract; the route resolution
  becomes one Assistant contract (readiness, dispatch funding `agy`, metering, fingerprint
  checks) replacing the five hard blocks. Metering reserves before each dispatch, settles once,
  keeps the reservation on an ambiguous failure, and records usage per engine attempt
  (`agy/codex-<model>`, funding `agy`, $0). In-house chat tokens still count against the
  workspace Assistant monthly token cap.
- Quality gate: engine identity key `codex-app-server:<model>:<protocol version>:<testVersion>`;
  `scripts/assistant-eval.ts --engine codex` runs the question set through the real bridge with
  made-up data; the Manager switch reads engine readiness, not API readiness.

### 4.3 Who may use the Assistant (owner, 21 Dec 2026)

- The Manager chooses which team members of a project may use the Assistant. New table
  `assistant_members(project_id, account_id, added_by, added_at)`; Managers always may; others
  only when ticked. Checked on status, on every message and on every Confirm (with `liveAccess`),
  so removing a person stops their next step. UI: a member checklist in the project's AI
  settings next to the Assistant switch, with the page help panel and an info icon.
- When the Assistant is on in an in-house project whose source is agy, chat uses agy, then Codex,
  then "AI unavailable right now". Client projects keep their own key.

## 5. Plan and estimate

| Step | Work | Who | Time |
| --- | --- | --- | --- |
| A | Live chat UX on the current route (4.1) with tests | Claude (server), agy draft (UI), Codex review | 1.5 days |
| B0 | Spike gate on the VPS, made-up data: Codex app-server with baseInstructions, several dynamic tools, parallel calls, tool-free last pass, cancel during inference and during tool wait, usage after failure, two callers interleaved, batch job running alongside, first delta through nginx | Claude | 0.5 day |
| B | Bridge chat lane (Codex) and app transport, metering, gate (4.2) | Codex (bridge), Claude (app) | 2-2.5 days |
| C | Eval, sandbox, production outside team hours (bridges restarted one at a time, no job running), fresh full review by Codex and Claude, team guide | all | 1 day |

Total about 5-5.5 working days. A is useful on its own and ships first. If B0 fails, B stops and
the owner decides (chat stays on the key with live UX, or wait for a stable Codex protocol).

## 6. Owner decisions (answered 21 Dec 2026)

- **Q1 Engine for chat:** agy first, then Codex as fallback.
- **Q2 Neither available:** "AI unavailable right now", never the paid key. Yes.
- **Q3 Capacity:** one live chat per caller at a time to start. Yes.
- **Q4 Build phase B:** yes, A then B.
- **Q5 Access:** the Manager picks who may use the Assistant (4.3).

Background for Q4: agy estimates the paid route at roughly $15-35 a month on
  `gpt-6-sol` for a team of up to six (about $2 on `gpt-6-luna`); there is no real usage data
  yet. Phase B saves that, costs about 3.5 days and depends on an experimental Codex protocol.
  Options: A then B (subscription chat), or A only and revisit B after a month of real usage.
