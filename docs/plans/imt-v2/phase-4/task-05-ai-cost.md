# Task 4.5: AI cost per image, video and script

**Phase:** 4 · **Depends on:** none (4.1 and 4.2 depend on this) · **Size:** M (2–3 days)
**Implementer:** Claude (the metered wrapper will later sit on every AI call, so it is shared plumbing)
**Plan:** [plan.md](../plan.md) §5 Phase 4, task 4.5

## Why
Serves the Manager's weekly review: "what did the image, the video and the script cost us per
company". Afterwards the Manager sees tokens and money by feature, and a per-company cost on the
company page.

## What exists today
- **Only qualification runs are metered.** `qualification_runs` has `input_tokens` and
  `output_tokens` (`server/ai-usage-schema.ts:7-10`), filled by a wrapper inside the lead
  qualification route (`server/app.ts:2128-2137`, `meteredGenerate`). The only read of it is
  `GET /api/projects/:projectId/usage` (`server/app.ts:1032-1045`), which sums `qualification_runs`
  and returns `{ days, runs, input_tokens, output_tokens }`; the UI line is `ProjectUsage` in
  `src/App.tsx:843-878`.
- **Every other AI call is unmetered.** `callAi` is passed to compose, funnels, mailbox, import
  screening and training (`server/app.ts:408, 426, 433, 592, 676, 738, 748, 828, 1318, 1536`,
  `server/mailbox.ts:81`). The provider hook exists: `GenerateOptions.onUsage`
  (`server/ai.ts:115-135`), called for Gemini at `server/ai.ts:162` and for OpenAI-compatible hosts at `server/ai.ts:272`.
  When the host sends no counts, `onUsage` is simply not called.
- **`api_usage_events` is about discovery and search, not AI tokens.** Its `provider` CHECK is
  `('tavily','google_places','openrouter_web')` and its `action` CHECK is
  `('discovery','lead_research','signals','test')` (`server/api-usage.ts:52-53`). Adding an AI
  provider there would need a table rebuild (see `widenCallLog`, `server/crm-schema.ts:51-95`),
  so this task does not touch it.
- Caps for those providers are in `settings` as `api_cap_<provider>` (`server/api-usage.ts:73-87`).
- The model name is on the config: `getAiConfig(db, secrets)` returns `{ provider, model, ... }`
  (`server/ai.ts:56-98`).

## What changes

### Data
New table, additive, created in a new `installAiCostSchema(db)` called from `openDatabase` next to
`installAiUsageSchema` (`server/database.ts:170-195`):

```sql
CREATE TABLE IF NOT EXISTS ai_usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,                       -- 'YYYY-MM' UTC, same as currentUsageMonth()
  feature TEXT NOT NULL CHECK(feature IN ('video_script','company_image','video','other')),
  project_id INTEGER REFERENCES projects(id),
  lead_id INTEGER REFERENCES leads(id),
  provider TEXT NOT NULL DEFAULT '',         -- 'gemini' | 'openai_compatible' | '' for local work
  model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER,                      -- NULL when the host did not report counts
  output_tokens INTEGER,
  units INTEGER NOT NULL DEFAULT 1,          -- 1 image, 1 script, 1 video
  cost_micros INTEGER,                       -- millionths of USD; NULL when no price is known
  cost_source TEXT NOT NULL DEFAULT 'none'
    CHECK(cost_source IN ('none','price_table','manual')),
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_usage_project_month ON ai_usage_events(project_id, month, feature);
CREATE INDEX IF NOT EXISTS ai_usage_lead ON ai_usage_events(project_id, lead_id);
```

`CHECK(feature IN ...)` is a list this phase owns. A new feature later means a table rebuild, so
`'other'` exists for Phase 6 to use until that task widens it the way `widenCallLog` does.

A price table lives in `settings` (single install, `server/database.ts:66`), key `ai_price_table`,
a JSON object keyed by model name: `{"gemini-2.5-flash":{"in_per_m":0.30,"out_per_m":2.50}}` (USD per
million tokens). **No default prices are shipped**: they change, and a stale number is worse than
none. Without an entry the cost is NULL and the screen shows tokens only.

### Server
- New `server/ai-cost.ts`:
  - `recordAiUsage(db, event)` inserts one row. `cost_micros` =
    `round((input * in_per_m + output * out_per_m))` when both counts and a price exist, else NULL.
  - `meteredGenerate(db, base: Generate, ctx: { feature; projectId; leadId?; actor })` returns a
    `Generate` that wraps `base`, collects `onUsage` (summing repeated calls, as
    `server/app.ts:2128-2137` does), and records one event when the call ends, success or failure
    (a failed call that reported tokens still cost money). It never records prompt or output text.
  - `costForLead(db, projectId, leadId)` and `costByFeature(db, projectId | null, month)`.
- Routes (new file `server/ai-cost-routes.ts`, installed from `server/app.ts` beside
  `installApiUsageRoutes`, `server/app.ts:2428`):

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/settings/ai-cost?month=YYYY-MM` | `adminOnly` (Manager) | 200 `{ month, by_feature:[{feature, events, units, input_tokens, output_tokens, cost_usd \| null}], by_project:[...] }`; 400 bad month |
| `GET /api/settings/ai-cost/prices` | `adminOnly` | 200 `{ prices }` |
| `PUT /api/settings/ai-cost/prices` | `adminOnly` | 200; 400 for a negative or non-numeric price, more than 50 models, a model name over 120 characters; audited as `settings.ai_prices_updated` without values in the detail |
| `GET /api/projects/:projectId/leads/:leadId/ai-cost` | project member of any role, `getProject` then lead lookup in that project (404 otherwise) | 200 `{ events, cost_usd \| null }` |
| `POST /api/projects/:projectId/leads/:leadId/video/cost` | Manager or the lead's owner | 200; 400 for a negative or over 10,000 value; 404 wrong project; records `feature='video'`, `cost_source='manual'`. Used by 4.2 when a person says what the video cost |

- Extend `GET /api/projects/:projectId/usage` (`server/app.ts:1032`): keep its three existing
  fields exactly (the UI at `src/App.tsx:843` reads them), add `by_feature` from
  `ai_usage_events` for the same cutoff. Qualification runs stay in `qualification_runs`; they are
  **not** copied into the new table, so nothing is counted twice. The Manager screen adds a
  `qualification` row built from `qualification_runs` for the same month so the total is complete.
- Wire the first callers: 4.2's script generation uses `meteredGenerate`. 4.1 calls
  `recordAiUsage` directly with `provider:''`, `model:'resvg'`, tokens NULL, `units:1`,
  `cost_micros:0`, `cost_source:'none'` (local work, no AI cost, still counted).
- Phase 6 task 6.3 puts the wrapper on the remaining callers; this task does not touch them.

### UI
- `src/Settings.tsx` Data & AI area (gap plan §4): a panel "AI cost" with a month picker, a table
  of features (Script, Image, Video, Qualification) with count, tokens and cost, and a prices
  editor ("Price per million tokens, in US dollars. Leave blank if unknown."). A blank cost shows
  "Not priced".
- Company page, Outreach tab (3.4): one line "AI cost for this company: $0.03 (script 1, image 1,
  video 0)". Wording when unpriced: "AI cost for this company: tokens only (4,210 in, 880 out)".
- Mock-up: no screen exists for it; keep to the existing Settings panel style.

### Access rules
- Cost tables are Manager-only. The per-company line is visible to anyone who can open the company.
- Invariant to add to `AGENTS.md`: "AI usage is recorded in `ai_usage_events` by feature, project and
  lead, never with prompt or output text. A missing price leaves the cost blank, never zero. A cost
  row never changes a qualification, score or decision."

## Tests (write these first)
In `tests/ai-cost.test.ts` (uses the `createApp({ dataDir, generate })` pattern of
`tests/ai-usage.test.ts`):
1. The wrapper records one row with summed tokens when the fake `generate` calls `onUsage` twice.
2. A fake that never calls `onUsage` records a row with NULL tokens and NULL cost.
3. A call that throws still records a row (feature, no text) and rethrows the same error.
4. With a price entry for the model, `cost_micros` equals the hand-computed value; without it, NULL
   and `cost_source='none'`.
5. `PUT prices`: 403 for a researcher and for a sales account; 400 for `in_per_m: -1`; 200 for a
   good table; the audit row exists and its detail contains no number.
6. `GET /api/settings/ai-cost`: 403 for researcher and sales; 200 for admin; `by_feature` groups
   correctly across two projects; `month=2026-13` answers 400.
7. `GET .../leads/:leadId/ai-cost`: 404 for a lead of another project; 404 for a project the
   researcher is not assigned to; 200 for a member.
8. `GET /api/projects/:projectId/usage` still returns `{ days, runs, input_tokens, output_tokens }`
   with the same numbers as before this task for a project with only qualification runs, plus
   `by_feature: []`.
9. A qualification run is not double counted: `by_feature` from the Manager route has exactly one
   `qualification` count per run.
10. The video cost route: 404 for another project's lead; 400 for `-1`; a second post adds a row.

## Acceptance
- [ ] `ai_usage_events` exists after boot on a fresh and on an existing database (run the installer twice).
- [ ] Script generation (4.2) and the image render (4.1) each add one row.
- [ ] No prompt or output text is stored anywhere in the new table.
- [ ] The three existing fields of `/usage` are unchanged.
- [ ] A blank price shows "Not priced", never `$0.00`.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Metering qualification repair calls, compose, import screening, mailbox: Phase 6 task 6.3.
- Hard monthly caps on AI tokens: 6.3 (per-install limits).
- Rebuilding `api_usage_events` to accept AI providers.

## Open questions
1. Is the video made with a paid tool whose per-video cost should be entered by hand, or free? The
   manual cost route exists for the first case; if free, the `video` feature only counts.
2. Which model is the default for scripts: the project's saved model, or a cheaper one? This task
   uses the saved model (`getAiConfig`).
