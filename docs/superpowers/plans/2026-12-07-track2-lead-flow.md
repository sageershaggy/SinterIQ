# Track 2 — Higher-Volume Lead Flow & Signal Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Increase qualified lead volume and signal triage velocity by upgrading automated signal connectors (Web page-text fetch, HN Freelancer, RSS/Atom, ATS auto-discovery, flexible intervals), adding Signals bulk triage + inline company editing + Upwork winability ranking, adding optional Google Places local/weak-website discovery, and adding Chrome extension "Save as Lead" + last-project memory.

**Architecture:** Additive SQLite migrations extend `signals`/`signal_queries` (for `'rss'`, `feed_url`, flexible intervals, `max_proposals`) and `lead_research_citations` (`source_kind` isolating Google Places phone provenance from website evidence). New connectors plug into `server/signal-pulls.ts`, Google Places discovery lives in isolated `server/google-places.ts` + `server/discovery.ts` modules reusing `importLeads`, `findDuplicate`, `siteHealth`, and `qualificationJobs`, and all external network calls remain SSRF-guarded (`server/network.ts`) and injectable via `createApp` options for deterministic offline tests.

**Tech Stack:** Node.js 22.16+, TypeScript (strict), Express 5, better-sqlite3, Zod, React 19, Vite 8, Lucide, Node built-in `node:test` + supertest.

**Spec:** `docs/superpowers/specs/2026-12-07-track2-lead-flow-design.md`

## Global Constraints

- Every source, lead, signal, run, and discovery query is strictly scoped to its project (`404` on unassigned project IDs).
- Admin-only routes (`signal_queries`, `discover-boards`, `/api/settings/google-places`) return `403` for non-admin accounts; project members can use Signals triage and Lead Discovery preview/import.
- All state changes require authenticated sessions, CSRF, and same-origin validation; never log raw provider errors, keys, or prompts.
- All outbound HTTP fetches use `server/network.ts` (`publicRequest` / `fetchWebsite`, public DNS pinning, bounded size/timeouts, `followRedirects: false` for API keys/RSS).
- `tests/env.ts` clears `GOOGLE_PLACES_API_KEY`; no test may reach Google, OpenRouter, Upwork, or any real network host.
- Do not modify global app shell/theme files owned by Track 5 (`src/App.tsx` shell layout, `src/Shell.*`, `src/index.css` root tokens); use existing semantic classes (`.panel`, `.button`, `.signals-*`).
- Keep zero new npm dependencies.

## Review Focus

1. **Google Places phone provenance leak:** A no-website Google Places lead with a phone citation must NEVER trigger `kind: 'website'` evidence in `qualificationContext`, falsely mark the lead "Researched" in `researchedSql`, or leak `contact_phone` to Jev in `quick-decision.ts`, yet MUST be erased when the contact is deleted. (Pinned in Task 5.)
2. **Google Maps CID stripped as phone number:** A `https://maps.google.com/?cid=10281119596374313554` value in `list_data` must be preserved while arbitrary phone numbers and emails in `list_data` remain stripped. (Pinned in Task 5.)
3. **RSS/Atom SSRF & malformed XML:** Feeding a private IP URL (`http://127.0.0.1/feed`), oversized body, or broken XML to the `rss` connector must fail safely without XXE or crash. (Pinned in Task 2.)
4. **Partial success on qualification-job conflict:** Calling `signals/bulk` (`accept_and_qualify`) or `leads/discover/import` (`qualify: true`) while another qualification job is running (or training is unpublished) must commit the accepted signals / imported leads and return `job_id: null` with `qualify_warning` instead of rolling back or breaking the single-running-job index. (Pinned in Tasks 4 & 6.)
5. **Cross-project & permission boundaries:** A researcher unassigned to a project receives `404` on `signals/bulk`, `signals/:id/company`, `leads/discover`, `leads/discover/import`, and `leads/check-duplicate`; an assigned researcher receives `403` on `/api/settings/google-places` and `signals/discover-boards`. (Pinned in Tasks 3, 4, 6, 7.)

---

### Task 1: Schema migrations, shared types, Upwork `max_proposals` & winability score

**Files:**
- Modify: `shared/signals.ts`
- Modify: `shared/upwork.ts`
- Modify: `server/signals-schema.ts`
- Modify: `server/signal-pulls-schema.ts`
- Modify: `server/signal-sources/types.ts`
- Modify: `server/signal-sources/upwork.ts`
- Modify: `server/signal-pulls.ts`
- Test: `tests/track2-signals-core.test.ts`

**Interfaces:**
- Produces in `shared/signals.ts`: `signalSources` including `'rss'`.
- Produces in `shared/upwork.ts`: `UpworkFilters.max_proposals: number | null`, `upworkWinabilityScore(meta: UpworkJobMetadata | null | undefined, postedAt: string | null, capturedAt: string, nowMs?: number): number`.
- Produces in `server/signal-sources/types.ts`: `pullSources` including `'rss'`, `SourceQuery.feed_url: string`, `Connector` `deps.fetchPage?: (url: string) => Promise<WebsitePage>`.
- Produces in `server/signal-pulls-schema.ts`: `signal_queries` supporting `source='rss'` and `feed_url TEXT NOT NULL DEFAULT ''`, plus `signals` table supporting `source='rss'`.

- [ ] **Step 1: Write the failing test in `tests/track2-signals-core.test.ts`**

Test assertions:
- `upworkWinabilityScore` returns >= 85 for a fresh (<2h), low-proposal (3), payment-verified, $15k-spend, 4.9★, $2,000 fixed job; returns <= 25 for an old (48h), 45-proposal, unverified, $0-spend job.
- `signal_queries` migration upgrades an existing pre-`'rss'` `signal_queries` and `signals` table cleanly preserving rows and adding `feed_url`.
- `upwork` connector skips jobs where `proposals_count > filters.max_proposals` (e.g., `max_proposals: 10` keeps 8-proposal job and drops 15-proposal job).
- `signal-pulls` allows non-Upwork queries with `interval_minutes: 60` or `360` (rejecting `< 60` for non-Upwork) and respects per-query `interval_minutes` in `runDuePulls`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-signals-core.test.ts`
Expected: FAIL (missing `upworkWinabilityScore`, `max_proposals`, `'rss'` source).

- [ ] **Step 3: Implement schema migrations, `upworkWinabilityScore`, `max_proposals`, and flexible intervals**

- Update `shared/signals.ts`: add `'rss'` to `signalSources`.
- Update `shared/upwork.ts`: add `max_proposals: number | null` (default `null`) to `UpworkFilters` & `defaultUpworkFilters`; export `upworkWinabilityScore(meta, postedAt, capturedAt, nowMs = Date.now()): number` using the exact 0–100 rubric in the spec (Freshness 0–30, Competition 0–30, Buyer quality 0–25, Budget 0–15).
- Update `server/signals-schema.ts`: if existing `signals` table CHECK constraint lacks `'rss'`, migrate table in a transaction preserving all rows/indexes.
- Update `server/signal-pulls-schema.ts`: add `'rss'` to CHECK constraint and `feed_url TEXT NOT NULL DEFAULT ''` column (additive migration when absent).
- Update `server/signal-sources/types.ts`: add `'rss'` to `pullSources`, `feed_url: string` to `SourceQuery`, optional `fetchPage` to `Connector` deps.
- Update `server/signal-sources/upwork.ts`: enforce `filters.max_proposals` inside `matchesClientFilters`.
- Update `server/signal-pulls.ts`: accept `feed_url`, `max_proposals` in `upworkFiltersSchema`, allow `[60, 360, 1440]` for non-Upwork intervals (`[15, 30, 60, 360, 1440]` for Upwork), update `claim` / `runDuePulls` to respect each query's `interval_minutes`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-signals-core.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add shared/signals.ts shared/upwork.ts server/signals-schema.ts server/signal-pulls-schema.ts server/signal-sources/types.ts server/signal-sources/upwork.ts server/signal-pulls.ts tests/track2-signals-core.test.ts
git commit -m "feat(signals): add rss schema, flexible intervals, max_proposals and Upwork winability score"
```

---

### Task 2: Upgraded Web, HN Freelancer, and RSS/Atom Connectors

**Files:**
- Modify: `server/signal-sources/web.ts`
- Modify: `server/signal-sources/hn.ts`
- Create: `server/signal-sources/rss.ts`
- Modify: `server/signal-pulls.ts`
- Modify: `server/app.ts` (pass `fetchPage` into `createSignalPulls`)
- Test: `tests/track2-connectors.test.ts`

**Interfaces:**
- Consumes: `Connector`, `RawPost`, `matchesTerms`, `plainText`, `postDay`, `publicRequest`, `fetchWebsite`.
- Produces: `rss: Connector` in `server/signal-sources/rss.ts`; upgraded `web: Connector` and `hn: Connector`; `signal_queries` validation allowing custom intent queries on `web` and requiring validated public `https://` `feed_url` on `rss`.

- [ ] **Step 1: Write the failing test in `tests/track2-connectors.test.ts`**

Test assertions:
- `web` connector with custom query `"looking for web redesign agency Dubai"` does NOT prepend `"hiring "` and calls `fetchPage` on valid non-social citations, returning the fetched page body in `RawPost.text` (up to 12,000 chars); falls back to title when `fetchPage` rejects and title length > 20; skips LinkedIn/Upwork/Indeed URLs; with bare service name `"AI automation"` still searches `"hiring AI automation"`.
- `hn` connector fetches both *"Ask HN: Who is hiring?"* and *"Ask HN: Freelancer? Seeking freelancer?"*, keeps buyer comments matching terms (`"SEEKING FREELANCER: looking for React agency..."`), and drops `"SEEKING WORK: React developer available..."`.
- `rss` connector parses both RSS 2.0 (`<item>`) and Atom (`<entry>`) XML into `RawPost[]` with `source: 'rss'`, strips HTML, filters by `query` terms, ignores malformed XML cleanly without crashing, and refuses private/non-https `feed_url` on query creation (`400`).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-connectors.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `web.ts`, `hn.ts`, `rss.ts`, and wire into `signal-pulls.ts` + `app.ts`**

- `server/signal-sources/web.ts`: detect intent words (`/\b(hiring|rfp|agency|freelance|redesign|looking for|seeking|need|tender|quote)\b/i`); if absent prepend `'hiring '`; fetch up to 5 non-blocked citation URLs via `deps.fetchPage ?? fetchWebsite` (concurrency 2) and pass readable text (max 12,000 chars).
- `server/signal-sources/hn.ts`: query both `Ask HN: Who is hiring?` and `Ask HN: Freelancer? Seeking freelancer?`; on freelancer thread exclude `/^\s*seeking\s+work\b/i` and require buyer-intent words (`/\b(seeking|looking for|need|hiring|budget|project|contractor|freelancer|agency)\b/i`).
- `server/signal-sources/rss.ts`: fetch `query.feed_url` via `deps.fetchText` (defaulting to `publicRequest(url, { maxBytes: 2_000_000, followRedirects: false })`); extract `<item>` (RSS) and `<entry>` (Atom) via safe non-entity XML/tag extraction (decoding standard entities + CDATA), apply `matchesTerms`, cap at 25 posts.
- `server/signal-pulls.ts`: register `rss` in `connectors`; update `validateInput` so `web` accepts any non-empty clean query (no longer locked exclusively to exact category names) and `rss` validates `feed_url` with `webUrl` + `checkedUrl` (`https:` only). Pass `fetchPage` from `createApp` options.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-connectors.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/signal-sources/web.ts server/signal-sources/hn.ts server/signal-sources/rss.ts server/signal-pulls.ts server/app.ts tests/track2-connectors.test.ts
git commit -m "feat(signals): upgrade web & HN connectors and add RSS/Atom feed connector"
```

---

### Task 3: ATS Board Auto-Discovery Endpoint

**Files:**
- Create: `server/signal-sources/ats-discover.ts`
- Modify: `server/signal-pulls.ts`
- Modify: `server/app.ts` (injectable `discoverAtsBoards` test seam)
- Test: `tests/track2-ats-discover.test.ts`

**Interfaces:**
- Produces in `server/signal-sources/ats-discover.ts`:
  - `export interface DiscoveredBoard { lead_id: number; company_name: string; source: 'greenhouse' | 'lever' | 'ashby'; board_token: string; already_configured: boolean }`
  - `export function extractAtsBoardsFromHtml(html: string, baseUrl: string): Array<{ source: 'greenhouse' | 'lever' | 'ashby'; board_token: string }>`
  - `export async function scanLeadForAtsBoards(website: string, request?: typeof publicRequest): Promise<Array<{ source: 'greenhouse' | 'lever' | 'ashby'; board_token: string }>>`
- Endpoint: `POST /api/projects/:projectId/signals/discover-boards` (admin-only, returns `{ boards: DiscoveredBoard[], scanned: number }`).

- [ ] **Step 1: Write the failing test in `tests/track2-ats-discover.test.ts`**

Test assertions:
- `extractAtsBoardsFromHtml` extracts `greenhouse` from `https://boards.greenhouse.io/acme`, `lever` from `https://jobs.lever.co/beta-inc/123`, `ashby` from `https://jobs.ashbyhq.com/gamma` and deduplicates tokens.
- `POST /api/projects/:projectId/signals/discover-boards` returns `403` for an assigned researcher, `404` for an unassigned project, and for an admin scans project leads using the injected `discoverAtsBoards` seam, marking boards already present in `signal_queries` with `already_configured: true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-ats-discover.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `server/signal-sources/ats-discover.ts` and mount route in `server/signal-pulls.ts`**

- Live bounded scan via `publicRequest` (up to 20 non-archived leads with websites, concurrency 3, 6s timeout, `maxBytes: 500_000`, `followRedirects: false` checking `Location` header for ATS URLs as well as `<a href>` on homepage and up to one `/careers` or `/jobs` link).
- Mount `POST /api/projects/:projectId/signals/discover-boards` in `createSignalPulls` (reusing `adminProject` + `manualRunLimit`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-ats-discover.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/signal-sources/ats-discover.ts server/signal-pulls.ts server/app.ts tests/track2-ats-discover.test.ts
git commit -m "feat(signals): add ATS board auto-discovery endpoint"
```

---

### Task 4: Signals Inline Company Edit, Priority Sort, and Bulk Triage

**Files:**
- Modify: `server/signals.ts`
- Modify: `server/app.ts`
- Test: `tests/track2-signals-triage.test.ts`

**Interfaces:**
- Produces in `server/signals.ts`:
  - `updateSignalCompany(db, project, signalId, actor, body): Signal`
  - `bulkSignalsAction(db, project, actor, body, startQualificationJob): { action: string; succeeded: number; skipped: Array<{ id: number; reason: string }>; lead_ids: number[]; job_id: number | null; qualify_warning: string }`
  - `listSignals` supports `sort=newest | priority` (returns signals ordered by `upworkWinabilityScore` / matched-category priority when `sort=priority`).
- Routes in `server/app.ts`:
  - `PATCH /api/projects/:projectId/signals/:signalId/company`
  - `POST /api/projects/:projectId/signals/bulk`

- [ ] **Step 1: Write the failing test in `tests/track2-signals-triage.test.ts`**

Test assertions:
- A `NEW` signal with empty `company_name` fails `accept` (`409`), then `PATCH .../company` sets `{ company_name: 'Kestrel Robotics', company_website: 'https://kestrel.example' }`, and subsequent `accept` succeeds and creates/links the lead.
- `PATCH .../company` refuses `ACCEPTED` or `DISMISSED` signals (`409`) and strips/rejects invalid URLs (`400`).
- `POST .../signals/bulk` with `action: 'dismiss'` dismisses selected `NEW` signals and skips already-accepted ones; `action: 'accept'` accepts valid signals and reports `skipped` for signals lacking a company name; `action: 'accept_and_qualify'` starts a `qualification_jobs` job (`job_id > 0`) when ready, AND when a job is already running (or training is unpublished) still commits accepted signals and returns `job_id: null` with non-empty `qualify_warning`.
- `GET .../signals?sort=priority` ranks a high-winability Upwork signal ahead of a low-winability newer one.
- Unassigned researcher receives `404` on both new endpoints.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-signals-triage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `updateSignalCompany`, `bulkSignalsAction`, priority sort, and routes**

- Update `acceptSignal` so if `details.company_name` was explicitly set via `updateSignalCompany` (i.e. already present & clean), it can accept even when the original post text didn't print the company name verbatim (still stripping personal details and validating via `leadSchema`).
- Implement `bulkSignalsAction` (cap `ids` at 50) using a transaction for the signal/lead updates, then invoking `qualificationJobs.start` outside/after commit so a `409`/`404` from `qualificationJobs.start` produces `{ job_id: null, qualify_warning: err.message }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-signals-triage.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/signals.ts server/app.ts tests/track2-signals-triage.test.ts
git commit -m "feat(signals): add inline company edit, priority sorting, and bulk triage"
```

---

### Task 5: Citation `source_kind` Isolation & Google Maps `list_data` Exemption

**Files:**
- Modify: `server/research-schema.ts`
- Modify: `server/lead-research.ts`
- Modify: `server/lead-filters.ts`
- Modify: `server/quick-decision.ts`
- Modify: `server/import.ts`
- Modify: `shared/research.ts`
- Test: `tests/track2-provenance-isolation.test.ts`

**Interfaces:**
- Produces in `server/research-schema.ts`: `lead_research_citations.source_kind TEXT NOT NULL DEFAULT 'website' CHECK (source_kind IN ('website','google_places'))`.
- Produces in `shared/research.ts`: `FieldCitation.source_kind?: 'website' | 'google_places'`.
- Produces in `server/import.ts`: `listData` preserves strictly matched `https://maps.google.com/...` and `https://www.google.com/maps/...` URLs while still rejecting emails, phone numbers, and LinkedIn profile URLs.

- [ ] **Step 1: Write the failing test in `tests/track2-provenance-isolation.test.ts`**

Test assertions:
- Inserting a `lead_research_citations` row with `source_kind='google_places'` and `field='contact_phone'` for a no-website lead:
  - Does NOT produce `kind: 'website'` evidence in `qualificationContext`.
  - Does NOT match `researchedSql` (lead is not marked Researched).
  - Does NOT appear in facts passed to Jev in `quick-decision.ts` (and `contact_*` citations are never sent to Jev regardless of `source_kind`).
  - IS returned in `/research-profile` (`citations`) and IS deleted when the lead's contact is erased.
- `listData({ 'Google Maps': 'https://maps.google.com/?cid=10281119596374313554', 'Phone Note': '+971 50 123 4567', 'Email Note': 'a@b.com' })` keeps `'Google maps'` and strips `'Phone note'` and `'Email note'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-provenance-isolation.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `source_kind` migration, query filters, and Google Maps URL exemption**

- `server/research-schema.ts`: add `source_kind TEXT NOT NULL DEFAULT 'website' CHECK (source_kind IN ('website','google_places'))` (additive `ALTER TABLE` if column missing).
- `server/lead-research.ts`: include `source_kind` in `citations()` select; in `qualificationContext()` filter `cited` to `source_kind !== 'google_places'`.
- `server/lead-filters.ts`: update `researchedSql` to check `r.source_kind='website'`.
- `server/quick-decision.ts`: filter `lead_research_citations` query to `source_kind='website' AND field NOT LIKE 'contact_%'`.
- `server/import.ts`: allow `googleMapsUrl = /^https:\/\/(?:www\.google\.com\/maps\/|maps\.google\.com\/)\S+$/i` to bypass `personalValue(value)` (still rejecting if value contains `@` or `linkedin.com/in/`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-provenance-isolation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/research-schema.ts server/lead-research.ts server/lead-filters.ts server/quick-decision.ts server/import.ts shared/research.ts tests/track2-provenance-isolation.test.ts
git commit -m "feat(provenance): isolate google_places citations and allow Google Maps URLs in list_data"
```

---

### Task 6: Google Places Settings & Local/Weak-Website Discovery Backend

**Files:**
- Modify: `tests/env.ts` (clear `GOOGLE_PLACES_API_KEY`)
- Create: `shared/discovery.ts`
- Create: `server/google-places.ts`
- Create: `server/discovery.ts`
- Modify: `server/app.ts` (mount Google Places settings + Discovery routes, expose `googlePlacesSearch` option on `createApp`)
- Test: `tests/track2-discovery.test.ts`

**Interfaces:**
- Produces in `shared/discovery.ts`: `GooglePlacesSettings`, `DiscoveryCandidate`, `DiscoveryPreviewResponse`, `DiscoveryImportRequest`, `DiscoveryImportResponse`.
- Produces in `server/google-places.ts`:
  - `getGooglePlacesConfig(db, secrets)`
  - `searchGooglePlaces(params: { apiKey: string; query: string; location: string; maxResults: number }, request?: typeof publicRequest): Promise<PlaceResult[]>`
  - `installGooglePlacesSettings(app, deps)` (`GET/PUT /api/settings/google-places`, `POST /api/settings/google-places/test`)
- Produces in `server/discovery.ts`:
  - `installDiscovery(app, deps)` (`POST /api/projects/:projectId/leads/discover`, `POST /api/projects/:projectId/leads/discover/import`)

- [ ] **Step 1: Write the failing test in `tests/track2-discovery.test.ts`**

Test assertions:
- Admin can save, read masked preview (`has_key: true`, key never returned in full), test, and clear the Google Places API key; researcher gets `403`.
- `POST /api/projects/:projectId/leads/discover` calls injected `googlePlacesSearch`, filters out `CLOSED_PERMANENTLY`, detects existing project duplicates via `findDuplicate`, optionally runs `siteHealth` via injected `fetchPage` for up to 20 candidates with websites, and returns preview rows without writing to DB.
- `POST /api/projects/:projectId/leads/discover/import` imports selected rows via `importLeads`, stores `contact_phone` + `lead_research_citations` (`source_kind='google_places'`), stores non-PII `list_data` (`Google rating`, `Google reviews`, `Google category`, `Google maps`), skips duplicates, and on `qualify: true` starts a qualification job (or returns `job_id: null` + `qualify_warning` when a job is already running / training unpublished).
- Unassigned researcher receives `404` on both project discovery endpoints.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-discovery.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `shared/discovery.ts`, `server/google-places.ts`, `server/discovery.ts`, and mount in `server/app.ts`**

- Update `tests/env.ts` to delete `GOOGLE_PLACES_API_KEY`.
- `server/google-places.ts`: POST `https://places.googleapis.com/v1/places:searchText` via `publicRequest` (`followRedirects: false`, `X-Goog-Api-Key`, minimal `X-Goog-FieldMask` from spec, paginated up to 3 pages of 20 results).
- `server/discovery.ts`: parse `addressComponents` for `city` (`locality`) & `country`, check duplicates, run bounded `siteHealth` (concurrency 4, 5s timeout per site) when `check_site_health: true`, import via `importLeads` + write `source_kind='google_places'` phone citation inside a transaction, then optionally call `qualificationJobs.start`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-discovery.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/env.ts shared/discovery.ts server/google-places.ts server/discovery.ts server/app.ts tests/track2-discovery.test.ts
git commit -m "feat(discovery): add Google Places API settings and local business discovery endpoints"
```

---

### Task 7: Chrome Extension "Save as Lead" Duplicate Check Backend & Usage Tracking

**Files:**
- Modify: `server/app.ts` (add `GET /api/projects/:projectId/leads/check-duplicate` and record `X-Innovista-Capture: chrome` on `POST /api/projects/:projectId/leads`)
- Modify: `server/extension-usage.ts` (support optional `lead_id` or record lead capture events cleanly)
- Test: `tests/track2-chrome-lead.test.ts`

**Interfaces:**
- Endpoint: `GET /api/projects/:projectId/leads/check-duplicate?name=...&website=...` -> `{ duplicate: boolean; lead: { id: number; name: string; status: string; score: number | null } | null }`.
- `POST /api/projects/:projectId/leads` records Chrome extension usage when `X-Innovista-Capture: chrome` header is present.

- [ ] **Step 1: Write the failing test in `tests/track2-chrome-lead.test.ts`**

Test assertions:
- `GET /api/projects/:projectId/leads/check-duplicate` finds an existing lead by domain or name inside the project, returns `{ duplicate: false, lead: null }` for a fresh company, and returns `404` for an unassigned project.
- `POST /api/projects/:projectId/leads` with `X-Innovista-Capture: chrome` creates the lead and increments admin extension capture usage (`saved`), and returns `409` / records `duplicate` if already present when appropriate.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-chrome-lead.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement duplicate check route and capture usage hook**

- Add `GET /api/projects/:projectId/leads/check-duplicate` using `findDuplicate(db, project.id, { name, website })`.
- Hook `X-Innovista-Capture: chrome` on `POST /api/projects/:projectId/leads` to call `recordExtensionCapture`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --import ./tests/env.ts --test tests/track2-chrome-lead.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/app.ts server/extension-usage.ts tests/track2-chrome-lead.test.ts
git commit -m "feat(extension): add lead duplicate-check endpoint and chrome lead capture tracking"
```

---

### Task 8: Frontend — Signals Bulk Triage, Inline Edit, Priority Sort, RSS/ATS/Web Sources UI

**Files:**
- Modify: `src/Signals.tsx`
- Modify: `src/SignalSources.tsx`
- Modify: `src/Signals.css`

**Interfaces:**
- Consumes: `PATCH .../signals/:id/company`, `POST .../signals/bulk`, `GET .../signals?sort=priority`, `POST .../signals/discover-boards`, `signal_queries` (`rss`, `feed_url`, `interval_minutes`, `max_proposals`), `upworkWinabilityScore`.

- [ ] **Step 1: Update `src/Signals.tsx` and `src/Signals.css`**

- Add `Sort by: Newest | Priority` dropdown (`sort` query param).
- Display `Win score N` pill on Upwork signal cards (`upworkWinabilityScore`).
- Add selection checkboxes on `NEW` signals, Select All visible toggle, and bulk action bar (**Accept selected**, **Accept & qualify selected**, **Dismiss selected**) surfacing `qualify_warning` if returned.
- Add inline **Edit company** toggle on `NEW` signal cards (company name + website inputs → `PATCH .../company`), enabling immediate Accept even when AI couldn't ground a company name.

- [ ] **Step 2: Update `src/SignalSources.tsx`**

- Add `'rss'` to connector selector with `Feed URL (https://...)` input + quick-fill preset chips (Remotive, We Work Remotely, Arbeitnow).
- Allow custom intent queries for `'web'` (keeping published service category chips as quick-fill helpers).
- Expose `Polling interval` selector (`1h`, `6h`, `24h`) for non-Upwork connectors and `Max proposals` input inside Upwork filters.
- Add **"Discover ATS boards from leads"** button (admin-only) calling `POST .../signals/discover-boards` and displaying discovered Greenhouse/Lever/Ashby boards with one-click **Add board** buttons.

- [ ] **Step 3: Type-check and build**

Run: `npm run lint && npm run build`
Expected: PASS with zero TypeScript or Vite errors.

- [ ] **Step 4: Commit**

```bash
git add src/Signals.tsx src/SignalSources.tsx src/Signals.css
git commit -m "feat(ui): add signals bulk triage, inline company edit, RSS/ATS discovery, and Upwork winability"
```

---

### Task 9: Frontend — Google Places Settings, "Discover Companies" Modal, and Chrome Capture Lead Mode

**Files:**
- Create: `src/GooglePlacesSettings.tsx`
- Modify: `src/Settings.tsx`
- Create: `src/LeadDiscovery.tsx`
- Create: `src/LeadDiscovery.css`
- Modify: `src/Leads.tsx` (add **"Discover companies"** button beside Import)
- Modify: `src/ExtensionCapture.tsx`
- Modify: `src/extensionCaptureForm.tsx`

**Interfaces:**
- Consumes: `/api/settings/google-places`, `/api/projects/:projectId/leads/discover`, `/api/projects/:projectId/leads/discover/import`, `/api/projects/:projectId/leads/check-duplicate`, `POST /api/projects/:projectId/leads`.

- [ ] **Step 1: Create `src/GooglePlacesSettings.tsx` and wire into `src/Settings.tsx`**

- Admin-only panel under Workspace settings to save, test, and remove the Google Places API key (matching `JevSettings.tsx` / `UpworkSettings.tsx` patterns).

- [ ] **Step 2: Create `src/LeadDiscovery.tsx` + `src/LeadDiscovery.css` and mount trigger in `src/Leads.tsx`**

- Modal/panel opened from **"Discover companies"** button beside **Import** in `src/Leads.tsx`.
- Form: Business type / niche (`query`), Location (`city, country`), Max results (`20` / `40` / `60`), checkbox *"Run quick website health check"*.
- Preview list: filter pills (*All*, *No website*, *Weak website*, *New only*), duplicate badges (`Already in project · <status>`), site-health pills, checkboxes, inline tip when `project.weak_site_opportunity` is off, and **Import selected** / **Import & qualify** buttons (displaying `qualify_warning` if returned).

- [ ] **Step 3: Upgrade `src/ExtensionCapture.tsx` and `src/extensionCaptureForm.tsx`**

- Remember last-used project ID in `localStorage` (`innovista_capture_project`), validated against accessible `projects`.
- Add capture mode toggle: **Save as Signal** (default for LinkedIn/Indeed/Upwork/HN/Greenhouse/Lever/Ashby) vs **Save as Lead** (default for regular company websites).
- In **Save as Lead** mode: clean page title/origin into Company Name + Website inputs, check `GET /api/projects/:projectId/leads/check-duplicate` on project/field change (showing existing lead link if duplicate), and provide **Save lead** and **Save & qualify** actions.

- [ ] **Step 4: Run full verification suite**

Run: `npm run check`
Expected: `lint`, all `tests/*.test.ts`, and `build` PASS cleanly.

- [ ] **Step 5: Commit**

```bash
git add src/GooglePlacesSettings.tsx src/Settings.tsx src/LeadDiscovery.tsx src/LeadDiscovery.css src/Leads.tsx src/ExtensionCapture.tsx src/extensionCaptureForm.tsx
git commit -m "feat(ui): add Google Places discovery modal, settings panel, and Chrome Save-as-Lead capture"
```
