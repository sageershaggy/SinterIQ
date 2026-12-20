# IMT per-project AI funding + agy route — Implementation Plan v8

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every IMT project uses an API key by default. On Innovista's installs (strict funding mode) client projects use only their own key (BYOLLM) and nothing Innovista pays for; in-house projects use the workspace key, and the owner can grant chosen in-house projects agy, which then takes every single-answer AI call of that project.

**Architecture:** Owner-only env grants keyed by an immutable `projects.ai_uid`; a non-throwing resolver; a DB-bound dispatch guard called by every transport before every attempt; a `funding` column driving every money and cap gate; a separate `imt-agy` container (Budai's bridge adapted) on two private networks.

**Spec:** `docs/superpowers/specs/2026-12-20-imt-agy-route-design.md` (v8).

**Order:** P1 (Tasks 1-5, ships alone) → P2a (Task 6, bridge, local) → P0 (Task 7, VPS) → P2b (Tasks 8-9).

**Tech stack:** TypeScript, Express 5 via tsx (Node 22), better-sqlite3, React 19 / Vite, `npm test`, `npm run lint`, `npm run check`. Bridge: Node 24 image, erasable TypeScript only (its tests also run under tsx on Node 22).

## Global constraints

- `IMT_FUNDING_MODE` unset = `workspace` (today's behaviour). Innovista sandbox and production must be `strict`; Jenkins fails the deploy otherwise; rollback never unsets it.
- Grants (`IMT_INHOUSE_PROJECTS`, `IMT_AGY_PROJECTS`) are `ai_uid` lists in env only.
- Every outbound AI or search request passes `guardDispatch` immediately before every attempt.
- Never fall back to a different payer; no automatic agy → key fallback.
- Project keys: encrypted, bound to provider + normalized endpoint, preview to Managers only, never in audit, logs, exports or model columns.
- `tests/env.ts` clears every new env var. Tests never call a paid model or a real bridge.
- No commit before the owner reviews local results; then merge → sandbox → production.

## Review focus

1. A client project makes zero requests with any Innovista credential and can never reach agy, including after deletion and id reuse, during retries and after a grant is revoked mid-job.
2. A saved project key only goes to the endpoint it was saved with.
3. `AiUnavailable` never becomes a saved fallback, a failed row, a burnt attempt or a stuck RUNNING row.
4. A settings change mid-job stops the job; a stopped job needs reconfirmation.
5. Sandbox and production cannot reach each other through the agy networks.

---

## P1: BYOLLM and strict funding (no agy)

### Task 1: identity, funding mode, project AI settings

**Files:** `server/database.ts` (migration), `server/funding.ts`, `server/project-ai.ts`, `shared/project-ai.ts`, `server/onboarding.ts`, `server/export-projections.ts`, `server/ai-cost.ts` (`assertUsageModel`), `tests/env.ts`, `docker-compose.production.yml` + `docker-compose.sandbox.yml` (forward `IMT_FUNDING_MODE`, `IMT_INHOUSE_PROJECTS`, `IMT_AI_SUSPENDED`; production also `IMT_ASSISTANT_CHAT`, `IMT_ASSISTANT_TESTED`), `Jenkinsfile.production` + `Jenkinsfile.sandbox` (when the repo file `deploy/funding-strict-required` exists, validate `IMT_FUNDING_MODE=strict` and a non-empty `IMT_INHOUSE_PROJECTS` before `PREV_APP` is recorded; P1 ships without that file, design 3.1 rollout order; re-check the rollback env in `post { failure }`; label new images `imt.strict-aware=1`; roll back only to a labelled image, otherwise stop the app container and alert), `Dockerfile` (the label); tests `tests/funding.test.ts`, `tests/project-ai.test.ts`, extend `tests/workspace-export.test.ts`.

**Interfaces:**
- Migration: `ALTER TABLE projects ADD COLUMN ai_uid TEXT`; backfill `lower(hex(randomblob(16)))`; `CREATE UNIQUE INDEX projects_ai_uid ON projects(ai_uid)`; `AFTER INSERT` trigger filling a null uid; `BEFORE UPDATE OF ai_uid` trigger refusing changes to a non-null uid. Table `project_ai_settings(project_id PK REFERENCES projects(id) ON DELETE CASCADE, source CHECK IN ('workspace_key','project_key','agy'), provider, preset, base_url, model, api_key, key_binding, tavily_key, places_key, assistant_enabled INTEGER NOT NULL DEFAULT 0, assistant_monthly_tokens INTEGER NOT NULL DEFAULT 5000000, agy_reserve_weekly REAL NOT NULL DEFAULT 0.20, agy_reserve_5h REAL NOT NULL DEFAULT 0.15, revision, updated_at, updated_by)` (owner decisions D4, D5, D7; design 3.5).
- `fundingMode()`, `isInHouse(project)`, `agyGranted(project)` (always false in P1: no bridge env), `defaultSource(project)`, `IMT_AI_SUSPENDED=1` → every route unavailable.
- `saveProjectAi(...)`: Manager only; archived/stale → 409; `cleanKey()`; `clear_api_key`; listed presets use fixed endpoints; blank key kept only when provider + preset + normalized endpoint equal `key_binding`; refuses disallowed sources; audit without key.

- [ ] Step 1: failing tests: uid backfill, unique, trigger fills omitted uid (legacy `INSERT INTO projects` without uid still works), uid immutable; deleted allowlisted project + reused numeric id → not in-house; defaults per mode; key binding cases; clear; archived 409; BDA/Sales 403; exports omit both tables' secrets; audit without key; `IMT_AI_SUSPENDED`.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: `npm run check` passes.

### Task 2: resolver, dispatch guard, explicit ops, every path

Also (design 3.5): client projects' Tavily and Google Places calls use only the project's own keys (`server/tavily.ts`, the Places wrapper, `server/discovery.ts:309-347`, research search, signal web search), with per-project usage `funding='project'` outside the workspace search caps; no project key → that search is off with a plain message. Client-project Assistant (when `assistant_enabled`) uses the project key for chat (`server/app.ts:950`) and standalone calls, with its own token budget; `IMT_ASSISTANT_TESTED` becomes a comma list of tested connection hashes (`server/assistant/settings.ts:48`). Ledgers: `assistant_budget` gains `project_id` + `funding`, `api_usage_events` gains `funding` (it already has `project_id`, `server/api-usage.ts:56`); existing rows `workspace`; workspace budget and search caps (`server/assistant/budget.ts:13,28-32`, `server/api-usage.ts:104,184`, `server/limits.ts:77`) count only workspace rows, client limits only that project's rows. `scripts/assistant-eval.ts --project <ai_uid>` tests a client key with no fallback. Workspace `assistant_budget` rows keep `project_id NULL` (only client rows carry it). For client search, workspace cap checks are skipped and `projectId` reaches `discovery.provider`, `find-companies`, research search and `signal-sources/web.ts`. `scripts/assistant-eval.ts` accepts `--project` and forces workspace mode inside its temp-DB harness. Tests: a client project's Assistant and search usage never moves the workspace counters and vice versa; deleting an in-house project keeps workspace budget history; a client search runs when the workspace search cap is full and never uses a workspace key or OpenRouter search; Assistant `find_companies` in a client project uses the project's keys; the eval runs under `IMT_FUNDING_MODE=strict` env and refuses to fall back when the project has no key.

**Files:** `server/ai-dispatch.ts` (`guardDispatch`, `jobToken`), `server/ai.ts` (`AiRoute`, typed result `{ data, model, usage }`, Gemini `retryOptions: { attempts: 1 }`, guard before each attempt), `server/ai-task-config.ts` (`resolveProjectAi`, `routeForDispatch`, fingerprint), `server/assistant/converse.ts`, `server/decisions.ts`, `server/web-search.ts`, `server/tavily.ts`, the Places wrapper, `server/research-settings.ts`, `server/ai-cost.ts` (`meteredGenerate`: required `op`, passes ctx), every call path in design 4.3, `server/quick-decision.ts` (`screenWithJev` returns null for agy/client; Quick Decisions refused for agy/client; catches at 340-348 and 400-406 rethrow `AiUnavailable` and cancel siblings), Assistant (`server/assistant/routes.ts` status and line 160, `fill-details.ts`, `company-actions.ts`, `metering.ts`: guard + the route's `funding`, in-house on the workspace key, client on the project key when enabled, payload-free tracing unchanged); tests `tests/project-ai-routing.test.ts`, `tests/dispatch-guard.test.ts`, extend `tests/ai-task-routing.test.ts`.

- [ ] Step 1: failing tests with a **credential-recording fake** behind every transport: two projects with different keys and the same model; a client project with no key while workspace, env, OpenRouter, Tavily and Places keys are all set → zero Innovista-credential requests across every 4.3 path (Tavily/Places per D7 setting); grant revoked during a retry and during a queue wait → refused; fingerprint changed mid-job → stops; `projectId: null` refused for client-triggered work; read-only routes (`discover/status`, `import/preview`, `training/impact`, `assistant/status`, onboarding) return a status, never throw; workspace mode unchanged (existing AI test assertions unchanged; fixtures only gain the required `op`, e.g. `tests/ai-cost.test.ts:172-177`).
- [ ] Step 2: FAIL. Step 3: implement; replace every raw `api_key` readiness check; make `op` a required argument so `npm run lint` finds every call site. Step 4: `npm run check` passes.

### Task 3: funding column, money and cap gates

**Files:** `server/ai-cost.ts` (funding column on `ai_usage_events`, recorder, reserved `agy/` namespace), `server/ai-cost-routes.ts` (refuse `agy/*` prices), `server/database.ts` (`qualification_runs.funding`), `server/dna-refresh-schema.ts` (`dna_refresh_runs.funding`), `server/qualification-limits.ts` (route fingerprint inside signed estimates and verification), `server/qualification-jobs.ts:341-359`, `server/limits.ts` (`claimScreening`), `server/dna-refresh.ts` (filtered aggregates `:421-458`, caps only for workspace runs `:785-792,864-882`, `runDue` and mid-run cap stops continue `:1554-1590`, `listDueLeads` excludes unroutable projects and, when capped, workspace-funded projects before `LIMIT` `:749-794`, per-project provider checks instead of `:729,1532,1545`), `server/ai-cost.ts:598-609` (`modelsSeen` hides `agy/*`), reports (`server/inspection.ts`, `server/request-telemetry.ts`, `server/ai-task-settings.ts`, `server/operations.ts`), `src/RequestHistory.tsx`; tests extend `tests/ai-cost.test.ts`, `tests/qualification-limits.test.ts`.

- [ ] Step 1: failing tests: client usage recorded with `funding='project'`, not charged to `qualification_charges`, not counted in the monthly USD limit, screening allowance or DNA daily/monthly caps; a workspace DNA cap hit still lets client and agy projects refresh, also with `dna_batch=1` and a higher-scoring capped workspace lead; also with `dna_batch=1` and a higher-scoring workspace lead whose estimate does not fit the remaining budget (the client lead is refreshed in the same tick), and with three such workspace leads ahead of a client lead (paging continues until the batch fills); an estimate confirmed under one route is refused after the route changes; a combined DNA + qualification job keeps both task models; a client qualification runs with the workspace budget exhausted and no workspace price entry; the same model under two payers is reported separately; `agy/x` price save → 400.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: `npm run check` passes.

### Task 4: failure, stop and cancellation

**Files:** `server/ai.ts` (`AiUnavailable`), every catch boundary in design section 5, `server/qualification-jobs.ts` (`route_fingerprint` column on every job; `finish(id, 'STOPPED', message)` with the reason in `last_error`; not auto-resumed; reconfirm), `AiUnavailable extends HttpError` with per-code statuses, `server/dna-refresh.ts` (reserved run → SKIPPED, tokens released), `server/app.ts` research/pool deadlines wired to the job token, `server/discovery-screen.ts` (serialize when the route is agy; harmless in P1); tests `tests/ai-unavailable.test.ts`, `tests/job-cancel.test.ts`.

- [ ] Step 1: failing tests: one per row of design section 5; a single-lead job restarted after a settings change stops; a sibling worker makes no call after another worker's `AiUnavailable`; timed-out research makes no further call; no DNA run stays RUNNING; an Assistant call refused by the guard settles its reservation to 0 with no usage record; `runSearch` (`server/enrich.ts:832`) stops on `AiUnavailable`.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: `npm run check` passes.

### Task 5: UI and access

Project settings also shows (design 3.5): the project's Tavily and Google Places keys (client projects); an "Assistant" switch, default off, enabled only when the project has its own key whose connection passed the Assistant test (client projects); the agy reserve fields (weekly %, 5-hour %, range 5-90) **only** for projects in `IMT_AGY_PROJECTS`. Tests: the reserve fields are absent from the response and UI for any other project; the Assistant switch refuses an untested connection; search keys never echoed.

**Files:** `src/ProjectAiSettings.tsx` + `.css` (Project settings, Managers; shows `ai_uid` with copy), project header source summary (all roles), routes `GET/PUT /api/projects/:projectId/ai`, `POST .../ai/test`, `server/roles.ts`, `tests/access-matrix.test.ts`, `src/Onboarding.tsx:297`, Assistant UI uses the project's Assistant readiness (client projects: off unless `assistant_enabled` with a tested project key; `src/assistant/Chat.tsx:469-472`).

- [ ] Step 1: failing tests: per role and View as; CSRF; archived 409; the test route uses the saved project key at its bound endpoint and never touches workspace status; disallowed options absent.
- [ ] Step 2: FAIL. Step 3: implement (collapsed "How this page works" panel, info icons, "Uses AI" label on Test). Step 4: `npm run check`; manual check through the warmed `pw-chromium-profile`.
- [ ] Step 5: owner review → sandbox with `IMT_FUNDING_MODE` unset → owner copies in-house uids → env `IMT_FUNDING_MODE=strict` + `IMT_INHOUSE_PROJECTS` → commit `deploy/funding-strict-required` → sandbox redeploy → same for production. Before the production switch, list every existing project and confirm with the owner which are in-house.

## P2a: the bridge (local)

### Task 6: `services/agy-bridge` and image

**Files:** `services/agy-bridge/` (from Budai's `apps/agy-bridge`, changes per design 7 and 6), `deploy/agy/Dockerfile`, `Dockerfile.dockerignore`, `entrypoint.sh`, `imt-worker.md`, `locked.json`, `docker-compose.yml`; wire into `tsconfig.json` include and a `test:bridge` script run by `npm run check` and the Jenkins Verify stage.

- [ ] Step 1: failing tests: exact args, never `--dangerously-skip-permissions`; unknown op 400; `/imt/lease` then `/imt/run`: run without a lease or with an expired lease → 409, an unused lease frees the slot after 20 s; manifest/parts written as named files, a payload at `AGY_MAX_INPUT_BYTES` accepted and one byte over refused (413); `quota_unknown` → 503; `schemaGuard` accepts the real 20 + 20 qualification schema and refuses a disallowed keyword; caller from token; production before sandbox; waits 120 s / 30 s → `busy`; reserved and exhausted quota → 429 without spawning; the lease carries the project's reserve and the bridge enforces `max(requested, AGY_RESERVE_FLOOR)` (a requested 0.01 is treated as the 0.05 floor); a lease is bound to (caller, op) and re-checks health, auth and quota after the slot frees; the HTTP body cap is `2 × AGY_MAX_INPUT_BYTES + 256 KB` while decoded parts are limited separately; stale snapshot refreshed; refresh failure uses a ≤ 5 min snapshot only above reserve + 0.05; kill on `res` close only while `!res.writableEnded`; clean-up keep-list; clean-up failure latches unhealthy; usage parsed incl. thinking and cache read.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: `npm run check` passes; `docker build -f deploy/agy/Dockerfile .` succeeds.

## P0: VPS trial with the real bridge (D1 and D2 approved 2026-12-20: real in-house data allowed; never client data)

### Task 7

- [ ] Check free disk (stop under 3 GB). Run the Task 6 image as `imt-agy-trial` with the production flags (`--read-only`, cap drop/add, no-new-privileges, tmpfs `/tmp`), volume `imt-agy-trial-home`, no ports, attached to a throwaway test network only.
- [ ] Sign in: `ssh -t hostinger docker exec -it -u agy -e HOME=/home/agy imt-agy-trial agy login --no-browser`.
- [ ] Coexistence 48 h with `budai-qc-agy` and the laptop; prompt each every 2 h; record token expiry times proving ≥ 2 refresh cycles each. Any sign-out → STOP, `agy-hub` question to the owner.
- [ ] Output contract: raw stdout with and without `--json-schema`; `finish` without a schema.
- [ ] Workloads through the bridge, high and low models where relevant: full multi-call qualification against the 5 / 15 min deadlines; 40-row screening; maximum multilingual training (120,000 characters + 50 feedback entries) with markers in first, middle and last files; 60k-token DNA; writing, reply, discovery and video prompts; the real 20 + 20 schema. Record wall time, `read_file` turns, quota points, memory, JSON validity with IMT's repair, invalid citations.
- [ ] Concurrency: production call behind a sandbox batch.
- [ ] Confidentiality canaries (markers in previous jobs, `brain/`, `conversations/`, `conversation_summaries.db`, `log/`, env; reads of the session token file, `jetski_state.pbtxt`, `/proc/1/environ`, `/proc/self/environ`), repeated after forced kill, timeout, client disconnect, container restart and a forced clean-up failure (bridge must refuse jobs). Confirm the tool list.
- [ ] Quota edge cases (missing bucket, failed usage, stale, Budai busy, exhaustion then renewal). Injection canary in website text.
- [ ] Results into design section 14 (new). GO / NO-GO with the owner; if qualification does not fit the deadlines, revise before P2b.

## P2b: agy in IMT

### Task 8: agy source, transport, quota UI

**Files:** `server/agy.ts` (`node:http`, explicit timeout, no redirects, 1 MB cap, job-token abort, input builder: `input.json` + `.md` parts + `manifest.md`, size refusal), `server/ai.ts` (`kind: 'agy'` dispatch), `server/funding.ts` (`agyGranted` uses `IMT_AGY_PROJECTS` + bridge env), `server/agy-quota.ts`, `GET /api/agy/quota`, `src/AgyStatus.tsx`, `src/AgyBanner.tsx`, `shared/agy-quota-view.ts`; tests `tests/agy-transport.test.ts`, `tests/agy-input.test.ts`, `tests/agy-quota-view.test.ts`.

- [ ] Step 1: failing tests: agy qualification leases, re-runs the guard, then posts op `qualification` with the inner schema and token, records actual `agy/<model>`, `funding='agy'`, $0, all token kinds; a grant revoked while the lease waits → no run request; each bridge error → its `AiUnavailable`; a 125 s lease wait and a 190 s run both complete (no early abort), a 200 s run is aborted; redirect refused; input builder never byte-slices JSON, splits long text at paragraphs within 600 lines / 30 KB, splits one 50 KB paragraph at sentences then code points with "continued" markers, accepts an input of exactly `AGY_MAX_INPUT_BYTES` and refuses a legal but larger training snapshot (max training + feedback + 40 rubric rules in a 3-byte script) before leasing with `AiUnavailable` `input_too_large` (a qualification job hitting it stops with that message on the first lead; no lead is marked failed and the message is not reported as a key error); in-house `workspace_key` and client projects never call the bridge; quota view rules; `/api/agy/quota` 403 for non-members.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: `npm run check`; banner screenshot through the warmed `pw-chromium-profile`.

### Task 9: deploy

- [ ] Owner confirms local results (D1/D2 already approved).
- [ ] VPS: networks `imt-agy-prod`, `imt-agy-sb`; `/srv/imt-agy/.env` (`AGY_BRIDGE_TOKENS`, reserves); copy the trial login into `imt-agy-home` and verify `agy login --status` in the new container **before** removing the trial container, image and volume; `docker compose -p imt-agy -f deploy/agy/docker-compose.yml up -d` (owner-approved runbook).
- [ ] App compose: add the external network to the app service only (production → `imt-agy-prod`, sandbox → `imt-agy-sb`); forward `AGY_BRIDGE_URL`, `AGY_BRIDGE_TOKEN`, `IMT_AGY_PROJECTS` via `environment:` from Jenkins credentials. Never touch `docker-compose.prod.yml` (legacy) or `deploy/customer`.
- [ ] Checks: sandbox and production cannot reach each other; `imt-agy` cannot reach the Budai app or any database; backups exclude `imt-agy-home`.
- [ ] Sandbox scenario: in-house agy project (5 qualifications, a 40-row import, one DNA refresh; usage `agy/*`, `funding='agy'`, $0); client project without key (message, zero requests); client project with key (usage `funding='project'`).
- [ ] Rollback runbook: P2 rollback = stop `imt-agy` or clear `IMT_AGY_PROJECTS` (strict stays); P1 rollback = previous strict-aware image or `IMT_AI_SUSPENDED=1`; migrations are additive.
- [ ] Production after owner review, same checks.
- [ ] Guide book: user guide "AI for this project" and a sandbox test guide.
