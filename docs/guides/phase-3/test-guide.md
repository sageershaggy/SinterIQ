# IMT Phase 3 Sandbox Test Guide

## Build 33 guide for campaigns and navigation

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

Campaigns record inbound attribution and consent. Create a draft, select the service and BDA and verify zero submissions. Leave the public form inactive. For a company, build 33 displays Profile, Outreach, Qualification, Activity in that order. Visit Qualification before Outreach.

Check Draft and an empty count. Use a separately authorized form for active submission tests. A new inbound enquiry still requires a human decision. Keep form tokens out of evidence.

### Recorded exercise

**20 · 03:04 · Manager · Create an inbound draft**

Name it QC Dealer Enquiries. Use Innovista Digital, AI Lead Desk, LinkedIn ad and Partner Tech. Choose Sandbox BDA. Review the consent text. Save campaign without starting it.

Expected result — Draft appears with zero leads. No public form link is needed or included in the kit.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Reference images** were captured on earlier releases. Follow the current steps above for build 33.
**Local Chrome checks on 13 December 2026** passed 64 observations on disposable data. See the [Phase 2 and 3 QA report](../phase-2-3-qa.md) in the repository for scope, screenshots and remaining checks. Sandbox reviewer sign-off is pending.

Confirm an AI key and published training on the intended test project before a live check. Use only a mailbox that captures every message without delivering it externally for send tests.

**Consent wording** needs legal approval before any production campaign runs (`3.2-A9`).

> **Do not send real mail or use live data:** All companies in `test-companies.csv` and in the walkthrough use `example.com`, `example.org`, and `example.net` domains and `555` phone numbers. Never enter real prospect data, real credentials, or passwords into the sandbox, bug reports, or chat logs. Never send outbound mail through a production SMTP mailbox during testing.

---

## 1. Setup

### Sandbox accounts

Passwords are shared separately with the testing team. Never write passwords into guides, bug reports, or chat logs.

| Role (on screen) | Account username | What to test with this account |
|---|---|---|
| **Manager** | `sb-manager` | **Settings → Lanes, channels and consent wording**, **Settings → Company refresh** (**Off** badge by default, **Monthly token usage**, **Today's refreshes**, **Enable scheduled company refresh**, limits `25` / `2,000,000`, `22:00 to 06:00 Dubai time`, **Save refresh settings**, pause banners), **Settings → Weekly targets**, **Project → Campaigns** (create, edit, start, pause, **Open the form**, **New link**, **Form activity (14 days)**, **Submissions** & **Erase this person's details**), **Project → Pipeline**, **Reports and setup → Overview → No person yet** (`They came to us` order), 4-tab company page (**Profile**, **Outreach**, **Qualification**, **Activity**), **Profile → What changed** (**Refresh now**, schedule footnote, **Material change detected** → **Requalify**), **Today → What changed** (`Last 7 days · all companies`), **Lane/Channel** header chips, **Where it came from**, **Monday review scorecard** + **Edit targets**, and **View as** (top right, read-only). |
| **BDA** | `sb-bda` | Read-only **Project → Campaigns**, **Project → Pipeline**, **Reports and setup → Overview → Check these companies** (`They came to us` order, waiting time & **View all** into **Companies**), **Lane/Channel** edits on owned companies, **Where it came from** toggle on owned pre-contact companies, 4-tab company page & legacy tab URLs, DNA facts with quotes/dates, **Profile → What changed** (**Refresh now**, 6-hour cooldown, schedule footnote, **Material change detected** → **Requalify** on owned companies only), **Today → What changed** (`Last 7 days · your companies`), and read-only **Monday review scorecard**. |
| **Sales** | `sb-sales` | **Project → Pipeline**, read-only **More → Campaigns**, **Today → What changed** (`Last 7 days · your companies` for companies handed off to Sales), read-only **Profile** / **Company DNA** / **What changed** (notes, quotes, and schedule footnote — no **Refresh now** and no **Requalify**) / **Where it came from** / **Lane & Channel** chips, **Outreach** tab (**Replies** and **Calls** only — no composer, no outcome form, no **Sequences**), read-only **Qualification** (no **Training feedback**), **Activity**, read-only **Monday review scorecard** on **Pipeline**, **Companies**, and **Today**, and verifying every forbidden write/endpoint answers `403`. |

### Browser setup

1. Open **three separate browser profiles** (private windows in the same browser can share a session): one signed in as `sb-manager`, one as `sb-bda`, and one as `sb-sales`.
2. Open a **fourth unauthenticated private window** (no IMT session cookie) for submitting the public campaign form at `/c/<token>` as an outside visitor.
3. In `sb-manager` → **Settings → Research team**, confirm both `sb-bda` and `sb-sales` are assigned to **Sandbox test project**.
4. For multi-BDA isolation checks (for example, confirming BDA B cannot edit BDA A's company lane/channel or `came-to-us` mark, and does not see **Material change detected** / **Requalify** on BDA A's company), have `sb-manager` assign a temporary second BDA test account to the test project, or verify via the automated suites (`tests/campaigns.test.ts`, `tests/came-to-us.test.ts`, `tests/dna-refresh-ui.test.ts`).
5. **View as** (top right of the Manager top bar) is **read-only**. Always use the real `sb-bda` and `sb-sales` browser profiles to test actions and writes.

### Where to find Phase 3 screens

- **Start route:** Every role lands on **Today** (`#projects/<id>/today`) after sign-in.
- **Campaigns:** **Project → Campaigns** (`#projects/<id>/campaigns`) for Manager and BDA; **More → Campaigns** (`#projects/<id>/campaigns`) for Sales (read-only).
- **Pipeline:** **Project → Pipeline** (`#projects/<id>/pipeline`) for Manager, BDA, and Sales (stage cards, owner filter, company list, and weekly scorecard strip; `#projects/<id>/pipeline?scorecard=open` opens the scorecard expanded).
- **Public campaign form:** `/c/<64-hex-token>` (outside `/api`; opened via **Open the form** as Manager).
- **Lanes, channels and consent wording:** **Settings** (`#settings`) → **Lanes, channels and consent wording** (Manager only).
- **Company refresh:** **Settings** (`#settings`) → **Company refresh** (Manager only; `GET/PUT /api/settings/dna-refresh`).
- **Weekly targets:** **Settings** (`#settings`) → **Weekly targets** (Manager only; `GET/PUT /api/settings/scorecard-targets`).
- **"They came to us" queues:** **Reports and setup → Overview → No person yet** (Manager, `GET /api/projects/:id/no-person-yet`), **Reports and setup → Overview → Check these companies** (BDA, `GET /api/projects/:id/leads?lead_status=ASSIGNED&assignee=me&sort=queue` + **View all** link), and **Companies** (`#projects/<id>/leads?lead_status=...&sort=queue`).
- **Company page 4 tabs:** `#projects/<id>/leads/<leadId>/profile`, `/outreach` (`/email`, `/sequences`, `/calls`), `/qualification` (`/reasoning`, `/evidence`, `/history`, `/feedback`), `/activity` (`/comments`).
- **What changed:** **Profile → What changed** (`GET /api/projects/:id/leads/:leadId/dna/changes`, `POST .../dna/refresh`) and **Today → What changed** (`#projects/<id>/today`, `GET /api/projects/:id/changes?days=7&mine=0|1`).
- **Weekly scorecard:** Strip + **Open scorecard** on **Pipeline** (`#projects/<id>/pipeline`) and **Companies** (`#projects/<id>/leads`), plus one-line summary on **Today** (`#projects/<id>/today`, linking to `#projects/<id>/leads?scorecard=open`).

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

There is **one test case row for every acceptance item** in `docs/plans/imt-v2/phase-3/task-01` through `task-06` (**42 items in total**). All unverified live walkthrough items remain **Pending** until the testing team completes them.

### Task 3.1 — Campaigns table and page

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.1-A1 | Manager, BDA, Sales | 3.1, acceptance 1 | 1) As `sb-manager`, open **Project → Campaigns**, click **New campaign**, fill required fields, and click **Save campaign** (`Draft`). 2) Click **Start** and confirm (`Live`). 3) Click **Pause** (`Paused`). 4) Click **Edit**, scroll to **Form link**, click **New link** to replace the link. 5) Open **Campaigns** as `sb-bda` (**Project → Campaigns**) and `sb-sales` (**More → Campaigns**). | Manager creates (`Campaign saved as a draft`), starts (`Start this campaign? The form becomes public to anyone with the link.`), pauses, and replaces the link (`New form link created. The previous link stopped working.`). BDA and Sales see the table, counts, and **New from campaigns** read-only with no create, open-form, submissions, start/pause, or edit buttons; API writes answer `403`. | Pending | Pending walkthrough |
| 3.1-A2 | Manager & BDA | 3.1, acceptance 2 | 1) Import `test-companies.csv` choosing a **Lane** and **Channel** (default `Database`). 2) Submit a live public campaign form and inspect the new company. 3) On an owned company page, click the **Lane** / **Channel** chips in the header, choose new values (or clear to `No lane` / `Not set`), and click **Save**. | Imported leads carry the chosen lane/channel; campaign leads carry the campaign's lane and ad channel; header edits save with toast `Lane and channel saved.` without changing qualification, score, decision, or lead revision. | Pending | Pending walkthrough |
| 3.1-A3 | QA / Dev | 3.1, acceptance 3 | Run `planLaneChannelBackfill` (dry run) and `applyLaneChannelBackfill` (`lane_channel_v1`) in `tests/campaigns.test.ts` (tests 1–2) and inspect `server/campaign-schema.ts`. | Schema installation is additive and idempotent; dry run prints counts and writes nothing; apply sets `channel = 'Database'` for `import` leads and `channel = 'Online search'` for `discovery` leads, leaves `lane` NULL everywhere, and is a no-op on a second run. | Pending | Orchestrator runs automated verification |
| 3.1-A4 | QA / Dev | 3.1, acceptance 4 | Run `tests/campaigns.test.ts` (all 14 tests: tests 1–13 plus `insertLead` lane/channel defaults) and `tests/project-nav.test.ts` (Campaigns & Pipeline navigation), the full test suite, `npm run lint`, and `npm run build`. | All campaign and navigation tests pass; full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.1-A5 | QA / Dev | 3.1, acceptance 5 | Read `AGENTS.md` Required invariants for Campaigns (`server/campaigns.ts`). | `AGENTS.md` contains the Campaigns invariant: one project per campaign, Manager-only writes, member read, 32-byte token hashed + encrypted (never in list/log/audit), lane and channel as bookkeeping that never touches qualification. | Pending | Doc check on merged branch |

### Task 3.2 — The public campaign form (security-critical)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.2-A1 | QA / Public visitor | 3.2, acceptance 1 | Run `tests/campaign-form.test.ts` and verify the full 15-step check pipeline on `POST /c/<token>`: Host, method allowlist, rate limits (60/min IP, 5/10min IP+campaign, 20/hr IP), 64-hex token format, `application/x-www-form-urlencoded`, 8 KB limit, `Origin`, live campaign lookup, daily cap, honeypot `homepage`, signed `t` token (`enc:v1:`, 2s min / 2h max), strict validation + control/bidi checks + consent, spam heuristics, `BEGIN IMMEDIATE` transaction, fixed thank-you page. | Every step enforces its exact status (`405`, `429`, `404`, `415`, `413`, `403`, `400`, or silent-drop `200` thank-you) in order and is covered by automated tests. | Pending | Orchestrator verifies automated suite + sandbox smoke test |
| 3.2-A2 | Public visitor & Manager | 3.2, acceptance 2 | Submit distinct marker values for company, name, email, phone, and ask across valid, duplicate, invalid, spam, and capped POSTs to `/c/<token>`. Inspect every HTTP response body, server log, notification title, and **Settings → Activity** / `audit_events`. | No response body, log line, notification title (`New companies came in from <campaign name>.`), or audit line (`<campaign name>: CREATED|DUPLICATE`) contains any visitor-entered string. Error pages show field labels only and return an empty form. | Pending | Pending automated check |
| 3.2-A3 | Public visitor | 3.2, acceptance 3 | Send `GET` and `POST` to `/c/<token>` for: (a) a malformed token (`abc`), (b) an unknown 64-hex token, (c) a **Draft** campaign token, and (d) a **Paused** campaign token. | All four return HTTP `404` with byte-identical HTML (`This form is not available.`) and write no rows. | Pending | Pending walkthrough |
| 3.2-A4 | Public visitor | 3.2, acceptance 4 | Inspect response headers and HTML source of `GET /c/<token>` and `OPTIONS /c/<token>`. | Response sets `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and CSP `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` (no `script-src`, no `<script>` tags). Zero `Access-Control-*` headers on any method (`OPTIONS` returns `405` with `Allow: GET, HEAD, POST`). | Pending | Pending walkthrough |
| 3.2-A5 | Public visitor & Manager | 3.2, acceptance 5 | Submit the public form with a company name or work email that already exists in the project (including an existing qualified, owned, or archived lead). Compare the existing lead before and after, and check **Campaigns → Submissions** and **Form activity (14 days)**. | Thank-you page is byte-identical to a new submission; no second lead is created; existing lead's fields, score, stage, runs, reviews, owner, brand, and archive state are completely unchanged; a `Repeat` (`DUPLICATE`) submission row and `Repeats` stat increment are recorded. | Pending | Pending walkthrough |
| 3.2-A6 | Manager & Public visitor | 3.2, acceptance 6 | Submit a live form (`v1`), edit the campaign's **Consent wording** (`v2`), submit again, then open **Campaigns → Submissions** as `sb-manager`. Also test clicking **Erase this person's details** on one submission. | Submission 1 stores `v1` and the original exact consent text with `consent_at = created_at`; submission 2 stores `v2` and the updated exact consent text. Erasing blanks name/email/phone/ask and sets `erased_at` (toast `Personal details erased`, chip `Personal details erased`) while preserving the consent text and timestamp. | Pending | Pending walkthrough |
| 3.2-A7 | QA / Dev | 3.2, acceptance 7 | Run `tests/campaign-form.test.ts` (tests 1–35), the full test suite, `npm run lint`, and `npm run build`. | All 35 public campaign form tests pass; full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.2-A8 | QA / Dev | 3.2, acceptance 8 | Read `AGENTS.md` Required invariants for the campaign form (`server/campaign-form.ts`). | `AGENTS.md` documents `/c/:token` as the third public route outside `/api`, Origin check, SHA-256 token hash, identical 404, urlencoded size/rate/honeypot/time-token guards, identical thank-you, no echo/CORS/framing, duplicate immutability, `campaign_submissions` consent storage, no IP/UA stored, and contact erasure propagation. | Pending | Doc check on merged branch |
| 3.2-A9 | Manager / Advisor | 3.2, acceptance 9 | Review the default consent wording in **Settings → Lanes, channels and consent wording** with Sageer or the legal advisor (PDPL, UK/EU PECR & GDPR) before starting any live production campaign. | Written sign-off recorded by Sageer or the legal advisor before the first live production campaign is set to **Live**. | Pending | Governance / owner sign-off (before prod) |

### Task 3.3 — "They came to us" priority in the queues

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.3-A1 | Manager & BDA | 3.3, acceptance 1 | 1) Have two older imported companies and two newer inbound companies (one from a campaign form, one from **Add companies → Add an inquiry**). 2) Inspect **Reports and setup → Overview → No person yet** (`GET .../no-person-yet`), **Reports and setup → Overview → Check these companies** (and click **View all** into `#projects/<id>/leads?lead_status=ASSIGNED&assignee=me&sort=queue`), and `#projects/<id>/leads?lead_status=NEW&sort=queue`. | Inbound companies appear before found companies, oldest inquiry first, showing the **They came to us** chip, way in + viewer-timezone time (`Campaign form · HH:MM`, `Phone call · HH:MM`, `Email`, `Typed in`), **Waiting `<n>` h** (warning colour after 4 working hours), and up to 120 characters of what they asked. *(See Section 5 note on `Today` widgets.)* | Pending | Pending walkthrough |
| 3.3-A2 | Manager & BDA | 3.3, acceptance 2 | 1) Record a second inquiry / repeat form submission for a company that already has `came_to_us_at` set. 2) Move another found company to **Contacted** (or later), then record a repeat form submission for it. 3) Inspect `leads.came_to_us_at`, the **They came to us** chip, and **Where it came from**. | On the first company, `came_to_us_at` keeps its original earlier timestamp while the new `lead_intake` row is added. On the **Contacted** company, `lead_intake` records the inquiry, `came_to_us_at` stays NULL, and no **They came to us** chip appears once **Contacted** or later. | Pending | Pending walkthrough |
| 3.3-A3 | Manager, BDA, Sales | 3.3, acceptance 3 | On a pre-contact (**New**, **Assigned**, or **Qualified**) company's **Profile → Where it came from** panel, click `…` and toggle **It did not come to us** / **It came to us** as `sb-manager` and as owning `sb-bda`. Repeat via UI/API as a non-owning BDA and as `sb-sales`. | Manager and owning BDA succeed (`Marked as came to us.` / `Removed came to us.`); audit event `lead.came_to_us_changed` is written; qualification, score, and revision stay unchanged. Non-owning BDA and Sales do not see the menu and receive `403` on `PUT .../came-to-us`. | Pending | Pending walkthrough |
| 3.3-A4 | QA / Dev | 3.3, acceptance 4 | Run `planCameToUsBackfill` (dry run) and `applyCameToUsBackfill` (`came_to_us_v1`) in `tests/came-to-us.test.ts` (test 1) and inspect `server/intake-schema.ts`. | Schema changes (`leads.came_to_us_at`, `lead_intake`) are additive and idempotent; dry run reports counts without writing; apply backfills `lead_intake` and earliest `came_to_us_at` from `campaign_submissions` once in a transaction and is a no-op thereafter. | Pending | Orchestrator runs automated verification |
| 3.3-A5 | QA / Dev | 3.3, acceptance 5 | Run `tests/came-to-us.test.ts` (tests 1–11), the full test suite, `npm run lint`, and `npm run build`. | All 11 came-to-us tests pass; full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.3-A6 | QA / Dev | 3.3, acceptance 6 | Read `AGENTS.md` Required invariants for `leads.came_to_us_at` (`server/intake.ts`). | `AGENTS.md` states a company that came to us sorts ahead of found companies in the No person yet and Check queues, oldest first; the mark is set once only while before contact and never changes qualification. | Pending | Doc check on merged branch |

### Task 3.4 — Company page tabs: Profile (DNA), Outreach, Qualification, Activity

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.4-A1 | Manager, BDA, Sales | 3.4, acceptance 1 | Open a company page as `sb-manager`, `sb-bda`, and `sb-sales`. Count tabs in the tab bar, test Left/Right/Home/End keyboard navigation, and verify every earlier control is still reachable across **Profile**, **Outreach**, **Qualification**, and **Activity**. | Exactly four tabs appear: **Profile**, **Outreach**, **Qualification**, **Activity** (the nine old tabs are gone). Arrow/Home/End keys switch tabs and update the URL. Every earlier control is reachable (Sales sees **Replies** and **Calls** only on **Outreach** with no composer/sequences, and no **Training feedback** on **Qualification**). | Pending | Pending walkthrough |
| 3.4-A2 | Manager or BDA | 3.4, acceptance 2 | Navigate directly to every legacy company tab hash: `/overview`, `/dna`, `/email`, `/campaigns`, `/calls`, `/reasoning`, `/evidence`, `/history`, `/feedback`, `/comments`, plus `#projects/<id>/leads/<leadId>` and `#projects/<id>/review/<leadId>/reasoning`. | `/overview`, `/dna`, and bare URL open **Profile**; `/email`, `/campaigns`, `/calls` open **Outreach** and scroll to **Email**, **Sequences**, **Calls**; `/reasoning`, `/evidence`, `/history`, `/feedback` open **Qualification** and expand/scroll that section; `/comments` opens **Activity** at comments; review queue URL keeps review context. | Pending | Pending walkthrough |
| 3.4-A3 | BDA & Sales | 3.4, acceptance 3 | Open **Profile** on a checked company and inspect the five DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**). Click `<source> · <date>` chips to expand quotes and source URLs. Also inspect a stale company and a company with no check run yet. | Every rendered DNA fact displays a non-empty source label and valid date (facts missing either are omitted). Stale runs display `These facts are from an earlier analysis.` Companies with no run render **Who they are** and **What changed** cleanly with empty states on the other cards and no errors. | Pending | Pending walkthrough |
| 3.4-A4 | Manager, BDA, Sales | 3.4, acceptance 4 | Call `GET /api/projects/:projectId/leads/:leadId/dna` for a company with contact name, role, email, and phone — both while **New** / **Assigned** (locked) and after **Qualified** — and after erasing the contact (`DELETE .../contact`). | Response never contains the contact's email or phone at any stage (`ready: false` while locked; **Contact details locked** card shown under **What to offer**). After erasing the contact, the contact name also disappears from the DNA response. Route writes nothing and makes zero AI/network calls. | Pending | Pending automated check |
| 3.4-A5 | QA / Dev | 3.4, acceptance 5 | Run `tests/lead-tabs.test.ts` (tests 1–3, 10) and `tests/company-dna.test.ts` (tests 4–9), the full test suite, `npm run lint`, and `npm run build`. | All 10 company-tabs and company-DNA tests pass (including static check that no `src/` caller passes a legacy tab to `leadLink`); full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.4-A6 | QA / Dev | 3.4, acceptance 6 | Read `AGENTS.md` Required invariants for the DNA view (`server/company-dna.ts`). | `AGENTS.md` states the DNA view (`server/company-dna.ts`) is built only from stored data, each fact with its source and date, and never returns a contact email or phone before the company is qualified. | Pending | Doc check on merged branch |

### Task 3.5 — Scheduled DNA refresh and "What changed", with AI cost caps

> **Binding owner decision (13 Dec 2026):** Scheduled refresh starts **disabled** by default (`dna_refresh_enabled: false`). Initial limits are **25 refreshes per UTC day**, **2,000,000 tokens per UTC month**, off-peak window **22:00 to 06:00 Asia/Dubai**. On a material change, IMT **suggests requalification to the owner only** and waits for an explicit click (**Requalify**) by an authorised person — it **never** queues or runs automatic requalification.

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.5-A1 | QA / Manager | 3.5, acceptance 1 | 1) As `sb-manager`, open **Settings → Company refresh** (`GET /api/settings/dna-refresh`) and inspect default values. 2) Verify due-lead selection and window rules in `tests/dna-refresh.test.ts` (tests 2, 11) and `tests/dna-refresh-ui.test.ts` (test 7). | **Company refresh** shows **Off** badge, **Enable scheduled company refresh** unchecked, **Weekly refresh minimum score** `80` / `7` days, **Monthly refresh minimum score** `50` / `30` days, **Daily refresh limit** `25`, **Spend limit for refreshes (tokens a month)** `2,000,000`, **Off-peak window: 22:00 to 06:00 Dubai time**. Once enabled, runs only inside `22:00`–`06:00` Dubai time, refreshes `80+` weekly and `50–79` monthly, highest score first, excluding `<50` / archived / no website / stale / `NOT_A_FIT` / `LOST` / `WON`. | Pending | Pending walkthrough |
| 3.5-A2 | QA / Dev | 3.5, acceptance 2 | Run `tests/dna-refresh.test.ts` (tests 3, 4, 6, 8, 9): verify baseline, unchanged pages, redesign (`>60%` new home-page sentences), throwing search providers (`tavilySearch`, `googlePlacesSearch`, `webSearch`), and no stored page text. | Baseline, `NO_CHANGE`, and `REDESIGN` spend zero AI tokens; changed pages make at most one small change-note call (`<=12` candidates, `<= dna_note_input_chars`); search/discovery are never called; only sentence hashes are stored (no full page text). | Pending | Orchestrator runs automated verification |
| 3.5-A3 | QA / Dev | 3.5, acceptance 3 | Run `tests/dna-refresh.test.ts` (tests 5, 7): feed changed pages with an email/phone sentence, a hallucinated candidate ID, and a low-overlap summary (`<60%`). Inspect the prompt sent to AI and the saved `company_changes` rows. | Sentences matching `personalDetail` (emails/phones) never enter the AI prompt or notes; hallucinated IDs are dropped; low-overlap summaries fall back to the verified candidate sentence shortened to 160 chars; at most 3 notes saved per refresh, every quote present on the new page and absent from prior hashes. | Pending | Orchestrator runs automated verification |
| 3.5-A4 | Manager / QA | 3.5, acceptance 4 | 1) As `sb-manager`, check **Settings → Company refresh** usage counters (**Monthly token usage** `<n> used this month of 2,000,000 tokens`, **Today's refreshes** `<n> of 25`), then save an update (**Save refresh settings** → toast `Company refresh settings saved.`). 2) Verify cap enforcement & pause banners in `tests/dna-refresh.test.ts` (tests 10, 16) and `tests/dna-refresh-ui.test.ts` (test 7). | Stops at daily or monthly cap, writes one `dna.refresh_paused` audit entry and one project notification per cause per UTC day, shows **Paused** badge with exact banner (`Refresh is paused: monthly limit reached. Raise it or wait for the 1st.`, `Refresh is paused: daily limit reached. Raise it or wait for tomorrow (UTC).`, or `Refresh is paused: configure an AI provider in Settings first.`), and resumes automatically when cap is raised or UTC day/month resets. | Pending | Pending walkthrough |
| 3.5-A5 | Manager & BDA | 3.5, acceptance 5 | *(Updated for 13 Dec 2026 owner decision.)* Verify material website change handling in `tests/dna-refresh.test.ts` (test 12) and `tests/dna-refresh-ui.test.ts` (test 4), and on the sandbox inspect **Profile → What changed** as owning `sb-bda`, `sb-manager`, non-owning BDA, and `sb-sales`, then explicitly click **Requalify**. | Scheduled refresh **never** queues or runs automatic requalification. It sets `requalify_suggested: true`, sends a `requalify_suggested` notification to the owner, and shows **Material change detected** (`Their website changed meaningfully. Current score (<n>) stays as-is until you choose to requalify.`) with **Requalify** **only** to Manager and owning BDA (hidden for non-owning BDA, Sales, and archived companies; disabled in View as and when training is unpublished with `Publish the current project training before qualifying leads.`). Only clicking **Requalify** runs a new check. | Pending | Owner decision 13 Dec 2026 — Pending walkthrough |
| 3.5-A6 | Manager, BDA, Sales | 3.5, acceptance 6 | 1) Open **Profile → What changed** as `sb-manager`, `sb-bda`, and `sb-sales`; check up to 4 newest notes, `<Source> · <date>` hover/focus/click quote + link, schedule footnote, and **Refresh now** button. 2) Open **Today → What changed** as `sb-manager`, `sb-bda`, and `sb-sales`. 3) Run `tests/dna-refresh-ui.test.ts` (tests 1–6). | **Profile → What changed** shows up to 4 newest notes with `<Source> · <date>` and expandable/hoverable quote + safe link, exact schedule footnote (`Refreshes weekly while the score is 80 or more. Next on <date>`, `Refreshes monthly while the score is 50 to 79. Next on <date>`, `Not refreshed: score below 50`, `Not refreshed until scored 50 or more.`, or `Not refreshed: archived company.`), and **Refresh now** for Manager & BDA (toast `Refresh started. We will tell you if something changed.`, hidden for Sales, disabled with reason on 6h cooldown / cap / no website / archived / View as). **Today → What changed** shows `Last 7 days · all companies` (Manager) or `Last 7 days · your companies` (BDA & Sales), empty state `No website changes in the last 7 days.`, and links each row to **Profile**. | Pending | Pending walkthrough |
| 3.5-A7 | QA / Dev | 3.5, acceptance 7 | Run `tests/dna-refresh.test.ts` (29 tests) and `tests/dna-refresh-ui.test.ts` (7 tests), the full test suite, `npm run lint`, and `npm run build`. | All 29 server tests and 7 UI tests pass (aligned with the 13 Dec 2026 owner decision); full `npm test`, `npm run lint`, and `npm run build` succeed. | Pending | Orchestrator runs automated verification |
| 3.5-A8 | QA / Dev | 3.5, acceptance 8 | Read `AGENTS.md` Required invariants for Scheduled DNA refresh (`server/dna-refresh.ts`, `server/dna-refresh-schema.ts`). | `AGENTS.md` documents disabled-by-default start, 25/day and 2,000,000 tokens/month limits, 22:00–06:00 Asia/Dubai window, website-only reads with sentence hashes, verified quotes with no personal details, single small AI call on change, suggest-only requalification (never automatic), and pause/resume at caps. | Pending | Doc check on merged branch |

### Task 3.6 — Weekly scorecard by lane, brand and channel

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 3.6-A1 | QA / Dev | 3.6, acceptance 1 | Inspect `server/scorecard.ts` and run `tests/scorecard.test.ts` (tests 3–9) verifying each metric's source table: `contacts`/`emails`/`emailed` from `email_messages` (`SENT`), `replied` from `incoming_messages` (excluding `OUT_OF_OFFICE`, previously emailed), `positive` from `sales_handoffs` (excluding `BEFORE_V2`), stage lines (`AUDIT_SENT`, `CALL_BOOKED`, `PROPOSAL`, `WON`) from `lead_status_events`, `calls_held` from `sales_calls` (`DONE`, excluding `NO_ANSWER`, by `closed_at`), `bounced` from `email_bounces`. | Every scorecard line reads only its designated event table (never `server/analytics.ts` cumulative counts), scopes by `project_id`, computes `total` via its own query, returns `null` (rendered as `–`) on zero denominators, and contains no personal data. | Pending | Orchestrator runs automated verification |
| 3.6-A2 | QA / Manager | 3.6, acceptance 2 | Run `tests/scorecard.test.ts` (test 2) and inspect **Monday review scorecard** week labels on **Pipeline** / **Companies**. Test boundary timestamps around Monday `00:00` in `Asia/Dubai` (`2026-12-06T20:30:00Z` vs `19:59:59Z`) and in `America/New_York`. | Each week runs Monday `00:00` to next Monday `00:00` in the requested IANA timezone (default workspace timezone `Asia/Dubai`), returning newest-first weeks (`1`–`8`, default `6`). | Pending | Pending automated check |
| 3.6-A3 | Manager, BDA, Sales | 3.6, acceptance 3 | 1) Open **Today** and inspect the top scorecard line. 2) Click **Open scorecard** (links to `#projects/<id>/leads?scorecard=open`), and also open **Pipeline** (`#projects/<id>/pipeline` / `?scorecard=open`) and click **Open scorecard**. 3) Switch between **All**, **By lane**, **By brand**, and **By channel** and expand a week row. 4) As `sb-manager`, open **Settings → Weekly targets**. | **Today** shows `This week: <n> contacts, <rate> replies, <n> positive` with **Open scorecard** link. **Monday review scorecard** shows **Reply rate** with default target `4%` (green tick when met, `–` when denominator is 0), warning chip when **Bounce rate** exceeds `2%`, and muted `No lane` / `No brand yet` / `Not set` sub-rows last. Only Manager sees **Edit targets**. | Pending | Pending walkthrough |
| 3.6-A4 | Manager | 3.6, acceptance 4 | Record weekly scorecard counts for a week containing a contacted/won company, then archive that company and reload `GET /api/projects/:id/scorecard` and the **Monday review scorecard** table. | Archiving a company does not change any count or rate in past or current weeks. | Pending | Pending walkthrough |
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
| N3-15 | Manager or BDA | Call `POST .../leads/:id/dna/refresh` on a company with no website, or with no AI provider configured, or while a refresh is already running, or within 6 hours of the last refresh; also inspect **Refresh now** on an archived company. | No website: HTTP **409** `This company has no website to refresh.` No AI provider: HTTP **409** `Configure an AI provider in Settings first.` Already running: HTTP **409** `A refresh is already running for this company.` Cooldown: HTTP **409** `Refreshed less than 6 hours ago.` Archived company UI: **Refresh now** disabled with `Archived companies cannot be refreshed.` | Pending | 3.5 |
| N3-16 | Manager or BDA | Call `POST .../leads/:id/dna/refresh` when the workspace daily refresh limit (`25`) or monthly token limit (`2,000,000`) is already reached. | Daily limit: HTTP **409** `Daily refresh limit reached.` Monthly token cap: HTTP **409** `Monthly refresh token limit reached.` | Pending | 3.5 |
| N3-17 | BDA or Sales | Call `GET /api/settings/dna-refresh`, `PUT /api/settings/dna-refresh`, or `PUT /api/settings/scorecard-targets`. | HTTP **403** `Administrator access required.` | Pending | 3.5, 3.6 |
| N3-18 | Manager (`sb-manager`) | Call `PUT /api/settings/dna-refresh` with `dna_weekly_min_score < dna_monthly_min_score`, an out-of-range cap (e.g. `dna_daily_max: 501`), or an unknown key. | Weekly < monthly: HTTP **400** `Weekly score threshold must be greater than or equal to the monthly score threshold.` Out of range / unknown key: HTTP **400**. | Pending | 3.5 |
| N3-19 | Any member | Call `GET /api/projects/:id/scorecard` with invalid `week` (`2026-13-40`), `weeks=0` or `weeks=9`, `by=lane;DROP`, or invalid `tz=Mars/Base`. | Bad week: HTTP **400** `Use a valid YYYY-MM-DD date for week.` Bad weeks: HTTP **400** `weeks must be between 1 and 8.` Bad by: HTTP **400** `by must be one of none, lane, brand, or channel.` Bad tz: HTTP **400** `Unknown timezone.` | Pending | 3.6 |
| N3-20 | Manager (`sb-manager`) | Call `PUT /api/settings/scorecard-targets` with a negative value, `reply_rate: 101`, or an unknown key. | HTTP **400** validation error; saved targets remain unchanged. | Pending | 3.6 |
| N3-21 | Manager (`sb-manager`) | Call `PUT /api/settings/imt-lists` with a 21st lane or duplicate lane ignoring case (`uae smes`). | HTTP **400** validation error; saved lists remain unchanged. | Pending | 3.1 |
| N3-22 | Manager in **View as** | Switch **View as** (top right) to `sb-bda` or `sb-sales` and attempt any Phase 3 write (start campaign, toggle `came-to-us`, edit lane/channel, edit **Company refresh** settings, click **Refresh now** or **Requalify**, edit targets). | All write controls (including all 9 **Company refresh** inputs, **Save refresh settings**, **Refresh now**, and **Requalify**) are disabled with the read-only tooltip; any direct non-GET API call returns HTTP **403**. | Pending | 1.12, 3.5 |

---

## 4. End-to-end scenario (full Phase 3 flow)

Run this end-to-end walkthrough across `sb-manager`, an unauthenticated visitor window, `sb-bda`, and `sb-sales` using `test-companies.csv` plus one fictional inbound campaign company (**Solstice MedSpa LLC**, `hello@solstice-medspa.example.com`, `+971 4 555 0399`).

> **Sandbox status for this walkthrough:** **Pending.** Complete prerequisites first: configure an AI provider key and published training rubric on the test project (for Step 4 live check / Step 5 refresh), and connect a TEST/sink SMTP mailbox (if verifying live email counts on the scorecard).

### Part 1 — Manager setup (`sb-manager`)

1. Open **Settings → Lanes, channels and consent wording**. Confirm default lanes (`Partner Tech`, `UAE SMEs`, `US/UK agencies`), channels (including `LinkedIn ad`, `Instagram and Facebook ad`, `Google Search ad`), and default consent wording.
2. Open **Settings → Weekly targets**. Confirm defaults: **New contacts** `120`, **Reply rate (%)** `4`, **Positive replies** `10`, **Audits sent** `10`, **Calls booked** `6`, **Proposals** `3`, **Wins** `1`, **Bounce rate max (%)** `2`.
3. Open **Settings → Company refresh**. Confirm **Off** badge, **Enable scheduled company refresh** unchecked, **Weekly refresh minimum score** `80` / `7` days, **Monthly refresh minimum score** `50` / `30` days, **Daily refresh limit** `25`, **Spend limit for refreshes (tokens a month)** `2,000,000`, and `Off-peak window: 22:00 to 06:00 Dubai time`.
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
3. Open **Reports and setup → Overview → No person yet** (and also check `#projects/<id>/leads?lead_status=NEW&sort=queue`). Confirm `Solstice MedSpa LLC` appears **above** the 12 older imported companies with the **They came to us** chip, `Campaign form · HH:MM`, and **Waiting** time.
4. Assign `Solstice MedSpa LLC` and `Kestrel Dental Clinic` to `sb-bda`.

### Part 4 — BDA checks the company across the four tabs (`sb-bda`)

1. Sign in as `sb-bda` and open **Reports and setup → Overview → Check these companies** (then click **View all** to open the sorted list in **Companies**). Confirm `Solstice MedSpa LLC` appears ahead of `Kestrel Dental Clinic` with the **They came to us** chip.
2. Open `Solstice MedSpa LLC`. Confirm:
   - Header shows `UAE SMEs` and `LinkedIn ad` chips.
   - Tab bar has **exactly four tabs**: **Profile**, **Outreach**, **Qualification**, **Activity** (test Left/Right arrow keys).
   - **Profile** right column shows **Where it came from** (`Campaign form`, campaign name `Dubai Clinic Inbound Test`, and Dalia's message).
   - Contact email and phone are locked (`Contact details locked`) until qualified.
   - Five DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**) show only sourced, dated facts and zero contact email/phone.
3. Test opening a legacy bookmark URL `#projects/<id>/leads/<leadId>/calls` — confirm it lands on **Outreach** and scrolls to **Calls**.
4. Open `Kestrel Dental Clinic` (which has a website), run **Check the company** *(requires sandbox AI key & published training)*, review the DNA fact cards and expandable `<source> · <date>` quotes, and click **Mark as qualified**.
5. Change `Kestrel Dental Clinic`'s lane or channel from the header chip and confirm it saves without marking qualification stale.
6. Confirm **Project → Campaigns** is read-only for `sb-bda` (no **New campaign**, **Open the form**, **Submissions**, **Start/Pause**, or **Edit**).

### Part 5 — Company refresh and "What changed" (`sb-manager`, `sb-bda` & `sb-sales`)

1. As `sb-manager`, confirm **Settings → Company refresh** shows **Off** (`dna_refresh_enabled: false`), **Daily refresh limit** `25`, **Spend limit for refreshes (tokens a month)** `2,000,000`, and `Off-peak window: 22:00 to 06:00 Dubai time`. Confirm **Monthly token usage** and **Today's refreshes** counters render cleanly.
2. As `sb-bda`, open a qualified company with a website (such as `Kestrel Dental Clinic`) on its **Profile → What changed** card:
   - Check the schedule footnote matches the company's score band (`Refreshes weekly while the score is 80 or more. Next on <date>`, `Refreshes monthly while the score is 50 to 79. Next on <date>`, or `Not refreshed: score below 50`).
   - Click **Refresh now**. Confirm toast `Refresh started. We will tell you if something changed.` and that the first run establishes a baseline (`BASELINE`) with zero AI spend.
   - Reload and confirm **Refresh now** is now disabled within 6 hours with `Refreshed less than 6 hours ago.` (and direct `POST .../dna/refresh` returns `409 Refreshed less than 6 hours ago.`).
3. Verify material change handling (via refresh fixture or `tests/dna-refresh.test.ts` + `tests/dna-refresh-ui.test.ts`):
   - Up to 4 newest notes appear in **Profile → What changed** with `<Source> · <date>` and hover/click quotes.
   - **Material change detected** (`Current score (<n>) stays as-is until you choose to requalify.`) and **Requalify** appear **only** for `sb-bda` (owner) and `sb-manager` — never automatically triggering a qualification run until **Requalify** is explicitly clicked.
4. Check **Today → What changed**:
   - `sb-manager` sees `Last 7 days · all companies` (or `No website changes in the last 7 days.`), with **Profile** buttons linking to `#projects/<id>/leads/<leadId>/profile`.
   - `sb-bda` sees `Last 7 days · your companies`.

### Part 6 — Sales view, Pipeline, and Monday review scorecard (`sb-sales` & `sb-manager`)

1. Sign in as `sb-sales`. Open **Project → Pipeline** (`#projects/<id>/pipeline`) and **More → Campaigns** (read-only).
2. Open **Today** as `sb-sales`. Confirm both the top `This week: …` line (**Open scorecard**) and the bottom **What changed** panel (`Last 7 days · your companies`).
3. Open `Solstice MedSpa LLC` (and a qualified/handed-off company). Confirm:
   - **Profile** shows **Where it came from**, DNA cards, **What changed** read-only (notes, quotes, and schedule footnote, with **no** **Refresh now** button and **no** **Requalify** button), and read-only **Lane** / **Channel** chips.
   - **Outreach** shows **Replies** and **Calls** only (no Email composer, no outcome form, no **Sequences**).
   - **Qualification** shows read-only **Reasoning**, **Evidence**, and **History** (no **Training feedback**).
   - **Activity** shows comments and timeline.
4. Click **Open scorecard** on **Today** (opens `#projects/<id>/leads?scorecard=open`) and on **Pipeline** (`#projects/<id>/pipeline`).
5. Confirm the **Monday review scorecard** shows 6 Monday-to-Monday weeks, `–` for rates with zero denominator, `4%` reply-rate target check, and working **All**, **By lane**, **By brand**, and **By channel** breakdowns (`No lane`, `No brand yet`, `Not set` last in muted text). Confirm `sb-sales` does **not** see **Edit targets**.
6. In `sb-manager`, click **Edit targets**, update one target, save (`Weekly targets saved.`), and restore defaults.

---

## 5. Known issues, pending items, and out of scope

Do **not** file bugs for these items until the pending deliverables land:

1. **Sandbox verification.** Build 11 was checked with all three roles. Use the current build number when recording results.
2. **`Today` page queue ordering note:** **Reports and setup → Overview → No person yet** (`GET /api/projects/:id/no-person-yet`), **Reports and setup → Overview → Check these companies**, and `GET /api/projects/:id/leads?...&sort=queue` sort `came_to_us_at` inquiries ahead of found companies, oldest first. On **Today** (`server/today.ts`), the compact **No person yet** and **Check these companies** widgets currently sort by `created_at DESC` / `assigned_at ASC`; track separately if Today widgets should also apply `queue` ordering.
3. **Sandbox prerequisites pending:** Live Step 3 checks and live DNA refresh runs require an AI provider key and published training rubric on **Sandbox test project**; live scorecard email/bounce tests require a TEST/sink SMTP mailbox.
4. **Default consent wording sign-off (`3.2-A9`):** Requires Sageer or legal advisor approval before any live production campaign runs.
5. **Out of scope in Phase 3:**
   - Embedding the public campaign form on external websites, cross-origin form posting, file uploads, UTM capture, or CAPTCHA.
   - Automatic requalification on DNA refresh (explicitly prohibited by the 13 Dec 2026 owner decision).
   - Per-project AI token caps for DNA refresh (workspace-wide in Phase 3) and email alerts for website changes.
   - New AI-written prose DNA summaries (beyond the quote-checked 1.13/1.14 answers and 3.4 stored facts).
   - Revenue columns on the scorecard (tracked in Phase 5, Task 5.3) and CSV export of the scorecard.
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
