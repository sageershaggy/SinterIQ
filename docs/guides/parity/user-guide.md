# IMT team guide — new workspace, safety, deal data, and lead flow

This guide explains the new features merged into Innovista Marketing Tool (IMT) across the workspace refresh, safety alerts, Assistant numbers, deal data, lead flow, and company briefs.

It has one chapter for each role:

- [Chapter 1: Manager](#chapter-1-manager)
- [Chapter 2: BDA](#chapter-2-bda)
- [Chapter 3: Sales](#chapter-3-sales)

All examples use made-up companies and people such as **Pinecrest Machinery**, **Harbor Valley Dental**, **Maya Patel**, **Samir Khan**, and `example.com`.

## What is on screen today vs ready behind the scenes

Some features are already on screen and ready to click. Others are built on the server and waiting for their screens or sidebar links to be connected in the next update.

**On screen today:**

- The new look across the left rail, **Companies**, the company record page with **Path**, **Pipeline** (**Kanban** and **Table**), and the bottom-right **Assistant** button.
- Automatic unsubscribe blocking on clear replies, Manager **Remove this block** in **Inbox**, and **Settings → Real-time alert webhooks** (Bell and Webhook switches).
- Calendar invite downloads (**Add to calendar**) on **Sales leads → Call booked**.
- Manager **Settings → Audit history** with sign-in history and **Download CSV**.
- BDA revenue visibility on **Companies**, **Pipeline**, and the company **Sales** panel, plus saved deal summary fields on the **Sales** panel.
- Assistant numbers questions, Manager warnings in **Start my day**, and `Ctrl+K` plain-English company filters.
- Automatic assignment rules when new companies arrive, automatic 4-hour overdue inquiry bell alerts, repeat-contact bell alerts, and UTM capture on hosted campaign forms.
- **Prepare for this call** and **Why contact this company now?** briefs.

**Working on the server today, waiting for screens or sidebar links:**

- Editing open deal fields (expected value, close date, confidence, next step), picking structured Won/Lost reasons and competitor names, and viewing the Won/Lost reasons summary.
- Adding or editing manual contacts with buying roles.
- Personal and company **Tasks** (and due tasks inside **Start my day**).
- Setting and viewing **Monthly revenue target** numbers and expected weighted revenue.
- Five lead-flow pages whose code is merged but not yet linked in the sidebar: **Assignment rules**, **Possible duplicates**, **Inquiries inbox**, **Website forms**, and the **"Do our checks find good customers?"** report.

Each section below tells you plainly what you can click right now and what is server-only today.

## Rules that apply to every role

- **View as is read-only.** Only a Manager can use **View as**. While **View as** is active, every edit, send, assign, save, delete, calendar invite download, and Audit history view is blocked.
- **Archived projects are read-only.** You can still open an archived project to read records. You cannot add, edit, assign, move stages, send email, log calls, or open the bottom-right **Assistant**.
- **Never test on real customers.** Use made-up names like `Pinecrest Machinery` and addresses ending in `@example.com` when practising.

---

# Chapter 1: Manager

As a **Manager**, you reach every active project, see all team numbers, manage workspace settings, and control safety tools.

## 1. The new look

### What it is for

The updated layout makes it faster to scan companies, follow a company's progress from start to finish, and switch between pages.

### Where to find it

- **Left rail:** click **Collapse navigation** or **Expand navigation** at the top of the sidebar (or **Open navigation** on small screens).
- **Top bar:** breadcrumb path, **Search or jump to…** (`Ctrl+K` or `⌘+K`), **Analysis running** indicator, **Notifications** bell, **View as** menu, and your account menu.
- **Companies** (`Project → Companies`): compact page header, view picker (**All companies**, **Mine**, **Unassigned**), collapsible **Summary** box, and compact table.
- **Company page:** compact header with six key fields (**Stage**, **Owner**, **Brand**, **Fit score**, **Lane**, **Service**), horizontal **Path** bar, and collapsible **Guidance**.
- **Pipeline** (`Project → Pipeline`): **Kanban** and **Table** tabs.
- **Bottom-right utility bar:** **Assistant** button docked at the bottom right on every active project page.

### Step by step

1. Open **Companies**. Use the **Company view** dropdown next to the title to switch between **All companies**, **Mine**, and **Unassigned**.
2. Open **Summary** to check the weekly scorecard, monthly revenue strip, and stage counts. Click **Summary** again to fold it away.
3. Click any company such as **Pinecrest Machinery**. Review the six key fields in the top bar.
4. Click a stage on the horizontal **Path**, then click **Mark as current stage** to move forward. If you click an earlier stage, enter an optional reason in **Move stage back** and click **Move back**. Click the clock button (**Stage history**) to see every stage change.
5. Open **Guidance** under the Path to see the current step and next action.
6. Open **Pipeline** and switch between **Kanban** and **Table**. On **Kanban**, use **Filter by owner** to narrow the board, click **Load more** at the bottom of a long column, or click **View \<Stage\> in table** to inspect that stage in the table view. Each card shows the company name, owner initials, days in the current stage, and fit score.
7. Click **Assistant** in the bottom-right corner on any active project page to open the **Ask IMT** drawer.

### What you cannot do

- You cannot drag cards between columns on **Kanban** to change stages. Open the company and use **Path** (or use **Sales leads** for booked calls, Won, Lost, and Later).
- The bottom-right utility bar currently contains only **Assistant**. It does not hold a tasks tab or notes tab yet.
- The bottom-right **Assistant** button does not appear on **Projects**, **Settings**, **Setup checklist**, or archived projects.
- While using **View as** or inside an archived project, you cannot move stages or edit any company.

## 2. Unsubscribe handling and alerts

### What it is for

IMT stops emailing people who reply asking to opt out, alerts the right person when something needs fast action, and lets you send key events to a Slack or Teams webhook.

### Where to find it

- Reply unsubscribe review and undo: **Project → Inbox**.
- Alert settings and webhook: **Workspace → Settings → Real-time alert webhooks**.

### Step by step

1. When a person replies to an outreach email, IMT checks only the newly written text. It ignores quoted earlier emails, forwarded blocks, and IMT unsubscribe footers.
2. If the new text clearly asks to stop emails (for example, `"Please remove me from your list"` in English, German, French, or Spanish), IMT blocks that email address across the whole workspace right away, stops active sequences for that address, and sends a bell alert to the company owner.
3. If the new text is a question or unclear (for example, `"Should I unsubscribe?"`), IMT does **not** block the address. It leaves a note in **Inbox**: `Possible unsubscribe mention — review in Inbox before blocking.` If the person wrote a negation (for example, `"Don't unsubscribe me"`), IMT treats it as a normal reply.
4. To undo a mistaken automatic block, open **Inbox**, find the reply, and click **Remove this block**. IMT removes the block, logs the action in Audit history, and prevents old replies from re-blocking the address later.
5. To configure alerts, go to **Settings → Real-time alert webhooks** and pick the project.
6. Under the **Event / Bell / Webhook** table, turn **Bell** or **Webhook** on or off for each event:
   - **Sales hand-off waiting over 2 working hours** (Bell goes to Managers and project Sales; optional Webhook).
   - **Deal marked Won** (Bell goes to Managers; optional Webhook).
   - **Deal marked Lost** (Bell goes to Managers; optional Webhook).
   - **Mailbox paused automatically** (Bell goes to Managers; optional Webhook).
   - **Booked call starting in 15 minutes** (**Bell only** — goes to the call owner).
   - **BDA callback due now** (**Bell only** — goes to the owner at 09:00 on the callback date).
7. Click **Save alert settings**. Use **Send test** to verify a webhook URL, or **Remove webhook** to clear it.

### What you cannot do

- **Remove this block** works only on automatic reply blocks. You cannot use it on a block confirmed by hand via **Unsubscribe**, a link unsubscribe, or a hard bounce.
- Removing an automatic block never restarts sequences that were already stopped.
- You cannot turn on webhooks for **Booked call starting in 15 minutes** or **BDA callback due now** (they are always **Bell only**).
- Webhook messages never contain personal contact emails or phone numbers.
- No alerts fire for archived projects or removed team members.
- You cannot remove a block or save alert settings in **View as** or on an archived project.

## 3. Calendar invite files

### What it is for

Downloads a standard `.ics` calendar file for a booked Sales call so you can add it to Outlook, Google Calendar, or Apple Calendar without copying times by hand.

### Where to find it

**Project → Sales leads → Call booked** tab, on any row with a booked call (**Add to calendar** button).

### Step by step

1. Open **Sales leads** and click the **Call booked** tab.
2. Find the booked call for a company such as **Pinecrest Machinery** and click **Add to calendar**.
3. Open the downloaded file (`call-<id>.ics`) in your calendar app. It sets a 30-minute slot in UTC with the title `Call with Pinecrest Machinery`, whether it is a Phone call or Video meeting, and a link back to the company in IMT.
4. If the call is moved using **Move call**, click **Add to calendar** again. The new file keeps the same calendar ID and raises its update number so your calendar updates the existing event instead of creating a second one.

### What you cannot do

- Calendar invites never include the contact's email address or phone number.
- You cannot download a calendar invite for a call that is already completed, missed, or cancelled.
- You cannot download a calendar invite while using **View as** (the button is hidden and the server blocks it).
- There is no **Add to calendar** button on the company page's **Sales** panel or on the **Calls** page today.

## 4. Audit and sign-in history

### What it is for

Shows a searchable log of important workspace actions, successful sign-ins, and failed sign-ins, with CSV export for review.

### Where to find it

**Workspace → Settings → Audit history** (you can also click the **Audit history** button near the top of **Settings** to jump straight down to it).

### Step by step

1. Open **Settings** and scroll to **Audit history**.
2. Filter by **Person** (`All people` or one account; removed accounts show `— removed`), **Project** (`All projects`, `Workspace only`, or one project), **Action** (`All actions` or one plain-English action), and **From** / **To** dates.
3. Click **Filter** to run the search, or **Reset** to clear all filters.
4. Read the **Time**, **Person**, **Project**, **Action**, and **Details** columns. Use **Previous** and **Next** to page through results (50 rows per page).
5. Click **Download CSV** to save `audit-history.csv` (up to 10,000 rows matching your current filters).

### What you cannot do

- You cannot open **Audit history** or download the CSV while using **View as** (the section is hidden and the server blocks the request).
- Audit history never stores passwords, raw email bodies, comment text, hand-off notes, or call notes.
- You cannot edit or delete audit rows.

## 5. Deal value, close date, confidence, next step, won/lost reasons, and competitor

### What it is for

Tracks how much an open deal is worth, when it is expected to close, how confident the team is, the agreed next step, and why a closed deal was won or lost (including which competitor won).

### Where to find it

- **On screen today:** the **Sales** panel on a company's **Overview** tab shows saved values (`Expected`, `Close`, closed **Won** plan/monthly/setup/term/reason, and closed **Lost** reason/competitor/note). **Companies → Summary** and **Pipeline** show **Monthly revenue added**, **Lost this month**, **Recurring now**, weekly **Revenue added** / **Revenue lost**, and a clickable deals drawer.
- **Server-only today:** editing open deal fields (`expected_value`, `expected_currency`, `expected_close_date`, `confidence` — `Likely`, `Possible`, `Long shot`, and `sales_next_step`), picking structured Won/Lost `reason_code` and `competitor_name` in the Won/Lost dialogs, and reading the `reasons-summary` breakdown are live on the server API (`/api/projects/:projectId/leads/:leadId/deal-fields`, `/sales-next-step`, `/sales/deal`, `/sales/reasons-summary`) and waiting for their edit forms to be added on screen.

### Step by step

1. Open a company that has been handed to Sales, such as **Pinecrest Machinery**, and look at the **Sales** panel on the **Overview** tab.
2. Use the **Sales** panel buttons (**Schedule call**, **Move call**, **Call result**, **Won**, **Lost**, **Later**) to record calls and close deals on screen.
3. To view revenue totals, open **Companies → Summary** (or **Pipeline**) and click any amount under **Monthly revenue added**, **Lost this month**, or the weekly **Revenue added** / **Revenue lost** columns to open the deals drawer.
4. When open deal fields, Won/Lost reason codes, or competitor names have been saved through the API, they display automatically on the **Sales** panel.

### What you cannot do

- On screen today, the **Won**, **Lost**, and **Call result** dialogs do not yet show dropdowns for structured Won/Lost reasons or a competitor input box, and there is no on-screen form for expected value, close date, confidence, or next step yet.
- Changing deal fields or next step never changes a company's qualification score, fit decision, or stage.
- If two people edit open deal fields at the same time, the older save is rejected (`Someone else changed this. Refresh first.`).
- You cannot edit deals or open deal fields in **View as** or on an archived project.

## 6. Contacts with buying roles

### What it is for

Keeps track of multiple people at a company (for example, `Maya Patel — Decision maker` and `Samir Khan — Finance`) along with where each detail came from.

### Where to find it

- **On screen today:** the **Contacts** section on a company's **Overview** tab lists website-found contacts and lets you erase a contact.
- **Server-only today:** adding manual contacts, editing contact fields, and setting a **buying role** (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, `Other`) are live on the server API (`POST`, `PATCH`, `DELETE /api/projects/:projectId/leads/:leadId/contacts`) and waiting for the on-screen add/edit form.

### Step by step

1. Open a qualified company and scroll to **Contacts** on the **Overview** tab to view saved contacts.
2. If you need to erase a contact's details, use the erase action on the contact card (this also erases personal fields on matching campaign form submissions).
3. When contacts are added or updated through the server API, IMT records who added each detail (`Added by <person>` vs website), keeps existing website details if a blank field is sent, and stops any queued sequences if a contact's email address changes.

### What you cannot do

- You cannot add or edit contacts or pick a buying role on screen yet.
- While a company is in **New**, **Assigned**, or **Not a fit**, contact emails and phone numbers stay locked and hidden (`Check and qualify this company first.`).
- You cannot add, edit, or erase contacts in **View as** or on an archived project.

## 7. Tasks

### What it is for

Lets team members keep simple follow-up tasks linked to a company or on their own list, with a due date and open/done status.

### Where to find it

- **Server-only today:** all task actions work through the server API (`/api/projects/:projectId/my-tasks`, `/leads/:leadId/tasks`, and `/my-tasks/:taskId/complete` or `/reopen`). There is no on-screen Tasks page or utility-bar Tasks drawer yet.
- Note: the **My tasks** section on **Today** is the existing BDA company queue (companies to check, email, and call), not the new follow-up tasks list. Due tasks do not yet appear inside **Start my day**.

### Step by step

1. Through the server API, a Manager can list tasks in a project (`all`, `open`, `overdue`, `today`, `upcoming`, or `done`), filter by team member, and see open tasks whose owner was removed (`Owner removed`).
2. A Manager can create a task for themselves or assign it to any active member of that project, optionally linked to a company.
3. A Manager can edit, complete, reopen, or delete any task in the project.

### What you cannot do

- You cannot view, create, or check off these follow-up tasks on screen yet.
- You cannot assign a task to someone who does not belong to that project or to a removed account.
- You cannot create or edit tasks in **View as** or on an archived project.

## 8. Monthly revenue target

### What it is for

Lets Managers set a monthly won-revenue goal per project and currency, and compare actual won revenue and expected open-deal revenue against it.

### Where to find it

- **On screen today:** **Settings → Weekly targets** lets you edit the eight weekly activity targets for each project. **Companies → Summary** and **Pipeline** show **Monthly revenue added**, **Lost this month**, and **Recurring now**.
- **Server-only today:** saving monthly revenue targets (`GET`/`PUT /api/projects/:projectId/scorecard/revenue-targets`) and reading expected weighted (`Likely` 70%, `Possible` 40%, `Long shot` 10%) and unweighted open-deal revenue on `GET /api/projects/:projectId/scorecard` are live on the server API, but are not yet displayed in **Settings → Weekly targets** or the scorecard strip.

### Step by step

1. To edit the eight weekly activity targets today, open **Settings → Weekly targets** (or click **Edit targets** in the expanded scorecard on **Companies** or **Pipeline**), adjust the numbers, and save.
2. To review monthly won revenue today, open **Companies → Summary** or **Pipeline** and check **Monthly revenue added**.
3. Monthly revenue targets per `YYYY-MM` month and currency can be read and saved via the server API until the screen controls are added.

### What you cannot do

- You cannot enter a monthly revenue target or view expected weighted/unweighted revenue on screen yet.
- You cannot edit targets in **View as** or on an archived project.

## 9. Assistant numbers questions, Start my day warnings, and Ctrl+K filters

### What it is for

Lets you ask **Ask IMT** factual questions about pipeline counts, scorecard numbers, campaigns, sequences, and revenue; shows ranked morning warnings in **Start my day**; and lets you type plain-English company filters into `Ctrl+K`.

### Where to find it

- **Ask IMT** & **Start my day:** click **Assistant** in the bottom-right corner on any active project page.
- **Plain-English filters:** click **Search or jump to…** in the top bar or press `Ctrl+K` (`⌘+K` on Mac).
- **Manual filter bar:** **Companies → Filters** (includes the new **Channel**, **Email address**, and **Calls** overdue filters).

### Step by step

1. Click **Assistant** in the bottom-right corner. On the **Start my day** tab (which uses no AI), review your Manager warnings in priority order:
   - Companies waiting for a Sales person
   - Unanswered replies in **Inbox**
   - Inquiries waiting more than 4 working hours
   - Paused mailboxes
   - Stalled booked calls or proposals (no call, email, reply, or note for 7 days)
   - Reply rate down by more than 30% compared with the prior 4 weeks (when at least 20 companies were emailed)
   - Companies with no person assigned
   - The BDA with the most companies waiting to be checked
2. Switch to **Ask IMT** (when Assistant chat is enabled and tested in **Settings**) and ask a numbers question, such as:
   - `"How many companies are in each stage by brand?"`
   - `"Show this week's scorecard against targets"`
   - `"How did our campaigns perform in the last 30 days?"`
   - `"Compare our active sequences"`
   - `"What revenue did we win this month?"`
3. Press `Ctrl+K` (`⌘+K` on Mac) from any project page and type a plain filter, such as `qualified uae no email` or `overdue calls mine`.
4. Check the preview chips under **Show filtered companies**. Any words IMT did not recognise appear below as **Not understood: ...** and are ignored.
5. Press `Enter` or click **Show filtered companies** to open **Companies** with those exact filters applied. Remove any chip to widen the list, or click **Export → Current filter** to export the filtered rows.

### What you cannot do

- **Ask IMT** requires Assistant chat to be enabled and tested by a Manager in **Settings**. Without that, only **Start my day** is available.
- **Ask IMT** never sends teammates' real names to the AI provider (it uses labels like `you`, `nobody`, or `Person 1`) and never changes records.
- Campaign and sequence metrics look back at most 90 days.
- `Ctrl+K` filters use fixed rules, not AI; it does not filter by free-text notes or deal values.
- **Assistant** is hidden on archived projects, and **Ask IMT** cannot send messages while in **View as**.

## 10. Assignment rules with preview

### What it is for

Automatically assigns new companies to the right person (or the person with the fewest open checks in a chosen group) based on country, industry, lane, channel, campaign, service fit, brand, or inquiry flag.

### Where to find it

- **Automatic assignment is already live:** whenever a new company enters a project without a chosen owner (manual add, inquiry, Chrome extension, CSV/XLSX import without "share evenly", online search, accepted signal, hosted campaign form, or website form), IMT checks the project's enabled rules in order and assigns it using the first match.
- **Setup screen is not yet linked in the sidebar:** the rules screen (`AssignRules`) and its Manager-only server routes (`/api/projects/:projectId/assignment-rules`, `/reorder`, `/test`, `/preview`, `/apply`) are built, but no sidebar or Settings link opens the screen yet.

### Step by step

1. Once rules are saved for a project, new unassigned companies are assigned automatically on creation. Inactive or unassigned team members are skipped and the next matching rule runs.
2. Through the server API, a Manager can create, edit, enable/disable, reorder, and delete rules, test a sample company against the rules, preview which existing unassigned companies would be assigned, and confirm applying them (`confirm: true` with the preview fingerprint).

### What you cannot do

- You cannot open the Assignment rules page from the sidebar or Settings menu yet.
- Applying rules never reassigns a company that already has an owner.
- Rules only assign to active BDAs or Managers in that project (never to Sales or removed accounts).
- You cannot create, edit, or apply rules in **View as** or on an archived project.

## 11. Duplicate review and merge

### What it is for

Finds companies that look like the same business (same website domain, same name, same business email domain, same phone number, or very similar name in the same country), warns when a domain already exists in another project, and merges two records into one without losing history.

### Where to find it

- **Server-only today:** duplicate listing, `Different companies` / `Decide later` decisions, cross-project domain check, merge preview, and merge confirmation (`/api/projects/:projectId/duplicates*`) are built, and the **Possible duplicates** screen (`Duplicates`) exists in code, but it is not yet linked in the sidebar.
- Note: the cross-project `Also in <Project>` tag is also not yet shown on the **Companies** list, import preview, or company page.

### Step by step

1. Through the server API, a Manager can fetch possible duplicate pairs in a project, mark a pair as **Different** or **Later**, or request a **merge preview** choosing which company to keep (the older company by default).
2. Review the field-by-field choices (name, website, country, city, industry, employees, brand, contact details) and confirm the merge (`confirm: true`).
3. IMT moves contacts, emails, replies, calls, comments, company DNA, qualification history, stage history, hand-off, deal, tasks, and submissions onto the surviving company in one transaction, keeps all email suppressions intact, and logs the merge in Audit history.

### What you cannot do

- You cannot open the **Possible duplicates** screen from the sidebar yet.
- Merging respects a fixed brand (after a company's first email) and locked contacts (before a company is qualified).
- You cannot merge records in **View as** or on an archived project.

## 12. Inbound escalation and repeat contact

### What it is for

Makes sure companies that came to you do not wait too long without a first response, and alerts the owner right away if an existing company fills in a form again.

### Where to find it

- **Live automatically today:**
  - Every few minutes, IMT checks all `They came to us` companies. If one has waited at least 4 working hours with no action (no stage move past `New`/`Assigned`, no check, no call, no email, no follow-up comment), IMT sends one bell alert to active Managers: `Inquiry waiting over 4 working hours without action (<wait>).`
  - If an existing company submits a hosted campaign form or website form again, IMT sends a bell alert straight to its owner (Sales owner if handed over, otherwise the assigned BDA/Manager, otherwise active Managers; for archived companies, active Managers): `Contacted us again via <Campaign>.`
  - Overdue inquiries also appear in your **Start my day** Manager warnings.
- **Not yet linked in the sidebar:** the **Inquiries inbox** screen (`InquiriesInbox` grouping into **New**, **Waiting for a check**, **Overdue**, and **Contacted us again**) and its API (`/api/projects/:projectId/inquiries`) are built, but the screen is not yet linked in the sidebar, and the `Contacted us again` badge is not yet displayed on the **Companies** list or company page.

### Step by step

1. Watch your top-bar **Notifications** bell and **Start my day** drawer for overdue inquiry alerts and repeat-contact alerts.
2. Click the alert or open the company directly to assign an owner, run a check, or reply.
3. Through the server API, a Manager can also read `GET /api/projects/:projectId/inquiries` or trigger `POST /api/projects/:projectId/inquiries/escalate`.

### What you cannot do

- You cannot open the **Inquiries inbox** screen from the sidebar yet, and the `Contacted us again` badge does not yet appear on the company page or **Companies** table.
- Escalation sends only one alert per overdue inquiry (it does not spam repeated alerts).
- Archived projects are skipped automatically.

## 13. Website form with UTM

### What it is for

Lets your own website contact form send inquiries straight into IMT while recording marketing tags (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`).

### Where to find it

- **Live today on hosted campaign forms (`/c/:token`):** UTM tags in the campaign link URL are captured automatically when a visitor submits the form.
- **Live on the server for embeddable website forms:** Manager routes (`/api/projects/:projectId/website-forms*`) and the public form endpoint (`POST /f/:signedToken`) are active. The **Website forms** setup screen (`WebsiteForms`) exists in code, but is not yet linked from **Campaigns** or **Settings**. UTM tags are stored on the company and submission record, though the company page's intake panel does not display them yet.

### Step by step

1. For hosted campaign forms, add standard UTM query parameters to your copied campaign link (for example `?utm_source=linkedin&utm_campaign=spring`). Visitors who submit the form create a `New` company marked **They came to us** (or log a repeat submission if the company already exists) with those UTM tags saved.
2. For embeddable website forms, a Manager can create a form via the server API, fetch its HTML snippet (including the hidden spam trap field and consent checkbox), restrict allowed website origins, set a daily limit, or rotate its token.

### What you cannot do

- You cannot open the **Website forms** management screen from the sidebar or **Campaigns** page yet, and UTM tags are not shown on screen on the company page yet.
- A repeat form submission never overwrites details on an existing company.
- Public submissions require consent, enforce rate and daily limits, and never expose whether a company was new, a repeat, or dropped as spam.
- You cannot create, edit, delete, or rotate website forms in **View as** or on an archived project.

## 14. "Do our checks find good customers?" report

### What it is for

Checks whether companies with higher fit scores actually turn into qualified leads, replies, positive replies, booked calls, won deals, and revenue — broken down by score band, training version, service, source, and month.

### Where to find it

- **Server-only today:** the Manager-only endpoint `GET /api/projects/:projectId/reports/check-outcomes` and the `CheckOutcomes` page component exist in code, but the page is not yet linked in the sidebar.

### Step by step

1. Through the server API, request `GET /api/projects/:projectId/reports/check-outcomes`.
2. Review each section (**Score band**: `0–49`, `50–59`, `60–79`, `80–100`; **Training version**; **Service**; **Source**; **Month**).
3. Companies checked fewer than 30 days ago are listed separately under **Too new** so fresh checks do not drag down conversion rates.
4. Any group with fewer than 10 mature checked companies is flagged as **Too few to tell**. Every percentage includes the raw `(count/checked)` figures behind it.

### What you cannot do

- You cannot open this report from the sidebar yet.
- You cannot use this report to edit scores, stages, or training rules (it is read-only).

## 15. Prepare for this call and Why contact this company now? briefs

### What it is for

Gives you a short, cited one-company brief before a booked call (**Prepare for this call**) or before reaching out to an early-stage company (**Why contact this company now?**). Every bullet cites its IMT source (`[Source]`) and any unsupported bullet is dropped before you see it.

### Where to find it

- **Prepare for this call:**
  - **Sales leads:** on any row with a booked call (**Prepare for this call** button).
  - **Calls:** on any row at stage `Call booked`.
  - **Company page:** inside the **More company actions** menu when the company is at stage `Call booked`.
  - **Ask IMT:** type `Prepare for this call` (while on a company page) or `Prepare for this call with Pinecrest Machinery`.
- **Why contact this company now?:**
  - **Companies:** row **Actions** menu on an unarchived company at `New`, `Assigned`, or `Qualified`.
  - **Company page:** inside **More company actions** on an unarchived company at `New`, `Assigned`, or `Qualified`.
  - **Ask IMT:** type `Why contact this company now?` (while on that company page).

### Step by step

1. Make sure Assistant chat is enabled and tested in **Settings**.
2. Click **Prepare for this call** (or **Why contact this company now?**) on a matching company.
3. The **Ask IMT** drawer opens in a fresh conversation and returns a structured card:
   - **Prepare for this call** covers: *Who they are*, *Qualification*, *What happened so far*, *Hand-off*, *Deal*, *Open questions*, *Three questions to ask*, and *Possible objections and answers*.
   - **Why contact this company now?** covers: *Why it fits*, *Why now*, *What is missing*, *Next step*, and *Question to investigate*.
4. Click **Copy brief** to copy the plain text to your clipboard (the button changes to **Copied**).

### What you cannot do

- Briefs never send contact names, contact emails, phone numbers, teammates' names, full email bodies, private notes (notes containing the word `private`), comments, tasks, or other companies to the AI provider.
- **Why contact this company now?** is refused for companies already past `Qualified` (for example `Contacted` or `Replied`) or archived.
- Briefs currently include closed deal terms and `sales_next_step`, but do not yet include open deal forecast numbers (`expected_value`, `expected_close_date`, `confidence`).
- You cannot generate a brief while using **View as** or inside an archived project.

---

# Chapter 2: BDA

As a **BDA** (`researcher`), you work only in projects assigned to you. You find companies, check company DNA, qualify leads, send emails, log BDA calls, answer replies, and hand interested companies to Sales.

## 1. The new look

### What it is for

Keeps your own companies first, shows every company's progress along **Path**, and lets you inspect the **Pipeline** board quickly.

### Where to find it

- **Sidebar:** `Workspace` (**Today**, **Projects**, **Settings** — account security only), `Project` (**Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Training**), and `More` (**Overview**, **Review queue**, **Research log**).
- **Companies:** opens on **Mine** by default. Use the **Company view** picker to switch between **Mine**, **All companies**, and **Unassigned**.
- **Company page:** six key fields in the header, horizontal **Path**, and collapsible **Guidance**.
- **Pipeline:** **Kanban** and **Table** tabs.
- **Bottom-right utility bar:** **Assistant** button on active assigned projects.

### Step by step

1. Open **Companies**. Your view starts on **Mine**. Switch to **Unassigned** to pick up new work using **Take it** in a row's **Actions** menu.
2. Open **Summary** on **Companies** to check the weekly scorecard, monthly revenue strip, and stage counts.
3. Open a company such as **Pinecrest Machinery**. Use **Path** and **Mark as current stage** for allowed stage moves, or open **Guidance** to see the next step.
4. Open **Pipeline** to scan **Kanban** columns or switch to **Table**.
5. Click **Assistant** in the bottom-right corner when you want **Start my day** or **Ask IMT**.

### What you cannot do

- You cannot open unassigned projects (they appear as not found).
- You cannot see **Sales leads**, **Mailbox**, or workspace admin sections in **Settings**.
- You cannot drag Kanban cards to move stages.
- You cannot use **View as** (Manager only).
- You cannot assign a company to another teammate (you can only **Take it** when unassigned or release your own).
- You cannot make changes or open **Assistant** in an archived project.

## 2. Unsubscribe handling and alerts

### What it is for

Protects recipients automatically when they reply asking to stop emails, and sends you bell reminders when your own callbacks or calls need attention.

### Where to find it

- **Project → Inbox** to read matched replies and possible unsubscribe suggestions.
- Top-bar **Notifications** bell for alerts on companies you own.

### Step by step

1. When a recipient clearly replies asking to stop emails, IMT blocks their address automatically, stops active sequences for them, and sends you a bell alert if you own the company: `<Company>: asked not to be emailed again. Further emails are blocked.`
2. If **Inbox** shows `Possible unsubscribe mention — review in Inbox before blocking.`, read the reply yourself. If they really want off your list, click **Unsubscribe** to confirm the block.
3. Watch your **Notifications** bell for `BDA callback due now` (fires at 09:00 on your callback date) and `Booked call starting in 15 minutes` (if you own a booked call).

### What you cannot do

- You cannot click **Remove this block** on an automatic reply block. Only a **Manager** can undo an automatic block.
- You cannot open **Settings → Real-time alert webhooks** or change bell/webhook settings.
- You cannot send emails or confirm unsubscribes on an archived project.

## 3. Calendar invite files

### What it is for

Lets the owner of a booked Sales call download a standard `.ics` calendar file.

### Where to find it

- On screen, the **Add to calendar** button appears only on **Sales leads → Call booked**, which is a Manager and Sales page.
- On the server, `GET /api/projects/:projectId/sales/calls/:callId/invite.ics` allows a BDA who is the owner of that lead or call to download it, though there is no button for it on the company page or **Calls** page today.

### Step by step

1. After you hand a company to Sales and a call is booked, you can see the scheduled time and channel on the company's **Overview** tab inside the **Sales** panel.
2. If you need a calendar invite for a call on a company you own, ask Sales or a Manager to share the `.ics` file from **Sales leads → Call booked** (or fetch the `.ics` link directly if you own the lead/call).

### What you cannot do

- You cannot open the **Sales leads** page.
- You cannot download a calendar invite for a company owned by someone else.
- You cannot book, move, or record results for Sales calls.

## 4. Audit and sign-in history

### What it is for

Workspace security log for Managers.

### Where to find it

Not available to BDAs.

### Step by step

No steps for BDAs. Your own sign-ins and key project actions are recorded automatically for Managers to review.

### What you cannot do

- You cannot view **Audit history** or download `audit-history.csv` (Manager only).

## 5. Deal value, close date, confidence, next step, won/lost reasons, and competitor

### What it is for

Lets you see how much revenue your handed-over companies are bringing in, see saved deal details on the **Sales** panel, and keep the agreed next step up to date on companies you own.

### Where to find it

- **On screen today:** **Companies → Summary** and **Pipeline** show **Monthly revenue added**, **Lost this month**, **Recurring now**, weekly **Revenue added** / **Revenue lost**, and the clickable deals drawer. Each handed-over company's **Overview → Sales** panel shows saved expected value, expected close date, and Won/Lost deal values, reasons, and competitor name.
- **Server-only today:** updating `sales_next_step` on a company you own (`PATCH /api/projects/:projectId/leads/:leadId/sales-next-step`) and reading `GET /api/projects/:projectId/sales/reasons-summary` work via the server API while the on-screen forms wait to be added.

### Step by step

1. Open **Companies → Summary** (or **Pipeline**) to check **Monthly revenue added** and weekly **Revenue added** / **Revenue lost**.
2. Click any revenue figure to open the deals drawer and see which companies closed in that period.
3. Open a company you handed to Sales to read its **Sales** panel (expected value, close date, deal value, and Won/Lost reason if recorded).

### What you cannot do

- You cannot edit expected value, expected close date, or confidence (`Only Sales or a Manager can edit open deal fields.`).
- You cannot record Won/Lost deals, schedule Sales calls, or take a Sales hand-off.
- You cannot edit `sales_next_step` on a company owned by another BDA.
- You cannot change anything in an archived project.

## 6. Contacts with buying roles

### What it is for

Stores multiple contacts and their buying roles (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, `Other`) on a company.

### Where to find it

- **On screen today:** **Contacts** section on a company's **Overview** tab (view contacts and erase a contact).
- **Server-only today:** adding manual contacts, editing contact fields, and setting a buying role (`POST`, `PATCH`, `DELETE /api/projects/:projectId/leads/:leadId/contacts`) work via the server API while the on-screen add/edit form waits to be added.

### Step by step

1. Qualify the company first (using **Path** or the qualification decision) to unlock contact emails and phone numbers.
2. Review saved contacts in the **Contacts** panel on the **Overview** tab.
3. Erase a contact if needed; if a contact's email is changed through the API, IMT stops queued sequences for that contact automatically.

### What you cannot do

- You cannot add or edit contacts or choose a buying role on screen yet.
- You cannot see contact emails or phone numbers while a company is in **New**, **Assigned**, or **Not a fit**.
- You cannot edit or erase contacts in an archived project.

## 7. Tasks

### What it is for

Lets you keep personal follow-up tasks linked to companies in your assigned projects.

### Where to find it

- **Server-only today:** `/api/projects/:projectId/my-tasks` and `/api/projects/:projectId/leads/:leadId/tasks`. There is no on-screen Tasks page yet.
- Note: **Today → My tasks** is your BDA company queue (check, email, call), not the new follow-up tasks list.

### Step by step

1. Through the server API, you can create tasks for yourself, list your own tasks (`all`, `open`, `overdue`, `today`, `upcoming`, `done`), read tasks attached to any company in your assigned project, and edit, complete, reopen, or delete your own tasks.

### What you cannot do

- You cannot view or edit these follow-up tasks on screen yet.
- You cannot list, create, edit, complete, or delete another person's tasks.
- You cannot create or change tasks in an archived project or unassigned project.

## 8. Monthly revenue target

### What it is for

Shows project revenue progress alongside weekly activity numbers.

### Where to find it

- **On screen today:** **Companies → Summary** and **Pipeline** (**Monthly revenue added**, **Lost this month**, **Recurring now**).
- **Server-only today:** reading `GET /api/projects/:projectId/scorecard/revenue-targets` and expected revenue totals on `GET /api/projects/:projectId/scorecard`.

### Step by step

1. Open **Companies → Summary** or **Pipeline** to see the weekly scorecard and monthly revenue strip.
2. Click **Monthly revenue added** or weekly **Revenue added** / **Revenue lost** to inspect the deals drawer.

### What you cannot do

- You cannot edit weekly targets or monthly revenue targets (Manager only; the **Edit targets** button is hidden for BDAs).
- Monthly revenue targets and expected weighted revenue are not yet displayed on screen.

## 9. Assistant numbers questions and Ctrl+K filters

### What it is for

Lets you ask **Ask IMT** about pipeline counts, scorecard numbers, campaigns, sequences, and revenue, and filter **Companies** rapidly using plain English in `Ctrl+K`.

### Where to find it

- **Assistant** button in the bottom-right corner on active assigned projects.
- **Search or jump to…** (`Ctrl+K` / `⌘+K`) in the top bar.
- **Companies → Filters** bar (**Channel**, **Email address**, **Calls** overdue).

### Step by step

1. Click **Assistant** to view your BDA **Start my day** list (companies to check, replies, calls due) or switch to **Ask IMT** (when enabled by your Manager).
2. In **Ask IMT**, ask questions like `"How many qualified companies are in each lane?"`, `"Show this week's scorecard"`, `"How did our campaigns perform in the last 30 days?"`, `"Compare our sequence variants"`, or `"What revenue did we win this month?"`.
3. Press `Ctrl+K` (`⌘+K` on Mac), type a filter such as `qualified germany no email` or `mine overdue calls`, check the chips under **Show filtered companies**, and press `Enter`.
4. Notice any unrecognised words listed under **Not understood: ...** (IMT ignores them).

### What you cannot do

- You do not see Manager-only warnings (such as paused mailboxes, slowest BDA, or reply-rate drops) in **Start my day**.
- You cannot enable or configure Assistant chat settings (Manager only).
- **Assistant** is hidden on archived projects.

## 10. Assignment rules with preview

### What it is for

Automatically assigns incoming companies to the right BDA without waiting for manual assignment.

### Where to find it

Runs automatically in the background when new companies are added without a chosen owner.

### Step by step

1. When you add a company, import a file without picking an owner, or a form inquiry arrives, IMT checks the Manager's assignment rules and assigns it automatically if a rule matches.
2. If you are assigned by a rule, the company appears in your **Mine** view and triggers a bell notification.

### What you cannot do

- You cannot view, create, edit, test, preview, or apply assignment rules (Manager only).

## 11. Duplicate review and merge

### What it is for

Helps flag companies that are genuinely different businesses or postpone checking a possible duplicate pair until a Manager decides whether to merge.

### Where to find it

- **Server-only today:** `GET /api/projects/:projectId/duplicates`, `POST /api/projects/:projectId/duplicates/decision`, and `GET /api/projects/:projectId/duplicates/cross-project`. The **Possible duplicates** screen is built in code but not yet linked in the sidebar.

### Step by step

1. Through the server API, a BDA in an assigned project can list possible duplicate pairs, check whether a domain exists in another assigned project, and mark a pair as **Different** or **Later**.
2. Ask a Manager when two records really are the same company and need to be merged.

### What you cannot do

- You cannot open the **Possible duplicates** screen from the sidebar yet.
- You cannot preview or run a merge (Manager only).
- You cannot see unassigned projects in cross-project checks.

## 12. Inbound escalation and repeat contact

### What it is for

Lets you see incoming inquiries and notifies you right away if a company you own submits a form again.

### Where to find it

- **Live today:** **Companies** sorts `They came to us` companies ahead of found companies in the check queues. If a company you own submits a form again, you receive a bell notification (`Contacted us again via <Campaign>.`).
- **Not yet linked in the sidebar:** `GET /api/projects/:projectId/inquiries` is readable by BDAs via the API, while the **Inquiries inbox** screen is not yet linked in the sidebar and the `Contacted us again` badge is not yet rendered on the company page or **Companies** list.

### Step by step

1. Watch your **Notifications** bell for repeat-contact alerts on companies you own.
2. Open the company and check it or follow up within 4 working hours so it does not escalate to a Manager.

### What you cannot do

- You cannot open the **Inquiries inbox** screen from the sidebar yet.
- You cannot trigger manual overdue escalation (Manager only).
- You do not receive the 4-hour overdue escalation bell alerts (those go to Managers).

## 13. Website form with UTM

### What it is for

Captures incoming website and campaign form leads with UTM source tags so they land in your project ready to check.

### Where to find it

New inquiries created by hosted campaign forms (`/c/:token`) or website forms (`/f/:signedToken`) appear in **Companies** marked **They came to us**.

### Step by step

1. Check new **They came to us** companies in **Companies** as usual.
2. If an existing company submits a form again, review the submission note without losing any work already done on that company.

### What you cannot do

- You cannot create, edit, copy snippets for, rotate, or delete website forms (Manager only).
- UTM tags are not yet displayed on screen on the company page.

## 14. "Do our checks find good customers?" report

### What it is for

Manager-only check-quality report.

### Where to find it

Not available to BDAs.

### Step by step

No steps for BDAs.

### What you cannot do

- You cannot view this report (Manager only; the server returns `403`).

## 15. Prepare for this call and Why contact this company now? briefs

### What it is for

Gives you a cited brief before a call (**Prepare for this call**) or a quick summary explaining why an early-stage company is worth contacting now (**Why contact this company now?**).

### Where to find it

- **Why contact this company now?:**
  - **Companies:** row **Actions** menu on an unarchived company at `New`, `Assigned`, or `Qualified`.
  - **Company page:** inside **More company actions** on an unarchived company at `New`, `Assigned`, or `Qualified`.
  - **Ask IMT:** type `Why contact this company now?` while on that company page.
- **Prepare for this call:**
  - **Calls:** on any row at stage `Call booked`.
  - **Company page:** inside **More company actions** when the company is at stage `Call booked`.
  - **Ask IMT:** type `Prepare for this call` while on that company page.

### Step by step

1. Open **Companies**, click the row menu on a `Qualified` company such as **Pinecrest Machinery**, and click **Why contact this company now?**.
2. Read the cited sections (*Why it fits*, *Why now*, *What is missing*, *Next step*, *Question to investigate*) in **Ask IMT**, and click **Copy brief** if you want to paste it into your notes.
3. For a company at `Call booked`, open **Calls** (or **More company actions** on the company page) and click **Prepare for this call**.

### What you cannot do

- You cannot run **Why contact this company now?** on a company that is already at `Contacted`, `Replied`, `Call booked`, `Proposal`, `Won`, `Lost`, `Later`, `Not a fit`, or archived.
- Briefs require Assistant chat to be enabled and tested by a Manager in **Settings**.
- You cannot run briefs in an archived project.

---

# Chapter 3: Sales

As **Sales**, you reach only projects assigned to you and focus on handed-over companies, booked calls, proposals, and closed deals.

## 1. The new look

### What it is for

Gives you a clean workspace focused on **Sales leads**, **Calls**, **Companies**, and **Pipeline**, with the horizontal **Path** on every company page and **Assistant** docked at the bottom right.

### Where to find it

- **Sidebar:** `Workspace` (**Today**, **Projects**, **Settings** — account security only), `Project` (**Sales leads**, **Calls**, **Companies**, **Pipeline**), and `More` (**Overview**, **Campaigns** — read-only).
- **Companies:** opens on **All companies** by default. Use **Company view** to switch between **All companies**, **Mine** (your Sales hand-offs), and **Unassigned**.
- **Company page:** six key fields in the header, horizontal **Path**, collapsible **Guidance**, and the **Sales** panel on the **Overview** tab.
- **Pipeline:** **Kanban** and **Table** tabs.
- **Bottom-right utility bar:** **Assistant** button on active assigned projects.

### Step by step

1. Start on **Today** or **Sales leads** to see new hand-offs and booked calls.
2. Open **Companies** and click **Add companies** if you need **Add an inquiry** or **Add one company**. Click any company to open its record page.
3. On a company page at `Replied` or later, use **Path** if you need to move the company to **Proposal** (click **Proposal**, then **Mark as current stage**). Use the **Sales** panel (or **Sales leads**) to take a lead, **Schedule call**, **Move call**, enter **Call result**, mark **Won** or **Lost**, or set **Later**.
4. Open **Pipeline** to inspect **Kanban** columns or switch to **Table**.
5. Click **Assistant** in the bottom-right corner on any active assigned project to open **Start my day** or **Ask IMT**.

### What you cannot do

- You cannot open unassigned projects (they appear as not found).
- You cannot open **Inbox**, **Sequences**, **Signals**, **Training**, **Review queue**, **Mailbox**, **Research log**, or workspace admin settings.
- On **Companies**, you cannot **Upload a database**, **Find online**, **Archive**, **Export**, assign BDAs, run AI qualification, or delete companies.
- On a company page, **Create email**, **Run AI qualification**, and the **More company actions** menu are hidden. (You can still send a video reply after hand-off at `Replied` or later from the Outreach tab.)
- On **Path**, you cannot move a company before `Replied`, and you cannot set `Qualified`, `Not a fit`, `Call booked`, `Won`, `Lost`, or `Later` from the Path bar.
- You cannot drag Kanban cards to move stages.
- You cannot use **View as** (Manager only).
- You cannot make changes or open **Assistant** in an archived project.

## 2. Unsubscribe handling and alerts

### What it is for

Alerts you when a new Sales hand-off has waited more than 2 working hours without being taken or when one of your booked calls starts in 15 minutes.

### Where to find it

Top-bar **Notifications** bell.

### Step by step

1. Check the **Notifications** bell for:
   - `Sales hand-off waiting over 2 working hours` (sent to Managers and project Sales when a hand-off has not been taken).
   - `Booked call starting in 15 minutes` (sent to your bell 15 minutes before a booked call, or right away if booked less than 15 minutes ahead).
2. Click an alert to jump straight to the company or **Sales leads**.

### What you cannot do

- You cannot open **Inbox**, confirm unsubscribes, or click **Remove this block**.
- You cannot open **Settings → Real-time alert webhooks** or change bell/webhook settings.

## 3. Calendar invite files

### What it is for

Downloads a standard `.ics` calendar file for any booked Sales call in your assigned project.

### Where to find it

**Project → Sales leads → Call booked** tab (**Add to calendar** button).

### Step by step

1. Open **Sales leads** and select the **Call booked** tab.
2. Click **Add to calendar** on a booked call (for example, **Pinecrest Machinery**).
3. Open `call-<id>.ics` in Outlook, Google Calendar, or Apple Calendar. It adds a 30-minute UTC event (`Call with Pinecrest Machinery`) with the channel (Phone or Video meeting) and a link back to the company in IMT.
4. If you reschedule using **Move call**, click **Add to calendar** again so your calendar updates the existing event (`SEQUENCE` increments on the same ID). If you book a fresh call after **No answer**, it creates a separate new event.

### What you cannot do

- Calendar invites never include personal contact emails or phone numbers.
- You cannot download an invite for a completed, missed, or cancelled call.
- There is no **Add to calendar** button on the company page's **Sales** panel or on the **Calls** page today.

## 4. Audit and sign-in history

### What it is for

Workspace security log for Managers.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot view **Audit history** or download `audit-history.csv` (Manager only).

## 5. Deal value, close date, confidence, next step, won/lost reasons, and competitor

### What it is for

Lets you record call outcomes and Won/Lost deals, view saved expected value and close dates on the **Sales** panel, and track monthly revenue totals.

### Where to find it

- **On screen today:** **Sales leads** and each company's **Overview → Sales** panel (**Schedule call**, **Move call**, **Call result**, **Won**, **Lost**, **Later**). **Companies → Summary** and **Pipeline** show **Monthly revenue added**, **Lost this month**, **Recurring now**, weekly **Revenue added** / **Revenue lost**, and the clickable deals drawer.
- **Server-only today:** editing open deal fields (`expected_value`, `expected_currency`, `expected_close_date`, `confidence`, `sales_next_step`), sending structured Won/Lost `reason_code` and `competitor_name`, and reading `GET /api/projects/:projectId/sales/reasons-summary` work via the server API while the on-screen edit forms wait to be added.

### Step by step

1. Open **Sales leads** (or a company's **Overview → Sales** panel) and click **Take it** on an unassigned hand-off.
2. Use **Schedule call** (inside working hours) and **Call result** to log outcomes, or click **Won** / **Lost** to record the closed deal (plan, setup fee, monthly value, minimum term, currency, or lost note).
3. Check **Companies → Summary** or **Pipeline** to see **Monthly revenue added** and click any amount to open the deals drawer.

### What you cannot do

- On screen today, the **Won**, **Lost**, and **Call result** dialogs do not yet include dropdowns for structured Won/Lost reason codes or a competitor name box, and there is no on-screen form for expected value, close date, confidence, or next step yet.
- You cannot reassign a Sales hand-off to another Sales person (only a Manager can change Sales ownership) or edit a hand-off owned by another Sales person.
- You cannot edit deals or open deal fields in an archived project.

## 6. Contacts with buying roles

### What it is for

Lets you view unlocked contacts on qualified companies so you know who you are speaking with.

### Where to find it

**Contacts** section on a company's **Overview** tab.

### Step by step

1. Open a handed-over company and scroll to **Contacts** on the **Overview** tab to view its saved contacts.

### What you cannot do

- You cannot add, edit, set buying roles on, or delete contacts (`Sales cannot do this.`). Ask a BDA or Manager to update contacts.
- You cannot see contact emails or phone numbers on companies still in **New**, **Assigned**, or **Not a fit**.

## 7. Tasks

### What it is for

Lets you keep personal follow-up tasks linked to companies in your assigned projects.

### Where to find it

- **Server-only today:** `/api/projects/:projectId/my-tasks` and `/api/projects/:projectId/leads/:leadId/tasks`. There is no on-screen Tasks page yet.

### Step by step

1. Through the server API, you can create tasks for yourself, list your own tasks (`all`, `open`, `overdue`, `today`, `upcoming`, `done`), read tasks on any company in your assigned project, and edit, complete, reopen, or delete your own tasks.

### What you cannot do

- You cannot view or edit these follow-up tasks on screen yet.
- You cannot list, create, edit, complete, or delete another person's tasks.
- You cannot create or edit tasks in an archived project or unassigned project.

## 8. Monthly revenue target

### What it is for

Shows project monthly won revenue alongside weekly activity numbers.

### Where to find it

- **On screen today:** **Companies → Summary** and **Pipeline** (**Monthly revenue added**, **Lost this month**, **Recurring now**).
- **Server-only today:** reading `GET /api/projects/:projectId/scorecard/revenue-targets` and expected revenue totals on `GET /api/projects/:projectId/scorecard`.

### Step by step

1. Open **Companies → Summary** or **Pipeline** to see **Monthly revenue added** and click any revenue figure to open the deals drawer.

### What you cannot do

- You cannot edit weekly targets or monthly revenue targets (Manager only).
- Monthly revenue targets and expected weighted revenue are not yet displayed on screen.

## 9. Assistant numbers questions and Ctrl+K filters

### What it is for

Lets you ask **Ask IMT** about your Sales hand-offs, scorecard, and revenue, and jump to filtered companies using plain English in `Ctrl+K`.

### Where to find it

- **Assistant** button in the bottom-right corner on active assigned projects.
- **Search or jump to…** (`Ctrl+K` / `⌘+K`) in the top bar.
- **Companies → Filters** bar.

### Step by step

1. Click **Assistant** to check your Sales **Start my day** list (booked calls, waiting hand-offs, stalled offers) or switch to **Ask IMT** (when enabled by your Manager).
2. In **Ask IMT**, ask questions like `"How many hand-offs are in each stage?"`, `"Show this week's scorecard"`, or `"What revenue did we win this month?"`.
3. Press `Ctrl+K` (`⌘+K` on Mac) and type a filter such as `mine proposal` or `overdue calls`. For Sales, `mine` filters by your **Sales owner** hand-offs and `overdue calls` matches your overdue booked Sales calls.
4. Check the preview chips under **Show filtered companies** (any unrecognised words appear under **Not understood: ...**) and press `Enter`.

### What you cannot do

- In **Ask IMT**, Sales cannot view campaign results or sequence results, and pipeline numbers show hand-offs only (not early-stage BDA lists).
- You cannot enable or configure Assistant chat settings (Manager only).
- **Assistant** is hidden on archived projects.

## 10. Assignment rules with preview

### What it is for

Routes new companies to BDAs automatically when they enter a project.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales. Assignment rules only assign BDA/Manager ownership, never Sales ownership.

### What you cannot do

- You cannot view, edit, test, preview, or apply assignment rules (Manager only).

## 11. Duplicate review and merge

### What it is for

Keeps project company lists clean before outreach.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot view duplicate pairs, record duplicate decisions, run cross-project duplicate checks, or merge records (`Sales cannot do this.`).

## 12. Inbound escalation and repeat contact

### What it is for

Notifies you right away if a company handed over to you submits a campaign or website form again.

### Where to find it

Top-bar **Notifications** bell.

### Step by step

1. If a company you own in Sales submits a form again, IMT sends you a bell alert: `Contacted us again via <Campaign>.`
2. Open the company to follow up before your next call or offer.

### What you cannot do

- You cannot open the **Inquiries inbox** or trigger escalation (`Sales cannot do this.`).
- You do not receive the 4-hour overdue BDA inquiry escalation alerts (those go to Managers).

## 13. Website form with UTM

### What it is for

Brings website form leads into IMT with campaign UTM tags.

### Where to find it

Not available to Sales for setup.

### Step by step

No setup steps for Sales. When a website inquiry is qualified and handed over to you, it appears in **Sales leads** like any other hand-off.

### What you cannot do

- You cannot create, edit, copy snippets for, rotate, or delete website forms (`Sales cannot do this.`).

## 14. "Do our checks find good customers?" report

### What it is for

Manager-only report on how well BDA checks predict won deals.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot view this report (`Sales cannot do this.`).

## 15. Prepare for this call and Why contact this company now? briefs

### What it is for

Gives you a short, cited brief before a booked call (**Prepare for this call**) covering who the company is, why they qualified, what happened before hand-off, deal notes, three questions to ask, and likely objections.

### Where to find it

- **Sales leads:** on any row with a booked call (**Prepare for this call** button).
- **Calls:** on any row at stage `Call booked` (**Prepare for this call** button).
- **Ask IMT:** open **Assistant** and type `Prepare for this call` (while on a company page) or `Prepare for this call with Pinecrest Machinery`.

### Step by step

1. Open **Sales leads** (or **Calls**) and find a company with a booked call, such as **Pinecrest Machinery**.
2. Click **Prepare for this call**.
3. Read the cited card in **Ask IMT** (*Who they are*, *Qualification*, *What happened so far*, *Hand-off*, *Deal*, *Open questions*, *Three questions to ask*, *Possible objections and answers*).
4. Click **Copy brief** to copy the text to your clipboard (**Copied**).

### What you cannot do

- On the company page itself, the **Prepare for this call** button is currently hidden for Sales (because it sits inside **More company actions**, which is hidden for Sales). Use the button on **Sales leads** or **Calls**, or type `Prepare for this call` in **Ask IMT**.
- You cannot run **Why contact this company now?** (`Only a BDA or Manager can ask why to contact a company.`).
- Briefs require Assistant chat to be enabled and tested by a Manager in **Settings**.
- You cannot run briefs in an archived project.
