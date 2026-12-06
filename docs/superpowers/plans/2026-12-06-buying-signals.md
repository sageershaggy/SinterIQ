# Buying Signals, Build Identity and Delivery Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the team's manual lead hunting (LinkedIn job posts, weak-website companies) into app features, fix why they left (cost, stalls, messy imports), and ship it phase by phase through green CI into `main` with a visible build identity and "New" markers.

**Architecture:** Each phase is one branch → PR into `main` → green "Project checks" → merge → Jenkins deploys. Signals are a new project-scoped table feeding the existing lead, research and qualification pipeline. The Chrome extension is a separate Manifest V3 folder that talks only to `/api/ext/*` with a scoped bearer token.

**Tech Stack:** React 19, TypeScript strict, Vite 8, Express 5, better-sqlite3, Zod, node:test plus supertest, GitHub Actions, Jenkins declarative pipeline, Docker, Chrome Manifest V3.

**Spec:** `docs/superpowers/specs/2026-12-06-buying-signals-design.md`

## Global Constraints

- Node.js 22.16+; no new runtime dependencies unless a task names one.
- Every new table carries `project_id`; every lookup is scoped to the project; an unassigned project answers 404 (AGENTS.md).
- Schema changes are additive, in a new `server/<name>-schema.ts` installed from `server/database.ts` after `installFieldHistorySchema(db)`.
- Tests use `createApp({ dataDir: <tmp>, generate, fetchWebsite, webSearch, runJobs: false })` stubs; nothing reaches a real provider, website or GitHub.
- Run one test file: `npx tsx --import ./tests/env.ts --test tests/<file>.test.ts`. Full gate: `npm run check`.
- Every user-visible new feature shows `<NewBadge feature="<id>" />`; its id is in `shared/whats-new.ts`.
- "New" window: **45 days** after `since`. Extension token lifetime: **90 days**. Signal text cap: **20,000** characters. Stale post: **older than 90 days**. Source pulls: **at most daily** per source per project.
- Never store or send the poster's or a contact's name, email or phone from a signal.
- Commit messages follow the repo's plain-sentence style (see `git log`) and end with the session's attribution line.

## Review Focus

1. A signal page with emails and phone numbers in its text → those never reach the database or the model (Task 9 test `strips personal details before storing`).
2. An extension token used on a cookie-only route such as `GET /api/projects` → 401, on a project the person can't reach → 404, and after its owner is deactivated → 401 (Task 12 tests).
3. The same LinkedIn post sent twice → one signal, the second answer says "Already saved" (Task 9 test `deduplicates by url within project`).
4. A deploy whose `/api/health` reports a different sha than the one just built → the Jenkins stage fails and rolls back (Task 3 Steps 3–4).
5. A `NewBadge` for an id not in the registry → the type-check refuses it, and an expired feature renders nothing (Task 4 tests).

---

## Phase 0 — Foundation: green CI, build identity, "New" marker (branch `phase-0-foundation`)

### Task 1: Make "Project checks" pass

**Files:**
- Modify: `package.json`, `package-lock.json` (via `npm audit fix`, no `--force`)
- Modify: `.github/workflows/check.yml`

- [ ] **Step 1:** Run `npm audit --audit-level=high`. Expected: fails (body-parser, multer, proxy-addr, source-map-js, vite, ws, zod).
- [ ] **Step 2:** Run `npm audit fix`, then `npm audit --audit-level=high`. Expected: exit 0. If a fix needs `--force`, stop and report; don't force.
- [ ] **Step 3:** Run `npm run check`. Expected: lint, tests and build pass.
- [ ] **Step 4:** In `check.yml`: `actions/checkout@v5`, `actions/setup-node@v5`; add `concurrency: { group: checks-${{ github.ref }}, cancel-in-progress: true }`; restrict `push` to `branches: [main]` (pull requests still run for every branch).
- [ ] **Step 5:** Commit "Bring the checks back to green: patch the advisories, current actions".

### Task 2: Build identity in the server and the UI

**Files:**
- Create: `server/build-info.ts`, `shared/build.ts`, `tests/build-info.test.ts`
- Modify: `server/app.ts:613` (health route), `src/App.tsx` (sidebar foot), the sidebar stylesheet, `Dockerfile`

**Interfaces:**
- Produces `shared/build.ts`: `export interface BuildInfo { version: string; sha: string; number: string; time: string }` and `export function shortBuild(b: BuildInfo): string` → `"v2.1.0 · a1b2c3d · #142"` (sha cut to 7; ` · #n` left out when `number` is empty).
- Produces `server/build-info.ts`: `export function readBuildInfo(env = process.env, git: () => string = gitSha): BuildInfo`. Order: `INNOVISTA_BUILD_SHA` → `git()` (throws → `'dev'`); `number` from `INNOVISTA_BUILD_NUMBER` or `''`; `time` from `INNOVISTA_BUILD_TIME` or `''`; `version` from package.json. Read once in `createApp`.

- [ ] **Step 1: Write the failing tests** in `tests/build-info.test.ts`:
  - `readBuildInfo uses build env first`: env `{INNOVISTA_BUILD_SHA:'abc123def4567890', INNOVISTA_BUILD_NUMBER:'142', INNOVISTA_BUILD_TIME:'2026-12-06T10:00:00Z'}` → `sha === 'abc123def4567890'`, `number === '142'`, `version` matches `/^\d+\.\d+\.\d+$/`.
  - `readBuildInfo falls back to dev`: env `{}`, git throws → `sha === 'dev'`.
  - `shortBuild formats`: `{version:'2.1.0', sha:'abc123def', number:'142', time:''}` → `'v2.1.0 · abc123d · #142'`; with `number:''` → `'v2.1.0 · abc123d'`.
  - `health reports build without secrets`: `GET /api/health` → 200, `typeof body.build.sha === 'string'`, and `JSON.stringify(body)` doesn't contain the temp data directory path.
- [ ] **Step 2:** Run `npx tsx --import ./tests/env.ts --test tests/build-info.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement both modules. Add `build` to both health answers (200 and 503). In `src/App.tsx`, under `.sidebar-account`, render `<small className="build-identity" title={fullBuildText}>{shortBuild(build)}</small>` from one health fetch on load.
- [ ] **Step 4:** In the `Dockerfile` runtime stage, after `LABEL`: `ARG INNOVISTA_BUILD_SHA=dev`, `ARG INNOVISTA_BUILD_NUMBER=`, `ARG INNOVISTA_BUILD_TIME=`, the matching `ENV` lines, and `LABEL org.opencontainers.image.revision=$INNOVISTA_BUILD_SHA`.
- [ ] **Step 5:** Run the test file, then `npm run check`. Expected: PASS.
- [ ] **Step 6:** Commit "Say which build is running: health, sidebar and image".

### Task 3: Jenkins and Actions carry the build identity

**Files:**
- Modify: `Jenkinsfile`, `.github/workflows/check.yml`, `deploy/jenkins/README.md`

- [ ] **Step 1:** In `Jenkinsfile` add a `Verify` stage before `Build image`: `docker run --rm -v "$PWD":/src -w /src node:22-bookworm-slim sh -c "apt-get update >/dev/null && apt-get install -y python3 make g++ >/dev/null && npm ci && npm run lint && npm test"`, so the Jenkins host needs no Node of its own.
- [ ] **Step 2:** In `Build image` add `--build-arg INNOVISTA_BUILD_SHA=${GIT_COMMIT} --build-arg INNOVISTA_BUILD_NUMBER=${BUILD_NUMBER} --build-arg INNOVISTA_BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)`.
- [ ] **Step 3:** In `Health check`, replace the bare success test with: `curl -fsS https://${DOMAIN}${HEALTH_PATH} | grep -q "\"sha\":\"${GIT_COMMIT}\""`; after the 20 tries print "Deployed build is not ${GIT_COMMIT}" and `exit 1`, so the existing `post { failure }` rolls back.
- [ ] **Step 4:** Check the grep locally both ways: `echo '{"build":{"sha":"abc"}}' | grep -q '"sha":"abc"' && echo match` prints `match`; with `"sha":"xyz"` it prints nothing.
- [ ] **Step 5:** In `check.yml` add job `image` (`if: github.event_name == 'pull_request'`, `needs: validate`): `docker build --build-arg INNOVISTA_BUILD_SHA=${{ github.event.pull_request.head.sha }} -t innovista-ci .`; `docker run -d -p 3000:3000 -e INNOVISTA_ORIGIN=https://localhost innovista-ci` (production needs an HTTPS origin; the Host `localhost:3000` is allowed per the Dockerfile note); poll `curl -fsS http://localhost:3000/api/health` for up to 60 s; `jq -e --arg s "$SHA" '.build.sha == $s'`.
- [ ] **Step 6:** Document in `deploy/jenkins/README.md`: the Verify stage, the identity check, and that `phase-*` branches are not deployed (the job builds `main`).
- [ ] **Step 7:** Commit "Deploy only a verified build, and prove which one is live".

### Task 4: "New" marker

**Files:**
- Create: `shared/whats-new.ts`, `tests/whats-new.test.ts`
- Modify: `src/ui.tsx`, the shared stylesheet that holds `.badge`

**Interfaces:**
- Produces `shared/whats-new.ts`:
  - `export const newWindowDays = 45`
  - `export const whatsNew = { 'build-identity': { label: 'Build identity', since: '<Phase 0 merge date>' } } as const satisfies Record<string, { label: string; since: string }>` — each later phase adds its own ids with its merge date.
  - `export type NewFeature = keyof typeof whatsNew`
  - `export function isNew(feature: NewFeature, today = new Date()): boolean` → true when 0 ≤ whole days since `since` < 45.
- Produces `src/ui.tsx`: `export function NewBadge({ feature }: { feature: NewFeature })` → `<span className="new-badge" aria-label="New feature"><Sparkles size={12} aria-hidden="true" />New</span>`, or `null` when not new.

- [ ] **Step 1: Failing tests** in `tests/whats-new.test.ts`: `isNew` is true on day 0 and day 44, false on day 45 and the day before `since`; `every registry date is ISO` (`/^\d{4}-\d{2}-\d{2}$/` and parses).
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. Style `.new-badge` as a small pill in the brand accent, reusing the badge CSS variables, with contrast ≥ 4.5:1. Put `<NewBadge feature="build-identity" />` beside the sidebar build line.
- [ ] **Step 4:** Run the tests and `npm run lint` (an unknown feature id must fail type-check). Expected: PASS.
- [ ] **Step 5:** Commit "Mark new features as new for their first 45 days".

### Task 5: Ship Phase 0

- [ ] **Step 1:** `git push -u origin phase-0-foundation`; `gh pr create --base main --title "Phase 0: green checks, build identity, New marker"` with a body listing Tasks 1–4 and ending with the PR attribution line.
- [ ] **Step 2:** `gh pr checks --watch`. Expected: `validate` and `image` pass.
- [ ] **Step 3:** After the owner approves, merge. Jenkins deploys; `curl -s https://innovista-research-ai.zengineeringapp.com/api/health | jq .build` shows the merge commit.
- [ ] **Step 4:** Ask the repository owner (admin) to protect `main`: require a PR and the "Project checks / validate" check. The current account can't.

---

## Phase 1 — Reliability and cost (branch `phase-1-reliability`)

### Task 6: Record AI usage per run

**Files:**
- Modify: `server/ai.ts` (`GenerateOptions`, `generate`), the qualification path that saves runs, `src/` project overview
- Create: `server/ai-usage-schema.ts`, `tests/ai-usage.test.ts`

**Interfaces:**
- Produces `GenerateOptions.onUsage?: (usage: { input_tokens: number; output_tokens: number }) => void`. Gemini: `usageMetadata.promptTokenCount` / `candidatesTokenCount`; OpenAI-compatible: `usage.prompt_tokens` / `completion_tokens`. Missing → not called.
- Produces columns `runs.input_tokens INTEGER`, `runs.output_tokens INTEGER` (nullable; summed over every generate call of that run, retries included).
- Produces `GET /api/projects/:projectId/usage?days=30` → `{ days, runs, input_tokens, output_tokens }` (project-scoped; members may read).

- [ ] **Step 1: Failing tests:** a stub `generate` that calls `options.onUsage({input_tokens:1200, output_tokens:300})` twice during one qualification → the saved run has `input_tokens === 2400`, `output_tokens === 600`, and `/usage` returns them; a stub that never calls `onUsage` → columns `null`, and `/usage` counts the run with 0 tokens; a researcher not on the project → 404.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The project overview shows "AI usage, last 30 days: N runs · X in / Y out tokens" with `<NewBadge feature="ai-usage" />`; add `ai-usage` to the registry.
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Count the tokens each qualification spends".

### Task 7: Pin "one stuck lead does not stall the rest"

**Files:**
- Create: `tests/batch-stall.test.ts`

- [ ] **Step 1:** Test `a hanging lead does not stop the job`: three leads; the stub `fetchWebsite` never resolves for lead 2; `createApp({ ..., runJobs: false, researchDeadlineMs: 50, poolDeadlineMs: 200 })`; start a job with `scope: 'ids'` and `drain()` → leads 1 and 3 have runs, lead 2's item is `FAILED` (after at most one retry), job status `DONE`.
- [ ] **Step 2:** Run. Expected: PASS if the October fixes hold. If it fails, find the root cause in `server/qualification-jobs.ts` / `server/lead-research.ts` with superpowers:systematic-debugging and fix it before going on.
- [ ] **Step 3:** Commit "Prove one slow lead cannot hold up a job".

### Task 8: Rows with no company name

**Files:**
- Modify: `server/import.ts` (row normalisation), `shared/lead-import.ts` (preview row type), `src/LeadImport.tsx`
- Create: `tests/import-derived-name.test.ts`

**Interfaces:**
- Produces `PreviewRow.derived_name?: true`. A row with a blank name and an email on a business domain gets `name` = the domain label in title case (`ahmed@kestrel-pumps.ae` → `Kestrel Pumps`) and `derived_name: true`. Free-mail (`isSharedMailDomain`) stays invalid with "No company name, and a personal email address cannot name one".

- [ ] **Step 1: Failing tests:** the two cases above, plus: after import, a research pass that verifies the site may replace the derived name (its field-history origin is `import`).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The import preview shows "Name from email domain" with `<NewBadge feature="derived-names" />`.
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Name a company from its email domain when the list left it blank".
- [ ] **Step 6:** Ship as in Task 5 (PR "Phase 1: usage, stall guard, derived names").

---

## Phase 2 — Buying signals core (branch `phase-2-signals`)

### Task 9: Signals table, extraction and API

**Files:**
- Create: `server/signals-schema.ts`, `server/signals.ts`, `shared/signals.ts`, `tests/signals.test.ts`
- Modify: `server/database.ts` (install), `server/app.ts` (routes); check `tests/project-delete.test.ts` still passes (project deletion finds tables from the schema)

**Interfaces:**
- Produces `shared/signals.ts`:
  - `export const signalSources = ['linkedin','upwork','indeed','hn','greenhouse','lever','ashby','web','other'] as const`
  - `export interface Signal { id: number; project_id: number; source: (typeof signalSources)[number]; url: string; title: string; posted_at: string | null; captured_at: string; company_name: string; company_website: string; matched_category: string | null; quote: string; status: 'NEW' | 'ACCEPTED' | 'DISMISSED'; lead_id: number | null; created_by: string }` (text is not returned in lists).
  - `export function sourceFromUrl(url: string): Signal['source']`.
- Produces `server/signals.ts`:
  - `export function stripPersonal(text: string): string` — removes email addresses, phone-like runs (reuse `personalDetail` from `server/enrich.ts`) and `linkedin.com/in/...` links.
  - `export async function extractSignal(deps: { generate: Generate; config: AiConfig }, input: { text: string; categories: string[] }): Promise<{ company_name: string; company_website: string; matched_category: string | null; quote: string; posted_at: string | null }>` — `quote` must be a substring of `text` after whitespace normalisation, otherwise `matched_category = null` and `quote = ''`; `company_website` must pass the lead form's website validator, otherwise `''`.
  - `export function createSignal(db: DB, project: Project, actor: string, input: { url: string; title: string; text: string; source?: Signal['source'] }, extracted: Awaited<ReturnType<typeof extractSignal>>): { signal: Signal; duplicate: boolean }` — `UNIQUE(project_id, url)`.
- Routes (session + CSRF, project-scoped, members):
  - `POST /api/projects/:projectId/signals` body `{ url, title, text }` (Zod: http(s) url; text ≤ 20,000 after `stripPersonal`) → 201 `{ signal }`, or 200 `{ signal, duplicate: true, message: 'Already saved' }`.
  - `GET /api/projects/:projectId/signals?status=&source=&category=` → `{ signals }`.
  - `POST /api/projects/:projectId/signals/:signalId/dismiss` → `{ signal }`.

- [ ] **Step 1: Failing tests** in `tests/signals.test.ts`:
  - `strips personal details before storing`: text with `jane@acme.com`, `+971 50 123 4567` and `https://linkedin.com/in/jane` → neither the stored text nor the `input` given to the stub generate contains any of them.
  - `keeps a match only with a real quote`: the stub returns a quote that is in the text → `matched_category === 'CRM integration'`; an invented quote → `matched_category === null`.
  - `deduplicates by url within project`: same url twice → one row and `duplicate: true` the second time; the same url in another project → its own row.
  - `scopes to the project`: an unassigned researcher → 404 on all three routes.
  - `sourceFromUrl`: `https://www.linkedin.com/jobs/view/1` → `linkedin`; `https://boards.greenhouse.io/x/jobs/1` → `greenhouse`; `https://example.com` → `other`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the schema (columns per spec §5; text stored stripped), module and routes. The extraction prompt gets only the stripped text and the category names.
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Save job posts as buying signals, with the company and the need they show".

### Task 10: Accept a signal into a lead, and job posts as evidence

**Files:**
- Modify: `server/signals.ts`, `server/app.ts`, `shared/types.ts` (`Evidence.kind`), `server/ai.ts` (evidence building and the "Meets needs a retrieved source" rule), `server/email-blocks.ts` (`mergeContext`), `AGENTS.md`
- Create: `tests/signal-evidence.test.ts`

**Interfaces:**
- Produces `Evidence.kind` adds `'job_posting'`: title `"Job posting (YYYY-MM-DD)"`, plus `" (older than 90 days)"` when stale; content = stored signal text; url = signal url. It counts as a retrieved source for a Meets and for GOOD/POSSIBLE service fit, and **not** as website evidence (the unreadable-website blocker and the "No public website evidence" gap ignore it).
- Produces `POST /api/projects/:projectId/signals/:signalId/accept` → `{ signal, lead_id, created: boolean }`: `findDuplicate` by company name and website, otherwise `importLeads` with `{ name, website }`; sets `status = 'ACCEPTED'` and `lead_id`; does not qualify by itself.
- Produces `mergeContext` keys `signal_title`, `signal_source`, `signal_date` from the lead's most recent ACCEPTED signal. Missing → unresolved, so the existing merge check blocks sending.

- [ ] **Step 1: Failing tests:** accept creates a lead, and a second signal for the same company links the same lead (`created: false`); qualifying that lead supplies a `job_posting` evidence item, and a stub answer citing it marks the criterion `MATCH`; the same with an unreadable website still gets the unreadable blocker; a post dated 120 days ago is titled "… (older than 90 days)"; `{{signal_title}}` resolves in a compose preview.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. In AGENTS.md's qualification invariant, name `job_posting` beside `provided_list`.
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Accept a signal as a lead, and let qualification cite the post".

### Task 11: Signals inbox page

**Files:**
- Create: `src/Signals.tsx`, `src/Signals.css`, `src/dev/signalsFixtures.ts`
- Modify: `src/App.tsx` (project nav item `signals` and heading), `src/dev/harness.ts`, `shared/whats-new.ts` (`signals`, `signal-merge-fields`)

- [ ] **Step 1:** Build the page: an "Add a post" form (url, title, pasted text) for saving posts without the extension; a list with source icon, title, company, matched category, posted date and status; filters by status, source and category; **Accept**, **Accept and qualify** (accept, then the existing single-lead qualify call) and **Dismiss**. The nav item and the form carry `<NewBadge feature="signals" />`.
- [ ] **Step 2:** Add fixtures to the dev harness and check the empty, list and error states in `npm run dev` → `harness.html`.
- [ ] **Step 3:** `npm run check`. Expected: PASS.
- [ ] **Step 4:** Commit "A signals inbox for each project".
- [ ] **Step 5:** Ship (PR "Phase 2: buying signals").

---

## Phase 3 — Chrome extension (branch `phase-3-extension`)

### Task 12: Personal extension tokens, `/api/ext` and usage log

**Files:**
- Create: `server/extension-tokens-schema.ts`, `server/extension-tokens.ts`, `tests/extension-tokens.test.ts`
- Modify: `server/auth.ts:288` (the `/api` guard also skips `/ext/*`, which has its own bearer guard), `server/app.ts` (mount `/api/ext`), `server/env.ts` (`INNOVISTA_EXTENSION_IDS`, `INNOVISTA_EXTENSION_STORE_URL`), `.env.example`, `docker-compose.prod.yml` (forward both), `AGENTS.md`

**Interfaces:**
- Produces tables:
  - `extension_tokens(id, account_id, token_hash UNIQUE, label, created_at, expires_at, last_used_at, revoked_at)`
  - `extension_events(id, account_id, token_id, project_id NULL, outcome CHECK IN ('saved','duplicate','refused'), source, created_at)` — no page text, no url.
- Produces `export function issueToken(db: DB, accountId: number, label: string): { token: string; id: number }` — `ivx_` + 32 random bytes base64url, stored as SHA-256 hex, expires in 90 days.
- Produces `export function authenticateToken(db: DB, header: string | undefined, now = Date.now()): User | null` — revoked, expired or inactive account → `null`; updates `last_used_at`.
- Routes:
  - Session + CSRF, any signed-in user, own tokens only: `GET /api/account/extension` → `{ tokens: { id, label, created_at, expires_at, last_used_at }[], extension_ids: string[], store_url: string }`; `POST /api/account/extension/tokens` body `{ label }` → `{ token, id }` (returned once); `DELETE /api/account/extension/tokens/:id` (another person's id → 404).
  - Admin only: `GET /api/admin/extension/usage?days=7|30|90` → rows `{ account_id, name, project_id, project_name, saved, duplicate, refused, accepted, qualified }` (accepted and qualified come from the signals and their leads' current status).
  - Bearer only: `GET /api/ext/projects` → `{ projects: { id, name }[] }`; `POST /api/ext/projects/:projectId/signals` → the Task 9 handler (shared function), logging an `extension_events` row for every outcome.
  - CORS on `/api/ext/*`: `Access-Control-Allow-Origin` echoed only for `chrome-extension://<id>` in `INNOVISTA_EXTENSION_IDS`; `OPTIONS` answered; no credentials.

- [ ] **Step 1: Failing tests:** a researcher creates a token, which lists only assigned projects and can post a signal (logs `saved`); a repeat logs `duplicate`; an unassigned project → 404 and logs `refused`; expired (`now` + 91 days) → 401; after `DELETE` → 401; deleting another person's token → 404; a deactivated account's token → 401; the token on `GET /api/projects` → 401; a session cookie on `/api/ext/projects` without a bearer token → 401; the stored hash ≠ the token; the admin usage shows `saved: 1, duplicate: 1, refused: 1, accepted: 1` after that signal is accepted; a researcher on the usage route → 403; an Origin not in the list gets no `Access-Control-Allow-Origin`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Record the exception in AGENTS.md: "Extension tokens are the only bearer credential: created by the signed-in person for themselves, `/api/ext/*` only, projects:list and signals:create, hashed, 90 days, revocable, never widen access; every call is logged without page text."
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Personal extension tokens, good only for saving signals, logged per person".

### Task 13: The extension

**Files:**
- Create: `extension/manifest.json`, `extension/popup.html`, `extension/popup.ts`, `extension/options.html`, `extension/options.ts`, `extension/README.md`, `scripts/build-extension.ts`, `tests/extension-build.test.ts`
- Modify: `package.json` (`"build:extension": "tsx scripts/build-extension.ts"`), `.gitignore` (`dist-extension*`), `.github/workflows/check.yml`, `Jenkinsfile`

**Interfaces:**
- Manifest V3; `permissions: ["activeTab", "scripting", "storage"]`; `host_permissions`: only the app origin (from `INNOVISTA_ORIGIN` at build, default `https://innovista-research-ai.zengineeringapp.com`); `externally_connectable.matches`: only `<app origin>/*`; a pinned `key` (public key in `extension/key.pub.txt`; the private key is never in the repo) so the ID is the same unpacked and from the store; `background.service_worker: "background.js"`, which only answers `onMessageExternal` (`{type:'innovista-ping'}` → `{ installed: true, connected: boolean }`; `{type:'innovista-connect', token}` → stores it, after checking `sender.origin` equals the app origin); no `content_scripts`.
- No token stored → the popup says "Open Innovista → Settings → Chrome extension → Connect", with a link, and the options page accepts a pasted token (the fallback). Popup: project picker (`GET /api/ext/projects`); **Send to Innovista** → `chrome.scripting.executeScript` on the active tab returning `{ url: location.href, title: document.title, text: document.body.innerText.slice(0, 20000) }` → `POST /api/ext/projects/:id/signals` → shows "Saved", "Already saved" or the error; a 401 clears the token and asks to connect again.
- `scripts/build-extension.ts <outDir>`: Vite library build of `popup.ts`, `options.ts` and `background.ts`, copies the HTML and manifest (version from package.json), writes `<outDir>/dist-extension/` and `<outDir>/dist-extension.zip`. Default `outDir` is the repo root. The zip is generic: no token or account in it.

- [ ] **Step 1: Failing test** `tests/extension-build.test.ts`: build into a temp dir → the manifest has `manifest_version === 3`, a `key`, and `externally_connectable.matches` equal to exactly the app origin pattern, and has no `content_scripts` or `<all_urls>`; the zip exists, is not empty, and contains no `ivx_` string.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. In `check.yml` `validate`: `npm run build:extension` and `actions/upload-artifact@v4` with `dist-extension.zip`. In `Jenkinsfile`: run it inside the Verify container and `archiveArtifacts artifacts: 'dist-extension.zip'`.
- [ ] **Step 4:** Manual check: load `dist-extension/` unpacked in Chrome; in `npm run dev` (origin `http://localhost:3000` for a local build) sign in, Settings → Chrome extension → **Connect**; open a public job page, Send → the signal appears in the inbox. Repeat on a LinkedIn job page. Disconnect → the next Send asks to connect again.
- [ ] **Step 5:** `npm run check`. Expected: PASS.
- [ ] **Step 6:** Commit "A one-click Send to Innovista extension".

### Task 13b: "Chrome extension" settings and admin usage table

**Files:**
- Create: `src/ExtensionSettings.tsx`, `src/ExtensionSettings.css`, `src/extensionBridge.ts`, `src/dev/extensionFixtures.ts`, `docs/chrome-web-store.md`
- Modify: Workspace settings (new section for everyone; usage table in the admin part), `src/dev/harness.ts`, `shared/whats-new.ts` (`extension`, `extension-usage`)

**Interfaces:**
- `src/extensionBridge.ts`: `export function pingExtension(ids: string[]): Promise<{ id: string; connected: boolean } | null>` and `export function sendTokenToExtension(id: string, token: string): Promise<boolean>`, wrapping `chrome.runtime.sendMessage` (absent outside Chrome → `null` / `false`; a 1 s timeout per id).

- [ ] **Step 1:** Section **Chrome extension** for every signed-in user, three states from `pingExtension`: not installed → **Install extension** (the store page when `store_url` is set, otherwise download the zip with the Load-unpacked steps); installed but not connected → **Connect extension** (creates a token labelled "Chrome on <date>", sends it, shows "Connected"; if sending fails, offers **Copy token instead**, shown once); connected → "Connected ✓", the list of connections with last used and **Disconnect**. Admins also see the usage table (members × saved, duplicates, refused, accepted, qualified; 7/30/90 days; project filter). The section carries `<NewBadge feature="extension" />`, the table `<NewBadge feature="extension-usage" />`.
- [ ] **Step 2:** Harness fixtures: not installed, installed, connected with two connections, admin usage with zeros; check each in `npm run dev` → `harness.html`.
- [ ] **Step 3:** Write `docs/chrome-web-store.md`: developer account owner, unlisted visibility, the pinned key, privacy answers (activeTab only, no data sold, what is sent and when), and setting `INNOVISTA_EXTENSION_STORE_URL` and `INNOVISTA_EXTENSION_IDS` after approval.
- [ ] **Step 4:** `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Connect the extension in one click, and show admins who uses it".
- [ ] **Step 6:** Ship (PR "Phase 3: Chrome extension").

---

## Phase 4 — Automated free sources (branch `phase-4-sources`)

### Task 14: Connectors and scheduled pulls

**Files:**
- Create: `server/signal-sources/types.ts`, `server/signal-sources/hn.ts`, `server/signal-sources/job-boards.ts`, `server/signal-sources/web.ts`, `server/signal-pulls.ts`, `server/signal-pulls-schema.ts`, `tests/signal-sources.test.ts`, `tests/fixtures/signal-sources/*.json`
- Modify: `server/app.ts` (admin routes; start the scheduler beside the qualification job runner; new `createApp` option `fetchJson?` for stubs), `src/Signals.tsx` (admin "Sources" panel)

**Interfaces:**
- `export interface RawPost { source: Signal['source']; url: string; title: string; text: string; posted_at: string | null; company_hint: string }`; `export type Connector = (query: SourceQuery, deps: { fetchJson: FetchJson; webSearch: WebSearch }) => Promise<RawPost[]>`.
- `hn`: Algolia search for the latest "Ask HN: Who is hiring?" story, then its comments filtered by the query terms. `job-boards`: Greenhouse `https://boards-api.greenhouse.io/v1/boards/<token>/jobs?content=true`, Lever `https://api.lever.co/v0/postings/<company>?mode=json`, Ashby `https://api.ashbyhq.com/posting-api/job-board/<org>`; tokens from admin config. `web`: the existing `webSearch` with `"hiring " + category`, url_citations only. All fetches go through `server/network.ts`.
- Table `signal_queries(id, project_id, source, query, board_token, enabled, last_run_at, last_error)`. `runDuePulls(now: Date)` runs each enabled query at most once per 24 h; each post goes `stripPersonal` → `extractSignal` → `createSignal` (duplicates skipped); `last_error` keeps a short reason, never the provider's text. No timer may keep the process open (same pattern as qualification jobs); tests call `runDuePulls` directly.

- [ ] **Step 1: Failing tests:** each connector maps its fixture JSON to the expected `RawPost[]`; `runDuePulls` twice in one day calls the connector once; a post with a known url creates no row; a throwing connector records `last_error` and the other queries still run; a researcher creating a query → 403.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The Sources panel carries `<NewBadge feature="signal-sources" />`.
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "Pull hiring posts daily from free sources into the signals inbox".
- [ ] **Step 6:** Ship (PR "Phase 4: automated sources").

---

## Phase 5 — Weak-website opportunity (branch `phase-5-site-health`)

### Task 15: Site health as evidence

**Files:**
- Create: `server/site-health.ts`, `server/site-health-schema.ts`, `tests/site-health.test.ts`
- Modify: `server/app.ts` (project settings), `shared/types.ts` (`Evidence.kind` adds `'site_health'`; `Project.weak_site_opportunity: boolean`), `server/ai.ts` (blockers), the project settings UI, `AGENTS.md`

**Interfaces:**
- Column `projects.weak_site_opportunity INTEGER NOT NULL DEFAULT 0` (admin-only to change).
- `export function siteHealth(page: WebsitePage | null, now = new Date()): { findings: Array<{ id: 'no_website' | 'no_https' | 'no_viewport' | 'old_copyright' | 'heavy_page' | 'slow' | 'no_social'; text: string }> }` — `old_copyright` when the newest © year is ≥ 3 years old; `heavy_page` > 3 MB; `slow` > 4 s when timing is known.
- With the setting on: a missing or unreadable website adds a `site_health` evidence item (findings as content) **instead of** the unreadable blocker. It counts as a retrieved source for criteria and categories only, never for contacts or detail conflicts. With it off, behaviour is exactly today's.

- [ ] **Step 1: Failing tests:** each finding from a fixture page; no page → `no_website`; setting off → the unreadable blocker as today; setting on → no blocker, the evidence is present, and a stub citing it meets "Needs a better website".
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The setting carries `<NewBadge feature="weak-site" />`. Update AGENTS.md's list of blockers.
- [ ] **Step 4:** Run tests and `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit "For web projects, a weak website is the opportunity, not a blocker".

### Task 16: Documentation and ship

**Files:**
- Modify: `README.md` (Signals, extension install, sources, weak-website setting, build identity; link the spec), `PROJECT_STATUS.md` (one section per shipped phase), `docs/DEPLOYMENT.md` (`INNOVISTA_EXTENSION_IDS`, build args)

- [ ] **Step 1:** Write the sections.
- [ ] **Step 2:** Commit "Document signals, the extension and build identity".
- [ ] **Step 3:** Ship (PR "Phase 5: weak-website opportunity and docs").
