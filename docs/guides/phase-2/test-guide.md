# IMT Phase 2 Sandbox Test Guide

## Build 33 guide for brand, sequences and replies

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

A brand determines the eligible project mailbox. Choose it on Profile before contacting a qualified company. Inspect Sequences for the missing setup warning. Review stop conditions in New funnel and cancel. Inbox lists matched replies waiting for handling. A handoff alone does not create an incoming message.

No sending mailbox is needed. Do not activate or enroll. Confirm that the project cannot borrow a mailbox from another project or brand. Delivery, throttling, bounce and unsubscribe tests need an isolated capture mailbox.

### Recorded exercise

**10 · 01:29 · BDA · Choose the sender identity**

Choose the brand opens Profile. In the brand panel use the card labelled Second brand for this rehearsal. Select Use this brand. Return to Outreach. Do not configure an inbox or send email.

Expected result — The saved brand is Second brand. The company has no email delivery. A suggested brand may differ from the selection.

**18 · 02:45 · Manager · Inspect a safe sequence**

Return to the Manager window. Close the import confirmation with Done. Select Sequences. Read Delivery setup needed. Open New funnel and review the timing and stop options.

Expected result — The form opens without starting delivery. Leave the draft unsaved, keep the copy address empty and do not enroll a recipient.

**19 · 02:55 · Manager · Check for waiting replies**

Cancel the funnel editor. Open Inbox and check Waiting. Then open Campaigns.

Expected result — Waiting shows zero. A real inbox must be explicitly configured and matched before replies can appear.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Reference images** were captured on earlier releases. Follow the current steps above for build 33.
**Local Chrome checks on 13 December 2026** passed 41 observations on disposable data. See the [Phase 2 and 3 QA report](../phase-2-3-qa.md) in the repository for scope, screenshots and remaining checks. Sandbox reviewer sign-off is pending.

Confirm an AI key and published training on the intended test project before a live check. Use only a mailbox that captures every message without delivering it externally for send tests.

> **Do not send real mail from live mailboxes:** All companies in `test-companies.csv` use `example.com` and `example.org` domains and `555` phone numbers. Never send to them through a real production SMTP mailbox. Use only a TEST/sink SMTP server for send tests, or run the automated test suite where SMTP, IMAP, DNS, and AI are mocked. Never write real passwords, API keys, or real prospect data into bug reports or notes.

---

## 1. Setup

### Sandbox accounts

Passwords are shared separately with the testing team. Never write passwords into guides, bug reports, or chat logs.

| Role (on screen) | Account username | What to test with this account |
|---|---|---|
| **Manager** | `sb-manager` | **Workspace settings → Mailboxes** (add/edit/pause/resume/switch off mailboxes, DNS checks, **Sending rules**), **Workspace settings → Contact rhythm**, **Outreach → Mailbox** (folders, unmatched mail), **Outreach → Email funnels**, **Outreach → Inbox** (all matched replies + `No owner`), **Overview** (**Business development today** target/capacity table), **Today**, and **View as** at the **top right**. |
| **BDA** | `sb-bda` | **Overview** (**Emails today** target card), **Today** (day counts and **My tasks**), **Brand** panel (`Match out of 100`), **Email Composer** (first-email guards, brand sender, campaign start), **Outreach → Calls** (**Calls due** tasks), **Outreach → Inbox** (own replies only, wait age, **Interested → Give to Sales**). |
| **Sales** | `sb-sales` | **Sales leads** (receiving companies handed off from BDA **Inbox**), read-only **Brand** panel and **Contact plan** on company pages, and confirming every BDA/Manager outreach route answers `403`. |

### Browser setup

1. Open **three separate browser profiles** (private windows in the same browser can share a session): one signed in as `sb-manager`, one as `sb-bda`, and one as `sb-sales`.
2. In `sb-manager` → **Workspace settings → Research team**, confirm both `sb-bda` and `sb-sales` are assigned to **Sandbox test project**.
3. For multi-BDA isolation checks (e.g. BDA A cannot see BDA B's replies, call tasks, or daily progress), have `sb-manager` invite a temporary second BDA test account and assign it to the same test project.
4. Note that **View as** (at the **top right** of the Manager top bar) is **read-only**. Use the real `sb-bda` and `sb-sales` windows to test actions and writes.

### Where to find Phase 2 screens in build 7 (`a6af4a2`)

- **Manager View as switch:** **Top right** of the top bar (`View as` · `Manager | BDA | Sales`).
- **BDA daily email target (`Emails today`) and Manager target/capacity table (`Business development today`):** On **Overview** (`#projects/<id>/overview`). On non-working days (Saturday and Sunday in `Asia/Dubai`), it shows `No target today`.
- **Per-role day counts, stage strip, No person yet, and My tasks:** On **Today** (`#projects/<id>/today`).
- **Workspace Mailboxes & Sending rules:** **Workspace settings → Mailboxes**.
- **Workspace Contact rhythm:** **Workspace settings → Contact rhythm**.
- **Owner Inbox:** **Outreach → Inbox** (Manager and BDA).
- **Project Mailbox (folders, unmatched mail, project defaults):** **Outreach → Mailbox** (Manager only).

### Test CSV file

Use [`test-companies.csv`](test-companies.csv) in this folder. It contains **13 data rows** of fictional companies only (`example.com` and `example.org` domains and `+971 4 555 02xx` phone numbers):

- **12 distinct companies** covering dental clinics, property management, IT distribution, marketing/digital agencies, enterprise software, logistics, fit-out, medical labs, and industrial automation.
- **1 duplicate row:** row 7 (`Cedar Smile Dental Clinic`) duplicates row 1.
- **1 row missing email:** `Al Noor Dental Care`.
- **1 row missing phone:** `Crescent Bay Realty Services`.

### How to import `test-companies.csv`

1. In `sb-manager`, open your test project and click **Add companies → Upload a database** (from **Today** or **Lead research**).
2. Choose `docs/guides/phase-2/test-companies.csv`.
3. In **Which database is this from?**, enter `Phase 2 Sandbox Test`.
4. Under **Who checks these companies?**, pick **Decide later** (or assign to `sb-bda`), then import the **12 new companies**.

### How to reset between test rounds

Do not delete leads one by one. In `sb-manager`, create a **fresh test project** (for example `Phase 2 round 2`), assign `sb-bda` and `sb-sales` to it in **Workspace settings → Research team**, connect your TEST mailboxes on the new project, and import `test-companies.csv`.

---

## 2. Test cases by acceptance item (2.1–2.8)

There is **one test case row for every acceptance item** in `docs/plans/imt-v2/phase-2/task-01` through `task-08` (38 items in total). Mark each row **Pass**, **Fail**, or **Pending** during testing.

### Task 2.1 — Several mailboxes per project, each with a brand

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.1-A1 | QA / Dev | 2.1, acceptance 1 | Run `tests/mailboxes.test.ts`, `tests/mailbox.test.ts`, the full suite, and `npm run build` on the build commit (`a6af4a2`). | All mailbox migration, sender resolution, polling, alias route, and project-delete tests pass; the full suite and `npm run build` succeed. | | Automated verification |
| 2.1-A2 | QA / Dev | 2.1, acceptance 2 | Search `server/` for `getEmailConfig(` across send paths (`server/compose.ts`, `server/funnels.ts`, `server/outreach.ts`). | No send path calls `getEmailConfig(`; every send path resolves its sender through `pickMailbox` (`server/mailbox-pick.ts`). | | Code / static check |
| 2.1-A3 | Manager | 2.1, acceptance 3 | Save a mailbox with an SMTP password and IMAP password in **Workspace settings → Mailboxes**. Inspect network responses for `GET /api/mailboxes`, `GET /api/projects/:id/mailboxes`, `PUT .../mailboxes/:mbId`, and **Settings → Activity** / server logs. | Responses show `has_password: true` only. Neither the plaintext password nor ciphertext appears in any JSON response, audit entry, or log line. | | |
| 2.1-A4 | BDA & Sales | 2.1, acceptance 4 | Signed in as `sb-bda` (and `sb-sales`), request `GET /api/mailboxes` and `GET /api/projects/<assignedId>/mailboxes`, then `GET /api/projects/<unassignedId>/mailboxes` (and `999999`). | Assigned project returns HTTP `403` (`Administrator access required.` / `Sales cannot do this.`). Unassigned or nonexistent project returns HTTP `404` (membership cannot be probed). | | |
| 2.1-A5 | QA / Dev | 2.1, acceptance 5 | Read `AGENTS.md` (Product scope and Required invariants for Email, Incoming mail, and Data and migration). | `AGENTS.md` documents several mailboxes per project tagged by brand and optional owner, `pickMailbox` with no cross-brand fallback, per-mailbox IMAP cursors (`mailbox_imap_cursors`), and `mailboxes_v1` migration. | | Doc / merge check |
| 2.1-A6 | Ops / Manager | 2.1, acceptance 6 | Review the pre-deploy migration log/snapshot record for `migrateToMailboxes` (`mailboxes_v1`) run on a copy of data before production rollout. | Safety snapshot written first; counts for projects, mailboxes created, cursors moved, and messages/deliveries stamped match; legacy `project_mailboxes` rows remain intact. | | Ops verification (before prod) |

### Task 2.2 — Daily cap per mailbox, rotation, and warm-up

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.2-A1 | QA / Dev | 2.2, acceptance 1 | Run `tests/sending-policy.test.ts`, `tests/funnels.test.ts`, the full suite, and `npm run build`. | All `effectiveCap`, day-boundary, rotation, cap-race, funnel-worker cap wait, and policy validation tests pass; build passes. | | Automated verification |
| 2.2-A2 | Manager & BDA | 2.2, acceptance 2 | *(TEST mailbox only)* Set a mailbox daily cap to `10` (or warm-up starting today = Week 1 cap `10`). Send outreach emails up to the effective cap from composer and/or sequence worker, then attempt one more outreach send. | Once `sent_today` reaches `effective_cap`, `pickMailbox` skips that mailbox; when all mailboxes of that brand reach cap, composer disables Send and server refuses with HTTP `409` (`All <Brand> mailboxes reached today's limit. They reset at midnight (Dubai time).`); worker leaves due jobs `QUEUED`. No outreach row exceeds effective cap. | | Needs TEST mailbox |
| 2.2-A3 | Manager | 2.2, acceptance 3 | In **Workspace settings → Mailboxes → Sending rules**, change **Workspace timezone** (for example `Asia/Dubai` to `UTC`, then back to `Asia/Dubai`) and click **Save sending rules**. Reload **Mailboxes** without restarting the server. | Save succeeds with toast `Sending rules saved.`; the day boundary for `sent today` and daily progress updates immediately with no server restart. | | Restore `Asia/Dubai` after test |
| 2.2-A4 | Manager | 2.2, acceptance 4 | Open **Workspace settings → Mailboxes** (and project **Outreach → Mailbox**) with both a warming mailbox and an already-warmed mailbox. | Table displays **Warm-up** (`Ready` or `Warming, day <d> of 21`), **Daily cap** stepper (`10`–`50` in steps of `5`, with `Target <n>. Limited to <cap> while warming.` on warming rows), and **Sent today** formatted `sent today <n> of <effective_cap>`. | | |
| 2.2-A5 | QA / Dev | 2.2, acceptance 5 | Read `AGENTS.md` Funnels invariant. | `AGENTS.md` states due messages are paced to one a minute across the workspace (`funnel_last_tick:<projectId>` spaces a project's sends) and a mailbox never sends more outreach in its workspace day than its effective cap while replies are not refused by the cap. | | Doc / merge check |

### Task 2.3 — Sending health: SPF, DKIM, DMARC, bounce rate, and auto-pause

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.3-A1 | QA / Dev | 2.3, acceptance 1 | Run `tests/sending-health.test.ts`, the full suite, and `npm run build`. | All SPF/DKIM/DMARC, bounce rate, SMTP/DSN attribution, auto-pause, Resume reset, and worker pause tests pass; build passes. | | Automated verification |
| 2.3-A2 | QA / Dev | 2.3, acceptance 2 | Inspect `tests/sending-health.test.ts` and run it offline / with no network access. | Every DNS lookup uses the injected fake `resolveTxt`; no test reaches live DNS or the network. | | Automated / code check |
| 2.3-A3 | Manager | 2.3, acceptance 3 | Open **Workspace settings → Mailboxes** (and **Outreach → Mailbox**). Edit a mailbox, click **Check domain DNS**, then test **Pause** and **Resume** on a mailbox row (and verify bounce column display). | **DNS health** shows `SPF`, `DKIM`, and `DMARC` pills (with `Monitoring only` under DMARC `p=none`, and `Fix the record at your domain host, then check again.` on fail); **Bounce rate** shows `<n.n>%` (warning chip above `2%`) or `Too few sends yet`; paused rows show the paused chip (`Paused manually` or `Paused automatically: <rate>% bounced (<bounced> of <sent>)`) and a **Resume** link. | | |
| 2.3-A4 | QA / Dev | 2.3, acceptance 4 | Read `AGENTS.md` bounce invariant. | `AGENTS.md` documents that permanent bounces count against the sending mailbox, a mailbox above the workspace bounce threshold over its rolling window (with at least the minimum sample) pauses until a Manager resumes it, and a mailbox with a failing SPF, DKIM, or DMARC check does not send. | | Doc / merge check |

### Task 2.4 — Scored brand suggestion with reason

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.4-A1 | QA / Dev | 2.4, acceptance 1 | Run `tests/brand-suggestion.test.ts`, the full suite, and `npm run build`. | All `scoreBrands`, tie-breaking, weak-match, out-of-date reason, route access, and `resolveBrand` tests pass; build passes. | | Automated verification |
| 2.4-A2 | QA / Dev | 2.4, acceptance 2 | Inspect `server/brand-suggestion.ts`, `shared/brands.ts`, and `tests/brand-suggestion.test.ts`. | `scoreBrands` and `GET .../brand-suggestion` are deterministic and make zero AI calls (tests pass a throwing `generate`). | | Automated / code check |
| 2.4-A3 | BDA & Sales | 2.4, acceptance 3 | Open a checked & **Qualified** company page as `sb-bda` (and read-only as `sb-sales`) and inspect the **Brand** panel (`Match out of 100`). *(Check both before and after a first email on a TEST mailbox.)* | Each active brand shows its numeric score (`0`–`100`), services line, plain reason sentence, **Suggested** chip on the top brand (or **Weak match** + `No clear match. Choose the brand you want to use.` below `30`), **In use** / **Use this brand** (hidden for Sales), and after first email: `Brand is fixed after the first email, so replies stay in one thread.` | | Live fresh check pending sandbox AI key & training |
| 2.4-A4 | BDA | 2.4, acceptance 4 | Open a newly **Qualified** company whose `brand_id` is `null` and load `GET /api/projects/:id/leads/:leadId/brand-suggestion`, then reload `GET /api/projects/:id/leads/:leadId` without clicking **Use this brand** or sending email. | Suggestion returns `suggested_brand_id`, while `lead.brand_id` remains `null` (viewing a suggestion never writes `leads.brand_id`). | | |

### Task 2.5 — Contact rhythm: Day 1 email, Day 2 call task, Day 4 second email

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.5-A1 | QA / Dev | 2.5, acceptance 1 | Run `tests/contact-rhythm.test.ts`, `tests/funnels.test.ts`, the full suite, and `npm run build`. | All 4-step schema, rhythm scheduling, worker call-task creation, minute-slot independence, stop/block hiding, `recordCall` closing, and route permission tests pass; build passes. | | Automated verification |
| 2.5-A2 | Manager & BDA | 2.5, acceptance 2 | 1) As `sb-manager`, open **Workspace settings → Contact rhythm**, confirm `Day 1 Email`, `Day 2 Call task`, `Day 4 Email` (optionally add a 4th step and save). 2) In **Outreach → Email funnels**, create a funnel using **Start from the contact rhythm**, fill **What to do** on Step 2, save, and activate *(TEST mailbox with copy address)*. 3) As `sb-bda`, start that sequence from the Email Composer on a **Qualified** company. 4) Once Step 2 comes due, open **Outreach → Calls**. | Manager saves the rhythm once (`Contact rhythm saved.`); BDA starts the sequence from the composer and sees follow-up steps including `Call`; when Step 2 comes due, a card appears in **Calls → Calls due** with `Day 2: Call`, task title, `Hint`, `Call opener`, **Log the call**, and **Skip**; **Contact plan** updates on the company page. | | Live sequence run needs TEST mailbox |
| 2.5-A3 | QA / Dev | 2.5, acceptance 3 | Search `server/`, `shared/`, and `src/` for hard-coded 3-step funnel assumptions (`max(3)` on funnel steps, `[0, 0, 0]`, `':2'` in funnel counts). | Funnel schema, progress slots, preview step index (`0..3`), composer follow-ups (up to 3 follow-ups after step 1), and counts all support 4 steps cleanly. | | Code / static check |
| 2.5-A4 | BDA & Manager | 2.5, acceptance 4 | Enroll a company in a funnel with a Day 2 call task, then before (or after) the call task is due, stop the sequence via reply, opt-out, bounce, archive, or **Give to Sales**, or edit the lead so qualification goes stale. Check **Outreach → Calls → Calls due** and `GET .../tasks`. | Stopped or blocked sequences never create new call tasks, and any previously open call task for a stopped enrollment disappears from **Calls due** and `GET .../tasks`. | | |
| 2.5-A5 | QA / Dev | 2.5, acceptance 5 | Read `AGENTS.md` Product scope and Funnels invariant. | `AGENTS.md` states `up to four scheduled steps` and that a sequence step is an email or a call task which sends nothing, creates one `sequence_tasks` row per enrollment and step, and is hidden once the sequence stops. | | Doc / merge check |

### Task 2.6 — First-email guards: plain text, no links, under 80 words, no blanks

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.6-A1 | QA / Dev | 2.6, acceptance 1 | Run `tests/first-email-guards.test.ts`, `tests/email-compose.test.ts`, `tests/funnels.test.ts`, the full suite, and `npm run build`. | All word-count, plain-text, link, bare-domain warning, attachment/image, placeholder, reply-exemption, funnel save, and worker open-pixel tests pass; build passes. | | Automated verification |
| 2.6-A2 | BDA or Manager | 2.6, acceptance 2 | On a **Qualified** company with no prior sent email, submit (via Email Composer or `POST .../leads/:id/email`) a 112-word first email containing `https://example.com` and `{First name}`. | Server refuses with HTTP `400` and a plain message (`Fill in {First name} before sending.`, `A first email has no links. Add the link in your second email.`, or `Under 80 words please. This one is 112.`). Nothing is sent or written to `email_messages` / `email_deliveries`. | | |
| 2.6-A3 | BDA or Manager | 2.6, acceptance 3 | Open the Email Composer on a **Qualified** company with no prior email. Test adding bold text, a link (`https://example.com`), 80+ words, an attachment, and `{First name}`, then remove each violation one by one. | Live checklist below editor displays `Plain text`, `No links`, `<n> of 80 words`, and `Nothing left to fill in` with red crosses and guidance text; **Send** stays disabled until every error clears. (Bare domain shows warning icon only.) | | |
| 2.6-A4 | Manager & BDA | 2.6, acceptance 4 | Test a first-email violation across all three paths: (1) one-off composer send, (2) composer campaign start, (3) **Email funnels** Step 1 save (`POST`/`PUT .../funnels`) and worker-run Step 0. | Composer and campaign start refuse with HTTP `400`; funnel save refuses Step 1 with HTTP `400` `Message 1 — <message>` (while Step 2 allows links/formatting); worker blocks a failing Step 0 enrollment and strips the open pixel (`/e/o/`) from passing first emails. | | |
| 2.6-A5 | QA / Dev | 2.6, acceptance 5 | Read `AGENTS.md` Email and Count opens invariants. | `AGENTS.md` states a first email is plain text under 80 words with no link, image, or attachment, every email refuses unfilled placeholders, and the funnel open pixel is never added to a first email. | | Doc / merge check |

### Task 2.7 — Daily email target per BDA, with progress

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.7-A1 | QA / Dev | 2.7, acceptance 1 | Run `tests/daily-target.test.ts`, the full suite, and `npm run build`. | All counting, workspace day-boundary, duplicate-name separation, funnel-enrollment attribution, own-mailbox capacity/shortfall, route access, and single-query tests pass; build passes. | | Automated verification |
| 2.7-A2 | BDA & Manager | 2.7, acceptance 2 | 1) As `sb-bda`, open **Overview** (and **Today** for day counts). 2) As `sb-manager`, open **Overview** and inspect **Business development today** (and **Today** for per-person day counts). | In build 7 (`a6af4a2`), **Overview** displays the BDA **Emails today** card (`<n> of 55`, `Target 50 to 60 a day`, progress bar, capacity shortfall/paused notices on working days; `No target today` on weekends) and the Manager **Business development today** table (`Person`, `Emails`, `Mailboxes` with `<capacity> / day`, `Short by <n>`, `<n> paused`). **Today** shows each role's day counts. | | Build 7 note: target card lives on Overview |
| 2.7-A3 | BDA | 2.7, acceptance 3 | Signed in as `sb-bda`, call `GET /api/admin/daily-progress` and inspect `GET /api/me/daily-progress` (try adding `?account_id=<other>`). | `GET /api/admin/daily-progress` answers HTTP `403` (`Administrator access required.`). `GET /api/me/daily-progress` returns only `sb-bda`'s own counts and ignores any query parameter. | | |
| 2.7-A4 | QA / Dev | 2.7, acceptance 4 | Verify `server/daily-progress.ts` and `tests/daily-target.test.ts` case with two active BDAs sharing the same display name. | Queries group and filter by `email_messages.sent_by_account_id` (account ID), never `created_by` display name; two people with the same name are counted separately. | | Automated / code check |

### Task 2.8 — Inbox for owners, reply age, Interested to Give to Sales

| ID | Role | Task & acceptance | Steps | Expected result | Pass / Fail | Notes |
|---|---|---|---|---|---|---|
| 2.8-A1 | QA / Dev | 2.8, acceptance 1 | Run `tests/inbox-owners.test.ts`, the full suite, and `npm run build`. | All owner scoping, filter counts, working-hours age, warning threshold, reply handling, manual category lock against AI overwrite, Interested → Give to Sales, backfill, and plain-snippet tests pass; build passes. | | Automated verification |
| 2.8-A2 | BDA | 2.8, acceptance 2 | As `sb-bda`, open **Outreach → Inbox** on a project with at least one matched reply on a company `sb-bda` owns (and one owned by another BDA). Click the reply, click **Interested**, confirm the pre-filled **Give to Sales** dialog, and click **Give to Sales**. | `sb-bda` sees only replies for companies `sb-bda` owns, with wait ages (`<m>m` / `<h>h <m>m`) and `Target: reply within 2 working hours`. Clicking **Interested** opens **Give to Sales** pre-filled with the reply text; clicking **Give to Sales** moves stage to **Replied**, stops sequences, marks the reply handled so it leaves **Waiting**, and shows **With Sales** in the triage pane. | | Live reply requires synced TEST inbox or fixture |
| 2.8-A3 | BDA or Manager | 2.8, acceptance 3 | View a waiting reply whose age in workspace working hours (Mon–Fri `09:00`–`18:00` `Asia/Dubai`) is `90` minutes or more (or lower `reply_warn_minutes` temporarily via `PUT /api/settings/sending` on a test database). | The wait chip displays the working-hours age (e.g. `1h 30m`, `2h 10m`) with warning styling (`late: true` / `is-late`). Non-working evening and weekend minutes are excluded. | | |
| 2.8-A4 | BDA & Manager | 2.8, acceptance 4 | As `sb-bda`, try opening `#projects/<id>/mailbox` and calling `GET /api/projects/<id>/mailbox` and `GET /api/projects/<otherProjectId>/inbox`. Check that unmatched incoming mail never appears in **Outreach → Inbox**. | **Outreach → Mailbox** remains Manager-only (BDA sees the role alert in UI and `403` on API). Unmatched mail is excluded from **Inbox**. Foreign project IDs answer `404` on every Inbox route. | | |
| 2.8-A5 | QA / Dev | 2.8, acceptance 5 | Read `AGENTS.md` Incoming mail / Inbox invariant. | `AGENTS.md` states Mailbox folders stay administrator-only, Inbox (`server/inbox.ts`) lists only replies already matched to a lead to the lead's owner (Manager sees all, Sales none), per-lead reply list stays open to project members, and waiting age counts working hours in the workspace timezone. | | Doc / merge check |

---

## 3. Negative tests (must be refused)

Run these checks to confirm the server enforces every boundary even when someone calls routes directly (for example via browser DevTools `fetch` with the session cookie and CSRF token).

| ID | Role | Action / Route | Expected refusal (HTTP status & exact message) | Pass / Fail | Source |
|---|---|---|---|---|---|
| N2-01 | BDA (`sb-bda`) | Call `GET /api/mailboxes`, `GET /api/projects/:assignedId/mailboxes`, `POST .../mailboxes`, `PUT .../mailboxes/:mbId`, `POST .../mailboxes/:mbId/pause`, `POST .../mailboxes/:mbId/resume`, `POST .../mailboxes/:mbId/check-dns`. | HTTP **403** `Administrator access required.` | | 2.1, 2.3 |
| N2-02 | BDA (`sb-bda`) | Call `GET /api/projects/<unassignedId>/mailboxes`, `GET /api/projects/<unassignedId>/inbox`, `GET /api/projects/<unassignedId>/tasks`, or `GET /api/projects/<unassignedId>/leads/1/brand-suggestion`. | HTTP **404** (project existence cannot be probed by ID). | | 2.1, 2.4, 2.5, 2.8 |
| N2-03 | Sales (`sb-sales`) | Call `GET .../inbox`, `PATCH .../leads/:id/incoming/:msgId`, `POST .../inbox/:msgId/handled`, `GET .../tasks`, `POST .../tasks/:taskId/skip`, or `GET .../mailboxes`. | HTTP **403** `Sales cannot do this.` | | 2.1, 2.5, 2.8 |
| N2-04 | Sales (`sb-sales`) | Call `GET /api/me/daily-progress`. | HTTP **403** `Sales cannot view daily email progress.` | | 2.7 |
| N2-05 | BDA or Sales | Call `GET /api/admin/daily-progress`, `PUT /api/settings/sending`, or `PUT /api/settings/contact-rhythm`. | HTTP **403** `Administrator access required.` | | 2.2, 2.5, 2.7 |
| N2-06 | Manager | Create a mailbox with `owner_id` set to `sb-sales` (`POST .../mailboxes`). | HTTP **400** `Sales accounts cannot own a sending mailbox.` | | 2.1 |
| N2-07 | Manager | Create two mailboxes with the same sender address on one project (`POST .../mailboxes`). | HTTP **409** `A mailbox with this sender address already exists on this project.` | | 2.1 |
| N2-08 | Manager | Update a mailbox's `host` or `username` without entering a new password (`PUT .../mailboxes/:mbId`), or submit a stale `revision`. | Host/username change without password: HTTP **400** `Enter a new password when changing the host or account.` Stale revision: HTTP **409** `Mailbox settings changed. Reload before saving.` | | 2.1 |
| N2-09 | Manager | Delete a mailbox that has sent mail, incoming mail, or bounces (`DELETE .../mailboxes/:mbId`). | HTTP **409** `Switch it off instead; its history stays.` | | 2.1 |
| N2-10 | Manager | Resume a mailbox while its SPF, DKIM, or DMARC status is `fail` (`POST .../mailboxes/:mbId/resume`). | HTTP **409** `Fix the DNS record first.` | | 2.3 |
| N2-11 | Manager | Save `PUT /api/settings/sending` with timezone `Mars/Base` or `+240`, or non-ascending ramp caps, or `email_target` outside `email_range`, or stale `revision`. | Bad timezone: HTTP **400** `Enter a valid IANA time zone (for example, Asia/Dubai).` Bad ramp: HTTP **400** `Warm-up ramp limits must be in ascending order.` Target outside range: HTTP **400** `Daily email target must be within the target range.` Stale revision: HTTP **409** `Sending settings changed. Reload before saving.` | | 2.2, 2.7 |
| N2-12 | Manager | Save a mailbox with `daily_cap` `9` or `51`, or a future `warmup_started_on` date. | Cap out of range: HTTP **400** validation error. Future warm-up date: HTTP **400** `Warm-up start date cannot be in the future.` | | 2.2 |
| N2-13 | BDA or Manager | Try to send to a **Qualified** company whose brand has no mailbox on the project, or whose brand mailboxes are all paused/off/DNS-failing, or all at their daily cap. | No brand mailbox: HTTP **409** `There is no mailbox for <Brand> yet.` None ready: HTTP **409** `No mailbox for <Brand> is ready to send. An administrator can add or resume one under Settings, Mailboxes.` All at cap: HTTP **409** `All <Brand> mailboxes reached today's limit. They reset at midnight (Dubai time).` | | 2.1, 2.2, 2.3 |
| N2-14 | BDA or Manager | Send an email, open composer, log a call, or trigger a call task on a company at **New**, **Assigned**, or **Not a fit**. | New/Assigned: HTTP **409** `Check and qualify this company first.` Not a fit: HTTP **409** `This company was marked not a fit.` | | 1.3, 2.5 |
| N2-15 | Manager | Save **Contact rhythm** (`PUT /api/settings/contact-rhythm`) with Step 1 as `call`, or 5 steps, or follow-up `delay_days: 0`, or stale `revision`. | Step 1 call: HTTP **400** `The first step must be an email.` Delay 0: HTTP **400** `Follow-ups must be at least one day apart.` Stale revision: HTTP **409** `Contact rhythm changed. Reload before saving.` | | 2.5 |
| N2-16 | Manager | Save an Email funnel with a `call` step that includes `subject` or `html`, or call `POST .../funnels/:id/preview` for a call step. | Save with message fields: HTTP **400** `A call step has no message.` Preview call step: HTTP **400** `This step is a call task. There is nothing to preview.` | | 2.5 |
| N2-17 | BDA (`sb-bda`) | Call `GET .../tasks?assignee=all`, or `POST .../tasks/:otherBdaTaskId/skip`, or skip an already-closed task. | View all tasks: HTTP **403** `You can only view your own call tasks.` Skip other's task: HTTP **403** `You can only skip your own call tasks.` Already closed: HTTP **409** `This task is already closed.` | | 2.5 |
| N2-18 | BDA or Manager | Send a first email with formatting (`<strong>`), a link (`https://example.com`), 80+ words, an attachment/inline image, or `{First name}`; also send a **reply** containing `{Company}`. | Formatting: HTTP **400** `A first email is plain text. Remove the formatting.` Link: HTTP **400** `A first email has no links. Add the link in your second email.` Length: HTTP **400** `Under 80 words please. This one is <n>.` Attachment: HTTP **400** `A first email has no attachments or images.` Placeholder (first email or reply): HTTP **400** `Fill in <placeholder> before sending.` | | 2.6 |
| N2-19 | BDA (`sb-bda`) | Classify (`PATCH .../incoming/:msgId`) or mark handled (`POST .../inbox/:msgId/handled`) a reply belonging to a company owned by another BDA; or classify a delivery failure report. | Not owner classify: HTTP **403** `Only the person who has this company, or a Manager, can classify its replies.` Not owner handled: HTTP **403** `Only the person who has this company, or a Manager, can mark this reply handled.` Delivery report: HTTP **409** `Delivery failure reports cannot be classified.` | | 2.8 |
| N2-20 | Manager in **View as** | Switch **View as** (top right) to `sb-bda` or `sb-sales` and attempt any write (save a setting, classify a reply, log a call, or POST any state-changing route). | Write controls are disabled in UI; any direct non-GET API call (except switching/ending **View as** and signing out) returns HTTP **403**. | | 1.12 |

---

## 4. End-to-end scenario (full Phase 2 flow)

Run this end-to-end walkthrough on **Cedar Smile Dental Clinic** from `test-companies.csv` across `sb-manager`, `sb-bda`, and `sb-sales`.

> **Sandbox status for this walkthrough:** **Pending.** Complete prerequisites first: configure an AI provider key and published training rubric on the test project (for Step 2 live check) and connect a **TEST/sink SMTP + IMAP mailbox** (for Steps 1, 4, 5, and 6).

### Part 1 — Manager setup (`sb-manager`)

1. Open **Workspace settings → Mailboxes → Sending rules**. Verify defaults: `Asia/Dubai`, `21` warm-up days, ramp `10 / 15 / 20`, auto-pause `2%` over `7` days with minimum `50` sends, daily emails per BDA `55` (range `50` to `60`).
2. Open **Workspace settings → Contact rhythm**. Verify **Day 1** (`Email`, `0`), **Day 2** (`Call task`, `1`), **Day 4** (`Email`, `2`).
3. In **Workspace settings → Mailboxes**, add at least one **TEST** mailbox for **Innovista Digital** owned by `sb-bda` (with a copy address, postal address in signature, and warm-up choice) and click **Check domain DNS**. Optionally add a second mailbox for `sb-bda` to observe rotation and a mailbox for **Second brand**.
4. Inside the test project, open **Outreach → Email funnels**, click **New funnel**, click **Start from the contact rhythm**, write a clean plain-text Day 1 email (under 80 words, no links, no placeholders), set **What to do** on Day 2 (`Call to follow up on Day 1 email`), write Day 4 email (can include a link), save, and activate the funnel.
5. Import `docs/guides/phase-2/test-companies.csv` with list name `Phase 2 Sandbox Test` and assign **Cedar Smile Dental Clinic** to `sb-bda`.

### Part 2 — Check, qualify, and choose brand (`sb-bda`)

1. Open **Today** → **My tasks** → **Check these companies** and open **Cedar Smile Dental Clinic**.
2. Click **Check the company** *(requires sandbox AI key and published training)*, wait for the score, then click **Mark as qualified** (or **Qualify anyway**).
3. Open the **Brand** panel (`Match out of 100`). Confirm each active brand shows a numeric score, services, plain reason, and **Suggested** chip on the top brand.
4. Confirm **Innovista Digital** is in use (or click **Use this brand** to see `Emails go out as Innovista Digital`).

### Part 3 — First-email guards and starting the rhythm (`sb-bda`)

1. Open the Email Composer on **Cedar Smile Dental Clinic** and pick the active Day 1 / Day 2 / Day 4 funnel.
2. Confirm the **From** line reads `Sending as <Name> <<test address>> (Innovista Digital)` with the **Change brand** link beside it.
3. Paste a 90-word draft with `https://example.com` and `{First name}`. Confirm the live checklist flags `No links`, `90 of 80 words`, and `Nothing left to fill in`, and that **Send** is disabled.
4. Replace it with a clean plain-text note under 80 words with no links and no placeholders. Confirm all four checks turn green.
5. Click **Send** *(TEST mailbox only)*.
6. **Expected result:**
   - Email sends and is logged.
   - The **Brand** panel now shows `Brand is fixed after the first email, so replies stay in one thread.`
   - The **Contact plan** strip shows Day 1 **Done** and Day 2 **Waiting** (or **Next**).
   - On **Overview**, `sb-bda`'s **Emails today** increments by `1` (on a working day; `sb-manager` sees the same count in **Overview → Business development today** and **Mailboxes → Sent today**).

### Part 4 — Day 2 call task (`sb-bda`)

1. Once Day 2 comes due (or via a test sequence scheduled for today), open **Outreach → Calls**.
2. Confirm **Cedar Smile Dental Clinic** appears in **Calls due** with `Day 2: Call`, the task title, the company's `Call opener`, **Log the call**, and **Skip**.
3. Click **Log the call**, pick an outcome (for example **No answer** or **Spoke**), add a short note, and save.
4. **Expected result:** The task closes and leaves **Calls due**, the call is recorded in call history without changing qualification, and **Contact plan** marks Day 2 **Done**.

### Part 5 — Reply in Inbox and Interested → Give to Sales (`sb-bda`)

1. When a reply from `nadia.haddad@cedar-smile.example.com` is synced into the TEST mailbox, open **Outreach → Inbox** as `sb-bda`.
2. Confirm **Cedar Smile Dental Clinic** appears under **Waiting** with a working-hours wait chip (`0m`, `15m`, etc.) and `Target: reply within 2 working hours`.
3. Click the row, read the plain-text thread, and click **Interested** in the **Classify** pane.
4. Confirm the **Give Cedar Smile Dental Clinic to Sales** dialog opens automatically with the reply text pre-filled in **What they want**.
5. Leave **Anyone in Sales** selected and click **Give to Sales**.
6. **Expected result:** Toast `Cedar Smile Dental Clinic is with Sales`. Stage becomes **Replied**, the remaining Day 4 email stops automatically, the reply leaves **Waiting**, and the triage pane shows **With Sales**.

### Part 6 — Sales take and hand-off verification (`sb-sales`)

1. Switch to the `sb-sales` window and open **Sales leads → New**.
2. Confirm **Cedar Smile Dental Clinic** appears with the reply note from `sb-bda`, brand chip, and waiting chip.
3. Open the company page: confirm **Brand** and **Contact plan** are visible and read-only, and that **Inbox**, **Email funnels**, and **Mailbox** do not appear in the sidebar.
4. Click **Take**, then **Schedule call** inside working hours, and verify normal Step 7 flow continues smoothly.

---

## 5. Known issues, pending items, and out of scope

Do **not** file bugs for these items in sandbox build 7 (`a6af4a2`):

1. **Snapshot timing (build 7):** Build 7 is a snapshot before **Company DNA** (1.13–1.14), **Batch approval** (5.2), and **Weekly scorecard** (3.6). Those features are not expected in this build.
2. **Sandbox AI key and published training pending:** Live Step 3 AI checks cannot run on **Sandbox test project** until a Manager saves an AI provider key in **Workspace settings** and publishes a training rubric.
3. **Live sandbox walkthrough pending:** The end-to-end walkthrough in Section 4 has not yet been executed on the sandbox by the testing lead.
4. **Daily email target location in build 7:** **Emails today** (BDA target card) and **Business development today** (Manager target/capacity table) appear on **Overview**, while per-role day counts appear on **Today**. On weekends (Saturday/Sunday in `Asia/Dubai`), the card intentionally shows `No target today`.
5. **Out of scope in Phase 2:**
   - Day 4 email image and video step (Phase 4).
   - Daily automatic DNS re-checks, Manager pause alert emails, and moving a running sequence to another mailbox.
   - Reply-time statistics / weekly scorecard (task 3.6) and notifying a person when a reply nears 90 minutes.
   - Lane/DNA/campaign signals in the brand score (Phase 3) and learned brand weights (Phase 5).
   - Per-BDA custom targets and per-brand booking links.
   - New mock-up shell/visual refresh (1.16–1.17) and archiving Sintertechnik (0.4).

---

## 6. How to report a bug

File one report per failed test case using the template below. **Never include passwords, API keys, or real customer data.**

```text
Test case ID: (for example 2.6-A2 or N2-13)
Build:        Sandbox build 7 (a6af4a2)
Page / URL:   (for example https://imt.sb.zengineeringapp.com/#projects/2/inbox)
Account:      (sb-manager / sb-bda / sb-sales)
Steps:
1. ...
2. ...
3. ...
Expected:     (exact screen wording, status badge, or HTTP status/message from this guide)
Actual:       (what happened instead, including any toast or error text)
Screenshot:   (attach a redacted screenshot and the HTTP status, with no request bodies or secrets)
```
