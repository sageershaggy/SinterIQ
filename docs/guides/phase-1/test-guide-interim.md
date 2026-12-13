# Phase 1 Interim Test Guide (Sandbox Build 4)

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Build in scope:** Sandbox build 4 — Phase 0 task **0.5** and Phase 1 tasks **1.1 to 1.11** only.
**Not in this build:** Task 1.12 ("View as"), tasks 1.13–1.14 (Company DNA cards and Q&A), tasks 1.16–1.17 (new mock-up shell and visual style), Phase 2 (brand mailboxes, daily caps, contact rhythm), and Phase 3 (campaigns and public forms).

## The seven steps in scope

Every company moves through seven steps across three roles. No email or call goes out before a company is checked and qualified.

| Step | Who | Saved as |
|---|---|---|
| 1. Find (database upload, inquiry, add one company) | Anyone (upload: Manager / BDA) | New |
| 2. Assign (one person or share evenly) | Manager (or BDA takes it) | Assigned |
| 3. Check (score, then Qualified or Not a fit) | BDA (or Manager) | Qualified / Not a fit |
| 4. Choose brand (two brands, one suggested) | BDA (or Manager) | Brand on the company |
| 5. Contact (email or call) | BDA (or Manager) | Contacted |
| 6. Give to Sales (with a note on what they want) | BDA (or Manager) | Replied |
| 7. Call and offer | Sales (or Manager) | Call booked → Proposal → Won / Lost / Later |

---

## 1. Setup

### Sandbox accounts

Passwords are shared separately with the testing team. Never write passwords into bug reports or chat logs.

| Role (on screen) | Account username | What this role can do |
|---|---|---|
| **Manager** | `sb-manager` | Sees every project and person. Invites users, assigns companies, sets brands, threshold, mailbox, working hours, and views per-person Today tables. |
| **BDA** | `sb-bda` | Uploads lists, takes unassigned companies, runs checks, marks Qualified or Not a fit, chooses the brand, contacts companies, and gives interested companies to Sales. |
| **Sales** | `sb-sales` | Sees **Today**, **Lead research**, **Calls**, and **Sales leads** in assigned projects. Takes handed-off companies, books calls, logs call results, records Won / Lost / Later, and adds one company or an inquiry. |

### Browser setup

- Open **three separate private (incognito) browser windows** — one signed in as `sb-manager`, one as `sb-bda`, and one as `sb-sales`.
- Keep all three windows open side by side so you can switch roles without signing out.
- Use the project **Sandbox test project**. Before starting, check in `sb-manager` → **Settings** that both `sb-bda` and `sb-sales` are assigned to **Sandbox test project**.
- For tests that need two BDAs (Share evenly) or two Sales people (Take race), ask a second tester or have `sb-manager` invite a temporary second BDA or Sales test account in **Settings** and assign it to **Sandbox test project**.

### Test CSV file

Use [`test-companies.csv`](test-companies.csv) in this folder. It contains **12 data rows** of fictional companies only (`example.com`, `example.org`, `example.net` domains and `+971 4 555 01xx` phone numbers — never real companies):

- **11 distinct companies** across dental clinics, property management, IT distributors, marketing/digital agencies, logistics, interior fit-out, and a medical lab.
- **1 exact duplicate row**: row 7 (`Cedar Smile Dental Clinic`) is identical to row 1.
- **2 new rows missing email**: `Al Noor Dental Care` and `Meridian Cloud Systems`.
- **1 new row missing phone**: `Crescent Bay Realty Services`.

### How to import `test-companies.csv`

1. In the **Manager** (`sb-manager`) window, open **Sandbox test project**.
2. Click **Add companies** (on **Today** or in **Lead research**) and choose **Upload a database**.
3. Select `docs/guides/phase-1/test-companies.csv`.
4. Check the preview table:
   - Row 7 shows **Same as row 1** (or row 2 including header).
   - `Al Noor Dental Care` and `Meridian Cloud Systems` show a **Missing** chip in the Email cell.
   - `Crescent Bay Realty Services` shows a **Missing** chip in the Phone cell.
   - The summary line reports **11 new companies** and the missing counts (1 without a phone number, 2 without an email).
5. In **Which database is this from?**, type `Sandbox Test List`.
6. Under **Who checks these companies?**, choose **Decide later** (so the companies land in **No person yet** for Step 2).
7. Click **Add 11 companies**.
8. Check the toast: `11 companies added. No person yet: 11`.

### How to reset between test rounds

Do not delete companies one by one to reset. Instead, in `sb-manager`, create a fresh project (for example `Sandbox test round 2`), assign `sb-bda` and `sb-sales` to it in **Settings**, publish a simple training rubric if you want to run live AI checks, and import `test-companies.csv` into the new project.

---

## 2. End-to-end scenario (all seven steps)

Run this walkthrough from start to finish on **Cedar Smile Dental Clinic** using all three browser windows. Use three additional imported companies (**Al Noor Dental Care**, **Harborview Property Management**, and **Gulfline IT Distributors**) where noted to cover **Not a fit**, **Lost**, and **Later**.

> **Warning about sending email:** Only send a real email in Step 5 if a **TEST mailbox** (sink/sandbox SMTP) is configured on **Sandbox test project**. If a live SMTP mailbox is connected, IMT will send a real email out to the internet. Test companies use `example.com` / `example.org` / `example.net` addresses so live deliveries will fail or bounce. When no test mailbox is configured, complete Step 5 by **logging a call** instead.

### Step 1 — Upload (`sb-manager`)

1. Follow [How to import `test-companies.csv`](#how-to-import-test-companiescsv) with **Decide later**.
2. Open **Today** in **Sandbox test project**.
3. **Expected result:**
   - The **No person yet** panel lists the 11 uploaded companies with the button **Assign all 11**.
   - Opening **Cedar Smile Dental Clinic** shows stage **New**, `Step 2 of 7: Assign`, primary button **Assign**, and `Came in: Database · Sandbox Test List`.
   - Contact email and phone are hidden (`Email and phone open when the company is qualified` / `Email on file` / `Phone on file`).

### Step 2 — Assign / Share evenly (`sb-manager`)

1. On **Today**, in the **No person yet** panel, click **Assign all 11** (or select multiple companies in **Lead research** and click **Assign**).
2. In the **Assign 11 companies** dialog:
   - If two BDAs are on the project, leave **Share evenly** selected (`Everyone in business development gets the same number`) and click **Assign**.
   - If only `sb-bda` is on the project, select `sb-bda` (or **Share evenly**) and click **Assign**.
3. **Expected result:**
   - Toast shows the split by name (for example `sb-bda: 11`, or `<BDA 1>: 6, <BDA 2>: 5`).
   - **No person yet** now reads `Every company has a person.`
   - **Cedar Smile Dental Clinic** moves automatically to stage **Assigned**. Stage history records `New → Assigned` by `IMT (automatic)`.

### Step 3 — Check and decide (`sb-bda`, then `sb-manager`)

1. In the **BDA** (`sb-bda`) window, open **Today** → **My tasks** → **Check these companies**, and open **Cedar Smile Dental Clinic**.
2. Check the company header: it reads `Step 3 of 7: Check`, line `Run the DNA check. Emails and calls stay locked until it is qualified.`, primary button **Check the company**.
3. Check the contact area and Outreach tab: email and phone are still hidden, and contact shows `Contact is locked`.
4. Click **Check the company**. Wait for the check to finish (`Checking the website, job posts and news…` → toast `Cedar Smile Dental Clinic scored <n>`).
5. **Expected result right after the check:**
   - Stage is **still Assigned** (an AI run never qualifies on its own).
   - Email and phone are **still hidden** (`Contact is locked`).
   - Header reads `Step 3 of 7: Check`, `The score is <n>. Decide: qualified, or not a fit.`, primary button **Qualify or not**.
   - The decision card reads `Do we contact Cedar Smile Dental Clinic?` with the criteria met and the last point `Score of 60 or more`.
6. Click **Mark as qualified** (if score ≥ 60) or **Qualify anyway** (if score < 60).
7. **Expected result after qualifying:**
   - Toast: `Cedar Smile Dental Clinic is qualified. Emails and calls are open.`
   - Stage becomes **Qualified** (recorded in history with `sb-bda`'s name).
   - Contact email (`nadia.haddad@cedar-smile.example.com`) and phone (`+971 4 555 0101`) are now visible.
8. **Alternate path — Not a fit:** Open **Al Noor Dental Care** as `sb-bda` (you do not even need to run the check first). Click **Not a fit**, pick the reason pill **Too small**, and click **Save**.
   - **Expected result:** Toast `Al Noor Dental Care: not a fit`. Stage becomes **Not a fit**. Contact remains locked.
   - Switch to `sb-manager`: **Al Noor Dental Care** appears in **Not a fit this week** with reason `Too small` and a **Reopen** button. (Optional: click **Reopen** and confirm it returns to **Assigned**.)

### Step 4 — Choose brand (`sb-bda`)

1. Return to **Cedar Smile Dental Clinic** as `sb-bda`.
2. Check the header: `Step 4 of 7: Choose the brand`, line `The CRM suggests Innovista Digital. Then send the first email.`, primary button **Choose the brand**.
3. Open the **Brand** panel (`Match out of 100`). Confirm both brands (`Innovista Digital` and `Second brand`) appear with scores, matched services (or `No matching service`), and a **Suggested** chip.
4. Click **Use this brand** on **Innovista Digital** (or switch to **Second brand** first to see the toast `Emails go out as Second brand`, then switch back to **Innovista Digital** before sending email).
5. **Expected result:**
   - Toast: `Emails go out as Innovista Digital`.
   - The chip updates from `Suggested: Innovista Digital` to `Innovista Digital`.
   - Header button updates to **Send first email** and line reads `Innovista Digital is chosen. Then send the first email.`

### Step 5 — Contact (`sb-bda`)

1. On **Cedar Smile Dental Clinic**, open the Calls tab / panel and log a call with outcome **Interested** and note `Clinic director wants a quote for patient lead generation.`.
2. **Expected result:**
   - One entry is added to the call log.
   - Stage moves automatically to **Contacted** (`IMT (automatic)`).
   - Qualification status and fit score do **not** change.
   - Header updates to `Step 5 of 7: Contact`, primary button **Contact again**.
3. **Optional email check (TEST mailbox only):** If a **TEST mailbox** is configured on **Sandbox test project**, open the email composer, verify `Innovista Digital` and the project sender address are shown, send a clean message without placeholders, and confirm:
   - The Brand panel now says `Fixed after the first email, so replies stay in one thread.` with no **Use this brand** buttons.

### Step 6 — Give to Sales (`sb-bda`)

1. On **Cedar Smile Dental Clinic**, click **Give to Sales** (from the **Interested** call prompt, or open the company and use **Give to Sales**).
2. In the dialog **Give Cedar Smile Dental Clinic to Sales**:
   - Confirm the contact line shows Dr. Nadia Haddad, phone, and email.
   - Leave **Anyone in Sales** selected (`The first free person takes it`).
   - Confirm **What they want** is pre-filled from the call note (or edit it to `Wants an offer for patient lead generation across 2 Dubai clinics.`).
   - Note the helper text `Sales reads this before the call.` and `Sales answers within 2 working hours.`.
   - Click **Give to Sales**.
3. **Expected result:**
   - Toast: `Cedar Smile Dental Clinic is with Sales`.
   - Stage becomes **Replied** (recorded with `sb-bda`'s name, reason `Given to Sales`).
   - Any queued email sequences for this company stop.
   - A **With Sales** panel appears on the company page showing who gave it, when, `Waiting for someone in Sales to take it`, the note, and a link to the call.
   - For `sb-bda`, the header now shows `Step 7 of 7: Call and offer` and a read-only chip `With Sales: waiting to be taken` (no action button).
4. **Prepare two more companies for Lost and Later:** Qualify and **Give to Sales** both **Harborview Property Management** and **Gulfline IT Distributors** using the same steps so `sb-sales` can test **Lost** and **Later** in Step 7.

### Step 7 — Call and offer (`sb-sales`)

1. Switch to the **Sales** (`sb-sales`) window and open **Sales leads**.
2. On the **New** tab, confirm **Cedar Smile Dental Clinic** appears with:
   - Waiting chip (`Waiting <n>m` or `Waiting 1h ...`),
   - Brand chip, hand-off note, contact name and phone, `from sb-bda`, owner `No one yet`,
   - Buttons **Schedule call** and **Take**.
3. Click **Take** on **Cedar Smile Dental Clinic**.
   - **Expected result:** Toast `You have Cedar Smile Dental Clinic. Next: schedule the call.` Company moves to the **Call to schedule** tab.
4. Click **Schedule call** on **Cedar Smile Dental Clinic**.
   - In **Schedule a call with Cedar Smile Dental Clinic**, pick one of the next five free half-hour slots inside working hours (default Monday–Friday, 09:00–18:00 Dubai time), choose **Phone** or **Video meeting**, confirm **Who calls** is fixed to **You**, and click **Book the call**.
   - **Expected result:** Toast `Call booked: <slot>`. Stage becomes **Call booked**. Company moves to the **Call booked** tab. Header shows `Step 7 of 7: Call and offer`, `<sb-sales> has the call. Call <day, time>.`, primary button **Call result**.
5. Click **Call result** on **Cedar Smile Dental Clinic**.
   - Choose **Send an offer**, enter note `Sending proposal for AI Lead Desk, decision Friday.`, and click **Save result**.
   - **Expected result:** Toast `Saved. Offer waiting for Cedar Smile Dental Clinic`. Stage becomes **Proposal**. Company moves to the **Offer waiting** tab. One call entry is added to **Calls** / call log; qualification and score are unchanged.
6. On the **Offer waiting** tab, click **Won** on **Cedar Smile Dental Clinic**.
   - In **Deal — Cedar Smile Dental Clinic**, pick a Plan (e.g. `AI Lead Desk`), Setup fee `500`, Monthly value `1500`, Minimum term (months) `6`, Currency `USD`, and click **Save deal**.
   - **Expected result:** Toast `Deal saved · $1,500/mo`. Stage becomes **Won**. Company moves to **Won or lost**. Company header reads `Finished`, `Won. The deal is saved on the Sales panel.`, button **Open deal**.
7. **Alternate outcome — Lost with reason:** On **Harborview Property Management**, click **Take** → **Schedule call** (inside working hours) → **Call result** → choose **Lost** → enter reason `Budget freeze until Q3` → click **Save result**.
   - **Expected result:** Stage becomes **Lost**. Company moves to **Won or lost**. Sales panel shows the lost reason. Company header reads `Finished`, `Lost. The reason is saved on the Sales panel.`.
8. **Alternate outcome — Later with date:** On **Gulfline IT Distributors**, click **Take** → **Schedule call** (inside working hours) → **Call result** → choose **Later** → pick the **2 weeks** pill (or a future date) → click **Save result**.
   - **Expected result:** Stage becomes **Later**. Company moves to the **Later** tab with chip `Call again <date>`. Company header reads `Step 7 of 7: Call and offer`, `Call again on <date>, <sb-sales>.`, primary button **Schedule call**.

### End-of-day check — Today for each role (`sb-bda`, `sb-sales`, `sb-manager`)

1. **BDA (`sb-bda`)** opens **Today**:
   - Sees greeting (`Good morning/afternoon/evening, <name>`), the 4 cells (**Emails today**, **Calls today**, **Companies checked**, **Ready for first email**), the **Interested companies today** band (`3 of 3 · 3 this month`), and **My tasks**.
   - `Companies checked` and `Calls today` reflect the work just done.
2. **Sales (`sb-sales`)** opens **Today**:
   - Sees **All Sales leads** button, the 4 cells (**New leads**, **Calls to schedule**, **Calls due today**, **Offers waiting**), and the 4 blocks (**New leads: take one**, **Calls today**, **Calls to schedule**, **Offers waiting for an answer**).
3. **Manager (`sb-manager`)** opens **Today**:
   - Sees **Add companies** button, the stage strip (counts match the project's active companies across stages), **Interested companies today**, **No person yet**, **Business development today** (`Person`, `Emails`, `Calls`, `Checked`, `To check`, `Given to Sales`), and **Sales today** (`Person`, `Calls made`, `To schedule`, `Booked`, `Offers`, `Won`).
   - Click `sb-bda`'s name in **Business development today** (and `sb-sales`'s name in **Sales today**): it opens **Settings → Team activity** filtered to **Today** and highlights that person's row with the **exact same counts** for Emails, Calls, Checked, and Given to Sales.

---

## 3. Test cases by task (0.5 and 1.1–1.11)

Mark each row **Pass** or **Fail** during testing. Every acceptance item in tasks 0.5 and 1.1–1.11 is cited in the last column.

### Task 0.5 — Placeholder guard and footer address check

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T0.5-01 | BDA or Manager | On a **Qualified** company (TEST mailbox only, or via Preview), open the email composer. Type `Hi [Your name], quick note for {company}` in the body and click **Preview**, then **Send**. | Preview shows warning `Placeholder left in the message: [Your name], {company}`. Sending is refused with HTTP 400 `Replace the placeholder before sending: [Your name], {company}`. Nothing is sent or logged as SENT. | | 0.5, acc. 1 |
| T0.5-02 | BDA or Manager | In the composer subject, enter `Question for <First name>` (plain-text angle-bracket placeholder) and try to send. | Refused with HTTP 400 `Replace the placeholder before sending: <First name>`. Real links (`https://example.com/[path]`) and email headers (`Name <a@b.com>`) are not flagged. | | 0.5, acc. 1 |
| T0.5-03 | Manager | Open **Email funnels**, create or edit a funnel step with `[Insert name]` or `{company}` in the message body, and click **Save**. | Save is refused with HTTP 400 naming the step and placeholder. The error appears under the step editor. A step with `{{first_name\|there}}` saves normally. | | 0.5, acc. 1 & 2 |
| T0.5-04 | Manager | Open project **Mailbox** settings. Save a signature with no street/PO Box address (for example `Best regards, Test Team`). Then add a postal address line (`Office 12, Dubai Media City, Dubai`) and save again. | Without an address, settings still save and Mailbox status shows warning: `Add the company's postal address to the signature. Every outreach email should carry it.` With the address added, the warning disappears. | | 0.5, acc. 3 |
| T0.5-05 | BDA or Manager | On a **Qualified** company that has a company name, use `{{company}}` in the composer (Preview / TEST mailbox send). Then try an unknown/empty merge field `{{missing_field}}`. | Valid `{{company}}` resolves cleanly and is not flagged. Unresolved `{{missing_field}}` triggers the existing missing-field refusal (HTTP 400). | | 0.5, acc. 4 |

### Task 1.1 — The Sales role and role labels

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.1-01 | Manager | Open **Settings → Team** on the running sandbox after deployment. Check existing accounts, projects, and leads. | All existing accounts, sessions, project memberships, and leads are intact. `sb-sales` signs in normally with role **Sales**. | | 1.1, acc. 1 |
| T1.1-02 | Manager | In **Settings → Team**, open the invite form and check the role dropdown and hints. Invite a test Sales user, or change a test BDA's role to **Sales** and back. | Role dropdown lists **Manager**, **BDA**, **Sales** with plain hints. The project picker appears for both **BDA** and **Sales**. Changing a BDA who owns leads to **Sales** releases those leads (`assigned_to` cleared) and takes effect on the user's very next request without re-signing in. | | 1.1, acc. 2 |
| T1.1-03 | Manager | If only one active Manager exists (or in a test check), try changing the last active Manager's role to **BDA** or **Sales**. | Refused with HTTP 400 `Keep at least one active administrator.` | | 1.1, acc. 2 |
| T1.1-04 | Sales | As `sb-sales`, open the left navigation and open a company page in **Sandbox test project**. Open browser DevTools → Network tab and reload. | Role labels read **Manager**, **BDA**, **Sales** everywhere (no "Administrator" or "Researcher"). Sales sees **Today**, **Lead research**, **Calls**, and **Sales leads** only (no Review queue, Signals, Email funnels, Mailbox, Training library, Research history). On the company page, no send, draft, check, qualify, assign, archive, edit, or delete controls appear, and the Network tab shows **zero 403 errors** on page load. | | 1.1, acc. 5 |
| T1.1-05 | Sales | As `sb-sales`, call disallowed project routes directly (see Section 4 negative tests: assign, qualify, send email, import, funnels, mailbox) on **Sandbox test project**, on an unassigned project, and on project ID `999999`. Also call allowed `GET /api/projects/<unassignedId>/leads`. | Every disallowed project route returns HTTP 403 `Sales cannot do this.` with the exact same body for assigned, unassigned, and nonexistent project IDs. Allowed routes on an unassigned project return HTTP 404. | | 1.1, acc. 3 |
| T1.1-06 | BDA → Manager | Have a BDA enroll a qualified company in an active funnel (TEST mailbox only) or start a qualification job, then have `sb-manager` change that BDA's role to **Sales**. | The former BDA can no longer send via composer, bulk draft, or funnel (`409` / enrollment becomes `BLOCKED` with `The person who started this sequence can no longer send outreach.`), and a running qualification job stops itself. | | 1.1, acc. 4 |

### Task 1.2 — Stages, automatic moves, and one-time migration

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.2-01 | Manager | Open **Lead research**, check the **Stage** filter facet (renamed from "Lead status"), and open several companies. | Every company displays exactly one stage from the 12 IMT stages (`New`, `Assigned`, `Qualified`, `Not a fit`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Won`, `Lost`, `Later`), matching the newest entry in its stage history. | | 1.2, acc. 1 |
| T1.2-02 | Ops / Manager | Verify pre-deploy migration checks (sandbox deploy record) and compare **Stage** filter counts against total non-archived companies in **Sandbox test project**. | Migration ran once on deploy (guarded by `imt_stages_v1`) with a backup snapshot and dry-run count check; existing leads keep their original qualification score, decision, revision, and prior history rows untouched. | | 1.2, acc. 2, 3 & 7 |
| T1.2-03 | Manager & BDA | Trigger each automatic forward move on a test company: (1) assign a New company, (2) qualify it then log a call (or send an email with TEST mailbox), (3) match a reply or record outcome `REPLIED`/`INTERESTED`. | Stage advances automatically: `New → Assigned`, `Qualified → Contacted`, `Contacted → Replied`. Each automatic row in stage history shows actor `IMT (automatic)`. Re-running a check or releasing ownership never moves the stage backward. Settled stages (`Not a fit`, `Won`, `Lost`, `Later`) never move automatically. | | 1.2, acc. 4 |
| T1.2-04 | BDA | Run **Check the company** on an **Assigned** company whose AI result is `QUALIFIED` (or run a qualification job). Do **not** click **Mark as qualified** yet. | Stage stays **Assigned**. No stage history row is added by the AI run. Only after clicking **Mark as qualified** (or submitting a person review/decision) does stage move to **Qualified**, logged with `sb-bda`'s name. | | 1.2, acc. 5 |
| T1.2-05 | BDA or Manager | On an **Assigned** company, open the stage dropdown and try to jump straight to **Contacted**. On a **Contacted** company, move the stage **back** to **Qualified**. | Skipping the check is not allowed in the dropdown and returns HTTP 409 `Check and qualify this company first.` on the API. Moving back prompts `Move <company> back to Qualified?` with an optional reason and records the move with the person's name. | | 1.2, acc. 6 |
| T1.2-06 | BDA, Sales, Manager | On a **Replied** company, check the stage dropdown and test moving to **Proposal** vs **Won**, **Lost**, **Call booked**, or **Later**. | **Proposal** is allowed for Manager, BDA, and Sales (at Replied or later). **Won**, **Lost**, **Call booked**, and **Later** cannot be set via the stage dropdown (API returns HTTP 409 naming **Sales leads**). | | 1.2, acc. 6 |
| T1.2-07 | Manager | After moving a company's stage manually, check its qualification score, decision, review, and revision. | None of `leads.status`, fit score, review, or lead revision changes when the stage changes. | | 1.2, acc. 7 |

### Task 1.3 — The qualified gate on the server

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.3-01 | BDA and Manager | On companies at **New**, **Assigned**, and **Not a fit**, try to open the email composer, enroll in a funnel, or call `POST .../leads/:id/email` directly (as both `sb-bda` and `sb-manager`). | UI shows the lock message `Check and qualify this company first.` with **Open the check** instead of a red error. Server returns HTTP 409 `Check and qualify this company first.` (or `This company was marked not a fit.` for Not a fit). Refused send attempts are recorded as `FAILED` messages; nothing is sent. | | 1.3, acc. 1 & 5 |
| T1.3-02 | BDA and Manager | On a company at **New**, **Assigned**, or **Not a fit**, try to log a call (UI or `POST .../leads/:id/calls` and `POST .../leads/:id/call-status`). | UI shows the lock message instead of call controls. Server returns HTTP 409 `Check and qualify this company first.` (or `This company was marked not a fit.`). No `call_logs` row is created. | | 1.3, acc. 2 & 5 |
| T1.3-03 | BDA and Manager | On an **Assigned** company that has an email and phone in `test-companies.csv`, inspect: (1) company page, (2) **Lead research** list, (3) researched contacts, (4) CSV export (`GET .../leads/export` and `?mode=contacts`), (5) **Calls** page queue. | Email and phone are blank (`""`) in every API response and CSV export, with `contact_locked: true`. UI shows `Email and phone open when the company is qualified` and `Email on file` / `Phone on file` chips. Contact name and role stay visible. | | 1.3, acc. 3 & 5 |
| T1.3-04 | BDA or Manager | Edit an **Assigned** (locked) company via the lead form: change only its **City** or **Notes**, leaving the Email and Phone boxes empty (placeholder `Hidden until qualified`), and save. Then qualify the company. | Saving the edit does **not** erase the hidden email or phone. Once qualified, the original email and phone appear intact. | | 1.3, acc. 4 |
| T1.3-05 | BDA | On a **Qualified** company, check the company page, list, CSV export, composer, and call logging. | Email and phone are visible everywhere. Logging a call succeeds (HTTP 201) and moves stage to **Contacted**. | | 1.3, acc. 1, 2 & 3 |

### Task 1.4 — Step 1: add companies (upload, inquiry, assign on upload)

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.4-01 | Manager | Import `test-companies.csv` once, then upload `test-companies.csv` a **second time** to inspect preview behaviour. | First upload preview marks row 7 as `Same as row 1` (or row 2), shows `Missing` chips on the 2 rows without email and 1 without phone, and requires **Which database is this from?**. Second upload marks the 11 existing companies as `Already in IMT` with their current stage and does not create duplicates. | | 1.4, acc. 1 |
| T1.4-02 | Manager | Upload a small CSV (or fresh project import), enter a database name, choose a specific BDA under **Who checks these companies?**, and click **Add N companies**. Repeat with **Decide later**. | Assigned upload sets `assigned_to` to that BDA, moves each new company to **Assigned**, and shows toast `<N> companies added. <BDA>: <N>`. **Decide later** leaves them at **New** in **No person yet**. BDA upload does not show the assignee cards and always goes to **No person yet**. | | 1.4, acc. 2 |
| T1.4-03 | Manager, BDA, Sales | In each role's window, click **Add companies** → **Add an inquiry**. Fill Way (**Phone call** / **Email** / **By hand**), Company, Person, City, and leave **both** Phone and Email blank; click save. Then enter a phone number and `"What they want?"`, and save. | Missing both phone and email shows error `Write a phone number or an email address.` and saves nothing. With phone or email filled, inquiry saves (HTTP 201), opens the company page, stores `"What they want?"` as the first comment, and hides phone/email until qualified. Sales sees no **Who checks it?** picker (goes to **No person yet**); BDA sees only **Me** and **Decide later**. | | 1.4, acc. 3 |
| T1.4-04 | Any role | Open one company imported from CSV and one company added via **Add an inquiry**, and check the facts panel. | CSV company displays `Came in: Database · Sandbox Test List`. Inquiry company displays `Came in: Inquiry · Phone call` (or `Email` / `By hand`). | | 1.4, acc. 4 |

### Task 1.5 — Step 2: "No person yet", Assign, Assign all, Share evenly

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.5-01 | Manager | With unowned **New** companies in the project, open **Today** (or **Lead research** with filter **No person yet**). | **No person yet** panel lists every unowned New/Assigned company with button **Assign all \<n\>**. Once all are assigned, panel shows `Every company has a person.` | | 1.5, acc. 1 |
| T1.5-02 | Manager | Ensure 2 active BDAs are in the project (one with 2 **Assigned** companies waiting for a check, the other with 0). Select 5 unowned companies, click **Assign** → **Share evenly** → **Assign**. | Companies are assigned oldest first to the BDA with fewest waiting-for-a-check (ties by name, A–Z). Final loads differ by at most 1. Toast names the split (e.g. `Asma: 2, Shahmin: 3`). Managers and Sales are never included in the share. | | 1.5, acc. 2 |
| T1.5-03 | Manager | Open one unowned company, click **Assign**, pick one named BDA, and click **Assign**. Open it again, choose **Decide later**, and click **Assign**. | Named assignment assigns the company and moves stage `New → Assigned`. **Decide later** clears the owner and returns the company to **No person yet**, while stage stays **Assigned**. | | 1.5, acc. 3 & 6 |
| T1.5-04 | BDA | As `sb-bda`, open an unowned **New** company and click **Take it**. Then release it back. Try assigning another company to a different BDA or calling `mode: 'even'`. | **Take it** assigns to `sb-bda`, shows toast `You have <company> now. Next: check it.`, and moves stage to **Assigned**. Releasing puts it back on **No person yet** without moving stage back. Assigning to someone else or sharing evenly returns HTTP 403. | | 1.5, acc. 4 & 6 |
| T1.5-05 | Sales | As `sb-sales`, open **Today**, **Lead research**, and a **New** company page. Also call `GET .../no-person-yet`, `PUT .../assignment`, `POST .../leads/assign`. | No **Assign**, **Take it**, or **No person yet** panel appears in the UI. All assignment routes return HTTP 403. Trying (as Manager) to assign a lead to `sb-sales` returns HTTP 400. | | 1.5, acc. 5 |

### Task 1.6 — Step 3: Check the company, then Qualified or Not a fit

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.6-01 | BDA | On an owned **Assigned** company, click **Check the company**. After it finishes, inspect the decision card `Do we contact <company>?`. | Shows criteria met/not met plus `Score of 60 or more`. If score ≥ 60, primary button is **Mark as qualified** and secondary is **Not a fit**. If score < 60, primary is **Not a fit** and secondary is **Qualify anyway**. Both choices work. | | 1.6, acc. 1 |
| T1.6-02 | BDA | On an owned **Assigned** company with **no check run** (or whose lead was edited after the check so the run is stale), try to qualify via `check-decision` / UI. Then click **Not a fit** without running a check, pick a reason pill (or **Other** with text), and click **Save**. | Qualifying without a current check is refused (`409 "Check the company first."`). **Not a fit** succeeds without a check as long as a reason is chosen (`Other` requires text). | | 1.6, acc. 2 |
| T1.6-03 | BDA (non-owner) & Sales | Have a BDA who does **not** own the company try `POST .../check-decision`. Have `sb-sales` try `.../qualify`, `.../research`, `.../check-decision`, `.../qualify-many`, `.../not-a-fit`, and `.../reopen`. | Non-owner BDA gets HTTP 403 `Only the person who has this company, or a Manager, can decide.` Sales sees no Check/Decide buttons and gets HTTP 403 on all these routes. Manager can decide on any owned company. | | 1.6, acc. 3 |
| T1.6-04 | Manager, then BDA/Sales | As `sb-manager`, open **Settings → Qualification**, change **Qualifying score** from `60` to `70`, and click **Save**. Check a company's decision card. Try changing it as BDA/Sales. Restore to `60`. | Decision card now shows `Score of 70 or more`. Setting `0` or `101` returns HTTP 400. BDA and Sales get HTTP 403. Changing the threshold does **not** alter the AI's own decision floor (50) or rewrite past scores. | | 1.6, acc. 4 & 6 |
| T1.6-05 | Manager | Mark a company **Not a fit** with reason `Wrong country`. As `sb-manager`, check **Not a fit this week** and click **Reopen**. Try `GET .../not-a-fit` and `POST .../reopen` as BDA. | **Not a fit this week** lists the company, reason, who decided, when, and **Reopen**. Clicking **Reopen** moves stage back to **Assigned** (if owned) or **New** (if unowned) and logs `Reopened`. BDA gets HTTP 403. | | 1.6, acc. 5 |
| T1.6-06 | BDA | Note a checked company's `score`, `latest_run_id`, and `revision` before clicking **Mark as qualified** (or **Not a fit**), then compare after. | The check run, fit score, review rows, and lead revision are unchanged by the decision. | | 1.6, acc. 6 |

### Task 1.7 — Step 4: brands in Settings, and the brand on the company

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.7-01 | Manager | Open **Settings → Brands**. Inspect the two seeded brands (`Innovista Digital`, `Second brand`). Add a temporary third brand, edit its name, services, colour, reorder it up/down, then click **Archive brand**. Try archiving when only 1 active brand remains (check negative rule — do not archive both real brands). | Both seeded brands appear with their services. Create, rename (`Brand name saved`), service chips, colour, reorder, and archive all work. Duplicate active name returns HTTP 409 `A brand called <name> already exists.` Archiving the last active brand returns HTTP 409 `Keep at least one brand.` BDA and Sales get HTTP 403 on write routes. | | 1.7, acc. 1 |
| T1.7-02 | BDA | Open a **Qualified** company after a check and view the **Brand** panel. | Panel shows `Match out of 100`, each active brand with its score (`100` for GOOD match, `60` for POSSIBLE, `0` otherwise), matched service names or `No matching service`, a **Suggested** chip on the top brand, and **In use** on the active brand. Before the check, panel reads `Both brands can work with this company. The check shows which one fits better.` | | 1.7, acc. 2 |
| T1.7-03 | BDA (owner), BDA (other), Sales | As owning `sb-bda`, click **Use this brand** on the other brand, then switch back. Check the same company as `sb-sales` or a non-owner BDA. | Owning BDA sees toast `Emails go out as <brand>` and the brand chip updates. Sales and non-owner BDA see the Brand panel read-only (API returns HTTP 403). | | 1.7, acc. 3 |
| T1.7-04 | BDA or Manager | *(TEST mailbox only)* Send the first email to a Qualified company (on the default brand `Innovista Digital`). Afterwards, check the Brand panel and try `PUT .../leads/:id/brand`. | Brand panel shows `Fixed after the first email, so replies stay in one thread.` with no **Use this brand** buttons. API returns HTTP 409 `The brand is fixed after the first email, so replies stay in one thread.` | | 1.7, acc. 4 |
| T1.7-05 | Ops / Manager | On a project with companies contacted before IMT v2 (if present), inspect their brand and fixed status. | Previously emailed companies carry the default brand fixed at their earliest sent email; previously Contacted companies without sent email carry the default brand unfixed (D7 rule). | | 1.7, acc. 5 |

### Task 1.8 — Step 6: Give to Sales, and the hand-off record

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.8-01 | BDA | On a **Contacted** (or **Qualified**) company after logging an **Interested** call (or from a matched reply / header), click **Give to Sales**. Pick **Anyone in Sales** (or a named Sales person), write **What they want**, and click **Give to Sales**. | Dialog title is `Give <company> to Sales`, shows contact line, **Anyone in Sales** (`The first free person takes it`) and Sales people with open counts, and pre-fills **What they want** from the call note or reply. Submit shows toast `<company> is with Sales` (or `<company> is with <name>`). | | 1.8, acc. 1 |
| T1.8-02 | BDA & Sales | After giving a company to Sales, check its stage, any queued email funnel enrollment, and `sb-sales`'s notifications. | Stage is **Replied**, queued sequences are stopped, and `sb-sales` receives a notification (`<company> is waiting for someone in Sales.` or `<company> was given to you by <name>.`). | | 1.8, acc. 2 |
| T1.8-03 | Manager, BDA, Sales | Open the handed-off company in all three role windows and inspect the **With Sales** panel. | Every project member sees who gave it, when, to whom (`Waiting for someone in Sales to take it` or the Sales person's name), the hand-off note, and the link to the call or reply it came from. | | 1.8, acc. 3 |
| T1.8-04 | Sales & BDA | As `sb-sales`, check the company page for a **Give to Sales** button and test `POST .../handoff`. As `sb-bda`, try giving an **Assigned** (unqualified) company, and try giving an already-handed-off company a second time. | Sales sees no **Give to Sales** button and gets HTTP 403. Unqualified company returns HTTP 409 `Check and qualify this company first.` Second hand-off returns HTTP 409 `<company> is already with Sales.` | | 1.8, acc. 4 |
| T1.8-05 | Ops / Manager | If any legacy companies were `INTERESTED` before the IMT v2 migration, open one and inspect the **With Sales** panel and **Sales leads → New**. | Shows a hand-off record with note `Given before IMT v2`, source `BEFORE_V2`, and no Sales owner so any Sales person can take it. | | 1.8, acc. 5 |

### Task 1.9 — Step 7: Sales leads (take, schedule, call result, deal, lost, later)

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.9-01 | Sales, Manager, BDA | Open **Sales leads** as `sb-sales` (toggle **All of Sales** / **Mine**) and as `sb-manager`. Check navigation and `GET .../sales` as `sb-bda`. | Six tabs appear with counts: **New**, **Call to schedule**, **Call booked**, **Offer waiting**, **Later**, **Won or lost**. `sb-bda` has no **Sales leads** menu item and gets HTTP 403 `Sales or Manager access required.` | | 1.9, acc. 1 |
| T1.9-02 | Two Sales users | Have two Sales accounts open the same **New** lead and press **Take** at the same time (or second user clicks **Take** before refreshing). | First Sales user gets HTTP 200 and owns the lead (`You have <company>. Next: schedule the call.`). Second gets HTTP 409 `<first user> took this company first.` and the list reloads showing the owner. | | 1.9, acc. 2 |
| T1.9-03 | Sales & Manager | Click **Schedule call**. Try booking a time inside working hours (default Mon–Fri 09:00–18:00 Dubai time) with **Phone** or **Video meeting**. Then try **Other time** on Saturday 10:00 or Monday 19:00 Dubai time. Also check **Settings → Working hours** as Manager. | Inside working hours books the call (`Call booked: <slot>`), moves stage to **Call booked**, and Sales has **Who calls** locked to **You** (Manager can choose a Sales person). Outside working hours returns HTTP 400 `Calls are 09:00 to 18:00, Monday to Friday (Dubai time).` Booking a second time on a booked lead moves the old call (`MOVED`) so only one call is `SCHEDULED`. | | 1.9, acc. 3 |
| T1.9-04 | Sales | On booked calls, test every **Call result** option: **Send an offer**, **Won**, **Lost**, **Later**, and **No answer** (picking a **Next try** slot). Check **Calls** tab afterwards. | Each result writes one row to the call log (`call_logs`) and updates stage: `Send an offer → Proposal`, `Won → Won`, `Lost → Lost`, `Later → Later`, `No answer → stays Call booked` with a new scheduled call (`Saved. Next try: <slot>`). | | 1.9, acc. 4 |
| T1.9-05 | Sales & Manager | Save a **Won** deal (Plan, Setup fee, Monthly value, Minimum term, Currency), edit it via **Open deal**, save a **Lost** deal with reason, and save **Later** with a future date. Check D6 behaviour: if the Sales owner is removed from the project, check where their **Later** lead goes. | Won stores all deal fields (`Deal saved · $1,500/mo`); Lost stores the reason (`Deal marked lost`); Later stores `later_on` (`Call again <date>`) and returns to the owner's **Call to schedule** on that date (or to **New** for anyone in Sales if that owner left). | | 1.9, acc. 5 |
| T1.9-06 | Sales or Manager | On **Sales leads → New**, inspect the waiting chip on newly handed-off leads and on a lead waiting more than 90 / 120 working minutes (or lower `Sales answers within` temporarily in **Settings → Working hours** to test). | Chip displays working-hours waiting time (`Waiting <h> <m>`), switches to warning style at 75% of target, and displays `Over 2 working hours` (or over target) once overdue. Waiting time counts working hours only. | | 1.9, acc. 6 |
| T1.9-07 | Sales & Manager | Compare a company's qualification status, fit score, and lead revision before and after Take, Schedule call, Call result, Deal save, and Later. | Qualification status, fit score, and lead revision never change through any Sales leads action. | | 1.9, acc. 7 |

### Task 1.10 — Today for each role, and the Manager's per-person table

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.10-01 | Manager, BDA, Sales | Open **Sandbox test project** in each of the three windows (clicking the project name opens **Today** directly). | Each role sees its own Today layout and wording: Manager (stage strip, `Interested companies today`, `No person yet`, `Business development today`, `Sales today`), BDA (4 cells, `Interested companies today`, `My tasks`), Sales (4 cells, 4 Sales blocks, `All Sales leads`). | | 1.10, acc. 1 |
| T1.10-02 | Manager | On Manager **Today**, note the numbers in **Business development today** (`Emails`, `Calls`, `Checked`, `Given to Sales`) and **Sales today** (`Calls made`). Click each person's name. | Opens **Settings → Team activity** preset to **Today** and **Sandbox test project**, highlighting that person's row. Every count matches **Today** exactly, and Team activity includes the **Checked** and **Given to Sales** columns. | | 1.10, acc. 2 |
| T1.10-03 | Manager, BDA, Sales | Click stage buttons in the Manager stage strip, the linked counts in the Manager tables (`To check`, `N leads waiting`, Sales tab counts), BDA cells (`Calls today`, `Companies checked`, `Ready for first email`), and Sales cells. | Each link opens the matching filtered list (**Lead research**, **Calls**, or **Sales leads** on the right tab). | | 1.10, acc. 3 |
| T1.10-04 | BDA & Sales | Call `GET /api/projects/<projectId>/today?person=<anotherAccountId>` as `sb-bda` and as `sb-sales`. | Refused with HTTP 403 `You can only see your own day.` | | 1.10, acc. 4 |
| T1.10-05 | Manager, BDA, Sales | Scan the entire **Today** page in all three windows. | No empty Phase 2 or Phase 3 widgets appear (no email target progress bar, no `Replies waiting`, no weekly scorecard, no `What changed`, no `Start today's sending`). | | 1.10, acc. 5 |

### Task 1.11 — The company page header: "Step n of 7" and one next action

| ID | Role | Steps | Expected result | Pass / Fail | Task & acceptance |
|---|---|---|---|---|---|
| T1.11-01 | Manager, BDA, Sales | Open companies at each stage (`New`, `Assigned` unchecked, `Assigned` checked, `Qualified` no brand, `Qualified` with brand, `Contacted`, `Replied` no hand-off, `Replied` handed off, `Call booked`, `Proposal`, `Later`, `Won`, `Lost`, `Not a fit`). | Every company page shows the banner right below the header with `Step 2 of 7: …` through `Step 7 of 7: …`, or `Finished` for Won / Lost / Not a fit, plus one plain helper line underneath. | | 1.11, acc. 1 |
| T1.11-02 | Manager, BDA, Sales | On each stage above, count the primary buttons in the company header and inspect the button label or status chip. | There is at most **one** primary button (the next action for that viewer's role). When another role/person owns the step, a status chip appears instead (`With <owner>`, `With business development`, `With Sales: waiting to be taken`, or `With Sales: <name>`). `Create email` is secondary and disabled before Qualified. | | 1.11, acc. 2 |
| T1.11-03 | BDA & Sales | Compare the row button label on **Today** for a company (`Check the company`, `Qualify or not`, `Choose the brand`, `Send first email`, `Give to Sales`, `Take`, `Schedule call`, `Call result`) with the primary button on that company's own page. | The button labels match on **Today** and on the company page. | | 1.11, acc. 3 |
| T1.11-04 | Sales & BDA | Open companies at `New`, `Assigned`, `Qualified`, `Contacted`, `Replied` (handed off), `Call booked`, and `Proposal` as `sb-sales` and as `sb-bda`. | Sales never sees Assign, Check, Qualify, Choose brand, Send email, or Give to Sales. BDA never sees Take (Sales), Schedule call, Call result, Won/lost/later, or Open deal. | | 1.11, acc. 4 |

---

## 4. Negative tests (must be refused)

Run these checks to confirm the server enforces every rule even if someone bypasses the UI (for example via browser DevTools `fetch` using the session cookie and CSRF token, or via invalid UI inputs).

| ID | Role | Action / Route | Expected refusal (status & exact message) | Pass / Fail | Source |
|---|---|---|---|---|---|
| N-01 | Sales (`sb-sales`) | Call `PUT .../leads/:id/assignment`, `POST .../leads/assign`, `GET .../no-person-yet`, `POST .../leads/:id/qualify`, `POST .../leads/:id/research`, `POST .../leads/:id/check-decision`, `POST .../leads/:id/email`, or `POST .../leads/import/preview`. | HTTP **403** `Sales cannot do this.` (same 403 body even on an unassigned project or project ID `999999`). | | 1.1, 1.5, 1.6 |
| N-02 | BDA (`sb-bda`) | Call `GET .../sales`, `POST .../sales/take`, `POST .../sales/calls`, `POST .../sales/calls/:callId/result`, `PUT .../sales/deal`, or `POST .../sales/later`. | HTTP **403** `Sales or Manager access required.` | | 1.9 |
| N-03 | BDA or Manager | Send an email (`POST .../leads/:id/email`, composer draft/preview/draft-ai, or funnel enroll) or log a call (`POST .../leads/:id/calls`, `.../call-status`) on a company at **New** or **Assigned**. | HTTP **409** `Check and qualify this company first.` (Refused email send is logged as `FAILED`; no call is logged.) | | 1.3 |
| N-04 | BDA or Manager | Send an email or log a call on a company at **Not a fit**. | HTTP **409** `This company was marked not a fit.` | | 1.3, 1.6 |
| N-05 | BDA, Manager, Sales | Request `GET .../leads/:id`, `GET .../leads`, `GET .../leads/:id/contacts`, `GET .../leads/export`, or `GET .../calls` for a company at **New**, **Assigned**, or **Not a fit**. | `contact_email` and `contact_phone` are blank (`""`), `contact_locked: true`, and the raw address/phone never appears in the response body or CSV export. | | 1.3 |
| N-06 | Manager, BDA, Sales | Set stage to **Won** or **Lost** via `PUT .../leads/:id/pipeline-status` (manual stage route). | HTTP **409** `Record the deal in Sales leads.` | | 1.2, 1.9 |
| N-07 | Manager, BDA, Sales | Set stage to **Call booked** via `PUT .../leads/:id/pipeline-status`. | HTTP **409** `Book the call in Sales leads.` | | 1.2, 1.9 |
| N-08 | Manager, BDA, Sales | Set stage to **Later** via `PUT .../leads/:id/pipeline-status`. | HTTP **409** `Use Later in Sales leads, with a date.` | | 1.2, 1.9 |
| N-09 | Second Sales user | Call `POST .../leads/:id/sales/take` (or press **Take**) on a lead already taken by `sb-sales`. | HTTP **409** `<sb-sales name> took this company first.` | | 1.9 |
| N-10 | BDA or Manager | Send an email containing `[Your name]`, `{company}`, or `<First name>` in subject or body, or save a funnel step containing `[Insert name]`. | HTTP **400** `Replace the placeholder before sending: <placeholder>` (composer) or HTTP **400** naming the step (funnel save). | | 0.5 |
| N-11 | BDA or Manager | Open **Give to Sales** and leave **What they want** blank, or call `POST .../leads/:id/handoff` with `note: ""` or whitespace. | **Give to Sales** button stays disabled in UI. Server returns HTTP **400** `Write what they want. Sales reads this before the call.` | | 1.8 |
| N-12 | Sales or Manager | Schedule a Sales call on Saturday 10:00 or Monday 19:00 Dubai time (`POST .../sales/calls`). | HTTP **400** `Calls are 09:00 to 18:00, Monday to Friday (Dubai time).` | | 1.9 |
| N-13 | BDA or Sales | Load another person's Today via `GET .../today?person=<otherAccountId>`. | HTTP **403** `You can only see your own day.` | | 1.10 |
| N-14 | BDA or Manager | *(TEST mailbox only)* Change a company's brand (`PUT .../leads/:id/brand`) after its first email attempt. | HTTP **409** `The brand is fixed after the first email, so replies stay in one thread.` | | 1.7 |
| N-15 | BDA or Manager | *(TEST mailbox only)* Try to send an email to a company whose brand is set to **Second brand** in Phase 1. | HTTP **409** `There is no mailbox for Second brand yet.` | | 1.7 |
| N-16 | BDA or Sales | Call an allowed route (such as `GET .../leads` or `GET .../today`) on a project the account is **not** assigned to. | HTTP **404** (project existence cannot be probed by ID). | | 1.1, 1.10 |
| N-17 | Manager | Try to demote the last active Manager to **BDA** or **Sales** (`PATCH /api/users/:id`). | HTTP **400** `Keep at least one active administrator.` | | 1.1 |

---

## 5. Known gaps in this build (Sandbox Build 4)

Do **not** file bugs for these items — they are planned for later Phase 1 or Phase 2 builds and are intentionally absent from build 4:

1. **Old app look and navigation:** The sidebar still uses the pre-v2 layout and labels (for example **Lead research** instead of **Companies**, and one combined **Settings** page). The new mock-up shell and visual style arrive in tasks **1.16** and **1.17**.
2. **No "View as" switcher:** The Manager cannot switch to a read-only view of a BDA or Sales person yet. That arrives in task **1.12**.
3. **No Company DNA cards or Q&A:** Stored source cards, quoted DNA answers, and `"LinkedIn not added yet"` arrive in tasks **1.13** and **1.14**.
4. **One mailbox per project only:** Each project still has a single mailbox. Multiple brand mailboxes, daily sending caps, rotation, and warm-up arrive in Phase 2 (tasks **2.1–2.2**). In build 4, sending as **Second brand** is refused with `There is no mailbox for Second brand yet.`
5. **Sintertechnik starter project is still visible:** Renaming the workspace fully to IMT and archiving Sintertechnik is planned for task **0.4** (after Phase 1 finishes).

---

## 6. How to report a bug

When a test case fails, send one report per issue using this template. **Never include passwords or real customer data.**

```text
Test case ID: (for example T1.3-02 or N-06)
Page / URL:   (for example https://imt.sb.zengineeringapp.com/#projects/2/sales)
Account:      (sb-manager / sb-bda / sb-sales)
Steps:
1. ...
2. ...
3. ...
Expected:     (exact screen wording, stage, or HTTP status from this guide)
Actual:       (what happened instead, including any toast or error text)
Screenshot:   (attach full-window screenshot; include browser DevTools Network response if an API error)
```
