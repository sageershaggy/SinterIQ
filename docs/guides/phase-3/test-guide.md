# IMT Phase 3 Sandbox Test Guide

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Build in scope:** **Pending** — Phase 3 tasks **3.1 through 3.6** (drafted in parallel before Phase 3 deployment to the sandbox; build commit and screenshots will be updated by the orchestrator after deploy).
**Walkthrough status:** **Pending** — live reviewer walkthrough on the sandbox has not been executed yet.
**Sandbox & UI prerequisites pending:**
1. **Phase 3 deployment to sandbox:** Pending merge and sandbox build verification.
2. **Task 3.5 UI still in development:** Task 3.5 server rules, schema, spend caps, and automated tests (`tests/dna-refresh.test.ts`) are implemented under the **13 Dec 2026 owner decision** (starts disabled, 25 refreshes/day, 2,000,000 tokens/month, 22:00–06:00 Dubai window, suggest requalification to owner only, never automatic). The 3.5 UI controls (**Settings → Company refresh**, **Profile → Refresh now** / schedule note, and **Today → What changed**) are still in development; UI rows for 3.5 remain **Pending** until connected and deployed.
3. **Sandbox AI key, published training rubric, and TEST/sink SMTP mailbox:** Needed on **Sandbox test project** for live Step 3 checks, live DNA/refresh calls, and live first-email scorecard counts.
4. **Consent wording legal approval (`3.2-A9`):** Sageer (or the legal advisor) must approve the default consent wording before any live production campaign runs.

> **Do not send real mail or use live data:** All companies in `test-companies.csv` and in the walkthrough use `example.com`, `example.org`, and `example.net` domains and `555` phone numbers. Never enter real prospect data, real credentials, or passwords into the sandbox, bug reports, or chat logs. Never send outbound mail through a production SMTP mailbox during testing.

---

## 1. Setup

### Sandbox accounts

Passwords are shared separately with the testing team. Never write passwords into guides, bug reports, or chat logs.

| Role (on screen) | Account username | What to test with this account |
|---|---|---|
| **Manager** | `sb-manager` | **Settings → Lanes, channels and consent wording**, **Settings → Weekly targets**, **Settings → Company refresh *(UI pending)***, **Campaigns** (create, edit, start, pause, **Open the form**, **New link** rotation, **Form activity (14 days)**, **Submissions** & **Erase this person's details**), **No person yet** (`They came to us` order), 4-tab company page (**Profile**, **Outreach**, **Qualification**, **Activity**), **Lane/Channel** header chips, **Where it came from**, **Monday review scorecard** + **Edit targets**, and **View as** (top right, read-only). |
| **BDA** | `sb-bda` | Read-only **Campaigns**, **Check these companies** (`They came to us` order & waiting time), **Lane/Channel** edits on owned companies, **Where it came from** toggle on owned pre-contact companies, 4-tab company page & legacy tab URLs, DNA facts with quotes/dates, manual DNA refresh *(3.5 UI pending)* & manual requalification click after suggestion, read-only **Monday review scorecard**. |
| **Sales** | `sb-sales` | Read-only **More → Campaigns**, read-only **Profile** / **Company DNA** / **Where it came from** / **Lane & Channel** chips, **Outreach** tab (**Replies** and **Calls** only — no composer, no outcome form, no **Sequences**), read-only **Qualification** (no **Training feedback**), **Activity**, read-only **Monday review scorecard** on **Pipeline**, **Companies**, and **Today**, and verifying every forbidden write/endpoint answers `403`. |

### Browser setup

1. Open **three separate browser profiles** (private windows in the same browser can share a session): one signed in as `sb-manager`, one as `sb-bda`, and one as `sb-sales`.
2. Open a **fourth unauthenticated private window** (no IMT session cookie) for submitting the public campaign form at `/c/<token>` as an outside visitor.
3. In `sb-manager` → **Settings → Research team**, confirm both `sb-bda` and `sb-sales` are assigned to **Sandbox test project**.
4. For multi-BDA isolation checks (for example, confirming BDA B cannot edit BDA A's company lane/channel or `came-to-us` mark), have `sb-manager` assign a temporary second BDA test account to the test project, or verify via the automated suites (`tests/campaigns.test.ts`, `tests/came-to-us.test.ts`).
5. **View as** (top right of the Manager top bar) is **read-only**. Always use the real `sb-bda` and `sb-sales` browser profiles to test actions and writes.

### Where to find Phase 3 screens

- **Campaigns:** **Project → Campaigns** for Manager and BDA (`#projects/<id>/campaigns`); **More → Campaigns** for Sales (read-only).
- **Public campaign form:** `/c/<64-hex-token>` (outside `/api`; opened via **Open the form** as Manager).
- **Lanes, channels and consent wording:** **Settings** (`#settings`) → **Lanes, channels and consent wording** (Manager only).
- **Weekly targets:** **Settings** (`#settings`) → **Weekly targets** (Manager only).
- **Company refresh settings *(UI pending)*:** **Settings** (`#settings`) → **Company refresh** (Manager only; server route `GET/PUT /api/settings/dna-refresh` is ready).
- **Company page 4 tabs:** `#projects/<id>/leads/<leadId>/profile`, `/outreach`, `/qualification`, `/activity`.
- **Weekly scorecard:** Strip + **Open scorecard** on **Pipeline** (`#projects/<id>/pipeline`) and **Companies** (`#projects/<id>/leads`), plus one-line summary on **Today** (`#projects/<id>/today`).

### Test CSV file

Use [`test-companies.csv`](test-companies.csv) in this folder. It contains **13 data rows** of fictional companies only (`example.com`, `example.org`, and `example.net` domains, and `555` phone numbers):

- **12 distinct companies** covering all three default lanes (**UAE SMEs**, **Partner Tech**, and **US/UK agencies**).
- **1 duplicate row:** row 7 (`Kestrel Dental Clinic`) duplicates row 1.
- **1 row missing phone:** `Vanguard Cloud Partners`.
- **1 row missing email:** `Marigold Property Group`.

### How to import `test-companies.csv`

1. In `sb-manager`, open your test project and click **Add companies → Upload a database** (from **Today** or **Companies**).
2. Choose `docs/guides/phase-3/test-companies.csv`.
3. In **Which database is this from?**, enter `Phase 3 Sandbox Test`.
4. Optionally pick a **Lane** (for example `UAE SMEs`) and **Channel** (defaults to `Database`).
5. Under **Who checks these companies?**, pick **Decide later** (so they appear in **No person yet** behind warm inbound companies), then import the **12 new companies**.

### How to reset between test rounds

Do not delete leads one by one. In `sb-manager`, create a **fresh test project** (for example `Phase 3 round 2`), assign `sb-bda` and `sb-sales` to it in **Settings → Research team**, create fresh test campaigns on that project, and import `test-companies.csv`.

---

## 2. Test cases by acceptance item (3.1–3.6)

There is **one test case row for every acceptance item** in `docs/plans/imt-v2/phase-3/task-01` through `task-06` (**42 items in total**). All unverified live walkthrough items remain **Pending** until Phase 3 is deployed to the sandbox and walked through by the testing team.

### Task 3.1 — Campaigns table and page

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.1-A1 | Manager, BDA, Sales | 3.1, acceptance 1 | 1) As `sb-manager`, open **Campaigns**, click **New campaign**, fill required fields, and click **Save campaign** (`Draft`). 2) Click **Start** and confirm (`Live`). 3) Click **Pause** (`Paused`). 4) Click **Edit**, scroll to **Form link**, click **New link** to rotate the token. 5) Open **Campaigns** as `sb-bda` and `sb-sales`. | Manager creates (`Campaign saved as a draft`), starts (`Start this campaign? The form becomes public to anyone with the link.`), pauses, and rotates the link (`New form link created. The previous link stopped working.`). BDA and Sales see the table, counts, and **New from campaigns** read-only with no create, open-form, submissions, start/pause, or edit buttons; API writes answer `403`. | Pending | Pending sandbox deploy & walkthrough |
| 3.1-A2 | Manager & BDA | 3.1, acceptance 2 | 1) Import `test-companies.csv` choosing a **Lane** and **Channel** (default `Database`). 2) Submit a live public campaign form and inspect the new company. 3) On an owned company page, click the **Lane** / **Channel** chips in the header, choose new values (or clear to `No lane` / `Not set`), and click **Save**. | Imported leads carry the chosen lane/channel; campaign leads carry the campaign's lane and ad channel; header edits save with toast `Lane and channel saved.` without changing qualification, score, decision, or lead revision. | Pending | Pending sandbox deploy & walkthrough |
| 3.1-A3 | QA / Dev | 3.1, acceptance 3 | Run `planLaneChannelBackfill` (dry run) and `applyLaneChannelBackfill` (`lane_channel_v1`) in `tests/campaigns.test.ts` (tests 1–2) and inspect `server/campaign-schema.ts`. | Schema installation is additive and idempotent; dry run prints counts and writes nothing; apply sets `channel = 'Database'` for `import` leads and `channel = 'Online search'` for `discovery` leads, leaves `lane` NULL everywhere, and is a no-op on a second run. | Pending | Orchestrator runs automated verification |
| 3.1-A4 | QA / Dev | 3.1, acceptance 4 | Run `tests/campaigns.test.ts` (tests 1–13), the full test suite, `npm run lint`, and `npm run build`. | All 13 campaign tests pass; full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.1-A5 | QA / Dev | 3.1, acceptance 5 | Read `AGENTS.md` Required invariants for Campaigns (`server/campaigns.ts`). | `AGENTS.md` contains the Campaigns invariant: one project per campaign, Manager-only writes, member read, 32-byte token hashed + encrypted (never in list/log/audit), lane and channel as bookkeeping that never touches qualification. | Pending | Doc check on merged branch |

### Task 3.2 — The public campaign form (security-critical)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.2-A1 | QA / Public visitor | 3.2, acceptance 1 | Run `tests/campaign-form.test.ts` and verify the full 15-step check pipeline on `POST /c/<token>`: Host, method allowlist, rate limits (60/min IP, 5/10min IP+campaign, 20/hr IP), 64-hex token format, `application/x-www-form-urlencoded`, 8 KB limit, `Origin`, live campaign lookup, daily cap, honeypot `homepage`, signed `t` token (`enc:v1:`, 2s min / 2h max), strict Zod + control/bidi validation + consent, spam heuristics, `BEGIN IMMEDIATE` transaction, fixed thank-you page. | Every step enforces its exact status (`405`, `429`, `404`, `415`, `413`, `403`, `400`, or silent-drop `200` thank-you) in order and is covered by automated tests. | Pending | Orchestrator verifies automated suite + sandbox smoke test |
| 3.2-A2 | Public visitor & Manager | 3.2, acceptance 2 | Submit distinct marker values for company, name, email, phone, and ask across valid, duplicate, invalid, spam, and capped POSTs to `/c/<token>`. Inspect every HTTP response body, server log, notification title, and **Settings → Activity** / `audit_events`. | No response body, log line, notification title (`New companies came in from <campaign name>.`), or audit line (`<campaign name>: CREATED|DUPLICATE`) contains any visitor-entered string. Error pages show field labels only and return an empty form. | Pending | Pending sandbox deploy & automated check |
| 3.2-A3 | Public visitor | 3.2, acceptance 3 | Send `GET` and `POST` to `/c/<token>` for: (a) a malformed token (`abc`), (b) an unknown 64-hex token, (c) a **Draft** campaign token, and (d) a **Paused** campaign token. | All four return HTTP `404` with byte-identical HTML (`This form is not available.`) and write no rows. | Pending | Pending sandbox deploy & walkthrough |
| 3.2-A4 | Public visitor | 3.2, acceptance 4 | Inspect response headers and HTML source of `GET /c/<token>` and `OPTIONS /c/<token>`. | Response sets `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and CSP `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` (no `script-src`, no `<script>` tags). Zero `Access-Control-*` headers on any method (`OPTIONS` returns `405` with `Allow: GET, HEAD, POST`). | Pending | Pending sandbox deploy & walkthrough |
| 3.2-A5 | Public visitor & Manager | 3.2, acceptance 5 | Submit the public form with a company name or work email that already exists in the project (including an existing qualified, owned, or archived lead). Compare the existing lead before and after, and check **Campaigns → Submissions** and **Form activity (14 days)**. | Thank-you page is byte-identical to a new submission; no second lead is created; existing lead's fields, score, stage, runs, reviews, owner, brand, and archive state are completely unchanged; a `DUPLICATE` submission row and `Repeats` stat increment are recorded. | Pending | Pending sandbox deploy & walkthrough |
| 3.2-A6 | Manager & Public visitor | 3.2, acceptance 6 | Submit a live form (`v1`), edit the campaign's **Consent wording** (`v2`), submit again, then open **Campaigns → Submissions** as `sb-manager`. Also test clicking **Erase this person's details** on one submission. | Submission 1 stores `v1` and the original exact consent text with `consent_at = created_at`; submission 2 stores `v2` and the updated exact consent text. Erasing blanks name/email/phone/ask and sets `erased_at` while preserving the consent text and timestamp. | Pending | Pending sandbox deploy & walkthrough |
| 3.2-A7 | QA / Dev | 3.2, acceptance 7 | Run `tests/campaign-form.test.ts` (tests 1–35), the full test suite, `npm run lint`, and `npm run build`. | All 35 public campaign form tests pass; full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.2-A8 | QA / Dev | 3.2, acceptance 8 | Read `AGENTS.md` Required invariants for the campaign form (`server/campaign-form.ts`). | `AGENTS.md` documents `/c/:token` as the third public route outside `/api`, Origin check, SHA-256 token hash, identical 404, urlencoded size/rate/honeypot/time-token guards, identical thank-you, no echo/CORS/framing, duplicate immutability, `campaign_submissions` consent storage, no IP/UA stored, and contact erasure propagation. | Pending | Doc check on merged branch |
| 3.2-A9 | Manager / Advisor | 3.2, acceptance 9 | Review the default consent wording in **Settings → Lanes, channels and consent wording** with Sageer or the legal advisor (PDPL, UK/EU PECR & GDPR) before starting any live production campaign. | Written sign-off recorded by Sageer or the legal advisor before the first live production campaign is set to **Live**. | Pending | Governance / owner sign-off (before prod) |

### Task 3.3 — "They came to us" priority in the queues

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.3-A1 | Manager & BDA | 3.3, acceptance 1 | 1) Have two older imported companies and two newer inbound companies (one from a campaign form, one from **Add companies → Add an inquiry**). 2) Inspect `GET .../no-person-yet` and `Companies` filtered to **New** / **Assigned** (`Mine`) sorted by **Waiting longest first (they came to us first)** (`sort=queue`). | Inbound companies appear before found companies, oldest inquiry first, showing the **They came to us** chip, way in + viewer-timezone time (`Campaign form · HH:MM`, `Phone call · HH:MM`, `Email`, `Typed in`), **Waiting `<n>` h** (warning colour after 4 working hours), and up to 120 characters of what they asked. *(See Section 5 note on `Today` ordering.)* | Pending | Pending sandbox deploy & walkthrough |
| 3.3-A2 | Manager & BDA | 3.3, acceptance 2 | 1) Record a second inquiry / repeat form submission for a company that already has `came_to_us_at` set. 2) Move another found company to **Contacted** (or later), then record a repeat form submission for it. 3) Inspect `leads.came_to_us_at`, the **They came to us** chip, and **Where it came from**. | On the first company, `came_to_us_at` keeps its original earlier timestamp while the new `lead_intake` row is added. On the **Contacted** company, `lead_intake` records the inquiry, `came_to_us_at` stays NULL, and no **They came to us** chip appears once **Contacted** or later. | Pending | Pending sandbox deploy & walkthrough |
| 3.3-A3 | Manager, BDA, Sales | 3.3, acceptance 3 | On a pre-contact (**New**, **Assigned**, or **Qualified**) company's **Profile → Where it came from** panel, click `…` and toggle **It did not come to us** / **It came to us** as `sb-manager` and as owning `sb-bda`. Repeat via UI/API as a non-owning BDA and as `sb-sales`. | Manager and owning BDA succeed (`Marked as came to us.` / `Removed came to us.`); audit event `lead.came_to_us_changed` is written; qualification, score, and revision stay unchanged. Non-owning BDA and Sales do not see the menu and receive `403` on `PUT .../came-to-us`. | Pending | Pending sandbox deploy & walkthrough |
| 3.3-A4 | QA / Dev | 3.3, acceptance 4 | Run `planCameToUsBackfill` (dry run) and `applyCameToUsBackfill` (`came_to_us_v1`) in `tests/came-to-us.test.ts` (test 1) and inspect `server/intake-schema.ts`. | Schema changes (`leads.came_to_us_at`, `lead_intake`) are additive and idempotent; dry run reports counts without writing; apply backfills `lead_intake` and earliest `came_to_us_at` from `campaign_submissions` once in a transaction and is a no-op thereafter. | Pending | Orchestrator runs automated verification |
| 3.3-A5 | QA / Dev | 3.3, acceptance 5 | Run `tests/came-to-us.test.ts` (tests 1–11), the full test suite, `npm run lint`, and `npm run build`. | All 11 came-to-us tests pass; full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.3-A6 | QA / Dev | 3.3, acceptance 6 | Read `AGENTS.md` Required invariants for `leads.came_to_us_at` (`server/intake.ts`). | `AGENTS.md` states a company that came to us sorts ahead of found companies in the No person yet and Check queues, oldest first; the mark is set once only while before contact and never changes qualification. | Pending | Doc check on merged branch |

### Task 3.4 — Company page tabs: Profile (DNA), Outreach, Qualification, Activity

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.4-A1 | Manager, BDA, Sales | 3.4, acceptance 1 | Open a company page as `sb-manager`, `sb-bda`, and `sb-sales`. Count tabs in the tab bar, test Left/Right/Home/End keyboard navigation, and verify every earlier control is still reachable across **Profile**, **Outreach**, **Qualification**, and **Activity**. | Exactly four tabs appear: **Profile**, **Outreach**, **Qualification**, **Activity** (the nine old tabs are gone). Arrow/Home/End keys switch tabs and update the URL. Every earlier control is reachable (Sales sees **Replies** and **Calls** only on **Outreach** with no composer/sequences, and no **Training feedback** on **Qualification**). | Pending | Pending sandbox deploy & walkthrough |
| 3.4-A2 | Manager or BDA | 3.4, acceptance 2 | Navigate directly to every legacy company tab hash: `/overview`, `/dna`, `/email`, `/campaigns`, `/calls`, `/reasoning`, `/evidence`, `/history`, `/feedback`, `/comments`, plus `#projects/<id>/leads/<leadId>` and `#projects/<id>/review/<leadId>/reasoning`. | `/overview`, `/dna`, and bare URL open **Profile**; `/email`, `/campaigns`, `/calls` open **Outreach** and scroll to **Email**, **Sequences**, **Calls**; `/reasoning`, `/evidence`, `/history`, `/feedback` open **Qualification** and expand/scroll that section; `/comments` opens **Activity** at comments; review queue URL keeps review context. | Pending | Pending sandbox deploy & walkthrough |
| 3.4-A3 | BDA & Sales | 3.4, acceptance 3 | Open **Profile** on a checked company and inspect the five DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**). Click `<source> · <date>` chips to expand quotes and source URLs. Also inspect a stale company and a company with no check run yet. | Every rendered DNA fact displays a non-empty source label and valid date (facts missing either are omitted). Stale runs display `These facts are from an earlier analysis.` Companies with no run render **Who they are** and **What changed** cleanly with empty states on the other cards and no errors. | Pending | Pending sandbox deploy & walkthrough |
| 3.4-A4 | Manager, BDA, Sales | 3.4, acceptance 4 | Call `GET /api/projects/:projectId/leads/:leadId/dna` for a company with contact name, role, email, and phone — both while **New** / **Assigned** (locked) and after **Qualified** — and after erasing the contact (`DELETE .../contact`). | Response never contains the contact's email or phone at any stage (`ready: false` while locked; **Contact details locked** card shown under **What to offer**). After erasing the contact, the contact name also disappears from the DNA response. Route writes nothing and makes zero AI/network calls. | Pending | Pending sandbox deploy & automated check |
| 3.4-A5 | QA / Dev | 3.4, acceptance 5 | Run `tests/lead-tabs.test.ts` and `tests/company-dna.test.ts` (tests 1–10), the full test suite, `npm run lint`, and `npm run build`. | All 10 company-tabs and company-DNA tests pass (including static check that no `src/` caller passes a legacy tab to `leadLink`); full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.4-A6 | QA / Dev | 3.4, acceptance 6 | Read `AGENTS.md` Required invariants for the DNA view (`server/company-dna.ts`). | `AGENTS.md` states the DNA view (`server/company-dna.ts`) is built only from stored data, each fact with its source and date, and never returns a contact email or phone before the company is qualified. | Pending | Doc check on merged branch |

### Task 3.5 — Scheduled DNA refresh and "What changed", with AI cost caps

> **Binding owner decision (13 Dec 2026):** Scheduled refresh starts **disabled** by default (`dna_refresh_enabled: false`). Initial limits are **25 refreshes per UTC day**, **2,000,000 tokens per UTC month**, off-peak window **22:00 to 06:00 Asia/Dubai**. On a material change, IMT **suggests requalification to the owner only** and waits for an explicit click by an authorised person — it **never** queues or runs automatic requalification.

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.5-A1 | QA / Manager | 3.5, acceptance 1 | Verify default settings (`GET /api/settings/dna-refresh`) and due-lead selection (`tests/dna-refresh.test.ts` tests 2, 11): confirm `dna_refresh_enabled` starts `false`, window defaults `22` to `6` (`Asia/Dubai`), score `80+` is due weekly (`7` days), score `50–79` is due monthly (`30` days), and `<50` / archived / no website / stale / `NOT_A_FIT` / `LOST` / `WON` are excluded. | Scheduled refresh starts disabled until enabled by Manager; once enabled, runs only inside `22:00`–`06:00` Dubai time (skips `14:00` Dubai, runs `23:00` Dubai), refreshes `80+` weekly and `50–79` monthly, highest score first. | Pending | Server tested; 3.5 UI & sandbox verify pending |
| 3.5-A2 | QA / Dev | 3.5, acceptance 2 | Run `tests/dna-refresh.test.ts` (tests 3, 4, 6, 8, 9): verify baseline, unchanged pages, redesign (`>60%` new home-page sentences), throwing search providers (`tavilySearch`, `googlePlacesSearch`, `webSearch`), and no stored page text. | Baseline, `NO_CHANGE`, and `REDESIGN` spend zero AI tokens; changed pages make at most one small change-note call (<=12 candidates, `<= dna_note_input_chars`); search/discovery are never called; only sentence hashes are stored (no full page text). | Pending | Orchestrator runs automated verification |
| 3.5-A3 | QA / Dev | 3.5, acceptance 3 | Run `tests/dna-refresh.test.ts` (tests 5, 7): feed changed pages with an email/phone sentence, a hallucinated candidate ID, and a low-overlap summary (`<60%`). Inspect the prompt sent to AI and the saved `company_changes` rows. | Sentences matching `personalDetail` (emails/phones) never enter the AI prompt or notes; hallucinated IDs are dropped; low-overlap summaries fall back to the verified candidate sentence shortened to 160 chars; at most 3 notes saved, every quote present on the new page and absent from prior hashes. | Pending | Orchestrator runs automated verification |
| 3.5-A4 | Manager / QA | 3.5, acceptance 4 | Verify initial caps (`dna_daily_max = 25`, `dna_monthly_token_cap = 2,000,000`) and cap enforcement (`tests/dna-refresh.test.ts` test 10, 16): hit daily cap and monthly token cap, check `audit_events` + `project_notifications` + `GET /api/settings/dna-refresh`, then raise the cap or advance to next UTC day/month. | Stops at the daily cap or monthly token cap, writes one `dna.refresh_paused` audit entry and one project notification per cause per UTC day (never duplicated), reports `paused: true` with `pause_reason`, and resumes automatically once the cap is raised or UTC day/month resets. | Pending | Server tested; Settings UI pending |
| 3.5-A5 | Manager & BDA | 3.5, acceptance 5 | *(Updated for 13 Dec 2026 owner decision.)* Trigger a refresh that detects a **material** website change (`tests/dna-refresh.test.ts` test 12). Inspect `qualification_runs`, `dna_refresh_runs`, `GET .../dna/changes`, and owner notifications. Then explicitly click **Check the company** as Manager or owning BDA. | Scheduled refresh **never** queues or runs automatic requalification and never consumes a qualification analysis slot. Instead it sets `requalify_suggested: true` and sends a `requalify_suggested` notification to the owner (`Material website change detected. Review and run a new check if needed.`). Only an explicit click by an authorised person runs a new check. | Pending | Owner decision 13 Dec 2026 — server tested; UI banner pending |
| 3.5-A6 | Manager, BDA, Sales | 3.5, acceptance 6 | 1) On a company with `company_changes` rows, open **Profile** and verify **What changed** shows the newest notes (up to 4) with source, date, and expandable quote, plus schedule footnote and **Refresh now** button *(3.5 UI pending)*. 2) Open **Today** as `sb-bda` (own companies) and `sb-manager` (all companies) and inspect the **What changed** panel *(3.5 UI pending)*. | **Profile → What changed** already displays stored `company_changes` via `GET .../dna`. Dedicated 3.5 UI controls (**Refresh now** button, schedule footnote, requalification suggestion cue on Profile, **What changed** panel on Today, and **Company refresh** in Settings) remain **Pending** UI completion and sandbox deploy. | Pending | 3.5 UI still in development |
| 3.5-A7 | QA / Dev | 3.5, acceptance 7 | Run `tests/dna-refresh.test.ts`, the full test suite, `npm run lint`, and `npm run build`. | All `tests/dna-refresh.test.ts` tests pass (aligned with the 13 Dec 2026 owner decision); full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.5-A8 | QA / Dev | 3.5, acceptance 8 | Read `AGENTS.md` Required invariants for Scheduled DNA refresh (`server/dna-refresh.ts`, `server/dna-refresh-schema.ts`). | `AGENTS.md` documents disabled-by-default start, 25/day and 2,000,000 tokens/month limits, 22:00–06:00 Asia/Dubai window, website-only reads with sentence hashes, verified quotes with no personal details, single small AI call on change, suggest-only requalification (never automatic), and pause/resume at caps. | Pending | Doc check on merged branch |

### Task 3.6 — Weekly scorecard by lane, brand and channel

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.6-A1 | QA / Dev | 3.6, acceptance 1 | Inspect `server/scorecard.ts` and run `tests/scorecard.test.ts` (tests 3–9) verifying each metric's source table: `contacts`/`emails`/`emailed` from `email_messages` (`SENT`), `replied` from `incoming_messages` (excluding `OUT_OF_OFFICE`, previously emailed), `positive` from `sales_handoffs` (excluding `BEFORE_V2`), stage lines (`AUDIT_SENT`, `CALL_BOOKED`, `PROPOSAL`, `WON`) from `lead_status_events`, `calls_held` from `sales_calls` (`DONE`, excluding `NO_ANSWER`, by `closed_at`), `bounced` from `email_bounces`. | Every scorecard line reads only its designated event table (never `server/analytics.ts` cumulative counts), scopes by `project_id`, computes `total` via its own query, returns `null` (rendered as `–`) on zero denominators, and contains no personal data. | Pending | Orchestrator runs automated verification |
| 3.6-A2 | QA / Manager | 3.6, acceptance 2 | Run `tests/scorecard.test.ts` (test 2) and inspect **Monday review scorecard** week labels on **Pipeline** / **Companies**. Test boundary timestamps around Monday `00:00` in `Asia/Dubai` (`2026-12-06T20:30:00Z` vs `19:59:59Z`) and in `America/New_York`. | Each week runs Monday `00:00` to next Monday `00:00` in the requested IANA timezone (default workspace timezone `Asia/Dubai`), returning newest-first weeks (`1`–`8`, default `6`). | Pending | Pending sandbox deploy & automated check |
| 3.6-A3 | Manager, BDA, Sales | 3.6, acceptance 3 | 1) Open **Today** and inspect the top scorecard line. 2) Click **Open scorecard** (or open **Pipeline** / **Companies** and click **Open scorecard**). 3) Switch between **All**, **By lane**, **By brand**, and **By channel** and expand a week row. 4) As `sb-manager`, open **Settings → Weekly targets**. | **Today** shows `This week: <n> contacts, <rate> replies, <n> positive` with **Open scorecard** link. **Monday review scorecard** shows **Reply rate** with default target `4%` (green tick when met, `–` when denominator is 0), warning chip when **Bounce rate** exceeds `2%`, and muted `No lane` / `No brand yet` / `Not set` sub-rows last. Only Manager sees **Edit targets**. | Pending | Pending sandbox deploy & walkthrough |
| 3.6-A4 | Manager | 3.6, acceptance 4 | Record weekly scorecard counts for a week containing a contacted/won company, then archive that company and reload `GET /api/projects/:id/scorecard` and the **Monday review scorecard** table. | Archiving a company does not change any count or rate in past or current weeks. | Pending | Pending sandbox deploy & walkthrough |
| 3.6-A5 | QA / Dev | 3.6, acceptance 5 | Run `tests/scorecard.test.ts` (tests 6–7): insert `lead_status_events` with `cause = 'migration'` or `created_at < stages_live_since`, and `sales_handoffs` with `source = 'BEFORE_V2'`, then query `/scorecard`. | Pre-migration / migration stage moves and `BEFORE_V2` hand-offs never count as work done in any week. | Pending | Orchestrator runs automated verification |
| 3.6-A6 | QA / Dev | 3.6, acceptance 6 | Inspect `server/scorecard-schema.ts` and run `tests/scorecard.test.ts` (test 1). | Adds indexes only (no new table, no new column); the schema of `call_logs`, `funnel_enrollments`, `signals`, and `signal_queries` is byte-identical before and after installation; installing twice is a no-op. | Pending | Orchestrator runs automated verification |
| 3.6-A7 | QA / Dev | 3.6, acceptance 7 | Run `tests/scorecard.test.ts` (tests 1–16, including 20,000-email / 5,000-company performance guard < 2s and `EXPLAIN QUERY PLAN` index checks), the full test suite, `npm run lint`, and `npm run build`. | All 16 scorecard tests pass (including performance & index usage); full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.6-A8 | QA / Dev | 3.6, acceptance 8 | Read `AGENTS.md` Required invariants for the weekly scorecard (`server/scorecard.ts`). | `AGENTS.md` states the weekly scorecard counts first sent emails, non-OOO replies, hand-offs, post-migration stage moves, finished Sales calls, and bounces independently of the cumulative funnel, Monday-to-Monday in the stated timezone, keeps archived companies, returns aggregates only, and restricts target edits to Manager. | Pending | Doc check on merged branch |

---

## 3. Negative tests (must be refused)

Run these checks to confirm the server enforces every boundary even if someone calls routes directly (for example via browser DevTools `fetch` with a session cookie and CSRF token, or via an unauthenticated client against `/c/<token>`).

| ID | Role | Action / Route | Expected refusal (HTTP status & exact message) | Pass / Fail | Source |
|---|---|---|---|---|---|
| N3-01 | BDA (`sb-bda`) | Call `POST`, `PUT`, `POST .../status`, `GET .../link`, `POST .../rotate-link`, `GET .../submissions`, or `DELETE .../submissions/:subId/personal-data` on `/api/projects/:assignedId/campaigns`, or `PUT /api/settings/imt-lists`. | HTTP **403** `Administrator access required.` | Pending | 3.1, 3.2 |
| N3-02 | Sales (`sb-sales`) | Call any write route on `/api/projects/:assignedId/campaigns`, `GET .../campaigns/:id/link`, `PUT .../leads/:id/lane-channel`, `PUT .../leads/:id/came-to-us`, or `POST .../leads/:id/dna/refresh`. | HTTP **403** `Sales cannot do this.` | Pending | 3.1, 3.3, 3.5 |
| N3-03 | BDA or Sales (non-member) | Call `GET .../campaigns`, `GET .../campaigns/:id/leads`, `GET .../campaigns/:id/form-stats`, `GET .../leads/:id/intake`, `GET .../leads/:id/dna`, `GET .../leads/:id/dna/changes`, `GET .../changes`, or `GET .../scorecard` on an **unassigned** project (or using another project's campaign/lead ID). | HTTP **404** (project and child-record existence cannot be probed across projects). | Pending | 3.1–3.6 |
| N3-04 | Manager (`sb-manager`) | Create a campaign (`POST .../campaigns`) with a duplicate name (ignoring case), a non-ad channel (e.g. `Database`), an unknown lane, a service not on the chosen brand, an `http://` `privacy_url`, or `daily_cap` `0` / `2001`. | Duplicate name: HTTP **409** `A campaign with that name already exists in this project.` Non-ad channel: HTTP **400** `Choose an ad channel from the workspace channels list.` Bad lane: HTTP **400** `Choose a lane from the workspace lanes list.` Bad service: HTTP **400** `Choose a service that belongs to the selected brand.` Bad privacy URL: HTTP **400** `Enter an https:// privacy URL.` Bad cap: HTTP **400**. | Pending | 3.1 |
| N3-05 | Manager (`sb-manager`) | Start a campaign (`POST .../campaigns/:id/status` `{status:'LIVE'}`) whose brand/service/lane is invalid or whose consent wording is missing or invalid. | HTTP **409** `Add a brand service and consent text first` or `Check the consent wording first`. | Pending | 3.1 |
| N3-06 | BDA (non-owner) | Call `PUT /api/projects/:id/leads/:otherBdaLeadId/lane-channel` or `PUT .../came-to-us` on a company owned by another BDA. | Lane/channel: HTTP **403** `Only the person who has this company, or a Manager, can change lane and channel.` Came-to-us: HTTP **403** `Only the person who has this company, or a Manager, can change this.` | Pending | 3.1, 3.3 |
| N3-07 | Manager or owning BDA | Call `PUT .../leads/:id/came-to-us` on a company at **Contacted** (or later) or at **Not a fit**. | Contacted+: HTTP **409** `This company is already <Stage>.` Not a fit: HTTP **409** `This company was marked not a fit.` | Pending | 3.3 |
| N3-08 | Public visitor | Send `OPTIONS`, `PUT`, `PATCH`, or `DELETE` to `/c/<token>`. | HTTP **405** `Method not allowed.` with `Allow: GET, HEAD, POST` and **no** `Access-Control-*` headers. | Pending | 3.2 |
| N3-09 | Public visitor | Send `POST /c/<token>` with `Content-Type: application/json` or `multipart/form-data`, or a urlencoded body larger than 8 KB. | Wrong content type: HTTP **415** `This request could not be accepted.` Body over 8 KB: HTTP **413** `This submission is too large.` | Pending | 3.2 |
| N3-10 | Public visitor | Send `POST /c/<token>` with `Origin: https://evil.example` or `Origin: null`. | HTTP **403** `This request could not be accepted.` (no lead or submission written; `refused` counter incremented). | Pending | 3.2 |
| N3-11 | Public visitor | Submit `POST /c/<token>` with missing `consent`, `consent=no`, missing `company`, missing both `email` and `phone`, a control character / U+202E bidi override, an unknown field, or a missing/tampered/plain-JSON (no `enc:v1:` prefix) / >2h-old `t` token. | Validation/consent error: HTTP **400** `Some details are missing or not valid. Please check the form and try again.` (empty form, no visitor values echoed). Bad/stale `t`: HTTP **400** `This page is out of date. Please reload it and try again.` | Pending | 3.2 |
| N3-12 | Public visitor | Submit `POST /c/<token>` with filled honeypot `homepage`, or `<2` seconds after `GET`, or with 3+ URLs in `ask`, or `http://` in `company`. | Silent drop: HTTP **200** byte-identical thank-you page (`Thank you. We have your details and will be in touch.`), zero leads/submissions created, `spam` counter +1. | Pending | 3.2 |
| N3-13 | Public visitor | Exceed per-IP+campaign limit (`>5` POSTs in 10 min), per-IP hourly limit (`>20` POSTs/hr), per-IP GET limit (`>60`/min), or the campaign's `daily_cap`. | Rate limit: HTTP **429** `Too many requests. Please try again later.` with `Retry-After`. Daily cap: HTTP **429** `This form is closed for today.` with `Retry-After` and one Manager notification `<campaign name> reached its daily limit.` | Pending | 3.2 |
| N3-14 | BDA or Sales | Request contact email/phone or attempt to send/call on a **New** campaign lead before it is marked **Qualified**. | Email/phone blanked (`contact_locked: true`); composer/send/call returns HTTP **409** `Check and qualify this company first.` | Pending | 1.3, 3.2 |
| N3-15 | Manager or BDA | Call `POST .../leads/:id/dna/refresh` on a company with no website, or with no AI provider configured, or while a refresh is already running, or within 6 hours of the last refresh. | No website: HTTP **409** `This company has no website to refresh.` No AI provider: HTTP **409** `Configure an AI provider in Settings first.` Already running: HTTP **409** `A refresh is already running for this company.` Cooldown: HTTP **409** `Refreshed less than 6 hours ago.` | Pending | 3.5 |
| N3-16 | Manager or BDA | Call `POST .../leads/:id/dna/refresh` when the workspace daily refresh limit (`25`) or monthly token limit (`2,000,000`) is already reached. | Daily limit: HTTP **409** `Daily refresh limit reached.` Monthly token cap: HTTP **409** `Monthly refresh token limit reached.` | Pending | 3.5 |
| N3-17 | BDA or Sales | Call `GET /api/settings/dna-refresh`, `PUT /api/settings/dna-refresh`, or `PUT /api/settings/scorecard-targets`. | HTTP **403** `Administrator access required.` | Pending | 3.5, 3.6 |
| N3-18 | Manager (`sb-manager`) | Call `PUT /api/settings/dna-refresh` with `dna_weekly_min_score < dna_monthly_min_score`, an out-of-range cap (e.g. `dna_daily_max: 501`), or an unknown key. | Weekly < monthly: HTTP **400** `Weekly score threshold must be greater than or equal to the monthly score threshold.` Out of range / unknown key: HTTP **400**. | Pending | 3.5 |
| N3-19 | Any member | Call `GET /api/projects/:id/scorecard` with invalid `week` (`2026-13-40`), `weeks=0` or `weeks=9`, `by=lane;DROP`, or invalid `tz=Mars/Base`. | Bad week: HTTP **400** `Use a valid YYYY-MM-DD date for week.` Bad weeks: HTTP **400** `weeks must be between 1 and 8.` Bad by: HTTP **400** `by must be one of none, lane, brand, or channel.` Bad tz: HTTP **400** `Unknown timezone.` | Pending | 3.6 |
| N3-20 | Manager (`sb-manager`) | Call `PUT /api/settings/scorecard-targets` with a negative value, `reply_rate: 101`, or an unknown key. | HTTP **400** validation error; saved targets remain unchanged. | Pending | 3.6 |
| N3-21 | Manager (`sb-manager`) | Call `PUT /api/settings/imt-lists` with a 21st lane or duplicate lane ignoring case (`uae smes`). | HTTP **400** validation error; saved lists remain unchanged. | Pending | 3.1 |
| N3-22 | Manager in **View as** | Switch **View as** (top right) to `sb-bda` or `sb-sales` and attempt any Phase 3 write (start campaign, toggle `came-to-us`, edit lane/channel, refresh DNA, edit targets). | Write controls are disabled in UI; any direct non-GET API call returns HTTP **403**. | Pending | 1.12 |

---

## 4. End-to-end scenario (full Phase 3 flow)

Run this end-to-end walkthrough across `sb-manager`, an unauthenticated visitor window, `sb-bda`, and `sb-sales` using `test-companies.csv` plus one fictional inbound campaign company (**Solstice MedSpa LLC**, `hello@solstice-medspa.example.com`, `+971 4 555 0399`).

> **Sandbox status for this walkthrough:** **Pending.** Complete prerequisites first: deploy Phase 3 to the sandbox, finish Task 3.5 UI controls, configure an AI provider key and published training rubric on the test project (for Step 4 live check / Step 5 refresh), and connect a TEST/sink SMTP mailbox (if verifying live email counts on the scorecard).

### Part 1 — Manager setup (`sb-manager`)

1. Open **Settings → Lanes, channels and consent wording**. Confirm default lanes (`Partner Tech`, `UAE SMEs`, `US/UK agencies`), channels (including `LinkedIn ad`, `Instagram and Facebook ad`, `Google Search ad`), and default consent wording.
2. Open **Settings → Weekly targets**. Confirm defaults: **New contacts** `120`, **Reply rate (%)** `4`, **Positive replies** `10`, **Audits sent** `10`, **Calls booked** `6`, **Proposals** `3`, **Wins** `1`, **Bounce rate max (%)** `2`.
3. *(Once 3.5 UI is live)* Open **Settings → Company refresh**. Confirm scheduled refresh starts **disabled**, with limits `25` per day, `2,000,000` tokens per month, and off-peak window `22:00` to `06:00` (`Asia/Dubai`).
4. In your fresh test project, import `docs/guides/phase-3/test-companies.csv` (list name `Phase 3 Sandbox Test`, **Lane** `UAE SMEs`, **Channel** `Database`, **Who checks these companies?** `Decide later`) so **12 found companies** sit in **No person yet** (confirm row 7 `Kestrel Dental Clinic` is detected as a duplicate).
5. Open **Project → Campaigns**, click **New campaign**, and create:
   - **Name:** `Dubai Clinic Inbound Test`
   - **Brand:** `Innovista Digital` · **Service:** first active service
   - **Where it runs:** `LinkedIn ad` · **For which companies:** `UAE SMEs`
   - **Who checks the leads?:** `Share evenly later`
   - **Page title:** `Book a Growth Assessment` · **Daily cap:** `50`
   - Keep the pre-filled **Consent wording** and click **Save campaign**. Confirm `Campaign saved as a draft` and **Draft** chip.
6. Click **Open the form** while still **Draft** in a private browser window — confirm HTTP `404` `This form is not available.`
7. Return to **Campaigns**, click **Start**, confirm `Start this campaign? The form becomes public to anyone with the link.`, and click **Start**. Status becomes **Live**. Click **Open the form** and copy the `/c/<token>` URL.

### Part 2 — Public visitor submits the form (unauthenticated private window)

1. Open the `/c/<token>` URL in the unauthenticated private window. Confirm the brand, title `Book a Growth Assessment`, five fields, consent tick box, and **Send** button appear with no browser scripts loaded.
2. Wait at least 3 seconds, try submitting **without** ticking consent — confirm HTTP `400`, an empty form, and none of your typed text echoed back.
3. Reload the form, wait at least 3 seconds, enter:
   - **Company:** `Solstice MedSpa LLC`
   - **Your name:** `Dalia Karimi`
   - **Work email:** `hello@solstice-medspa.example.com`
   - **Phone:** `+971 4 555 0399`
   - **What do you need?:** `Looking for steady patient bookings across our two Dubai clinics.`
   - Tick the consent box and click **Send**.
4. **Expected result:** Fixed thank-you page (`Thank you. We have your details and will be in touch.`) with none of the entered details echoed.
5. Reload `/c/<token>`, wait 3 seconds, and submit `Solstice MedSpa LLC` a **second time** (duplicate check). Confirm the exact same thank-you page is returned.

### Part 3 — Manager verifies intake, priority, and assigns (`sb-manager`)

1. Reload **Campaigns**. Confirm `Dubai Clinic Inbound Test` shows **Leads** `1`, **Form activity (14 days)** shows **Companies: 1**, **Repeats: 1**, **Refused: 1** (from the unticked consent test), and **New from campaigns** lists `Solstice MedSpa LLC` with `Looking for steady patient bookings across our two Dubai clinics.`
2. Click **Submissions** on the campaign row. Confirm two entries (`New company` and `Repeat`) with `v1` and exact recorded consent text and timestamp.
3. Open **Companies** filtered to **New** sorted by **Waiting longest first (they came to us first)** (and **No person yet**). Confirm `Solstice MedSpa LLC` appears **above** the 12 older imported companies with the **They came to us** chip, `Campaign form · HH:MM`, and **Waiting** time.
4. Assign `Solstice MedSpa LLC` and `Kestrel Dental Clinic` to `sb-bda`.

### Part 4 — BDA checks the company across the four tabs (`sb-bda`)

1. Sign in as `sb-bda` and open **Companies** filtered to **Mine** + **Assigned**, sorted by **Waiting longest first (they came to us first)**. Confirm `Solstice MedSpa LLC` appears ahead of `Kestrel Dental Clinic` with the **They came to us** chip.
2. Open `Solstice MedSpa LLC`. Confirm:
   - Header shows `UAE SMEs` and `LinkedIn ad` chips.
   - Tab bar has **exactly four tabs**: **Profile**, **Outreach**, **Qualification**, **Activity** (test Left/Right arrow keys).
   - **Profile** right column shows **Where it came from** (`Campaign form`, campaign name `Dubai Clinic Inbound Test`, and Dalia's message).
   - Contact email and phone are locked (`Contact details locked`) until qualified.
   - Five DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**) show only sourced, dated facts and zero contact email/phone.
3. Test opening a legacy bookmark URL `#projects/<id>/leads/<leadId>/calls` — confirm it lands on **Outreach** and scrolls to **Calls**.
4. Open `Kestrel Dental Clinic` (which has a website), run **Check the company** *(requires sandbox AI key & published training)*, review the DNA fact cards and expandable `<source> · <date>` quotes, and click **Mark as qualified**.
5. Change `Kestrel Dental Clinic`'s lane or channel from the header chip and confirm it saves without marking qualification stale.
6. Confirm **Project → Campaigns** is read-only for `sb-bda` (no **New campaign**, **Open the form**, **Start/Pause**, or **Edit**).

### Part 5 — Scheduled DNA refresh and "What changed" *(Pending 3.5 UI & sandbox deploy)*

1. Confirm `GET /api/settings/dna-refresh` (and **Settings → Company refresh** once wired) shows `dna_refresh_enabled: false`, `daily_max: 25`, `monthly_token_cap: 2000000`, `window: 22–6 Asia/Dubai`.
2. On a qualified company with a website, trigger a manual refresh (`POST .../dna/refresh` or **Refresh now** once wired). Confirm:
   - First run establishes a baseline (`BASELINE`) with zero change notes and zero AI spend.
   - Pressing again within 6 hours is refused with `409 Refreshed less than 6 hours ago.`
   - When a material website change is detected in a refresh fixture, IMT records verified quoted notes in **What changed** and sends a requalification suggestion to the owner — **no** automatic `qualification_runs` row is created until an authorised person explicitly clicks **Check the company**.

### Part 6 — Sales view and Monday review scorecard (`sb-sales` & `sb-manager`)

1. Sign in as `sb-sales`. Open **More → Campaigns** and confirm read-only access.
2. Open `Solstice MedSpa LLC` (and a qualified/handed-off company). Confirm:
   - **Profile** shows **Where it came from**, DNA cards, and read-only **Lane** / **Channel** chips.
   - **Outreach** shows **Replies** and **Calls** only (no Email composer, no outcome form, no **Sequences**).
   - **Qualification** shows read-only **Reasoning**, **Evidence**, and **History** (no **Training feedback**).
   - **Activity** shows comments and timeline.
3. Open **Today** (`This week: …` line) and click **Open scorecard** (also test on **Pipeline**).
4. Confirm the **Monday review scorecard** shows 6 Monday-to-Monday weeks, `–` for rates with zero denominator, `4%` reply-rate target check, and working **All**, **By lane**, **By brand**, and **By channel** breakdowns (`No lane`, `No brand yet`, `Not set` last in muted text). Confirm `sb-sales` does **not** see **Edit targets**.
5. In `sb-manager`, click **Edit targets**, update one target, save (`Weekly targets saved.`), and restore defaults.

---

## 5. Known issues, pending items, and out of scope

Do **not** file bugs for these items until the pending deliverables land:

1. **Pre-deploy draft status:** This guide was drafted before Phase 3 deployment to the sandbox. The sandbox build commit, sandbox screenshots (`img/`), and live walkthrough results are **Pending** until deployment and review.
2. **Task 3.5 UI still in development:** The Task 3.5 server implementation, schema, spend caps, and automated tests (`tests/dna-refresh.test.ts`) are built under the 13 Dec 2026 owner decision (disabled by default, 25/day, 2M tokens/month, 22:00–06:00 Dubai, suggest-only requalification). The dedicated 3.5 UI panels (**Settings → Company refresh**, **Profile → Refresh now** / schedule footnote / suggestion banner, and **Today → What changed**) are still in development.
3. **`Today` page queue ordering note:** `GET /api/projects/:id/no-person-yet` and `GET /api/projects/:id/leads?...&sort=queue` sort `came_to_us_at` inquiries ahead of found companies, oldest first. On `Today` (`server/today.ts`), the compact **No person yet** and **Check these companies** widgets currently sort by `created_at DESC` / `assigned_at ASC`; track separately if Today widgets should also apply `queue` ordering.
4. **Sandbox prerequisites pending:** Live Step 3 checks and live DNA refresh runs require an AI provider key and published training rubric on **Sandbox test project**; live scorecard email/bounce tests require a TEST/sink SMTP mailbox.
5. **Default consent wording sign-off (`3.2-A9`):** Requires Sageer or legal advisor approval before any live production campaign runs.
6. **Out of scope in Phase 3:**
   - Embedding the public campaign form on external websites, cross-origin form posting, file uploads, UTM capture, or CAPTCHA.
   - Automatic requalification on DNA refresh (explicitly prohibited by the 13 Dec 2026 owner decision).
   - Per-project AI token caps for DNA refresh (workspace-wide in Phase 3) and email alerts for website changes.
   - New AI-written prose DNA summaries (beyond the quote-checked 1.13/1.14 answers and 3.4 stored facts).
   - Revenue added and lost on the scorecard (Task 5.3) and CSV export of the scorecard.
   - Company image, video audit, and WhatsApp outreach sections (Phase 4).

---

## 6. How to report a bug

File one report per failed test case using the template below. **Never include passwords, API keys, or real customer data.**

```text
Test case ID: (for example 3.2-A3 or N3-11)
Build:        (sandbox build number and commit hash from deploy)
Page / URL:   (for example https://imt.sb.zengineeringapp.com/#projects/2/campaigns)
Account:      (sb-manager / sb-bda / sb-sales / public visitor)
Steps:
1. ...
2. ...
3. ...
Expected:     (exact screen wording, status badge, or HTTP status/message from this guide)
Actual:       (what happened instead, including any toast or error text)
Screenshot:   (attach a redacted screenshot and the HTTP status, with no secrets or live prospect data)
```
