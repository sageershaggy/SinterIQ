# IMT Phase 5 Sandbox Test Guide

## Build 33 guide for review and learning

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

The Manager opens AI agreement in Companies to compare the latest human decision for each check with the recommendation. Open scorecard measures activity and revenue separately. Under Training, compare Won with Lost and Replied with Not a fit.

A research note followed by a decision belongs to a single check. Verify counts against the actual reviews. At least five examples on each side are needed for the comparison shown. Rule suggestions require human approval and publication.

### Recorded exercise

**16 · 02:24 · Sales · Close a zero value deal**

Choose Other for Plan, type QC simulation, enter 0 for Monthly value and leave setup fee at zero. Retain USD. Select Save deal and open Won or lost.

Expected result — Fowler appears as Won with zero setup fee and zero monthly value. Practice counts can affect dashboards until cleanup.

**21 · 03:13 · Manager · Compare advice with decisions**

Expand AI agreement on Companies. Compare the final reviews with the two recommendations. Open scorecard to review offers and monthly revenue.

Expected result — The rehearsal showed 2 of 2. The earlier research note did not count as another final review. Revenue stays zero or displays a dash.

**22 · 03:23 · Manager · Check the learning threshold**

Review the scorecard, open Training and scroll to Won vs lost. Compare it with Replied vs not a fit. Do not approve new rules or start a new qualification job.

Expected result — The guide run had one win and no losses. IMT requested at least five on each side before making this comparison.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Reference images** were captured on earlier releases. Follow the current steps above for build 33.
Screenshots from build 11 appear in the [team guide](user-guide.md).
**Extended cases** require separate reviewer sign-off.
**Sandbox prerequisites pending:** An **AI provider key** and a **published training version** on the test project (required for live requalification job execution in `5.2-A2` and `5.2-A4`, and optional model pricing in **Settings → AI cost** to check the dollar estimate in the publish dialog).

> **Safety rule:** All companies in [`test-companies.csv`](test-companies.csv) use fictional `example.com`, `example.org`, and `example.net` domains and `555` phone numbers. Never send real outbound emails or calls to test companies, and never write passwords, API keys, or real prospect data into guides, bug reports, or test notes.

---

## 1. Setup

### Sandbox accounts

Passwords are shared separately with the testing team. Never write passwords into guides, bug reports, or chat logs.

| Role (on screen) | Account username | What to test with this account |
|---|---|---|
| **Manager** | `sb-manager` | **Training → Suggested rules** (refresh, inspect **Show companies**, edit, dismiss, tick checkboxes, **Approve selected**), **Publish version** impact dialog (out-of-date counts, past-Qualified count, criteria denominator change, token/cost estimate), **Training versions** (`added_rules`), **Requalify now** (`scope: 'stale'`), **Companies** & **Pipeline** scorecards (**Monthly revenue added**, **Revenue added** / **Revenue lost** columns, deals drawer), **Qualification → Reasoning** review resolution, and **View as** read-only checks. |
| **BDA** | `sb-bda` | **Training** (D13: edit draft rules and publish a version without the impact breakdown; run single-lead or `scope: 'ids'` jobs; read-only **Suggested rules** cards with **Show companies** and no approve/edit/dismiss/refresh buttons; confirm `403` on approve, impact, refresh, edit, dismiss, and project-wide requalification scopes `stale`/`raw`/`stale_and_raw`/`all`), **Companies** & **Pipeline** (**Result changed after retraining** badge and **Review result** → **Qualification → Reasoning**; confirm both scorecards show **zero** revenue UI/data and `GET .../revenue/deals` returns `403`). |
| **Sales** | `sb-sales` | **Sales leads** (record Won deals in `USD` and `AED`, record Lost deals with and without monthly value), **Companies** & **Pipeline** scorecards (**Monthly revenue added**, **Revenue added** / **Revenue lost** columns, deals drawer on assigned project), confirm `404` on unassigned projects for allowlisted routes (`scorecard`, `revenue/deals`), and confirm `403 Sales cannot do this.` on all **Training**, review, and qualification-job routes. |

### Browser setup

1. Open **three separate browser profiles** (private windows in the same browser can share a session): one signed in as `sb-manager`, one as `sb-bda`, and one as `sb-sales`.
2. In `sb-manager` → **Settings → Research team**, confirm `sb-bda` and `sb-sales` are assigned to your Phase 5 test project, and keep a **second project** where neither `sb-bda` nor `sb-sales` is assigned (for `404` unassigned-project isolation tests).
3. Remember **View as** (top right of the Manager top bar) is **read-only**. Use the real `sb-bda` and `sb-sales` browser profiles for role write checks.

### Where to find Phase 5 screens

- **Suggested rules, batch approve, publish impact, version history, and requalify prompt:** **Project → Training** (`#projects/<id>/training`).
- **Weekly scorecard with revenue strip, 6-week table, and deals drawer:**
  - **Project → Companies** (`#projects/<id>/leads`, or `#projects/<id>/leads?scorecard=open` with the 6-week table expanded).
  - **Project → Pipeline** (`#projects/<id>/pipeline`, or `#projects/<id>/pipeline?scorecard=open` with the 6-week table expanded).
  - **Today** (`#projects/<id>/today`) shows the `This week` summary line with **Open scorecard** linking to `#projects/<id>/leads?scorecard=open`.
- **Company page (4 tabs: Profile, Outreach, Qualification, Activity):**
  - Default view and deals-drawer link: **Profile** (`#projects/<id>/leads/<leadId>/profile`) — also holds **Company DNA** and **What changed** (scheduled DNA refresh notes and explicit **Requalify** suggestion on material changes; never automatic).
  - **Result changed after retraining** badge & banner: **Project → Companies** table (**Fit score · qualification** column) and the top of the company page; clicking **Review result** (Manager / BDA only) opens **Qualification → Reasoning** (`#projects/<id>/leads/<leadId>/qualification/reasoning`; legacy `#projects/<id>/leads/<leadId>/reasoning` also resolves here).
- **Recording Won / Lost deals:** **Project → Sales leads** (`#projects/<id>/sales`).
- **Workspace settings (Manager only):** **Workspace → Settings** (`#settings`) — includes **Research team**, **AI cost** (model prices for dollar estimates in Publish version), **Weekly targets** (opened by **Edit targets** on the scorecard), and **Company refresh** (scheduled DNA refresh, disabled by default).

### Test CSV file

Use [`test-companies.csv`](test-companies.csv) in this folder. It contains **22 fictional companies** using `example.com`, `example.org`, and `example.net` domains and `555` phone numbers, designed to trigger Phase 5 thresholds cleanly:

- **Rows 1–8 (positive outcome set — Won or Replied):** 8 companies in `United Arab Emirates` — 6 are `Dental clinic` (`24`–`42` employees, band `11-50`) and 2 are `Property management` / `Diagnostic laboratory` (`65`–`75` employees, band `51-200`).
- **Rows 9–20 (negative outcome set — Lost or Not a fit):** 7 in `Germany` (`Small retail`, `4`–`9` employees, band `1-10`), 4 in `France` (misc small shops, `4`–`8` employees, band `1-10`), and 1 in `United Arab Emirates` (`Dental clinic`, `32` employees, band `11-50`).
  - With only 4 positives and 12 negatives, `Won vs lost` / `Replied vs not a fit` shows `Not enough outcomes yet` (`MIN_PER_SIDE = 5`).
  - Once all 8 positives and 12 negatives are recorded, clicking **Refresh suggestions** produces **6 deterministic rules** (`3` Criteria: UAE, dental clinic, `11-50` employees; `3` Exclusions: Germany, small retail, `1-10` employees) — enough to approve **5 in one click** (`5.2-A1`) while leaving 1 to test **Edit** and **Dismiss**.
- **Rows 21–22 (active pipeline stage-safety set):** `Horizon Dental Center` (keep at **Qualified**) and `Crestline Medical Clinic` (keep at **Contacted**) to verify `5.2-A4` when requalifying after a rule change.

### How to import `test-companies.csv`

1. In `sb-manager`, create a fresh test project (for example `Phase 5 Sandbox Test`), add a website source and a training note, save a basic rubric (with at least 1 criterion and no open questions), and publish **Version 1**.
2. Assign `sb-bda` and `sb-sales` to that project in **Settings → Research team**.
3. Open **Companies → Add companies → Upload a database**, select `docs/guides/phase-5/test-companies.csv`, enter `Phase 5 Sandbox Test` in **Which database is this from?**, assign to `sb-bda` (or **Decide later**), and import all **22** companies.

### How to reset between test rounds

Do not reset leads or deals one by one. In `sb-manager`, create a **fresh test project** (for example `Phase 5 round 2`), publish Version 1, assign `sb-bda` and `sb-sales`, and re-import `test-companies.csv`.

---

## 2. Test cases by acceptance item (5.1–5.3)

There is **one test case row for every acceptance item** in `docs/plans/imt-v2/phase-5/task-01` through `task-03` (**13 items** in total). Mark each row **Pass**, **Fail**, or **Pending** during testing.

### Task 5.1 — Suggested rules from outcomes, with evidence counts

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 5.1-A1 | Manager (`sb-manager`) | 5.1, acceptance 1 | On a test project with fewer than 5 outcomes on either side (for example `4` Won and `12` Lost, or `0` Replied and `3` Not a fit), open **Training → Suggested rules** (`#projects/<id>/training`) and click **Refresh suggestions**. | **Won vs lost** displays `Not enough outcomes yet: <p> won and <n> lost. Each side needs 5.` and **Replied vs not a fit** displays `Not enough outcomes yet: <p> replied and <n> not a fit. Each side needs 5.` Zero suggestion cards are proposed. Toast reads `Suggestions refreshed. No rules met the threshold.` | | Verified in `tests/rule-suggestions.test.ts` test 3 |
| 5.1-A2 | Manager & BDA (`sb-manager`, `sb-bda`) | 5.1, acceptance 2 | Once at least `5` positive and `5` negative outcomes exist (for example rows 1–8 Won and rows 9–20 Lost, or Replied vs Not a fit), click **Refresh suggestions** as `sb-manager`. Inspect each card as `sb-manager` and then as `sb-bda`, and click **Show companies** on a card. | Every card displays its `Criterion` or `Exclusion` pill, fixed-template rule sentence, both counts (`Won <wp> of <tp> · Lost <wn> of <tn>` or `Replied <wp> of <tp> · Not a fit <wn> of <tn>`), and **Show companies** expanding the `Won` / `Lost` (or `Replied` / `Not a fit`) company name lists (no emails or phones). **Replied vs not a fit** shows `Learned from your own checks. Confirm before approving`. `sb-bda` sees the cards and company lists without checkboxes or action buttons. | | Verified in `tests/rule-suggestions.test.ts` tests 1, 4, 6, 10, 11 |
| 5.1-A3 | Manager (`sb-manager`) | 5.1, acceptance 3 | Record the project's rubric criteria/exclusions, `projects.revision`, `active_version`, and lead qualification scores before refreshing. Click **Refresh suggestions**, edit one suggestion's wording (`Edit` → `Save`), and dismiss another (`Dismiss`). Re-check the rubric and lead results. | Refreshing, editing, or dismissing suggestions never modifies `Project training rules`, `projects.revision`, `active_version`, `qualification_runs`, `reviews`, or any lead status/score. No AI provider call is made. | | Verified in `tests/rule-suggestions.test.ts` tests 1, 9, 13, 14 |
| 5.1-A4 | QA / Dev | 5.1, acceptance 4 | Orchestrator runs `npm run lint`, `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/rule-suggestions.test.ts` (and full `tests/*.test.ts`), and `npm run build` on the merged Phase 5 build. | All 16 tests in `tests/rule-suggestions.test.ts`, the full test suite, lint, and `npm run build` pass. | | Pending orchestrator verification |

### Task 5.2 — Approve rules in batches, publish once, requalify older results

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 5.2-A1 | Manager (`sb-manager`) | 5.2, acceptance 1 | On **Training → Suggested rules** with at least `5` pending suggestions (from rows 1–20), tick `5` checkboxes and click **Approve selected (5)**. Confirm the rubric gains all 5 rules in one draft revision and `active_version` has not changed yet. Then click **Publish version `<N>`** and confirm inside the modal. | All 5 rules are added to **Project training rules** in one revision bump (`revision + 1`), toast reads `Approved 5 rules. Publish version <N> when ready.`, and confirming publish creates **one** new version (`Version <N> is live.`). Under **Training versions**, the new version shows `Version <N> added 5 rules from suggestions` and lists all 5 rules (not repeated on a subsequent publish). Approving never writes runs, reviews, or lead statuses. | | Verified in `tests/rule-approval.test.ts` tests 1, 10, 13 |
| 5.2-A2 | Manager (`sb-manager`) | 5.2, acceptance 2 | On a project with current checked leads and (optionally) older-version leads (excluding raw, archived, and manually `DISQUALIFIED` leads), approve a suggestion and click **Publish version `<N>`**. Note `will_become_out_of_date + already_out_of_date` and `past_qualified` (`Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Won`, `Later`) in the modal, confirm publish, click **Requalify now** on the banner `Version <N> is live. Requalify <total> results now?`, and start the `stale` job. | The total count shown in the **Publish version** impact dialog (`will_become_out_of_date + already_out_of_date`) equals the count in `Requalify <total> results now?`, equals `Leads needing requalification (<total>)` in **Requalify leads**, and equals the started qualification job's `total`. Token/cost estimate displays when prior runs have token counts (and dollar amount when model price is set in **Settings → AI cost**). No job starts automatically without clicking **Requalify now**. | | Verified in `tests/rule-approval.test.ts` tests 6, 7, 8, 9, 11 |
| 5.2-A3 | BDA, Sales & Manager (`sb-bda`, `sb-sales`, `sb-manager`) | 5.2, acceptance 3 | **D13 ruling check:** 1) As `sb-bda` on an assigned project, edit a draft rule (`Save draft`), click **Publish version `<N>`**, and confirm `POST .../qualification-jobs` with `{ scope: 'ids', lead_ids: [...] }` still works. 2) Still as `sb-bda`, attempt `POST .../training/suggestions/approve`, `GET .../training/impact`, and `POST .../qualification-jobs` with `{ scope: 'stale' }`. 3) As `sb-sales`, attempt `PUT .../training/rubric`, `POST .../training/publish`, `POST .../training/suggestions/approve`, `GET .../training/impact`, and `POST .../qualification-jobs`. 4) As `sb-manager`, verify all approve, impact, publish, and project-wide requalify actions succeed. | Under **D13** (decided 13 Dec): assigned `sb-bda` **can** save draft rules and publish (`200`, confirmation modal omits impact breakdown and shows no post-publish requalify banner) and start explicit `scope: 'ids'` jobs, and **cannot** batch-approve (`403`), read impact (`403`), refresh/edit/dismiss suggestions (`403`), or start project-wide requalification jobs (`stale`/`raw`/`stale_and_raw`/`all`, `403`). `sb-sales` is refused (`403 Sales cannot do this.`) on every Training and qualification-job route before project read. Unassigned BDA gets `404`. `sb-manager` gets `200`/`201` on all routes. | | Superseded by D13 (13 Dec); verified in `tests/rule-approval.test.ts` tests 5, 11 |
| 5.2-A4 | Manager & BDA (`sb-manager`, `sb-bda`) | 5.2, acceptance 4 | Keep `Horizon Dental Center` at **Qualified** and `Crestline Medical Clinic` at **Contacted** (checked under Version 1), alongside already-closed terminal-stage companies (`Won` / `Lost` / `Not a fit`) and a `New` company. Approve a rule (or exclusion) that causes Version 2 to rate them `Not a target` (or different from the decision when qualified), publish Version 2, and run **Requalify now** (`scope: 'stale'`). Inspect all of them in **Companies** and on their company pages, click **Review result** on one active company, and submit a human review. | No company changes stage (`Horizon Dental Center` stays **Qualified**; `Crestline Medical Clinic` stays **Contacted**; terminal stages `Won`, `Lost`, `Not a fit` and `New` stay unchanged). Only active stages from **Qualified** onward (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Later`) show the **Result changed after retraining** badge in **Companies** and the top banner `Result changed after retraining. The latest check returned <decision>, while this company stays at <stage>. Review the new result to resolve.` Clicking **Review result** opens the **Qualification** tab at the **Reasoning** section (`#projects/<id>/leads/<leadId>/qualification/reasoning`); submitting **Record your review** clears the flag while keeping the stage unchanged. Terminal stages and `New` do **not** show the flag. Sales sees the banner on active stages with no **Review result** button. | | Verified in `tests/rule-approval.test.ts` test 12; tab deep-link in `tests/lead-tabs.test.ts` tests 2–3 |
| 5.2-A5 | QA / Dev | 5.2, acceptance 5 | Orchestrator runs `npm run lint`, `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/rule-approval.test.ts` (and full `tests/*.test.ts`, including `tests/lead-tabs.test.ts` and `tests/dna-refresh.test.ts`), and `npm run build` on the merged Phase 5 build. | All 14 tests in `tests/rule-approval.test.ts`, the full test suite, lint, and `npm run build` pass. | | Pending orchestrator verification |

### Task 5.3 — Revenue added and lost in the scorecard, from deals

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 5.3-A1 | Manager & Sales (`sb-manager`, `sb-sales`) | 5.3, acceptance 1 | On **Sales leads** (`#projects/<id>/sales`), close at least two **Won** deals this week in different currencies (for example `USD 1,500` with setup fee `USD 500`, and `AED 4,000`), one **Lost** deal with a monthly value (`USD 700`), and one **Lost** deal with no monthly value (`NULL`). Open **Companies** (`#projects/<id>/leads`) and click **Open scorecard**, then open **Pipeline** (`#projects/<id>/pipeline`) and click **Open scorecard**, as `sb-manager` and then as `sb-sales`. Also verify **Today → Open scorecard** lands on `#projects/<id>/leads?scorecard=open`. | On **both Companies and Pipeline**, the dark strip cell shows **Monthly revenue added** with `USD 1,500` and `+ AED 4,000` on separate lines (never summed across currencies), `Lost this month: USD 700`, `1 lost deal has no value`, and `Recurring now: USD 1,500 · AED 4,000`. The 6-week **Monday review scorecard** table shows **Revenue added** and **Revenue lost** columns with matching per-currency weekly figures (Monday–Sunday in `Asia/Dubai`). Archived Won deals remain counted; moving a company out of Won removes it from **Recurring now** and **Revenue added**. | | Verified in `tests/revenue.test.ts` tests 1–9, 15; scorecard base in `tests/scorecard.test.ts` |
| 5.3-A2 | Manager & Sales (`sb-manager`, `sb-sales`) | 5.3, acceptance 2 | On **Companies** and on **Pipeline**, click the headline **Monthly revenue added** amount, the `Lost this month` line, a week's **Revenue added** cell, and a week's **Revenue lost** cell. Compare the listed deals and drawer **Total** against the clicked figure, and click a company link inside the drawer. | Every clicked figure opens the slide-over deals drawer with the exact period and timezone, **Total** matching the clicked figure, and every underlying deal (**Company** link to `#projects/<id>/leads/<leadId>/profile`, **Plan** + lost reason, **Monthly value** + `Setup <currency> <amount>` where set or `No value recorded` for blank lost deals, **Date**, and `Archived` badge on archived companies). | | Verified in `tests/revenue.test.ts` tests 9, 14, 15 |
| 5.3-A3 | BDA (`sb-bda`) | 5.3, acceptance 3 | Signed in as `sb-bda`, open **Companies** (`#projects/<id>/leads`) and **Pipeline** (`#projects/<id>/pipeline`), and expand **Open scorecard** on each. Inspect the UI and network response of `GET /api/projects/<id>/scorecard`. Then directly request `GET /api/projects/<id>/revenue/deals?from=2026-12-01&to=2026-12-31&outcome=WON`. | Both **Companies** and **Pipeline** show **no** dark revenue cell, **no** `Revenue added` or `Revenue lost` columns, and **no** clickable revenue links. `GET .../scorecard` omits `month`, `recurring_now`, `revenue_added`, `revenue_lost`, and `lost_without_value` completely. `GET .../revenue/deals` returns HTTP `403` (`Sales or Manager access required.`). | | Verified in `tests/revenue.test.ts` tests 11, 13, 15 |
| 5.3-A4 | QA / Dev | 5.3, acceptance 4 | Orchestrator runs `npm run lint`, `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/revenue.test.ts` (and full `tests/*.test.ts`, including `tests/scorecard.test.ts` and `tests/project-nav.test.ts`), and `npm run build` on the merged Phase 5 build. | All 16 tests in `tests/revenue.test.ts`, the full test suite, lint, and `npm run build` pass. | | Pending orchestrator verification |

---

## 3. Negative tests (must be refused)

Run these checks to confirm the server enforces every Phase 5 permission, validation, concurrency, terminal-stage, and read-only boundary even when routes are called directly (with session cookie + `X-Requested-With: Innovista` + `X-CSRF-Token`).

| ID | Role | Action / Route | Expected refusal (HTTP status & exact message) | Pass / Fail | Source |
|---|---|---|---|---|---|
| N5-01 | BDA (`sb-bda`) | Call `POST /api/projects/:id/training/suggestions/refresh`, `PUT .../suggestions/:sugId`, `POST .../suggestions/:sugId/dismiss`, `POST .../suggestions/approve`, or `GET /api/projects/:id/training/impact` on an assigned project. | HTTP **403** `Administrator access is required.` | | 5.1, 5.2, D13 |
| N5-02 | BDA (`sb-bda`) | Call `POST /api/projects/:id/qualification-jobs` with `{ scope: 'stale' }` (or `'raw'`, `'stale_and_raw'`, `'all'`) on an assigned project. | HTTP **403** `Only an administrator can requalify leads across the project, because it spends AI credits on every one of them.` (Note: `{ scope: 'ids', lead_ids: [...] }` remains allowed under D13.) | | 5.2, D13 |
| N5-03 | Sales (`sb-sales`) | Call any Training, review, or qualification-job route (`GET .../training/suggestions`, `POST .../suggestions/refresh`, `POST .../suggestions/approve`, `GET .../training/impact`, `PUT .../training/rubric`, `POST .../training/publish`, `POST .../qualification-jobs`, `POST .../leads/:leadId/review`), on an assigned or unassigned project. | HTTP **403** `Sales cannot do this.` (refused by `salesGuard` before project read) | | 5.1, 5.2 |
| N5-04 | BDA (`sb-bda`) | Call `GET /api/projects/:assignedId/revenue/deals?from=2026-12-01&to=2026-12-31&outcome=WON` (or on an unassigned project ID). | HTTP **403** `Sales or Manager access required.` (refused by `salesOrAdmin` before project read) | | 5.3 |
| N5-05 | BDA or Sales (`sb-bda`, `sb-sales`) | Call `GET /api/projects/<unassignedId>/training/suggestions`, `POST .../training/publish`, or `GET .../scorecard` (BDA), or `GET /api/projects/<unassignedId>/scorecard` / `GET /api/projects/<unassignedId>/revenue/deals?...` (Sales). | HTTP **404** (project existence cannot be probed by ID on allowlisted routes) | | 5.1, 5.2, 5.3 |
| N5-06 | Manager (`sb-manager`) | Call `PUT .../suggestions/:id` with blank text (`"   "`), multi-line text (`"Line 1\nLine 2"`), or `> 800` characters (`"A".repeat(900)`). | HTTP **400** (`Enter a rule sentence.`, `Rule text must be a single line.`, or `Rule text must be at most 800 characters.`) | | 5.1 |
| N5-07 | Manager (`sb-manager`) | Call `PUT .../suggestions/:id` or `POST .../suggestions/:id/dismiss` on an already dismissed/approved suggestion, or using a suggestion ID belonging to a **different** project. | Non-pending edit: HTTP **409** `Only pending rule suggestions can be edited.` Non-pending dismiss: HTTP **409** `Only pending rule suggestions can be dismissed.` Wrong project ID: HTTP **404** `Rule suggestion not found.` | | 5.1 |
| N5-08 | Manager (`sb-manager`) | Call `POST .../training/suggestions/refresh` 11 times within 15 minutes from the same account. | 11th call returns HTTP **429** `Suggestion refresh limit reached. Please retry in 15 minutes.` | | 5.1 |
| N5-09 | Manager (`sb-manager`) | Call `POST .../training/suggestions/approve` with a stale `revision`, or with an `ids` array containing a dismissed/other-project suggestion ID alongside a valid pending ID. | Stale revision: HTTP **409** `This record changed in another session. Refresh before saving.` Invalid/cross-project ID: HTTP **404** `One or more rule suggestions were not found or are no longer pending.` In both cases, **zero** suggestions are approved and the rubric is unchanged. | | 5.2 |
| N5-10 | Manager (`sb-manager`) | Attempt to approve a batch that would bring the rubric past `20` criteria or `20` exclusions (for example `19` existing criteria + `2` selected criteria). | HTTP **409** `The rubric can hold 20 criteria. Remove 1 before approving these.` (or `The rubric can hold 20 exclusions. Remove <n> before approving these.`) Whole batch rolls back. | | 5.2 |
| N5-11 | Manager or BDA (`sb-manager`, `sb-bda`) | Call `POST .../training/publish` while **Open questions** is non-empty, or on an already-published revision; or call `POST .../qualification-jobs` (`scope: 'stale'`) while unpublished draft rules exist. | Open questions: HTTP **400** `Resolve and remove the open questions in the rubric before publishing.` Already published: HTTP **409** `This training revision is already published.` Unpublished draft on job start: HTTP **409** `Publish the current project training before qualifying leads.` | | 5.2 |
| N5-12 | Manager or Sales (`sb-manager`, `sb-sales`) | Call `GET .../revenue/deals` with `outcome=OTHER`, `from > to`, a range over `370` days (`from=2026-01-01&to=2027-02-05`), invalid date (`from=2026-02-30`), or unknown timezone (`tz=Mars/Olympus`). | HTTP **400**: `outcome must be WON or LOST.`, `The end date cannot be earlier than the start date.`, `Choose a date range of 370 days or fewer.`, `Use a valid YYYY-MM-DD date for from.`, or `Unknown timezone.` | | 5.3 |
| N5-13 | Manager in **View as** (`sb-manager`) | Switch **View as** (top right) to `sb-bda` or `sb-sales` and attempt any write (`refresh`, `edit`, `dismiss`, `approve`, `rubric`, `publish`, `review`, or `qualification-jobs`). | Write controls are disabled in UI; any direct non-GET request returns HTTP **403** until clicking **Back to my view**. | | 1.12, 5.1, 5.2 |
| N5-14 | BDA or Manager (`sb-bda`, `sb-manager`) | Confirm the qualified gate still holds on imported Phase 5 test companies at **New** or **Assigned** before checking/qualifying (`Horizon Dental Center` before qualification): attempt to send email or log a call. | HTTP **409** `Check and qualify this company first.` Contact email and phone remain hidden (`contact_locked: true`). | | 1.3 (gate sanity check) |
| N5-15 | Manager, BDA, or Sales (`sb-manager`, `sb-bda`, `sb-sales`) | Attempt to move a company directly to terminal stage `WON` or `LOST` via `PUT /api/projects/:id/leads/:leadId/pipeline-status` (instead of recording a deal on **Sales leads**). | HTTP **409** `Record the deal in Sales leads.` (for Sales on a company before `REPLIED`, HTTP **403** `Sales cannot do this.`). Terminal deal stages must always go through **Sales leads** so deal values and outcomes stay in sync with scorecard revenue. | | 1.2, 1.9, 5.3 |

---

## 4. End-to-end scenario (full Phase 5 flow)

Run this full flow on a fresh test project (`Phase 5 Sandbox Test`) across `sb-manager`, `sb-bda`, and `sb-sales` using [`test-companies.csv`](test-companies.csv).

> **Sandbox status for this walkthrough:** **Pending.** Run after an AI provider key is configured on the sandbox.

### Part 1 — Setup and initial outcomes (`sb-manager`, `sb-bda`, `sb-sales`)

1. As `sb-manager`, create project `Phase 5 Sandbox Test`, add a website source and a training note, save a starting rubric (2 positive criteria, 1 exclusion, no open questions), publish **Version 1**, and assign `sb-bda` and `sb-sales`.
2. Import `docs/guides/phase-5/test-companies.csv` (`22` fictional companies) with list name `Phase 5 Sandbox Test` and assign them to `sb-bda`.
3. Move `Horizon Dental Center` (row 21) to **Qualified** and `Crestline Medical Clinic` (row 22) to **Contacted** (after running a check on Version 1).
4. Record initial outcomes for only **4** Won companies (rows 1–4) and **12** Lost companies (rows 9–20) through **Sales leads** (`#projects/<id>/sales`):
   - On rows 1–2 (`Palm Dental Studio`, `Marina Smile Care`), record **Won** deals in `USD` (`USD 1,500` + `USD 500` setup fee, and `USD 1,000`).
   - On rows 3–4 (`Creek Dental Associates`, `Al Wasl Dental Group`), record **Won** deals in `AED` (`AED 4,000` and `AED 3,500`).
   - On row 9 (`Rhein Corner Shop`), record a **Lost** deal with monthly value `USD 700` (`Budget`).
   - On rows 10–20 (starting with `Bavaria Mini Mart`), record **Lost** deals with **no monthly value** (for example reason `Went with local shop` / `Not a fit for offer`) so `11` of the `12` lost deals have no value.
5. As `sb-manager`, open **Training → Suggested rules** (`#projects/<id>/training`) and click **Refresh suggestions**.
   - **Expected result:** **Won vs lost** displays `Not enough outcomes yet: 4 won and 12 lost. Each side needs 5.` and proposes zero cards.

### Part 2 — Generate, inspect, edit, dismiss, and batch-approve suggestions (`sb-manager` & `sb-bda`)

1. As `sb-sales`, close rows 5–8 (`Corniche Dental Clinic`, `Jumeirah Dental Specialists`, `Bayfront Property Services`, `Desert Diagnostics Lab`) as **Won** (`USD 1,200` each) so there are now **8 Won** and **12 Lost** companies.
2. As `sb-manager`, open **Training → Suggested rules** and click **Refresh suggestions**.
   - **Expected result:** **Won vs lost** shows `Won: 8 · Lost: 12` and proposes **6** rules:
     - Criteria: `The company is based in United Arab Emirates.` (`Won 8 of 8 · Lost 1 of 12`), `The company works in the dental clinic industry.` (`Won 6 of 8 · Lost 1 of 12`), `The company has 11-50 employees.` (`Won 6 of 8 · Lost 1 of 12`).
     - Exclusions: `The company has 1-10 employees.` (`Won 0 of 8 · Lost 11 of 12`), `The company is based in Germany.` (`Won 0 of 8 · Lost 7 of 12`), `The company works in the small retail industry.` (`Won 0 of 8 · Lost 7 of 12`).
3. Click **Show companies** on `The company works in the dental clinic industry.` and verify the 6 Won dental clinics and 1 Lost dental clinic (`Oasis Family Dental`) appear without any email addresses or phone numbers.
4. Click **Edit** on one card, tighten its wording slightly, and click **Save**. Click **Dismiss** on 1 of the 6 cards (`Suggested rule dismissed.`), leaving `5` pending suggestions.
5. Switch to the `sb-bda` window and open **Training → Suggested rules**.
   - **Expected result:** `sb-bda` sees the `5` cards and can open **Show companies**, with no checkboxes, no **Approve selected**, no **Refresh suggestions**, no **Edit**, and no **Dismiss**.
6. Back in `sb-manager`, tick all **5** remaining suggestions and click **Approve selected (5)**.
   - **Expected result:** Toast `Approved 5 rules. Publish version 2 when ready.` Project training rules now contain all 5 rules under a single new draft revision, and **Version 1** is still live until published.

### Part 3 — Impact preview, publish Version 2, and stage-safe requalification (`sb-manager` & `sb-bda`)

1. As `sb-manager`, click **Publish version 2**.
2. In the **Publish version 2** modal, verify:
   - The out-of-date count (`Publishing makes <X> results out of date.`) matches the checked non-archived, non-disqualified leads.
   - `past_qualified` reflects checked leads already in `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Won`, or `Later` (including `Crestline Medical Clinic` and any checked `Won` rows, excluding `Qualified`, `Lost`, and `Not a fit`).
   - The criteria change sentence shows the exact before and after criteria counts.
   - The token (and optional USD) estimate appears when prior runs have recorded tokens.
3. Click **Publish version 2**.
   - **Expected result:** Toast `Version 2 is live.` Under **Training versions**, `v2` lists `Version 2 added 5 rules from suggestions` with all 5 rules. The top banner reads `Version 2 is live. Requalify <total> results now?` No qualification job starts automatically until you click **Requalify now**.
4. Click **Requalify now**, verify **Leads needing requalification (`<total>`)** matches the dialog's number, and start the job. Wait for it to finish.
5. Check `Horizon Dental Center` (**Qualified**), `Crestline Medical Clinic` (**Contacted**), and one closed terminal-stage company (for example `Palm Dental Studio` at **Won** or `Rhein Corner Shop` at **Lost**) in **Companies**:
   - **Expected result:** No company moved backward or changed stage (**Qualified**, **Contacted**, **Won**, and **Lost** all remain intact). If `Horizon Dental Center` or `Crestline Medical Clinic` flipped its latest check decision on Version 2, it displays **Result changed after retraining**; clicking **Review result** opens the **Qualification** tab at the **Reasoning** section (`#projects/<id>/leads/<leadId>/qualification/reasoning`), where saving a human review clears the flag without changing the stage. Terminal-stage companies (**Won**, **Lost**, **Not a fit**) do **not** show **Result changed after retraining**.
6. As `sb-bda`, verify D13 by making a small manual edit to **Project training rules**, clicking **Save draft**, and clicking **Publish version 3** (confirming the simpler confirmation modal without impact/cost data, no post-publish requalify banner, and `Version 3 is live.` with no repeated `added_rules` from Version 2).

### Part 4 — Revenue scorecard and role boundary (`sb-sales`, `sb-manager`, `sb-bda`)

1. As `sb-sales`, open **Companies** (`#projects/<id>/leads`) and then **Pipeline** (`#projects/<id>/pipeline`), and inspect the dark **Monthly revenue added** cell on the scorecard strip:
   - **Expected result:** Both pages show `USD 7,300` (`1,500 + 1,000 + 4 × 1,200`) and `+ AED 7,500` (`4,000 + 3,500`) on separate lines, `Lost this month: USD 700`, `11 lost deals have no value`, and `Recurring now: USD 7,300 · AED 7,500`.
2. Click **Monthly revenue added** to open the deals drawer. Confirm all 8 Won deals appear with matching total, `Palm Dental Studio` shows `Setup USD 500` under its monthly value, and clicking `Palm Dental Studio` opens its **Profile** tab (`#projects/<id>/leads/<leadId>/profile`).
3. Return to the scorecard, click `Lost this month: USD 700`, and confirm all 12 Lost deals appear with total `USD 700`: `Rhein Corner Shop` shows `USD 700` while `Bavaria Mini Mart` and the other 10 unvalued lost deals show `No value recorded`. Press `Escape` to close the drawer.
4. Click **Open scorecard** (on both **Companies** and **Pipeline**) and verify the current week's **Revenue added** and **Revenue lost** cells match and open the same deals drawer. Also check **Today → Open scorecard** jumps to `#projects/<id>/leads?scorecard=open`.
5. As `sb-manager`, repeat Steps 1–4 and confirm identical revenue numbers.
6. As `sb-bda`, open **Companies** and **Pipeline**, and click **Open scorecard** on each.
   - **Expected result:** No dark revenue cell, no **Revenue added** / **Revenue lost** columns, and no deal amounts anywhere on screen or in the `/scorecard` JSON response.

---

## 5. Known issues, pending items, and out of scope

Do **not** file bugs for these items while testing Phase 5:

1. **Sandbox verification.** Build 11 was checked with all three roles. Use the current build number when recording results.
2. **D13 superseded original Task 5.2 wording:** Task 5.2 originally proposed making `POST .../training/publish` Manager-only, and Open Question 1 noted Sageer could keep BDA publish rights. On 13 Dec, **D13** confirmed that **Managers and assigned BDAs** may edit and publish training rules (and run single-lead or explicit `scope: 'ids'` checks), while **only Managers** refresh, edit, dismiss, and batch-approve suggestions, view the impact estimate, change `weak_site_opportunity`, and start project-wide requalification jobs (`stale`, `raw`, `stale_and_raw`, `all`).
3. **Draft edits immediately flag leads as needing requalification:** By existing design (`staleSql`), saving draft rules marks existing leads as needing requalification before publish; the `/training/impact` endpoint intentionally ignores the draft flag so its `will_become_out_of_date` number accurately reflects leads current under the active version.
4. **No automatic requalification — neither on publish nor from scheduled DNA refresh:** Publishing a new training version waits for an explicit Manager click (**Requalify now**). Likewise, scheduled DNA refresh (**Settings → Company refresh**, disabled by default; verified in `tests/dna-refresh.test.ts`) never queues or runs automatic requalification — a material website change only shows a **Requalify** suggestion button under **Profile → What changed** for the owning BDA or Manager.
5. **Terminal stages and the retraining flag:** Requalifying never moves any company's stage. The `Result changed after retraining` badge and banner are intentionally shown only for active stages from **Qualified** onward (`Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Later`), not for terminal stages (`Won`, `Lost`, `Not a fit`) or pre-qualified stages (`New`, `Assigned`).
6. **Scorecard breakdown sub-rows:** In the 6-week **Monday review scorecard** table (on both **Companies** and **Pipeline**), splitting **By lane**, **By brand**, or **By channel** shows `–` in the **Revenue added** and **Revenue lost** columns on sub-rows; revenue totals appear on the weekly total row.
7. **Out of scope in Phase 5:**
   - Rule weights (fit score remains criteria met divided by all criteria).
   - Combined / multi-feature rule suggestions (for example "dental clinics without online booking"), AI-rewritten rule phrasing, and lost-reason mining.
   - Automatic requalification immediately on publish or on scheduled DNA refresh (always a deliberate authorised click).
   - Currency conversion, setup-fee totals in the headline cell (setup fees show in the deals drawer only), churn/renewals, commissions, or invoicing.
   - Configurable suggestion thresholds (fixed at `5` per side, `4` total with feature, `70%` share + `2x` lift for criteria, `85%` share + `>= 6` negatives + `<= 10%` positive rate for exclusions).

---

## 6. How to report a bug

File one report per failed test case using the template below. **Never include passwords, API keys, or real customer data.**

```text
Test case ID: (for example 5.2-A1 or N5-04)
Build:        (sandbox build number and commit SHA from the app footer)
Page / URL:   (for example https://imt.sb.zengineeringapp.com/#projects/2/training or #projects/2/pipeline)
Account:      (sb-manager / sb-bda / sb-sales)
Steps:
1. ...
2. ...
3. ...
Expected:     (exact screen wording, badge, or HTTP status/message from this guide)
Actual:       (what happened instead, including any toast or error text)
Screenshot:   (attach a redacted screenshot and HTTP status, with no secrets or real prospect data)
```
