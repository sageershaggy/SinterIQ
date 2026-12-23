# IMT Phase 1 Sandbox Test Guide

> **Menu change, December 2026:** the project pages are now grouped as **Daily work**, **Find companies**, **Outreach**, **Checks and answers** and **Reports and setup** for Managers and BDAs, and **Daily work** and **More** for Sales. Where this guide describes the older menu, use the [guide book](../imt-guide-book.md#left-navigation-rail).

## Build 33 guide for evidence and human decisions

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

Use a source-backed rule set to distinguish a possible buyer from a poor match. Open Profile for Company DNA, then Qualification. The seven arrows track Find, Assign, Check, Brand, Contact, Handoff and Sales. Assigned is the company stage while Check is the task. Company details & actions expands the other controls.

Use separate Manager, BDA and Sales profiles. Check for two completed arrows, a highlighted Check and three choices. At desktop width the score and all choices should be visible together. On phones scroll the path sideways. Recheck the server refusal for Sales and the Manager-only reopen action in a disposable environment.

### Recorded exercise

**01 · 00:00 · Manager · Create a clean project**

Sign in as Manager. Select Create your first project, enter QC Dealer Applications, use https://innovistadigi.com/ and paste the research objective from Training.txt. Select Create project.

Expected result — Today opens with an empty project. Use a unique suffix if another reviewer is working. Never reuse someone else’s project.

**02 · 00:09 · Manager · Give the team access**

In Settings, open Projects on the Sandbox BDA row. Select your project and Save project access. Repeat for Sandbox Sales. Keep any other assignments intact. Open Training in the sidebar.

Expected result — Both people can open this project after refreshing. Neither account needs a role change.

**03 · 00:19 · Manager · Give the rules a source**

Choose Write notes. Title the note Dealer onboarding. Paste the objective and select Add notes. Choose Add website, verify https://innovistadigi.com/ and select Capture website.

Expected result — The source library contains a note and a website. If capture fails, record the error and stop before publishing.

**04 · 00:31 · Manager · Publish the standard**

Paste the four Training.txt blocks into the corresponding fields. Leave Open questions empty. Save draft, review the two exclusions, then select Publish version 1 and confirm. Publishing may use a paid AI call.

Expected result — The header says Published and shows v1. Refresh before retrying if another person changed the draft.

**05 · 00:41 · Manager · Import only two rows**

Upload Companies.csv. Enter QC dealer sample under Which database is this from? Keep Database and No lane. Select Sandbox BDA. Leave quick screening off. Choose Add 2 companies. Leave the confirmation open until step 18.

Expected result — Two new companies go to the BDA. Stop if duplicates appear. Leave Qualify imported leads alone so the BDA can review each case.

**06 · 00:53 · BDA · Read the company DNA**

Refresh the BDA session. Open Companies, select Fowler Waterproofing Supply and choose Run the DNA check on Profile. Review the answers and the number of pages read.

Expected result — The recorded run answered five of five questions. Site content can change. Email and phone stay locked.

**07 · 01:02 · BDA · Read the arrows and score**

Select Run AI qualification and wait for completion. Open Qualification. Compare Supports, Against and Unknown. Read the score beside the training version and threshold.

Expected result — Find and Assign have checkmarks. Check is current. Assigned is the saved stage. Only a person can approve outreach.

**08 · 01:11 · BDA · Ask for missing proof**

Open Review supporting evidence. Return to Your decision. Choose Needs research. Enter “Confirm whether a business credit application can be submitted online.” Select Save research note and return to Companies.

Expected result — The save button needs an explanation. The company remains Assigned and locked. Its score stays unchanged.

**09 · 01:20 · BDA · Confirm the human decision**

Use the standalone Needs research queue button. Open Fowler and return to Qualification. Read the research note. Choose Prepare qualification. Replace the draft with the approval note from Training.txt. Select Mark as qualified.

Expected result — The stage changes to Qualified and Outreach opens. If your evidence differs, keep the case in research and record the difference.

**12 · 01:48 · BDA · Hand off with context**

Select Give to Sales. Check that an empty note blocks submission. Paste the simulation handoff from Training.txt. Choose Give to Sales again.

Expected result — Replied appears because of the handoff. This example contains no real customer reply. The New queue in Sales now has one item.

**13 · 01:57 · Sales · Take responsibility**

Refresh the separate Sales browser. Open Sales leads and select Take on Fowler in New. No other tester should take this example at the same time.

Expected result — New empties and Call to schedule shows one item. Sales has no qualification controls.

**14 · 02:06 · Sales · Book a practice call**

Choose Call to schedule and Schedule call. Pick the first available suggested slot in the displayed timezone. Select Phone and Book the call. Open Call booked and choose Call result.

Expected result — Fowler appears once in Call booked. If slots have changed, use the first available slot and record the local time.

**15 · 02:15 · Sales · Move to the offer queue**

Select Send an offer. Enter “QC simulation only. No call was made.” Select Save result. Open Offer waiting and choose Won to inspect the deal form.

Expected result — The company moves through Proposal. The deal still needs a plan and amount before it can be saved.

**17 · 02:33 · BDA · Reject a convincing mismatch**

Return to Companies. Exit research queue if active. Open Make and run AI qualification. Open Qualification, choose Draft reason and Wrong use case. Paste the mismatch note. Select Mark as not a fit and return to Companies.

Expected result — The recorded score was 0. Not a fit blocks outreach. If AI differs, review the evidence and explain any override. Only a Manager may reopen.

**25 · 03:51 · Manager · Reconcile both outcomes**

Open Today. Check the project name and the totals for Won and Not a fit. Save your QC evidence outside IMT before the cleanup step.

Expected result — One Won and one Not a fit in this project. Counts describe a simulated journey. Do not count them as real sales.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Rehearsal inputs

The attached team kit has a separate Companies.csv for the two public websites. Recreate it from the rows below if needed. Leave personal fields blank. Live AI checks can incur charges.

    name,website,country,city,industry,employee_count,contact_name,contact_role,contact_email,contact_phone,notes
    Fowler Waterproofing Supply,https://www.fowlersupply.com/,United States,,Building materials distribution,,,,,,Business credit applications by email or web form. Public source https://www.fowlersupply.com/credit-application
    Make,https://www.make.com/,,,Automation software,,,,,,Provides a visual automation platform. Public source https://www.make.com/en

    QC Dealer Applications
    Business website
    https://innovistadigi.com/

    Research objective, training note and Business context & ideal customer
    Find distributors that accept dealer or business credit applications by email or online forms. Exclude automation vendors and consumer claims.

    Note title
    Dealer onboarding

    Qualification criteria (one per line)
    The company distributes building materials or waterproofing supplies.
    Its website offers a business credit application.
    Applicants can submit the credit application by email or online.

    Exclusions (one per line)
    The company sells workflow automation software.
    The only documented intake is for consumer insurance claims.

    Service categories
    Application automation: Route credit forms to the right reviewer and flag missing documents.

    Open questions
    Leave this field blank.

    Database name
    QC dealer sample

    Research note
    Confirm whether a business credit application can be submitted online.

    Approval note (only when the sources support it)
    Fowler offers a business credit application by email or online form. Both routes fit the project.

    Handoff note
    QC simulation only. Discuss routing of business credit forms. Do not contact this company.

    Call result note
    QC simulation only. No call was made.

    Mismatch note (only when the sources support it)
    Make provides workflow automation software. This campaign serves distributors processing credit forms.

    Campaign name
    QC Dealer Enquiries

## Detailed reference

[Open IMT Sandbox](https://imt.sb.zengineeringapp.com). After signing in, choose **Testing guides** in the account menu. Find **View as** at the top right as Manager. The company tabs are **Profile**, **Outreach**, **Qualification** and **Activity**. Company DNA is under **Profile**. Older screenshots in the team guide show build 10 (`3c5a236`).

**13 December 2026, Sandbox build 15** (`df3cda2`). Manager, BDA and Sales exercised all seven steps in a separate QA project. Both live AI checks left contacts locked. The BDA unlocked one company by qualifying it. One fictional company reached Sales through a simulated call, then a booked call, an offer and a lost deal. Editing the second company invalidated its earlier check. No email or real call went out. First-send brand locking and human sign-off are still pending.

The [full QA report](qa-report.md) is in the repository only. For live checks, use a test project with a provider key and published training. Use only fictional data and a test mailbox that captures all mail without external delivery. Never send email or place real calls to the CSV contacts. Keep credentials and personal information out of notes and screenshots.

---

## 1. Setup

### Sandbox accounts

Passwords are shared separately with the testing team. Never write passwords into guides, bug reports, or chat logs.

| Role (on screen) | Account username | What to test with this account |
|---|---|---|
| **Manager** | `sb-manager` | **Today** (stage strip, **No person yet**, **Assign all**, **Business development today**, **Sales today**), **Add companies** (upload, inquiry, assign on upload, **Share evenly**), **Settings** (invite/change roles, **Brands**, **DNA questions**, **Qualification** threshold, **Working hours**, **Team activity**), **Reports and setup → Overview** (**Not a fit this week**, **Reopen**), **Sales leads** (owner assignment, calls, deals), **Training** (edit/publish), and **View as** at the **top right** (`Manager \| BDA \| Sales`). |
| **BDA** | `sb-bda` | **Today** (4 day cells, **My tasks**: **Interested: give to Sales**, **Check these companies**, **Ready for first email**), **Companies** (upload to **No person yet**, inquiry with self-assign, **Take it**, release own), **Profile** tab (**Run the DNA check**, **See sources**, **LinkedIn not added yet**), **Check the company** → **Mark as qualified** / **Qualify anyway** / **Not a fit**, **Brand** panel, Step 5 outreach & calls, **Give to Sales**, **Training** (edit/publish per D13), and confirming Sales/Manager routes answer `403`. |
| **Sales** | `sb-sales` | **Today** (**New leads**, **Calls to schedule**, **Calls due today**, **Offers waiting**), **Sales leads** (6 tabs, **All of Sales** / **Mine**, **Take**, **Schedule call** inside working hours, **Move call**, **Call result**, **Deal**, **Later**), read-only **Profile** tab and **With Sales** panel, **Calls**, **Companies** (add one company / inquiry without assignment), **Pipeline** (manual move to `Proposal` at `Replied`+ only), and confirming every non-allowlisted project route answers `403`. |

### Browser setup

1. Open **three separate browser profiles** (private windows in the same browser can share a session): one signed in as `sb-manager`, one as `sb-bda`, and one as `sb-sales`.
2. In `sb-manager` → **Settings** (team section), confirm both `sb-bda` and `sb-sales` are assigned to **Sandbox test project**.
3. For multi-BDA tests (**Share evenly** tie-breaking, non-owner BDA refusals) and multi-Sales tests (first-come-first-served **Take** race, acting on another Sales person's lead), have `sb-manager` invite temporary second test accounts (for example `BDA B` and `Sales B`) and assign them to the same test project.
4. Note that **View as** (at the **top right** of the Manager top bar) is **read-only**. Always use the real `sb-bda` and `sb-sales` browser profiles to test writes and role actions.

### Where to find Phase 1 screens (1.16–1.17 shell & build 15 company tabs)

- **Home page after sign-in:** **Today** (`#projects/<id>/today`, title `IMT — Today`).
- **Workspace links (top of left sidebar, every role):** **Today** · **Projects** (project library) · **Settings**.
- **Project picker:** Top of the project section in the left sidebar.
- **Role sidebar order:**
  - **Manager:** **Companies** · **Campaigns** · **Signals** · **Pipeline** · **Sequences** · **Inbox** · **Calls** · **Sales leads** · **Training** · **More** (**Overview**, **Review queue**, **Mailbox**, **Research log**).
  - **BDA:** **Companies** · **Campaigns** · **Signals** · **Pipeline** · **Sequences** · **Inbox** · **Calls** · **Training** · **More** (**Overview**, **Review queue**, **Research log**).
  - **Sales:** **Sales leads** · **Calls** · **Companies** · **Pipeline** · **More** (**Overview**, **Campaigns**).
- **Bottom left of sidebar:** **Search or jump to…** (`Ctrl K` / `⌘ K`) and the Account card (opens **Light / Dark / System** theme switcher, **Testing guides** (`/api/guides`, authenticated users only), **Settings**, and **Sign out**).
- **Manager View as switch:** **Top right** of the top bar (`View as` · `Manager | BDA | Sales`) and inside the Account menu.
- **Company page tabs (build 15 / Phase 3 layout):** Four tabs — **Profile**, **Outreach**, **Qualification**, and **Activity** — with the `Step n of 7` banner directly below the company header. The page opens on **Profile** first (where Company DNA and **See sources** live; legacy `#projects/<id>/leads/<leadId>/overview` and `/dna` links land on **Profile**). **Outreach** holds Email, Sequences, and Calls; **Qualification** holds Check & Qualify, reasoning, evidence, history, and feedback; **Activity** holds comments and stage history.

### Test CSV file

Use [`test-companies.csv`](test-companies.csv) in this folder. It contains **12 data rows** of fictional companies only (`example.com`, `example.org`, and `example.net` domains and `+971 4 555 01xx` phone numbers):

- **11 distinct companies** across dental clinics, property management, IT distributors, marketing/digital agencies, freight and logistics, interior fit-out, and diagnostic labs.
- **1 duplicate row:** row 7 (`Cedar Smile Dental Clinic`) duplicates row 1.
- **2 rows missing email:** `Al Noor Dental Care` (row 5) and `Meridian Cloud Systems` (row 8).
- **1 row missing phone:** `Crescent Bay Realty Services` (row 6).

### How to import `test-companies.csv`

1. In `sb-manager`, open your test project and click **Add companies → Upload a database** (from **Today** or **Companies**).
2. Choose `docs/guides/phase-1/test-companies.csv`.
3. In **Which database is this from?**, enter `Phase 1 Sandbox Test`.
4. Confirm the preview shows **11 new companies**, **1 repeat** (`Same as row 1`), **2 without an email**, and **1 without a phone number**.
5. Under **Who checks these companies?**, pick **Decide later** (to test **No person yet** and **Share evenly**) or pick a BDA, then click **Add 11 companies**.

### How to reset between test rounds

Do not delete leads one by one. In `sb-manager`, open **Projects** (or **Settings → Workspace administration**), create a **fresh test project** (for example `Phase 1 round 2`), assign `sb-bda` and `sb-sales` to it in **Settings**, publish a test training rubric if testing live Step 3 checks, and import `test-companies.csv`.

---

## 2. Test cases by acceptance item (1.1–1.14, 1.16–1.17)

There is **one executable test case row for every acceptance item** in `docs/plans/imt-v2/phase-1/task-01` through `task-14`, `task-16`, and `task-17` (**105 items** in total). Mark each row **Pass**, **Fail**, or **Pending** during testing.

### Task 1.1 — The Sales role and role labels (Manager, BDA, Sales)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.1-A1 | QA / Dev | 1.1, acceptance 1 | Run `tests/sales-role.test.ts` (schema tests 1–4): build an old-CHECK `accounts` DB with sessions, assignments, calls, comments, signals, and tokens; boot with `createApp`; boot a second time; test a corrupt table with no role CHECK. | `accounts` CHECK is widened once to include `'sales'` after writing a `backups/before-roles-widen-*.db` snapshot; every row and FK stays intact (`foreign_key_check` empty); second boot writes no new snapshot; missing CHECK stops boot without altering the table. | | Automated / DB verification |
| 1.1-A2 | Manager | 1.1, acceptance 2 | In `sb-manager` → **Settings**, invite a new **Sales** account with assigned projects; change a **BDA** account to **Sales** and back; try changing the only active **Manager** to **BDA** or **Sales**. | Invite succeeds (`201`) with role `Sales`; role change takes effect on the user's next request (and changing BDA → Sales releases their `leads.assigned_to`); demoting the last active Manager is refused with HTTP `400` `Keep at least one active administrator.` | | Use a scratch test project / account |
| 1.1-A3 | Sales & QA | 1.1, acceptance 3 | Signed in as `sb-sales`, call non-allowlisted project routes (e.g. `POST .../email`, `POST .../qualify`, `POST .../leads/assign`, `GET .../training`) on an assigned project, an unassigned project, and project ID `999999`; run `tests/sales-role.test.ts` router-walk test (test 12). | Every non-allowlisted route answers HTTP `403` `Sales cannot do this.` with the same body before reading the project; allowlisted routes answer `404` on unassigned projects; router-walk test passes. | | |
| 1.1-A4 | Sales & QA | 1.1, acceptance 4 | Signed in as `sb-sales`, attempt composer send, bulk AI draft, and funnel enrollment; also run `tests/sales-role.test.ts` tests 15–16 (BDA enrolls a lead / starts a qualification job, then Manager changes that BDA to Sales). | Direct calls answer `403`; a funnel started before role change becomes `BLOCKED` (`The person who started this sequence can no longer send outreach.`) with zero sends; qualification job stops itself. | | |
| 1.1-A5 | Manager, BDA, Sales | 1.1, acceptance 5 | Check role labels in Account menu, Settings team list, invite picker, and lead assignment across all three roles; sign in as `sb-sales` and inspect sidebar and a company page with browser DevTools Network tab open. | Labels read **Manager**, **BDA**, and **Sales** everywhere (no old "Administrator"/"Researcher" labels); Sales sees only Sales-allowed items (**Sales leads**, **Calls**, **Companies**, **Pipeline**, plus **Overview**/**Campaigns** under **More** in 1.16) and no controls that fire `403` on load. | | Updated for 1.16 nav |
| 1.1-A6 | QA / Dev | 1.1, acceptance 6 | Inspect `AGENTS.md` Required invariants for the three roles (`admin` Manager, `researcher` BDA, `sales` Sales). | `AGENTS.md` documents the three roles, `salesGuard` deny-by-default allowlist (`server/roles.ts`), `403` before project read, and last-Manager demotion protection. | | Doc check |
| 1.1-A7 | QA / Dev | 1.1, acceptance 7 | Run `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/sales-role.test.ts`, the full test suite, and `npm run build` on the release commit. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.2 — Stages, automatic moves and the one-time migration

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.2-A1 | Manager or BDA | 1.2, acceptance 1 | Open **Companies**, inspect stage chips and the **Stage** filter facet, open a company page, and inspect `GET /api/projects/:id/leads/:leadId`. | Every company displays one stage (`New` through `Later`), matching the newest `lead_status_events` row; facet counts match non-archived companies per stage. | | |
| 1.2-A2 | Ops / QA | 1.2, acceptance 2 | Run `npm run stages:dry-run -- <copy-of-db.sqlite>` on a copy of a pre-v2 database (and verify `tests/stages.test.ts` test 9). | Dry run prints per-rule and per-project stage counts, opens the DB read-only, leaves file size and `meta` untouched, and is ready for release-lead review before production deploy. | | Ops check before prod |
| 1.2-A3 | Ops / QA | 1.2, acceptance 3 | Run `tests/stages.test.ts` tests 4–8: boot a DB with leads without `IMT_STAGE_MIGRATION=apply`, then boot with `IMT_STAGE_MIGRATION=apply`, then boot again; simulate snapshot failure and mid-migration throw. | Without env var, boot stops and writes nothing; with `apply`, a `backups/before-stage-migration-*.db` snapshot is verified first and migration commits in one transaction (setting `meta.imt_stages_v1`); second boot is a no-op; snapshot or insert error rolls back everything. | | Automated / ops check |
| 1.2-A4 | Manager & BDA | 1.2, acceptance 4 | On test companies, trigger all four automatic moves: (1) assign an owner, (2) send a TEST email, (3) log a call on a Qualified company, (4) record/match a reply; also release an owner and trigger events on a settled stage (`Not a fit`, `Won`, `Lost`, `Later`). | Stage advances forward only (`Assigned`, `Contacted`, `Contacted`, `Replied`) with history actor `IMT (automatic)` (`cause='system'`); releasing an owner or acting on settled stages never moves the stage backward or out of settled states. | | Live send needs TEST mailbox |
| 1.2-A5 | BDA & QA | 1.2, acceptance 5 | Run an AI qualification check (or `tests/stages.test.ts` tests 11, 11a, 11e) that scores `QUALIFIED`, then have `sb-bda` click **Mark as qualified** (or record a human review/decision). | AI run alone leaves stage at `New` or `Assigned` (gate stays closed); only a person's decision moves stage to `Qualified` with `cause='person'` and the person's name; static scan confirms no AI/job module calls `markQualified`. | | Live AI run needs sandbox AI key & training |
| 1.2-A6 | Manager & BDA | 1.2, acceptance 6 | Try moving an `Assigned` company straight to `Contacted` via stage menu / `PUT .../pipeline-status`; then move a `Contacted` company back to `Qualified` with a reason; try moving to `Won`, `Lost`, `Call booked`, or `Later` on the general route. | Skipping the check is refused (`409 Check and qualify this company first.`); Sales-leads stages are refused on the general route (`409`); moving back prompts `Move <company> back to Qualified?` and records the person's name and reason in history. | | |
| 1.2-A7 | QA / Dev | 1.2, acceptance 7 | Run `tests/stages.test.ts` test 3 on a pre-v2 fixture database with existing `lead_status_events` and `leads` rows. | Every prior `lead_status_events` row and every `leads` column (`status`, `score`, `revision`, `outreach_status`, `assigned_to`) is byte-identical after migration; migration only appends new `cause='migration'` rows. | | Automated verification |
| 1.2-A8 | QA / Dev | 1.2, acceptance 8 | Run `tests/stages.test.ts`, the full test suite, and `npm run build` on the release commit. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.3 — The qualified gate on the server

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.3-A1 | BDA & Manager | 1.3, acceptance 1 | On companies at `New`, `Assigned`, and `Not a fit`, attempt composer send (`POST .../email`), draft/preview/improve/draft-ai, campaign start, funnel enrollment, and direct `outreach.send` (`tests/qualified-gate.test.ts` tests 1–10) as both `sb-bda` and `sb-manager`. | Every path answers HTTP `409` (`Check and qualify this company first.` for New/Assigned; `This company was marked not a fit.` for Not a fit); zero `SENT`/`SENDING` deliveries; direct `outreach.send` refusals record a `FAILED` message; batch draft-ai marks locked leads `skipped`. | | |
| 1.3-A2 | BDA & Manager | 1.3, acceptance 2 | Call `POST .../leads/:id/calls` and `POST .../leads/:id/call-status` on companies at `New`, `Assigned`, and `Not a fit`, then on a `Qualified` company. | Locked stages answer HTTP `409` with no `call_logs` row created; `Qualified` succeeds (`201`) and advances stage to `Contacted`. | | |
| 1.3-A3 | BDA & QA | 1.3, acceptance 3 | Inspect `GET .../leads/:id`, `GET .../leads`, `GET .../leads/:id/contacts`, `GET .../leads/export` (and `?mode=contacts`), and `GET .../calls` for an `Assigned` company with email and phone; run `tests/qualified-gate.test.ts` router-walk test (test 21). | `contact_email` and `contact_phone` are `''`, `contact_locked` is `true`, `has_contact_email` / `has_contact_phone` reflect stored flags, `contact_name` stays visible; stored email/phone strings appear in zero GET responses or CSV cells; values open once marked `Qualified`. | | |
| 1.3-A4 | BDA or Manager | 1.3, acceptance 4 | Edit a locked (`Assigned`) company's industry or notes (`PUT .../leads/:id`) leaving the blank/hidden email and phone inputs empty; then mark the company `Qualified` and inspect its contact details; also test typing a replacement email and using `DELETE .../contact`. | Blank inputs during edit keep the stored email and phone intact (revealed once Qualified); typing a new value replaces it; explicit contact erasure removes it. | | |
| 1.3-A5 | BDA & Manager | 1.3, acceptance 5 | Open a locked (`New` or `Assigned`) company page and check its Contact card, Outreach tab, Calls tab, and edit form. | Contact card shows `Email and phone open when the company is qualified` with `Email on file` / `Phone on file` chips; Outreach shows `Contact is locked` with `Open the check` (not a red error banner); edit inputs show placeholder `Hidden until qualified`. | | On build 15, Calls sits under **Outreach** (4 tabs: Profile, Outreach, Qualification, Activity) |
| 1.3-A6 | QA / Dev | 1.3, acceptance 6 | Inspect `AGENTS.md` Required invariants for `server/gate.ts`. | `AGENTS.md` documents the qualified gate on `outreach.send`, `recordCall`, funnel eligibility, composer lead routes, payload redaction (`contact_locked`), and edit preservation. | | Doc check |
| 1.3-A7 | QA / Dev | 1.3, acceptance 7 | Run `tests/qualified-gate.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.4 — Step 1: add companies (upload, inquiry, assign on upload)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.4-A1 | Manager or BDA | 1.4, acceptance 1 | Click **Add companies → Upload a database**, select `docs/guides/phase-1/test-companies.csv`, leave **Which database is this from?** blank and try to import, then enter `Phase 1 Sandbox Test` and import. | Blank list name is blocked (`400` on API); preview shows `Missing` chips for `Al Noor Dental Care` (email), `Meridian Cloud Systems` (email), and `Crescent Bay Realty Services` (phone), `Same as row 1` on row 7, and summary counts; created leads store `intake_channel='database'` and `intake_detail='Phase 1 Sandbox Test'`. | | |
| 1.4-A2 | Manager | 1.4, acceptance 2 | Upload a CSV twice as `sb-manager`: first with **Who checks these companies?** set to `sb-bda`, then a second list set to **Decide later**. Confirm `sb-bda` does not see assignment cards on upload. | Assigned upload sets `assigned_to = sb-bda`, moves each new company to stage **Assigned**, and toasts `<n> companies added. <BDA>: <n>`; **Decide later** leaves them at **New** under **No person yet** (`No person yet: <n>`). | | |
| 1.4-A3 | Manager, BDA, Sales | 1.4, acceptance 3 | Click **Add companies → Add an inquiry** as each role: try saving with neither phone nor email; then choose **Phone call**, enter a fictional company, a `555` phone, and `What they want` text, and save. | Missing both phone and email shows `Write a phone number or an email address.` (`400`); valid inquiry creates a lead (`201`) with `created_via='inquiry'`, saves **What they want** as its first comment (absent from audit), and lets Manager pick any BDA, BDA pick self/later, and Sales leave it unassigned (`New`). | | |
| 1.4-A4 | Manager or BDA | 1.4, acceptance 4 | Open one company created from `test-companies.csv` and one created via **Add an inquiry**, and inspect the company facts panel. | Uploaded company shows `Came in: Database · Phase 1 Sandbox Test`; inquiry company shows `Came in: Inquiry · Phone call` (or `Email` / `By hand`). | | |
| 1.4-A5 | QA / Dev | 1.4, acceptance 5 | Run `tests/add-companies.test.ts` (and `tests/import-screen.test.ts`), the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.5 — Step 2: the "No person yet" list, Assign, Assign all, Share evenly

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.5-A1 | Manager | 1.5, acceptance 1 | After importing unassigned companies, open **Today** as `sb-manager` and inspect the **No person yet** panel (and filter **Companies** by **No person yet**). | **No person yet** lists every unowned `New` (and released `Assigned`) company with its source line and an **Assign all `<n>`** button; when empty, shows `Every company has a person.` | | |
| 1.5-A2 | Manager | 1.5, acceptance 2 | With two active BDAs on the project (e.g. load `2` vs `0`), select 5 unassigned companies (or click **Assign all 5**), choose **Share evenly**, and click **Assign**. | Companies are distributed oldest first to the BDA with fewest `Assigned` companies waiting for a check (ties broken by name case-insensitively, then ID); Managers and Sales are excluded; toast names the exact split (e.g. `<BDA 1>: 3, <BDA 2>: 2`). | | Needs 2 BDAs or run `tests/assign-even.test.ts` |
| 1.5-A3 | Manager | 1.5, acceptance 3 | Open **Assign** on a single company: assign it to `sb-bda`, then open **Assign** again and choose **Decide later**. | Single-company dialog shows each BDA card (`<n> waiting for a check now`) and **Decide later** (`Goes to the "No person yet" list`); assigning sets owner; **Decide later** clears owner and toasts `Left without a person`. | | |
| 1.5-A4 | BDA | 1.5, acceptance 4 | As `sb-bda`, open an unowned company and click **Take it**; then release your own company; then attempt via API to assign an unowned lead to another BDA or call `mode: 'even'`. | **Take it** assigns to `sb-bda` with toast `You have <company> now. Next: check it.`; releasing own succeeds; assigning to another BDA or using `mode: 'even'` returns HTTP `403`. | | |
| 1.5-A5 | Sales | 1.5, acceptance 5 | Signed in as `sb-sales`, inspect **Today**, **Companies**, and a company page; also call `GET .../no-person-yet`, `PUT .../leads/:id/assignment`, and `POST .../leads/assign`. | Sales sees no **No person yet** panel, no **Assign**, and no **Take it** buttons; every assignment route returns HTTP `403` (`Sales cannot do this.`). | | |
| 1.5-A6 | Manager & BDA | 1.5, acceptance 6 | Assign a `New` company to `sb-bda`, check its stage and history, then release its owner and check **No person yet** and its stage again. | Assigning moves stage `New → Assigned` (`IMT (automatic)`); releasing keeps stage `Assigned` (never moves backward automatically) and puts the company back in **No person yet** because `assigned_to IS NULL`. | | |
| 1.5-A7 | QA / Dev | 1.5, acceptance 7 | Inspect `AGENTS.md` Required invariants after the Lead ownership bullet. | `AGENTS.md` documents the even-sharing rule (oldest first, fewest waiting for a check, ties by name, excluding Managers and Sales) and that Sales never assigns, takes, or holds lead ownership. | | Doc check |
| 1.5-A8 | QA / Dev | 1.5, acceptance 8 | Run `tests/assign-even.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.6 — Step 3: Check the company, then Qualified or Not a fit

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.6-A1 | BDA | 1.6, acceptance 1 | Open Qualification on two assigned, checked companies. Request research, review it and qualify a supported company. On a mismatch choose Wrong use case and save. | A research note preserves the lock. Human qualification unlocks contact. A rejection blocks outreach. A disagreement needs an explanation. | | Current check required |
| 1.6-A2 | BDA | 1.6, acceptance 2 | On a fresh `Assigned` company with no check run: try `POST .../check-decision` with `decision: 'QUALIFIED'`; then click **Not a fit**, choose `Already a client`, and save. | `QUALIFIED` without a current check is refused (`409 Check the company first.`); `NOT_A_FIT` succeeds without a check and moves stage to `Not a fit` with reason `Already a client`. | | |
| 1.6-A3 | BDA, Sales, Manager | 1.6, acceptance 3 | Test `POST .../check-decision` as: (1) a BDA who does not own the company, (2) `sb-sales`, (3) `sb-manager`; also test `POST .../qualify`, `POST .../check`, and `POST .../research` as `sb-sales`. | Non-owning BDA answers `403` (`Only the person who has this company, or a Manager, can decide.`); Sales answers `403` on all check and decision routes; Manager succeeds (`200`). | | |
| 1.6-A4 | Manager | 1.6, acceptance 4 | Open **Settings → Qualification** as `sb-manager`, confirm default **Qualifying score** is `60`, change it to `65`, click **Save**, reload, then change back to `60`. Also try `PUT /api/settings/qualification` as `sb-bda` and `sb-sales`. | Manager save succeeds (`Qualifying score set to 65.`) and persists across reload; out-of-range values (`0`, `101`, `60.5`) return `400`; BDA and Sales return `403`. | | Restore `60` after test |
| 1.6-A5 | Manager | 1.6, acceptance 5 | After marking a company **Not a fit**, sign in as `sb-manager`, open **Reports and setup → Overview**, find **Not a fit this week**, and click **Reopen** on that row (and test `GET .../not-a-fit` / `POST .../reopen` as `sb-bda`). | Company appears with reason, decider, date, and score; clicking **Reopen** moves stage back to `Assigned` (if owned) or `New` (if unowned) and toasts `<company> reopened.`; BDA and Sales get `403`. | | |
| 1.6-A6 | QA / Dev | 1.6, acceptance 6 | Record a `check-decision` (`QUALIFIED` and `NOT_A_FIT`) and inspect `qualification_runs`, `reviews`, and `leads.score` / `leads.revision` before and after (also `tests/check-decision.test.ts` test 2). | `leads.status` and `reviewed` update and a stage event is appended, while `latest_run_id`, `score`, `revision`, and `reviews` remain untouched. | | |
| 1.6-A7 | QA / Dev | 1.6, acceptance 7 | Inspect `AGENTS.md` Required invariants for `POST .../check-decision` and `settings.qualify_threshold`. | `AGENTS.md` documents that Qualified is only a person's decision on a current check, Not a fit needs a reason, only a Manager reopens it, and `qualify_threshold` guides the decision without changing the server's AI floor. | | Doc check |
| 1.6-A8 | QA / Dev | 1.6, acceptance 8 | Run `tests/check-decision.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.7 — Step 4: brands in Settings, and the brand on the company

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.7-A1 | Manager | 1.7, acceptance 1 | Open **Settings → Brands** as `sb-manager`. Confirm both seeded brands (`Innovista Digital`, `Second brand`); add a temporary third brand, rename it, add/remove a service chip, change its colour, reorder up/down, and click **Archive brand**. | Every edit saves with toast (`Brand name saved`, etc.); order persists; archiving hides it from active choices while keeping it on any company that used it; trying to archive the last active brand answers `409 Keep at least one brand.` | | Clean up by archiving the temporary test brand |
| 1.7-A2 | BDA or Manager | 1.7, acceptance 2 | Open a checked & **Qualified** company page and inspect the **Brand** panel (`Match out of 100`) and the company header brand chip. | Each active brand displays its match score (`0`–`100`), services, and **Suggested** chip on the top brand; before choosing, the chip reads `Suggested: <brand>` (and `Brand not chosen` before the check). | | |
| 1.7-A3 | BDA & Manager | 1.7, acceptance 3 | On a `Qualified` company with no email sent yet, click **Use this brand** on the non-suggested brand as the owning BDA (`sb-bda`), then switch back as `sb-manager`; confirm `sb-sales` and a non-owner BDA see the panel read-only (`403` on `PUT .../brand`). | Owning BDA and Manager switch brands (`200`, toast `Emails go out as <brand>`, chip shows `<brand>`); Sales and non-owner BDA see no **Use this brand** button and get `403` on API. | | |
| 1.7-A4 | BDA or Manager | 1.7, acceptance 4 | *(TEST mailbox only or `tests/brands.test.ts` test 6)* Send a first email attempt to a `Qualified` company, then reload the **Brand** panel and call `PUT .../leads/:id/brand` with another brand ID. | `brand_fixed_at` is set inside the send reservation; **Brand** panel shows `Brand is fixed after the first email, so replies stay in one thread.` with no switch buttons; API answers HTTP `409` `The brand is fixed after the first email, so replies stay in one thread.` | | Live send needs TEST mailbox |
| 1.7-A5 | Ops / QA | 1.7, acceptance 5 | Run `tests/brands.test.ts` test 9 (D7 dry run and apply on a fixture DB with SENT emails, contacted-without-email leads, and untouched leads). | Dry run prints exact per-project `{fixed, default_not_fixed, untouched}` counts; apply sets `brand_fixed_at` to earliest SENT timestamp for emailed leads, sets default brand unfixed for contacted-without-email leads, and is idempotent on re-run. | | Automated / ops check |
| 1.7-A6 | QA / Dev | 1.7, acceptance 6 | Inspect `AGENTS.md` Required invariants for `server/brands.ts`. | `AGENTS.md` documents workspace brands (Manager-only, archived never deleted) and `leads.brand_id` / `leads.brand_fixed_at` fixed inside the first send reservation and refused (`409`) afterwards. | | Doc check |
| 1.7-A7 | QA / Dev | 1.7, acceptance 7 | Run `tests/brands.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.8 — Step 6: Give to Sales, and the hand-off record

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.8-A1 | BDA | 1.8, acceptance 1 | On a `Qualified` or `Contacted` company owned by `sb-bda`, log an `Interested` call (or open a matched reply) and click **Give to Sales**. Review the **Give `<company>` to Sales** dialog, pick **Anyone in Sales** (or `sb-sales`), edit **What they want**, and click **Give to Sales**. | Dialog shows contact line, **Anyone in Sales** (`The first free person takes it`) and Sales cards (`<n> open leads`), pre-filled **What they want** (`Sales reads this before the call.`), and `Sales answers within 2 working hours.`; submit returns `201` with toast `<company> is with Sales` (or `<name>`). | | |
| 1.8-A2 | BDA & Sales | 1.8, acceptance 2 | Immediately after giving a company to Sales, check the company's stage, any active sequence enrollment on that lead, and `sb-sales`'s notifications bell. | Stage is `Replied`; queued sequences are `STOPPED` (`Given to Sales.`); named Sales person (or all active Sales members of the project for Anyone) receives a notification; hand-off note does not appear in `audit_events`. | | |
| 1.8-A3 | Manager, BDA, Sales | 1.8, acceptance 3 | Open the handed-off company page in all three browser profiles (`sb-manager`, `sb-bda`, `sb-sales`). | Every project member sees the **With Sales** panel showing who gave it, when, to whom (`Waiting for someone in Sales to take it` or the Sales owner), the **What they want** note, and the cited reply/call link when applicable. | | |
| 1.8-A4 | Sales, BDA, Manager | 1.8, acceptance 4 | Attempt `POST .../handoff` as: (1) `sb-sales`, (2) `sb-bda` on an `Assigned` (unchecked) company, (3) `sb-bda` a second time on a company already given to Sales. | Sales answers `403` (and never sees the button); unchecked company answers `409 Check and qualify this company first.`; second hand-off answers `409 <company> is already with Sales.` | | |
| 1.8-A5 | QA / Dev | 1.8, acceptance 5 | Run `tests/handoff.test.ts` test 14 (migration backfill for pre-v2 `INTERESTED` leads). | Every lead marked `cause='migration'` and `reason='Given to Sales before IMT v2'` receives a `BEFORE_V2` hand-off with note `Given before IMT v2` and `owner_id = NULL`; other `Replied` leads get none; running twice adds nothing. | | Automated / ops check |
| 1.8-A6 | QA / Dev | 1.8, acceptance 6 | Inspect `AGENTS.md` Required invariants for `server/handoff.ts`. | `AGENTS.md` documents one `sales_handoffs` row per company, owning BDA or Manager from Qualified onwards, required note kept out of audit, project+lead scoping of cited reply/call, stage move to `Replied`, and stopping sequences. | | Doc check |
| 1.8-A7 | QA / Dev | 1.8, acceptance 7 | Run `tests/handoff.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.9 — Step 7: Sales leads (take, schedule, call result, deal, lost reason, later)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.9-A1 | Sales, Manager, BDA | 1.9, acceptance 1 | Open **Sales leads** as `sb-sales` (test **All of Sales** and **Mine** pills) and as `sb-manager`; confirm `sb-bda` has no **Sales leads** nav item and call `GET /api/projects/:id/sales` as `sb-bda`. | All six tabs (**New**, **Call to schedule**, **Call booked**, **Offer waiting**, **Later**, **Won or lost**) show exact companies and counts; `Mine` includes own + unowned rows; BDA gets HTTP `403` `Sales or Manager access required.` | | |
| 1.9-A2 | Sales (2 accounts) | 1.9, acceptance 2 | Have `sb-sales` click **Take** on an unowned company in **New**; have a second Sales account try clicking **Take** on the same company before refreshing (also `tests/sales-leads.test.ts` test 4). | First Sales account succeeds (`200`, toast `You have <company>. Next: schedule the call.`) and moves it to **Call to schedule**; second Sales account gets HTTP `409` `<name> took this company first.` and the list reloads. | | |
| 1.9-A3 | Sales & Manager | 1.9, acceptance 3 | Click **Schedule call** on a lead: try booking outside working hours (e.g. Saturday 10:00 or Monday 08:30 Dubai via API / **Other time**), then book a valid slot inside working hours choosing **Phone** or **Video meeting** (Manager also picks **Who calls**). | Outside hours returns `400 Calls are 09:00 to 18:00, Monday to Friday (Dubai time).`; valid slot returns `201`, moves stage to **Call booked**, toasts `Call booked: <slot>`, and **Move call** replaces the open slot so only one `SCHEDULED` call exists. | | |
| 1.9-A4 | Sales | 1.9, acceptance 4 | On booked calls, test all five **Call result** outcomes: **Send an offer**, **Won**, **Lost**, **Later**, and **No answer** (with `Next try`); then check **Calls** history. | Each result writes one append-only `call_logs` row and moves stage per mapping (`Send an offer` → `Proposal`, `Won` → `Won`, `Lost` → `Lost`, `Later` → `Later`, `No answer` → stays `Call booked` with new slot). | | |
| 1.9-A5 | Sales & QA | 1.9, acceptance 5 | Save a **Won** deal (Plan, Setup fee, Monthly value, Minimum term, Currency), save a **Lost** deal with a reason, and set a **Later** date; also run `tests/sales-leads.test.ts` test 14 (fixed clock on `later_on` date and after owner removal). | Won persists all deal fields (`Deal saved · $1,500/mo`); Lost persists reason; Later moves to **Later** and returns to owner's **Call to schedule** on its date — or to **New** (with open calls cancelled) if the Sales owner was removed. | | |
| 1.9-A6 | Sales & Manager | 1.9, acceptance 6 | Inspect a company in **Sales leads → New** and run `tests/sales-leads.test.ts` tests 15–16 (working-hours wait calculation across evenings/weekends). | Waiting chip displays working-hours age (`Waiting <h>h <m>m`), switches to warning style at 75% (`90m` of `120m`), shows `Over 2 working hours` at `120m+`, excludes non-working hours, and stops once taken. | | |
| 1.9-A7 | QA / Dev | 1.9, acceptance 7 | After running Take, Schedule call, Call result, Deal, and Later on a company, compare `leads.status`, `leads.score`, `leads.revision`, and `leads.reviewed` before and after (`tests/sales-leads.test.ts` test 9). | Every qualification field and lead revision is completely unchanged by all Sales routes. | | |
| 1.9-A8 | QA / Dev | 1.9, acceptance 8 | Inspect `AGENTS.md` Product scope and Required invariants for `server/sales.ts` and `shared/sales.ts`. | `AGENTS.md` documents one hand-off per company, atomic conditional Take, one booked call partial unique index, Manager-only Sales owner assignment, `recordCall` logging, working-hours booking, stale-checked deals, and request-time Later return. | | Doc check |
| 1.9-A9 | QA / Dev | 1.9, acceptance 9 | Run `tests/sales-leads.test.ts`, `tests/sales-hours.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.10 — Today for each role, and the Manager's per-person table

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.10-A1 | Manager, BDA, Sales | 1.10, acceptance 1 | Open **Today** (`#projects/<id>/today`) in all three profiles (`sb-manager`, `sb-bda`, `sb-sales`). | Each role sees its greeting, date, and role-specific layout: Manager sees stage strip, **Interested companies today**, **No person yet**, **Business development today**, **Sales today**; BDA sees 4 day cells, hero band, and **My tasks**; Sales sees 4 day cells and 4 Sales queues. | | |
| 1.10-A2 | Manager | 1.10, acceptance 2 | As `sb-manager`, compare **Business development today** (`Emails`, `Calls`, `Checked`, `Given to Sales`) and **Sales today** (`Calls made`) against **Settings → Team activity** for **Today**; click a person's name in the table. | Every per-person count matches `GET /api/admin/team-activity` for today in the viewer's time zone; clicking a person's name opens `#settings?activity=today&person=<id>`, scrolls to **Team activity**, selects **Today**, and highlights that person's row. | | |
| 1.10-A3 | Manager, BDA, Sales | 1.10, acceptance 3 | Click non-zero counts on the Manager stage strip, **To check**, **Checked**, **Given to Sales**, Sales counts, BDA day cells (`Calls today`, `Companies checked`, `Ready for first email`), and Sales day cells. | Each clickable count navigates to the matching filtered **Companies**, **Calls**, or **Sales leads** tab/view showing the counted items. | | |
| 1.10-A4 | BDA & Sales | 1.10, acceptance 4 | Signed in as `sb-bda` (and `sb-sales`), call `GET /api/projects/:id/today?person=<otherAccountId>`. | Server answers HTTP `403` `You can only see your own day.` (only Managers may pass `person`, and only for an account that reaches that project — otherwise `400`). | | |
| 1.10-A5 | Manager, BDA, Sales | 1.10, acceptance 5 | Inspect **Today** across all three roles for any empty or placeholder Phase 2/3 widgets (e.g. empty email target bar, empty "Replies waiting", empty "What changed", or "Log LinkedIn activity"). | No out-of-scope empty placeholder panels appear on **Today**. | | Note: in combined branches, Phase 2 target card sits on Overview |
| 1.10-A6 | QA / Dev | 1.10, acceptance 6 | Run `tests/today.test.ts` (and `tests/team-activity.test.ts`), the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.11 — The company page header: "Step n of 7" and one next action

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.11-A1 | Manager, BDA, Sales | 1.11, acceptance 1 | Open companies at each stage (`New`, `Assigned` unchecked, `Assigned` checked, `Qualified`, `Contacted`, `Replied` without/with hand-off, `Call booked`, `Proposal`, `Later`, `Won`, `Lost`, `Not a fit`). | Every company page shows the status banner directly below the header reading `Step 2 of 7: Assign` through `Step 7 of 7: Call and offer`, or `Finished`, with the exact helper sentence underneath. | | |
| 1.11-A2 | Manager, BDA, Sales | 1.11, acceptance 2 | Inspect the company page header buttons across roles on companies owned by self, owned by someone else, and handed to Sales. | Header displays at most **one** primary action button matching the viewer's role (`Assign`, `Take it`, `Check the company`, `Review qualification`, `Choose the brand`, `Send first email`, `Contact again`, `Give to Sales`, `Take`, `Schedule call`, `Call result`, `Won, lost or later`, `Open deal`, `Reopen`), or a status chip (`With <owner>`, `With business development`, `With Sales: <name>`). | | |
| 1.11-A3 | BDA & Manager | 1.11, acceptance 3 | Compare the action button label on a company row in **Today → My tasks** (`Check these companies`, `Ready for first email`, `Interested: give to Sales`) with the primary button on that same company's page header. | Both places compute their label from `shared/flow.ts` and display the exact same action wording. | | |
| 1.11-A4 | Sales & BDA | 1.11, acceptance 4 | Open a `New`, `Assigned`, `Qualified`, and `Contacted` company as `sb-sales`, and open a `Replied` (with hand-off), `Call booked`, and `Proposal` company as `sb-bda`; also run `tests/flow-guide.test.ts`. | Sales never sees `Assign`, `Check the company`, `Review qualification`, `Choose the brand`, `Send first email`, `Contact again`, or `Give to Sales` (sees chip `With business development`); BDA never sees `Take`, `Schedule call`, `Call result`, `Won, lost or later`, or `Open deal` (sees `With Sales: …` chip). | | |
| 1.11-A5 | QA / Dev | 1.11, acceptance 5 | Run `tests/flow-guide.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.12 — "View as" for the Manager (read-only, logged)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.12-A1 | Manager, BDA, Sales | 1.12, acceptance 1 | Confirm `sb-manager` sees **View as** at the **top right** of the top bar (and in Account menu); confirm `sb-bda` and `sb-sales` have no **View as** DOM elements and call `POST /api/admin/view-as` / `DELETE /api/admin/view-as` as BDA and Sales. | Only Manager sees and uses **View as**; BDA and Sales get HTTP `403` on both routes and `view_as: null` from `/api/auth/me`. | | |
| 1.12-A2 | Manager | 1.12, acceptance 2 | As `sb-manager`, click **BDA** (then **Sales**) in the top-right **View as** switch, navigate **Today**, **Companies**, **Calls**, and **Sales leads**, reload the browser, then click **Back to my view**. | Sidebar, visible projects, **Today**, **Calls**, and **Sales leads** switch to the viewed person's view; top bar shows `Viewing as <name>, <Role>. Read-only.` with **Back to my view**; mode persists across reload; clicking **Back to my view** restores Manager view (`Back to your view (<name>, Manager)`). | | |
| 1.12-A3 | Manager | 1.12, acceptance 3 | While viewing as `sb-bda` or `sb-sales`, hover over write buttons in the UI and attempt direct non-GET API calls (e.g. `PUT .../leads/:id`, `POST .../calls`, `PUT .../assignment`, `POST /api/projects`) via DevTools. | Write buttons are disabled with tooltip `Read-only while viewing as someone else`; every write API call (except `DELETE /api/admin/view-as`, `POST /api/admin/view-as`, and `POST /api/auth/logout`) returns HTTP `403` `Read-only while viewing as someone else.` and changes nothing. | | |
| 1.12-A4 | QA / Dev | 1.12, acceptance 4 | Run `tests/view-as.test.ts` tests 5–6: verify `GET /api/projects` while viewing still uses Manager auth, and send forged `X-View-As` header / `?view_as=` query from BDA and Manager sessions. | Server never swaps `req.user` and ignores all identity headers, cookies, queries, and body fields; BDA with `X-View-As: <managerId>` still gets `403` on `POST /api/projects`. | | Automated / security verification |
| 1.12-A5 | Manager & QA | 1.12, acceptance 5 | Start **View as** as BDA, switch to Sales, click **Back to my view**; also test sign-out while viewing and run `tests/view-as.test.ts` tests 8, 10, 11, 14 (viewed account removed; Manager demoted). | `audit_events` records `view_as.started` and `view_as.ended` for every transition, including `(signed out)`, `(account removed)`, and `(role changed)`. | | |
| 1.12-A6 | QA / Dev | 1.12, acceptance 6 | Inspect `AGENTS.md` Required invariants for `View as (server/auth.ts)`. | `AGENTS.md` documents Manager-only read-only session flag (`sessions.view_as_account_id`), unchanged `req.user`, `403` on non-GET writes, audit logging, and automatic end on sign-out, demotion, or removal. | | Doc check |
| 1.12-A7 | QA / Dev | 1.12, acceptance 7 | Run `tests/view-as.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.13 — Company DNA: collect every source, answer questions with AI, Manager-editable questions

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.13-A1 | BDA & QA | 1.13, acceptance 1 | Run a company check on companies added via upload, inquiry, and manual entry (and run `tests/dna.test.ts` tests 1, 2, 4, 5, 11). | Crawled site pages (respecting robots.txt, same host, public IPs only, 12-page / 2 MB caps) are stored with gzip HTML, clean text, content hash, and date alongside internal sources (list data, signals, call notes, replies, comments); unchanged pages are not duplicated; raw HTML is never returned by any route. | | Live AI run needs sandbox AI key |
| 1.13-A2 | BDA & QA | 1.13, acceptance 2 | Run `tests/dna.test.ts` tests 3 and 6 (and test `POST .../leads/:id/dna/capture`): confirm a LinkedIn URL on a company is never fetched by the server, then save a LinkedIn **company** page via extension capture; try saving a personal `/in/` profile URL. | Server makes zero outbound fetches to LinkedIn/social sites; company page capture saves (`201`) for any existing company and removes it from `missing`; personal `/in/` profile URL is refused (`400`, D14); Sales gets `403`. | | |
| 1.13-A3 | BDA & QA | 1.13, acceptance 3 | Inspect a completed DNA run's answers (`GET .../leads/:id/dna`) and run `tests/dna.test.ts` tests 7–8 (including prompt-injection text in a source and an invented quote). | Every answered question carries at least one quote verified verbatim (whitespace-normalised) in its stored source; unverified quotes are dropped and answers with no verified quote save `found = 0` (`Not found in what we have`); prompt injection inside `<source>` data is ignored. | | |
| 1.13-A4 | Manager, BDA, Sales | 1.13, acceptance 4 | Open **Settings → DNA questions** as `sb-manager`: confirm 5 built-in questions; reword and toggle one built-in (confirm no Delete on built-in); add a custom question (workspace and project-scoped), reorder, and delete it; try `POST /api/dna-questions` as `sb-bda` and `sb-sales`. | Manager manages questions cleanly (`15` active limit enforced with `400` on 16th); project-only questions apply only to that project; BDA and Sales get `403`. | | Restore built-in wording after test |
| 1.13-A5 | QA / Dev | 1.13, acceptance 5 | Run **Check the company** (`POST .../leads/:id/check`) and verify `tests/dna.test.ts` test 13. | DNA collection + analysis runs first, then qualification reuses the freshly stored pages (< 7 days old) without fetching the company website a second time; token usage is logged under feature `dna`. | | |
| 1.13-A6 | QA / Dev | 1.13, acceptance 6 | Inspect `AGENTS.md` Required invariants for Company DNA (`server/dna-sources.ts`, `server/dna.ts`). | `AGENTS.md` documents same-site public fetching via `server/network.ts`, robots.txt/size/time caps, never fetching profile sites, gzip HTML never returned/rendered, verified quotes, and Manager-only DNA questions. | | Doc check |
| 1.13-A7 | QA / Dev | 1.13, acceptance 7 | Run `tests/dna.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.14 — The DNA view on the company page, with "LinkedIn not added yet"

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.14-A1 | Manager, BDA, Sales | 1.14, acceptance 1 | Open any company page from **Companies**, **Today**, or **Sales leads** (and test an older `#projects/<id>/leads/<leadId>/overview` URL). | Company page opens on the **Profile** tab with Company DNA by default; before a run it shows `Check this company before contacting it.`; after a run it shows `Based on <n> pages and <m> notes · checked <date>`, **See sources** drawer, and one card per active question in configured order with `<title> · <date>` evidence chips (`rel="noopener noreferrer"`) or `Not found in what we have`; old `/overview` links still open cleanly. | | On build 15 (Phase 3 tabs), Company DNA renders inside the default **Profile** tab (legacy `/dna` and `/overview` land on **Profile**) |
| 1.14-A2 | BDA & Manager | 1.14, acceptance 2 | Open a company that has a LinkedIn company URL with no capture yet, then open one with no profile URLs (`tests/company-dna-view.test.ts` test 6). | Company with uncaptured LinkedIn link shows **LinkedIn not added yet**, the instruction `Open it, then use Save to company DNA in the IMT extension. Then run the check again.`, and button **Open LinkedIn page** (new tab, `rel="noopener noreferrer"`); company with no profile links shows no nudge. | | |
| 1.14-A3 | Sales, BDA, Manager | 1.14, acceptance 3 | Open the **Profile** tab on a company as `sb-sales`, as a non-owning BDA, as the owning `sb-bda`, as `sb-manager`, and as `sb-manager` in **View as** mode. | Sales and non-owning BDA can read all DNA cards and **See sources**, with no **Run the DNA check** / **Run again** button; owning BDA and Manager see and can click the Run buttons; in **View as** mode, Run buttons are disabled. | | On build 15, Company DNA sits inside the **Profile** tab |
| 1.14-A4 | QA / Dev | 1.14, acceptance 4 | Run `tests/company-dna-view.test.ts` test 5 (answer and evidence quote containing `<script>` and `<img onerror=…>` payloads). | Payloads render strictly as escaped plain text in the DOM — zero injected HTML elements or executed scripts; no contact email or phone appears in the DNA view. | | Automated / XSS check |
| 1.14-A5 | QA / Dev | 1.14, acceptance 5 | Run `tests/company-dna-view.test.ts`, the full test suite, and `npm run build`. | All tests and production build pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.16 — App shell and navigation from the v2 mock-up (per role)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.16-A1 | Manager, BDA, Sales | 1.16, acceptance 1 | Sign in as `sb-manager`, `sb-bda`, and `sb-sales` (and run `tests/project-nav.test.ts`); inspect left sidebar items, exact order, badges, bottom-left **Search or jump to…** (`Ctrl K` / `⌘ K`), and top-right **View as** (Manager only). | Workspace shows **Today · Projects · Settings**; Manager project nav shows **Companies · Campaigns · Signals · Pipeline · Sequences · Inbox · Calls · Sales leads · Training**; BDA shows the same without **Sales leads**; Sales shows **Sales leads · Calls · Companies · Pipeline**; badges show counts (`Inbox`, `Calls`, `Sales leads`); **View as** sits at the **top right** for Manager only; page titles read `IMT — <page>`. | | |
| 1.16-A2 | Manager, BDA, Sales | 1.16, acceptance 2 | Sign in fresh as each role (and click the IMT brand mark in the top-left of the sidebar), then click **Projects** in the sidebar. | Sign-in and brand mark land on **Today** (`#projects/<id>/today`); **Projects** opens the project library (`Your research projects.`) where clicking a project opens its **Today** page. | | |
| 1.16-A3 | Manager, BDA, Sales | 1.16, acceptance 3 | Click **More** at the bottom of the project sidebar for each role and open each item inside; also switch projects via the sidebar project picker while on a role-restricted page. | **More** reveals **Overview**, **Review queue**, **Mailbox** (Manager only), and **Research log** (Manager/BDA), and **Overview**, **Campaigns** (Sales); every page opens cleanly and nothing was deleted; switching projects preserves the current view if allowed or falls back to the role's first project item. | | |
| 1.16-A4 | QA / Reviewer | 1.16, acceptance 4 | Review side-by-side comparison screenshots (v2 mock-up vs app) for Manager, BDA, and Sales in task 1.16's `REPORT.md` and verify zero console errors and no horizontal overflow at `1440px`, `1024px`, and `390px`. | All three roles match the mock-up navigation structure cleanly across desktop, tablet, and mobile viewports with zero console errors and independent sidebar scrolling. | | Browser / visual check |
| 1.16-A5 | QA / Dev | 1.16, acceptance 5 | Run `npm run lint`, `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/*.test.ts`, and `npm run build`. | Lint, full test suite, and production build all pass with zero errors. | | Automated check — run on the current release commit |

### Task 1.17 — The v2 mock-up's visual style (tokens, fonts, components)

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 1.17-A1 | QA / Reviewer | 1.17, acceptance 1 | Compare **Today**, a **Company page** (`Step n of 7` banner + DNA cards), and **Sales leads** against the v2 mock-up (and run the token check test verifying every `:root` token in `src/index.css`). | Mineral & saffron tokens (`--ground` `#EEF1EE`, `--rail` `#E6EBE7`, `--panel` `#FBFCFB`, `--ink` `#17211E`, `--action` `#0F6E6A`, `--signal` `#E0A526`, `--deep` `#17211E`), Schibsted Grotesk headings, IBM Plex Sans body, buttons, chips, panels, tables, dialogs, and hero band match the mock-up. | | Visual + token test |
| 1.17-A2 | Manager, BDA, Sales | 1.17, acceptance 2 | Open the Account menu (top right or bottom left of sidebar) and switch theme between **Light**, **Dark**, and **System** on **Today**, **Companies**, a company page, **Sales leads**, and **Settings**; check WCAG AA contrast script. | Both Light and Dark themes render cleanly with readable contrast across all panels, tables, inputs, dialogs, and banners, with no unreadable text or broken borders. | | |
| 1.17-A3 | QA / Dev | 1.17, acceptance 3 | Open browser DevTools Network tab (filter `Font` and `All`) on a hard reload, and inspect built `dist/` assets and CSS. | **Schibsted Grotesk** and **IBM Plex Sans** load from self-hosted `/fonts/*.woff2`; zero requests go to `fonts.googleapis.com` or `fonts.gstatic.com`. | | |
| 1.17-A4 | QA / Dev | 1.17, acceptance 4 | Run `npm run lint`, `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/*.test.ts`, and `npm run build`. | Lint, full test suite, and production build all pass with zero errors. | | Automated check — run on the current release commit |

---

## 3. Negative tests (must be refused)

Run these checks to confirm the server enforces every boundary even when someone calls routes directly (for example via browser DevTools `fetch` with the session cookie and CSRF token).

| ID | Role | Action / Route | Expected refusal (HTTP status & exact message) | Pass / Fail | Source |
|---|---|---|---|---|---|
| N1-01 | Sales (`sb-sales`) | Call `POST .../email`, `POST .../qualify`, `POST .../check`, `POST .../leads/import/rows`, `POST .../leads/assign`, `GET .../no-person-yet`, `GET .../training`, `POST .../handoff`, or `GET .../sales-people` on an assigned project, unassigned project, and project `999999`. | HTTP **403** `Sales cannot do this.` (identical response before project lookup so membership cannot be probed). | | 1.1, 1.4, 1.5, 1.6, 1.8 |
| N1-02 | Sales or BDA | Call any allowed route (`GET .../leads`, `GET .../today`, `GET .../sales`, `GET .../leads/:id/handoff`) on an unassigned project ID. | HTTP **404** (project existence cannot be probed by ID). | | 1.1, 1.8, 1.9, 1.10 |
| N1-03 | Manager (`sb-manager`) | Change the only active Manager's role to `researcher` or `sales` (`PATCH /api/users/:id`), or try to remove/revoke them. | HTTP **400** `Keep at least one active administrator.` | | 1.1 |
| N1-04 | Manager (`sb-manager`) | Assign a Sales account to `leads.assigned_to` (`PUT .../leads/:id/assignment`, `POST .../leads/assign`, or upload `assign_to`). | HTTP **400** (Sales accounts cannot hold BDA lead ownership). | | 1.1, 1.5 |
| N1-05 | BDA or Manager | Manually jump a locked (`New`, `Assigned`, `Not a fit`) company to `CONTACTED` or later via `PUT .../pipeline-status`. | HTTP **409** `Check and qualify this company first.` | | 1.2 |
| N1-06 | BDA or Manager | Manually set `QUALIFIED` on `PUT .../pipeline-status` without a current check (`leads.status !== 'QUALIFIED'`), or set `ASSIGNED` with no owner. | `QUALIFIED` without check: HTTP **409** `Run the check first.` `ASSIGNED` without owner: HTTP **409** `Choose a person first.` | | 1.2 |
| N1-07 | Manager, BDA, or Sales | Set `WON`, `LOST`, `CALL_BOOKED`, or `LATER` via the general stage route `PUT .../pipeline-status`. | `WON`/`LOST`: HTTP **409** `Record the deal in Sales leads.` `CALL_BOOKED`: HTTP **409** `Book the call in Sales leads.` `LATER`: HTTP **409** `Use Later in Sales leads, with a date.` | | 1.2, 1.9 |
| N1-08 | Sales (`sb-sales`) | Move stage via `PUT .../pipeline-status` to anything other than `PROPOSAL`, or to `PROPOSAL` on a company before `REPLIED`. | HTTP **403** | | 1.2 |
| N1-09 | BDA or Manager | Send email (`POST .../email`), open composer draft/preview/improve/draft-ai, enroll in a funnel, or log a call (`POST .../calls`, `POST .../call-status`) on a company at `New`, `Assigned`, or `Not a fit`. | `New`/`Assigned`: HTTP **409** `Check and qualify this company first.` `Not a fit`: HTTP **409** `This company was marked not a fit.` | | 1.3 |
| N1-10 | Manager or BDA | Import rows via `POST .../leads/import/rows` without `list_name`, or submit an inquiry (`POST .../leads` with `intake`) with neither phone nor email. | Missing `list_name`: HTTP **400**. Inquiry missing phone & email: HTTP **400** `Write a phone number or an email address.` | | 1.4 |
| N1-11 | BDA or Sales | BDA sends `assign_to` on import or `assign_to: <otherBdaId>` on inquiry; Sales sends `assign_to` on `POST .../leads`. | BDA: HTTP **403**. Sales: HTTP **403** `Sales cannot assign companies.` | | 1.4 |
| N1-12 | BDA (`sb-bda`) | Call `POST .../leads/assign` with `mode: 'even'` or another BDA's `account_id`. | HTTP **403** | | 1.5 |
| N1-13 | Manager (`sb-manager`) | Call `POST .../leads/assign` with `mode: 'even'` on a project that has zero active BDA members. | HTTP **409** `Nobody in business development works on this project yet. Add a person to the project first.` | | 1.5 |
| N1-14 | BDA or Manager | Call `POST .../check-decision` with `QUALIFIED` before running a check (or after editing the lead so the check is stale); or `NOT_A_FIT` without a reason / `Other` without `reason_text`. | No/stale check: HTTP **409** `Check the company first.` Missing reason/text: HTTP **400**. | | 1.6 |
| N1-15 | BDA (`sb-bda`) | Call `POST .../check-decision`, `PUT .../brand`, or `POST .../handoff` on a company owned by another BDA; or call `GET .../not-a-fit` / `POST .../reopen` / `PUT /api/settings/qualification`. | Non-owner check-decision: HTTP **403** `Only the person who has this company, or a Manager, can decide.` Non-owner brand: HTTP **403** `Only the person who has this company, or a Manager, can choose the brand.` Non-owner hand-off: HTTP **403** `Only the person who has this company, or a Manager, can give it to Sales.` Manager-only routes: HTTP **403**. | | 1.6, 1.7, 1.8 |
| N1-16 | BDA or Manager | Call `PUT .../leads/:id/brand` after the company's first email attempt; or Manager archives the last active brand (`POST /api/brands/:id/archive`). | Fixed brand: HTTP **409** `The brand is fixed after the first email, so replies stay in one thread.` Last brand: HTTP **409** `Keep at least one brand.` | | 1.7 |
| N1-17 | BDA or Manager | Call `POST .../handoff` with an empty note, or a second time on a company already with Sales, or citing a reply/call ID belonging to another lead or project. | Empty note: HTTP **400** `Write what they want. Sales reads this before the call.` Duplicate hand-off: HTTP **409** `<company> is already with Sales.` Foreign reply/call: HTTP **404**. | | 1.8 |
| N1-18 | BDA (`sb-bda`) | Call `GET .../sales`, `POST .../sales/take`, `POST .../sales/calls`, `POST .../sales/calls/:callId/result`, `PUT .../sales/deal`, or `POST .../sales/later`. | HTTP **403** `Sales or Manager access required.` | | 1.9 |
| N1-19 | Manager (`sb-manager`) | Call `POST .../leads/:id/sales/take`. | HTTP **403** (only Sales takes a lead; Managers assign via `PUT .../sales/owner`). | | 1.9 |
| N1-20 | Sales (`sb-sales`) | Book a Sales call outside working hours (e.g. Saturday 10:00 or Monday 08:30 Dubai), act on a lead owned by another Sales person, or save `Call result` missing a required part (`No answer` without `next_slot`, `Won` without `deal`, `Lost` without `lost_reason`, `Later` with today's date). | Outside hours: HTTP **400** `Calls are 09:00 to 18:00, Monday to Friday (Dubai time).` Another owner's lead: HTTP **403** `<name> has this company.` Missing result fields: HTTP **400**. | | 1.9 |
| N1-21 | BDA or Sales | Call `GET /api/projects/:id/today?person=<otherAccountId>`. | HTTP **403** `You can only see your own day.` | | 1.10 |
| N1-22 | Manager (`sb-manager`) | Start **View as** (`POST /api/admin/view-as`) targeting self, another Manager, or a removed account; or send any non-GET write while **View as** is active. | Invalid target: HTTP **400**. Write while viewing: HTTP **403** `Read-only while viewing as someone else.` | | 1.12 |
| N1-23 | BDA or Sales | Send forged `X-View-As: <managerId>` header or `?view_as=<managerId>` on `POST /api/projects` or `POST /api/admin/view-as`. | Header and query are ignored; server enforces the stored session role and returns HTTP **403**. | | 1.12 |
| N1-24 | BDA or Manager | Post a personal LinkedIn profile URL (`/in/...`) to `POST .../dna/capture`, or send text over `20,000` characters. | HTTP **400** (company pages only per D14; capture length capped at `20,000` chars). | | 1.13 |
| N1-25 | Manager, BDA, Sales | Manager adds a 16th active DNA question or tries `DELETE /api/dna-questions/:builtInId`; BDA or Sales calls `POST /api/dna-questions` or `PUT /api/dna-questions/:id`. | 16th active question: HTTP **400** `At most 15 active DNA questions are allowed per project.` Built-in delete: HTTP **400**. BDA/Sales writes: HTTP **403**. | | 1.13 |

---

## 4. End-to-end scenario (full Phase 1 flow, Steps 1 to 7)

Run this end-to-end walkthrough on **Cedar Smile Dental Clinic** from `test-companies.csv` across `sb-manager`, `sb-bda`, and `sb-sales`.

> Use a simulated call for Step 5. To verify first-send brand locking, use only a separate mailbox confirmed to capture all outgoing mail without delivery.

### Step 1 — Find: upload `test-companies.csv` (`sb-manager`)

1. Sign in as `sb-manager`. Confirm you land on **Today** (`IMT — Today`).
2. Click **Add companies → Upload a database** and choose `docs/guides/phase-1/test-companies.csv`.
3. Enter `Phase 1 Sandbox Test` in **Which database is this from?**.
4. Verify the preview table marks row 7 (`Cedar Smile Dental Clinic`) as `Same as row 1`, marks `Al Noor Dental Care` and `Meridian Cloud Systems` with `Missing` on Email, and marks `Crescent Bay Realty Services` with `Missing` on Phone.
5. Under **Who checks these companies?**, pick **Decide later** and click **Add 11 companies**.
6. **Expected result:** Toast `11 companies added. No person yet: 11`. On **Today**, **No person yet** lists all 11 companies at stage **New**.

### Step 2 — Assign: assign to BDA (`sb-manager`)

1. On **Today → No person yet**, click **Assign** on **Cedar Smile Dental Clinic** (or click **Assign all 11** and choose **Share evenly**).
2. Assign **Cedar Smile Dental Clinic** to `sb-bda` and click **Assign**.
3. **Expected result:** Stage moves `New → Assigned` (`IMT (automatic)` in stage history). **Cedar Smile Dental Clinic** disappears from **No person yet** and appears in `sb-bda`'s **Today → My tasks → Check these companies**.
4. Open **Cedar Smile Dental Clinic** as `sb-bda` before checking: verify contact email and phone are hidden (`Email and phone open when the company is qualified` with `Email on file` / `Phone on file`), Outreach shows **Contact is locked**, and the header banner reads `Step 3 of 7: Check` with primary button **Check the company**.

### Step 3 — Check: Company DNA and Qualify (`sb-bda`)

1. On **Cedar Smile Dental Clinic**, confirm the page opens on the **DNA** view (inside the default **Profile** tab on build 15's four-tab layout: **Profile**, **Outreach**, **Qualification**, **Activity**) and shows `Came in: Database · Phase 1 Sandbox Test`.
2. Click **Check the company** *(requires sandbox AI key and published training)*.
3. **Expected result:**
   - **Profile** tab shows `Based on <n> pages and <m> notes · checked <date>`, **See sources** drawer lists stored sources with dates, and each active DNA question shows a quoted answer (or `Not found in what we have`).
   - Stage stays **Assigned** after the AI run (contact remains locked until a person decides).
   - On Profile select **Review qualification**. On Qualification, **Check** is current and **Assigned** remains the stage.
4. Review the evidence in **Your decision**, choose **Qualify**, explain any override and confirm with **Mark as qualified** or **Qualify anyway**.
5. Verify that the stage becomes Qualified, the contact lock clears and Outreach opens.

### Step 4 — Choose brand (`sb-bda`)

1. Confirm the header banner reads `Step 4 of 7: Choose the brand`.
2. Inspect the **Brand** panel (`Match out of 100`): confirm active brands show match scores and the **Suggested** badge.
3. Click **Use this brand** on **Second brand** (toast `Emails go out as Second brand`), then switch back to **Innovista Digital** (`Emails go out as Innovista Digital`).

### Step 5 — Contact: first email / call and brand lock (`sb-bda`)

1. Click **Send first email** (or log a call on **Calls**). *(Use only a TEST/sink SMTP mailbox for live email send.)*
2. **Expected result:**
   - Stage moves automatically to **Contacted** (`IMT (automatic)`).
   - After a first email attempt, the **Brand** panel displays `Brand is fixed after the first email, so replies stay in one thread.` and removes the switch buttons.
   - Header banner updates to `Step 5 of 7: Contact` with primary button **Contact again**.

### Step 6 — Give to Sales (`sb-bda`)

1. Log an `Interested` call on **Cedar Smile Dental Clinic** (or click **Give to Sales** from the company actions).
2. In **Give Cedar Smile Dental Clinic to Sales**, leave **Anyone in Sales** selected, enter `Interested in an AI lead qualification rollout next month` in **What they want**, and click **Give to Sales**.
3. **Expected result:**
   - Toast `Cedar Smile Dental Clinic is with Sales`.
   - Stage becomes **Replied**; any queued sequence stops.
   - The **With Sales** panel shows the note and `Waiting for someone in Sales to take it`.
   - Header banner updates to `Step 7 of 7: Call and offer` and `sb-bda` sees chip `With Sales: waiting to be taken`.

### Step 7 — Call and offer (`sb-sales`)

1. Switch to `sb-sales`. Confirm **Today** shows `1` in **New leads** and the sidebar **Sales leads** badge shows `1`.
2. Open **Sales leads → New**. Confirm **Cedar Smile Dental Clinic** shows the waiting chip, brand chip, and the hand-off note from `sb-bda`.
3. Click **Take**. Confirm toast `You have Cedar Smile Dental Clinic. Next: schedule the call.` and the company moves to **Call to schedule**.
4. Open **Cedar Smile Dental Clinic**: confirm it opens on the **DNA** view (default **Profile** tab on build 15; read-only, no Run button), shows **With Sales**, and header primary button reads **Schedule call**.
5. Click **Schedule call**, pick a half-hour slot inside `09:00`–`18:00` Mon–Fri Dubai time, choose **Video meeting**, and click **Book the call**.
6. **Expected result:** Stage moves to **Call booked**; company moves to **Sales leads → Call booked**.
7. Click **Call result**, select **Send an offer**, enter a short note, and click **Save result**.
8. **Expected result:** Stage moves to **Proposal**; company moves to **Offer waiting**; one `INTERESTED` call row is added in **Calls** while qualification score and revision remain unchanged.
9. On **Offer waiting**, click **Won**, enter Plan `AI Lead Desk`, Setup fee `1000`, Monthly value `1500`, Minimum term `6`, Currency `USD`, and click **Save deal**.
10. **Expected result:** Toast `Deal saved · $1,500/mo`. Stage moves to **Won**; company moves to **Won or lost**; header banner reads `Finished` (`Won. The deal is saved on the Sales panel.`).

### Verification — Manager Today & View as (`sb-manager`)

1. Switch back to `sb-manager` and open **Today**.
2. Confirm the stage strip shows **Won: `1`**, **Interested companies today** incremented by `1`, **Business development today** reflects `sb-bda`'s `Checked` and `Given to Sales`, and **Sales today** reflects `sb-sales`'s `Calls made` and `Won`.
3. Click `sb-bda`'s name in **Business development today** and verify **Team activity** opens on **Today** with matching numbers.
4. Click **BDA** (and then **Sales**) in the **View as** switch at the **top right**, confirm `Viewing as <name>, <Role>. Read-only.` and disabled write controls, then click **Back to my view**.

---

## 5. Known issues, pending items, and out of scope

Do **not** file bugs for these items while testing Phase 1:

1. Check `/api/health` before recording results. The [QA report](qa-report.md) distinguishes automated checks from outstanding walkthroughs.
2. Leave the QA mailbox inactive. A successful SMTP login does not confirm that a mailbox captures mail without delivering it externally.
3. Use a separate disposable project for tests that change project data. Get permission before changing workspace settings or inviting other accounts.
4. **D13 training permissions:** Managers and assigned BDAs may edit and publish training rules in **Training**; Sales cannot open Training (`403`). Batch approval of rule suggestions, impact estimates, and project-wide requalification remain Manager-only (Phase 5).
5. **D14 Company DNA captures:** LinkedIn and other profile sites are never fetched by the server and enter DNA only through the IMT Chrome extension's **Save to company DNA**, restricted to **company pages only** (personal `/in/` profiles are refused).
6. **Out of scope in Phase 1 (covered in separate phase guides):**
   - Multiple mailboxes per project per brand, warm-up ramps, daily caps, DNS health, 4-step contact rhythm, first-email guards, per-BDA daily email targets, and owner Inbox (Phase 2).
   - Online campaigns, public campaign forms, "They came to us" queue priority, four-tab company layout (**Profile**, **Outreach**, **Qualification**, **Activity** — already live on sandbox build 15), scheduled DNA refresh, and weekly scorecard (Phase 3).
   - Generated company images, audit video scripts, `Audit sent` weekly cap, and WhatsApp click-to-chat (Phase 4).
   - Suggested rules, batch rule approval, and revenue scorecard (Phase 5).
   - Multi-customer workspace profiles, onboarding wizard, and platform administration (Phase 6).
   - Repository / Docker / Jenkins rename and archiving legacy sample projects (Task 0.4).

---

## 6. How to report a bug

File one report per failed test case using the template below. **Never include personal names, passwords, API keys, or real customer data.**

```text
Test case ID: (for example 1.3-A1 or N1-09)
Build:        Sandbox build 15 (df3cda2) — include current build number and commit from /api/health
Page / URL:   (for example https://imt.sb.zengineeringapp.com/#projects/2/today)
Account:      (sb-manager / sb-bda / sb-sales)
Steps:
1. ...
2. ...
3. ...
Expected:     (exact screen wording, stage/badge, or HTTP status/message from this guide)
Actual:       (what happened instead, including any toast or error text)
Screenshot:   (attach a redacted screenshot and HTTP status, with no request bodies or secrets)
```
