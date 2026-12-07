# Track 2 — Higher-Volume Lead Flow & Signal Discovery

Date: 2026-12-07  
Status: Ready for approval (builder check complete)  
Delivery wave: Wave 1 (parallel with Track 5 in its own git worktree, then merged into `main`)

## Intent & Why

The team is struggling to keep enough qualified, reachable leads flowing into projects each week. Today, the app has a strong qualification engine and initial Buying Signals support, but top-of-funnel volume is throttled by five concrete bottlenecks in the current code:

1. The web signal puller (`server/signal-sources/web.ts`) only passes the page title (`text: title`) into AI extraction, searches only `'hiring ' + serviceCategory`, and is capped at 5 results per day — so most web hits lack enough text to extract a verified company or quote.
2. Free/compliant job & intent feeds are narrow: HN only checks *"Who is hiring?"* (missing *"Freelancer? Seeking freelancer?"*), ATS boards (Greenhouse/Lever/Ashby) must be hand-entered one token at a time, and there is no generic RSS/Atom feed connector.
3. There is no built-in way to discover local/SMB businesses with **no website or weak websites** — `server/site-health.ts` can only evaluate websites already imported as leads.
4. Signals triage is slow: no bulk Accept / Accept & Qualify / Dismiss, no inline edit to supply a company name or website before accepting (causing `409` dead-ends), and Upwork signals lack winability scoring/sorting and a max-proposals filter.
5. The Chrome extension only captures a page as a Signal (multi-click flow, no memory of last project) and cannot save a company website directly as a Lead with a duplicate check.

## Goals

- Significantly increase weekly qualified lead volume without sacrificing evidence rigor or blowing AI token budgets.
- Support both **high-intent buying signals** (upgraded Web, HN Freelancer, RSS/Atom, ATS auto-discovery, prioritized Upwork) and **local/SMB weak-or-missing-website discovery** (optional Google Places API).
- Make triaging Signals and capturing leads from Chrome dramatically faster.
- Keep all tests deterministic and offline (injected fetchers/stubs; zero live network calls in tests).

## Non-Goals & Anti-Goals

- **No LinkedIn scraping bots or human-mimicking automation.** Chrome capture remains strictly user-initiated on the active tab.
- **No third-party personal email enrichment (Apollo, Hunter, Lusha).** Personal email addresses and people contacts stay website-only.
- **No silent auto-accept / auto-qualify of automated signal pulls.** Signals still land as `NEW` so the team controls AI token spend via bulk triage.
- **No moving Upwork outreach off Upwork.** Upwork signals stay on the Upwork proposal workflow.
- **No silent overwriting of existing leads or manually typed fields.** All imports go through `importLeads` + `findDuplicate` + `lead_field_history`.

## Constraints & Invariants

- All [AGENTS.md](../../../AGENTS.md) invariants hold: project-scoped queries (404 on unassigned projects), CSRF + same-origin on writes, admin-only API key management and source-query management, encrypted secrets at rest, public-network SSRF protection via `server/network.ts` (`fetchWebsite` / `publicRequest`), no raw provider errors or keys logged.
- **Google Places business phone rule (explicit scoped exception to website-only contacts):** Businesses discovered via Google Places with no website would otherwise be unreachable. Therefore, Google Places discovery may store the business's **publicly listed main business phone** into `leads.contact_phone` (and its Google Maps URL in `list_data`) with explicit provenance (`lead_research_citations` row with `source_kind = 'google_places'`, `source_url = Google Maps URL`, `evidence = "Listed business phone on Google Places"`), fully erasable just like any contact. Personal emails and named contacts remain strictly website-only.
  - *Builder call (citation isolation):* Add `source_kind TEXT NOT NULL DEFAULT 'website' CHECK (source_kind IN ('website','google_places'))` to `lead_research_citations`. Update `qualificationContext` (`server/lead-research.ts`), `researchedSql` (`server/lead-filters.ts`), and `quick-decision.ts` to filter `source_kind = 'website'` (and ensure `quick-decision.ts` never sends `contact_*` fields to Jev). Contact erasure (`DELETE .../contact`) continues deleting all `contact_*` rows regardless of `source_kind`, and `CompanyOverview` / `CompanyFacts` continues rendering provenance for both kinds.
  - *Builder call (Google Maps URL in `list_data`):* In `listData()` (`server/import.ts`), explicitly allow strictly validated `https://maps.google.com/...` and `https://www.google.com/maps/...` URLs to bypass the 7-digit `personalDetail` regex (since Google Maps CIDs contain 15–20 digits) while keeping `personalDetail` stripping unchanged for every other value.
- **Worktree isolation:** Do not redesign app shell navigation or global light-theme CSS variables (owned by Track 5). New Track 2 UI components use existing semantic classes (`.panel`, `.button`, `.signals-*`, etc.) so they automatically inherit Track 5's light theme on merge.

## Approaches Considered

### Approach 2A — Modular Connectors + Dedicated "Discover Companies" Flow (Picked)

- Keep **Signals** focused on buying-intent posts (upgraded Web puller with page-text fetch + custom queries, HN Freelancer thread, generic RSS/Atom feed connector, ATS board auto-discovery from project leads, configurable intervals, Upwork winability score + max-proposals filter, bulk actions & inline company edit).
- Add a dedicated **"Discover companies"** flow inside Lead Research for **Google Places** (niche + city/country → 20–60 preview rows with *No website / Weak website* filter via `site-health.ts`, duplicate status badges, one-click Import or Import & Qualify).
- Upgrade Chrome extension capture review to support **"Save as Signal"** and **"Save as Lead"** (with duplicate check) plus last-used project memory.
- *Trade-off:* Adds one new modal/panel entry point ("Discover companies") beside Import in Lead Research, in exchange for keeping directory rows out of the high-intent Signals inbox and avoiding an extra Accept hop.

### Approach 2B — Route Google Places Businesses into the Signals Inbox

- *Trade-off:* Single inbox, but floods buying signals with 20–60 directory rows per search and forces an unnecessary Accept step on companies that aren't job posts.

**Decision:** Approach 2A, confirmed by the user.

---

## Detailed Design

### 1. Upgraded Automated Signal Sources

#### 1.1 Schema updates (`server/signal-pulls-schema.ts`, `server/signals-schema.ts`, `shared/signals.ts`)
- Expand `signalSources` in `shared/signals.ts` and the `signals.source` CHECK constraint to include `'rss'`.
- Expand `pullSources` in `server/signal-sources/types.ts` and `signal_queries.source` CHECK constraint to include `'rss'` (additive table migration, matching the existing `'upwork'` migration pattern in `server/signal-pulls-schema.ts`).
- Allow `interval_minutes` (`60`, `360`, `1440` for non-Upwork; `15`, `30`, `60`, `360`, `1440` for Upwork) on all `signal_queries` instead of hardcoding `1440` for non-Upwork sources.
- Update `claim` in `server/signal-pulls.ts` to respect each query's own `interval_minutes` (with a minimum floor of 60 minutes for non-Upwork sources and 15 minutes for Upwork).
- Add `max_proposals: number | null` to `UpworkFilters` in `shared/upwork.ts` and `upworkFiltersSchema` in `server/signal-pulls.ts` (client-side filter in `server/signal-sources/upwork.ts` skips jobs where `proposals_count !== null && proposals_count > max_proposals`).

#### 1.2 Web puller upgrade (`server/signal-sources/web.ts`)
- Allow **custom intent queries** (not restricted to exact published service category names): admins can either pick a published service category OR type a custom search query (e.g., `"looking for web redesign agency" Dubai`, `"RFP AI automation"`). Keep the existing `'hiring ' + query` prefix only when the user picks a bare service category without intent words, OR let the query string be passed directly with an optional intent helper chip in UI (cleanest: pass `query.query` directly if it already contains intent terms like `hiring`, `rfp`, `agency`, `freelance`, `redesign`, `looking for`, `seeking`, `need`; otherwise search `'hiring ' + query.query`).
- For each returned citation URL (excluding `linkedin`, `upwork`, `indeed`, and social/directory blocklist), **fetch the actual public page** through `fetchWebsite` (`server/network.ts`, bounded timeout & size, max 5 fetches per query run, concurrent cap 2) and pass the extracted readable page text (up to 12,000 chars) as `RawPost.text` instead of `text: title`. If a page fetch fails/blocks, fall back to title only if title is descriptive (> 20 chars), otherwise skip.
- Inject `fetchPage` into connector `deps` so tests remain 100% offline and deterministic.

#### 1.3 Hacker News connector upgrade (`server/signal-sources/hn.ts`)
- Fetch BOTH the latest `"Ask HN: Who is hiring?"` thread AND the latest `"Ask HN: Freelancer? Seeking freelancer?"` thread from HN Algolia API.
- For the Freelancer thread, keep only comments that look like buyers seeking help (`/\b(seeking|looking for|need|hiring|budget|project)\b/i` and not starting with `SEEKING WORK`), matching `query.query` terms.

#### 1.4 Generic RSS / Atom connector (`server/signal-sources/rss.ts`)
- New connector `rss`: uses `board_token` (or a dedicated validated public `https://` feed URL stored in `board_token` / `feed_url` — reuse `board_token` column up to 500 chars or add `feed_url` column; **decision: add nullable/default `''` column `feed_url` on `signal_queries`** so `board_token` stays strictly `[A-Za-z0-9_-]{1,100}` for ATS boards!).
- Fetches the public feed URL via `publicRequest` (SSRF-safe, `maxBytes: 2_000_000`, `followRedirects: false`), parses RSS 2.0 `<item>` and Atom `<entry>` entries safely with regex/XML parser (no external XML entity expansion / no XXE — simple tag extraction or safe non-entity parser), strips HTML to plain text, filters by optional `query` keywords (`matchesTerms`), and emits up to 25 `RawPost` items (`source: 'rss'`).
- Provide starter preset chips in UI (e.g., Remotive, We Work Remotely, Arbeitnow — just pre-filling the URL field; admin can paste any public RSS/Atom job, funding, or RFP feed).

#### 1.5 ATS Board Auto-Discovery (`server/signal-sources/ats-discover.ts`)
- Admin-only endpoint: `POST /api/projects/:projectId/signals/discover-boards` (with dedicated rate limit).
- *Builder call (live raw-HTML scan):* Because `fetchWebsite` strips HTML tags/off-site links and `pages_read` only stores same-origin pages, `discover-boards` performs bounded live raw-HTML fetches (via `publicRequest`, capped at 20 non-archived leads with websites per call, concurrency 3, 6s timeout per fetch, max 500 KB per page) inspecting homepage + `/careers` / `/jobs` `<a href>` attributes and redirect `Location` headers for `boards.greenhouse.io/<token>`, `jobs.lever.co/<token>`, or `jobs.ashbyhq.com/<token>`.
- Expose an injectable `discoverAtsBoards` seam in `createApp` so tests stay deterministic and offline.
- Returns discovered `{ lead_id, company_name, source, board_token, already_configured }` candidates so the admin can add selected ATS board queries in one click.

---

### 2. Signals Inbox UX & Upwork Winability

#### 2.1 Upwork winability score (`shared/upwork.ts`)
- Deterministic, transparent 0–100 `upworkWinabilityScore(meta, postedAt, capturedAt)` function shared between server and UI:
  - **Freshness** (0–30 pts): < 2h = 30, < 6h = 22, < 24h = 12, older = 4.
  - **Low competition** (0–30 pts): < 5 proposals = 30, 5–10 = 22, 11–20 = 12, 21–35 = 5, > 35 = 0.
  - **Buyer quality** (0–25 pts): payment verified (+10), client total spent >= $1k (+5) / >= $10k (+10), rating >= 4.5 (+5).
  - **Budget fit** (0–15 pts): fixed budget >= $1,000 or hourly max >= $40 (+15), fixed >= $300 or hourly >= $20 (+8), unknown (+5).
- Signals list supports `sort=newest | priority` (where `priority` sorts Upwork signals by winability score DESC and non-Upwork signals by matched-category + recency) and displays a clear score badge (e.g. `Win score 84`) on Upwork cards.

#### 2.2 Inline company edit & bulk triage (`server/signals.ts`, `server/app.ts`, `src/Signals.tsx`)
- `PATCH /api/projects/:projectId/signals/:signalId/company`: allows any project member to set/correct `company_name` and `company_website` (validated through `leadSchema.shape.name` / `webUrl`, stripping personal info, refused if already `ACCEPTED` or `DISMISSED`). `acceptSignal` then uses the edited company details when present (so signals where AI couldn't ground a company name can be fixed in 2 seconds and accepted instead of hitting a `409`).
- `POST /api/projects/:projectId/signals/bulk`: accepts `{ ids: number[] (max 50), action: 'accept' | 'accept_and_qualify' | 'dismiss' }`.
  - `dismiss`: dismisses all eligible `NEW` signals in one transaction.
  - `accept` / `accept_and_qualify`: accepts each eligible `NEW` signal (returning per-id results: `accepted`, `skipped` with reason e.g. missing company name, `lead_ids`).
  - *Builder call (partial success on qualification job conflict):* For `accept_and_qualify`, commit accepted signals first, then attempt to start a single server-side qualification job (`scope: 'ids'`, `ids: createdOrLinkedLeadIds`) via `qualification-jobs.ts`. If a job is already running, training is unpublished/stale, or AI is unconfigured, preserve the accepted signals and return `job_id: null` with a clear `qualify_warning` message rather than rolling back or violating the single-running-job invariant.
- UI in `src/Signals.tsx`: checkboxes on `NEW` signals, Select All visible, floating/inline bulk action bar (**Accept selected**, **Accept & qualify selected**, **Dismiss selected**), and inline edit button on company name/website.

---

### 3. Google Places Local / Weak-Website Business Discovery

#### 3.1 Encrypted API Key Settings (`server/google-places.ts`, `src/Settings.tsx`)
- Administrator-only Workspace Setting under Settings: `GET /api/settings/google-places` and `PUT /api/settings/google-places` + `POST /api/settings/google-places/test`.
- Key stored encrypted in `settings` table (`google_places_api_key`), falling back to `GOOGLE_PLACES_API_KEY` env var (cleared in `tests/env.ts` so tests never hit Google!). Never returned in full to browser (only `has_key`, `key_preview`, `source`).
- Uses Google Places API (New) Text Search endpoint `https://places.googleapis.com/v1/places:searchText` via `publicRequest` (`followRedirects: false`, fixed host `places.googleapis.com`, field mask requesting ONLY: `places.id,places.displayName,places.formattedAddress,places.addressComponents,places.websiteUri,places.nationalPhoneNumber,places.internationalPhoneNumber,places.primaryTypeDisplayName,places.rating,places.userRatingCount,places.businessStatus,places.googleMapsUri,nextPageToken`).

#### 3.2 Discovery & Site-Health Preview (`server/discovery.ts`, `src/LeadDiscovery.tsx`)
- Project-scoped endpoints (accessible to project members, rate-limited):
  - `POST /api/projects/:projectId/leads/discover`: `{ query: string (e.g. "dental clinics"), location: string (e.g. "Dubai, UAE"), max_results: 20 | 40 | 60, check_site_health: boolean }`.
  - Calls Google Places Text Search (up to 3 pages of 20 results), filters out `CLOSED_PERMANENTLY`.
  - Matches each candidate against existing project leads using `findDuplicate` (reporting `existing_lead_id`, `existing_status`, `existing_score`).
  - When `check_site_health: true` (optional, capped at first 20 candidates with websites, concurrency 4, short 5s timeout per site via `fetchWebsite` + `siteHealth`), computes quick `site_health_findings` (e.g., `No website`, `HTTP only`, `No mobile viewport`, `Old copyright`, `Slow`, `Unreachable`).
  - *Builder call (`weak_site_opportunity` gating):* Previewing `check_site_health` and filtering by *No website / Weak website* is allowed for any project member regardless of `project.weak_site_opportunity` (it is read-only preview triage). Qualification itself retains `AGENTS.md`'s admin-only `weak_site_opportunity` rule unchanged; when `project.weak_site_opportunity` is off, the Discovery UI displays a clear notice before **Import & qualify** explaining that an administrator can enable *"A missing or weak website is an opportunity"* in Project settings if they want qualification to score weak/missing websites positively.
  - Returns preview candidates (nothing saved yet).
- `POST /api/projects/:projectId/leads/discover/import`: `{ leads: SelectedDiscoveryRow[], qualify: boolean }`.
  - Validates and imports selected candidates through `importLeads` (`onDuplicate: 'skip'`), populating `name`, `website`, `city`, `country`, `industry` (from `primaryTypeDisplayName`), `contact_phone` (business phone, recorded in `lead_research_citations` with `source_kind = 'google_places'`, Google Maps URL as `source_url`, and `'Listed business phone on Google Places'` as `evidence`), and `list_data` (`Google rating`, `Google reviews`, `Google category`, `Google Maps` URL — non-PII).
  - *Builder call (partial success on qualification job conflict):* If `qualify: true`, import the leads first and then attempt to start a qualification job (`scope: 'ids'`) on the newly created lead IDs; if a job is already running, training isn't published, or AI isn't configured, keep the imported leads and return `{ created_ids, skipped_count, job_id: null, qualify_warning }`.
- UI: **"Discover companies"** button next to **Import** in `src/Leads.tsx` opening `src/LeadDiscovery.tsx` modal/drawer with niche + location inputs, filter pills (*All*, *No website*, *Weak website*, *New only*), checkboxes, and **Import selected** / **Import & qualify** actions.

---

### 4. Chrome Extension Upgrade

- **Last-used project memory (`src/ExtensionCapture.tsx`):** Persist last selected project ID in `localStorage` (keyed per origin, validated against the user's current accessible `projects` list on load) so repeat captures pre-select the project automatically.
- **Two capture modes in Review screen (`src/ExtensionCapture.tsx`, `src/extensionCaptureForm.tsx`):**
  - **Save as Signal** (default on known job boards: LinkedIn, Indeed, Upwork, HN, Greenhouse, Lever, Ashby) — existing behavior.
  - **Save as Lead** (auto-selected on regular company websites, or user-switchable on any page) — pre-fills Company Name (cleaned page title / domain), Website (page origin), and checks duplicate status via `GET /api/projects/:projectId/leads/check-duplicate?name=...&website=...`. Submitting calls `POST /api/projects/:projectId/leads` (and optionally **"Save & qualify"** to kick off qualification immediately) with `X-Innovista-Capture: chrome` header so admin capture usage tracks both signal and lead saves.
- No new Chrome permissions needed (`activeTab` + `scripting` + `storage` already cover everything).

---

## Testing Strategy

- Add `GOOGLE_PLACES_API_KEY` clearing to `tests/env.ts`.
- Inject `googlePlacesSearch` and `fetchPage` options into `createApp` so all tests use deterministic in-memory fixtures.
- Test coverage:
  - Web puller fetches page text via `fetchPage` and skips/falls back cleanly on errors; custom queries work.
  - HN connector pulls both *"Who is hiring?"* and *"Freelancer? Seeking freelancer?"* and skips `SEEKING WORK` comments.
  - RSS/Atom connector parses both RSS 2.0 and Atom feeds, enforces SSRF/size limits, filters by terms.
  - ATS auto-discovery detects Greenhouse/Lever/Ashby tokens without duplicating existing queries.
  - Upwork `max_proposals` filter & `upworkWinabilityScore` ranking.
  - Signal inline company edit (`PATCH .../company`) unblocks `acceptSignal`; bulk `accept`, `accept_and_qualify` (queues job), and `dismiss` respect project scoping (404 on unassigned projects) and transactions.
  - Google Places settings (admin-only 403 for researcher, encrypted key never returned), discovery preview (duplicate matching + site-health check), discovery import (business phone citation recorded, duplicates skipped, optional job queued).
  - Chrome lead capture duplicate check endpoint & saving as lead with project scoping.

## Left to the Builder

- Exact regex/heuristic tuning for stripping boilerplate from RSS/Atom descriptions and cleaning page titles into default company names.
- Exact UI spacing/styling details inside `LeadDiscovery.tsx` and the Signals bulk toolbar (using existing CSS tokens/classes so Track 5's light redesign applies cleanly).
- Pagination or caching of Google Places `nextPageToken` inside a single discovery request (up to 3 pages = 60 results).
