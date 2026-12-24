# Innovista Marketing Tool (IMT) — Team Guide Book

Welcome to **Innovista Marketing Tool (IMT)**. This book is your day-to-day manual for finding companies, checking fit, sending careful outreach, managing deals, and using the built-in Assistant.

It is written for all three roles in the sales team — **Manager**, **BDA**, and **Sales** — using exact IMT button and screen names. All company and people names used in examples (**Pinecrest Machinery**, **Harbor Valley Dental**, **Redwood Tooling**, **Maya Patel**, **Samir Khan**, `pinecrest.example`, `harbor.example`) are fictional.

> **Companion guides:** For full step-by-step instructions on every parity feature by role, see the [Parity Team Guide](parity/user-guide.md). For a quick summary of what changed, see the [Release Notes](parity/release-notes.md). For sandbox rollout verification, see the [Parity Sandbox Test Guide](parity/test-guide.md), the [Assistant guides](assistant/user-guide.md), and the [Lead Library guides](lead-library/user-guide.md).

---

## Contents

1. [What IMT is and the 7-step process](#1-what-imt-is-and-the-7-step-process)
2. [Getting around](#2-getting-around)
3. [Manager chapter](#3-manager-chapter)
4. [BDA chapter](#4-bda-chapter)
5. [Sales chapter](#5-sales-chapter)
6. [The assistant](#6-the-assistant)
7. [Safety rules](#7-safety-rules)
8. [Admin: settings, integrations, and one-time upgrade step](#8-admin-settings-integrations-and-one-time-upgrade-step)
9. [Sandbox test checklist](#9-sandbox-test-checklist)
10. [Glossary](#10-glossary)

---

## 1. What IMT is and the 7-step process

IMT is a project-based workspace for lead generation, company research, branded email outreach, Sales hand-offs, and deal tracking.

Every company lives inside one **project**. Team members only see projects assigned to them.

### The three roles

| Role | In IMT | Main focus |
|---|---|---|
| **Manager** | `admin` | Sets up projects, training rules, brands, mailboxes, targets, templates, alerts, and team access. Reaches every project and sees all reports. |
| **BDA** | `researcher` | Finds companies, checks Company DNA, qualifies leads, sends emails, runs follow-up sequences, logs BDA calls, and hands interested companies to Sales. |
| **Sales** | `sales` | Takes Sales hand-offs, books and runs calls, manages open deals and forecasts, sends proposals, records **Won** / **Lost** outcomes, and sends prepared video replies. |

Everyone in an assigned project — including BDAs — can see deal values, monthly revenue targets, and pipeline forecasts.

### The 7-step process

Every company moves through seven clear steps:

1. **Find** — Add a company by hand, upload a database (CSV, TSV, JSON, or XLSX), capture a public job post in **Signals**, receive a **Campaign** or **Website form** inquiry, or discover companies with **Ask IMT**.
2. **Assign** — Give the company to a BDA by hand, share unassigned companies evenly, or let **Assignment rules** route it automatically.
3. **Check** — Build **Company DNA** from public website sources and run qualification against the project's published training rules. A human BDA or Manager makes the final decision: **Qualified** or **Not a fit**.
4. **Choose brand** — Pick which workspace brand will contact the company. Once the first email goes out, that brand is locked to the company.
5. **Contact** — Send a plain-text first email (under 80 words, no links or attachments), schedule follow-ups with **Send later** or **Sequences**, log BDA calls, and answer replies in **Inbox**.
6. **Give to Sales** — When a company shows interest, hand it over with a **Note for Sales**. Queued outreach sequences stop automatically; **Qualified** or **Contacted** companies move to **Replied** (companies already at **Replied** or **Audit sent** keep their stage).
7. **Call and offer** — A Sales person takes the hand-off, books a call, prepares with **Prepare for this call**, updates open **Deals** and **Next step**, moves the company to **Proposal**, and records **Won**, **Lost**, or **Later**.

### One rule sits above everything else

**No email or call goes out before a person checks and qualifies the company.**

While a company is in **New**, **Assigned**, or **Not a fit**, its contact email address and phone number stay locked (`Locked`). Email sending, call logging, and sequences are blocked until a person marks the company **Qualified** on a current check.

### Company stages

Every company has one current stage, shown in its header and **Path**:

`New` → `Assigned` → `Qualified` → `Contacted` → `Replied` → `Audit sent` → `Call booked` → `Proposal` → `Won` / `Lost` / `Later` / `Not a fit`

- Assignment moves a **New** company to **Assigned** automatically. Once a person marks a company **Qualified**, sent emails, logged calls, and replies move it forward automatically (and never leave settled stages: **Not a fit**, **Won**, **Lost**, or **Later**). A reply on an unchecked company never unlocks contact details or advances its stage.
- Only a person can mark a company **Qualified** or **Not a fit** — AI never does this on its own.
- Stage history is append-only. Every manual move records who moved it and why.

---

## 2. Getting around

### Left navigation rail

Click **Collapse navigation** or **Expand navigation** at the top of the left sidebar (or **Open navigation** on phones). The pages of a project are grouped by how often you use them. Click a group name to open or close it. IMT remembers your choice in that browser. **Daily work** and **Find companies** start open.

| Group | Manager sees | BDA sees | Sales sees |
|---|---|---|---|
| **Workspace** | **Today**, **Projects**, **Settings** | **Today**, **Projects**, **Settings** | **Today**, **Projects**, **Settings** |
| **Daily work** | **Companies**, **My tasks**, **Inbox**, **Calls**, **Pipeline**, **Sales leads** | **Companies**, **My tasks**, **Inbox**, **Calls**, **Pipeline** | **Sales leads**, **Calls**, **Companies**, **Pipeline**, **My tasks** |
| **Find companies** | **Lead Library**, **Signals**, **Inquiries** | **Lead Library**, **Signals**, **Inquiries** | – |
| **Outreach** | **Campaigns**, **Sequences**, **Mailbox** | **Campaigns**, **Sequences** | – |
| **Checks and answers** | **Review queue**, **Training**, **Approved answers**, **Do our checks find good customers?** | **Review queue**, **Training**, **Approved answers** | – |
| **Reports and setup** | **Overview**, **Research log**, **Duplicates**, **Assignment rules**, **Website forms** | **Overview**, **Research log**, **Duplicates** | – |
| **More** | – | – | **Overview**, **Campaigns** (read-only), **Approved answers** (read-only) |

### Top bar and quick search (`Ctrl+K`)

Across the top of IMT you will find:
- **Breadcrumb path** showing your current project and screen.
- **Search or jump to…** (`Ctrl+K` or `⌘+K` on Mac) to jump to screens or filter **Companies** in plain English. Type phrases like `qualified uae no email` or `mine overdue calls`. Check the chips under **Show filtered companies** (ignored words appear under **Not understood: …**) and press `Enter`.
- **Analysis running** indicator whenever background checks are running.
- **Notifications** bell for hand-offs, replies, inquiries, callbacks, booked calls, and unsubscribes.
- **View as** menu (Managers only) and your **Account menu**.

### Saved views and filters on Companies

Open **Project → Companies**. Read **Next step** beside the fit score. The line below each company shows its website, days in stage, qualification, contact, service fit and country. Use **Industry / location** in the Company heading to sort. Look below the table for **Summary**, **Archive**, **Export**, **Find contact**, **Needs research** and AI agreement when available for your role.

Choose **Summary → Potential partners** to see companies whose current check found evidence that they sell the same or similar services and matched no other exclusion. Each scores zero and stays out of sales outreach and automatic assignment. The summary counts them separately from **Not a fit**. Use **Export → Potential partners** for a CSV. The **potential_partner** column also appears in the full company export.

The badge appears on the company row and in its record. Confirming **Not a fit** keeps it. The badge disappears when someone marks the company **Qualified**, requests more research or the check becomes outdated. A new check updates the badge.

- Use the view picker between search and **Filters** to switch between **All companies**, **Mine**, **Unassigned**, and your pinned or shared saved views. BDAs start on **Mine** by default.
- Open **Filters** to narrow by stage, channel, email address, overdue calls, or **No activity for** (`7`, `14`, or `30` days).
- In **Filters**, select **Add group** to combine conditions. Choose whether companies match **any** or **all** of the groups, and any or all of the conditions inside each group. For example: Country is UAE or India, and Score is at least 60; or Industry is Real estate, and AI qualification is Qualified. One condition can hold several values. The groups work on top of the other filters, and the count, pages, export and saved views follow them.
- Open **View actions** to **Save as new view**, pick **Columns**, **Pin** or **Unpin** a view at the top, **Save**, **Rename**, **Share with project** (or **Stop sharing** on a shared view), or **Delete** it.
- Only the person who created a private view can **Rename**, **Share with project**, or **Delete** it.

### Pipeline and Kanban board

Open **Project → Pipeline**:
- Below the board or table, read **What moved since Monday** (**New offers**, **Close dates pushed**, **Deals won**, **Deals lost**). Click **New offers** or **Close dates pushed** to filter **Companies** to those records.
- Expand **Forecast · Monthly revenue for this month and next** to compare **Target**, **Won**, **Expected**, **Weighted**, and **No confidence** by currency, plus `No date · N deals outside the forecast`.
- Switch between **Kanban** and **Table**. Each **Kanban** card shows the company name, owner initials, days in stage, fit score, expected monthly value, close date (highlighted if past due), and a **Stalled** badge when inactive.
- Drag a card to an allowed stage or open its card menu and click **Move to…** (or **Move company…** on a deal card) to open **Move \<company\> to…**. Moving backward or to **Not a fit** opens **Move to \<Stage\>** so you can enter a reason (required for **Not a fit**).
- Click **Full screen** on the **Kanban** tab to expand the **Kanban board** to fill the window (and enter browser full screen where allowed) while keeping your current **Filter by owner**, **No activity for**, and **Sort companies** filters; filters and drag and drop work the same as on **Pipeline** (not shown on archived projects; works for all roles including **View as**). Click **Exit full screen**, press `Escape`, or open a company link to return to **Pipeline** with the same filters.

### Company page

Click any company (for example, **Pinecrest Machinery**) to open its record:
- **Header:** company name, website, location, industry, brand and fit score. The row below the next step shows stage history, lane and service or deal details.
- **Path:** horizontal stage bar with **Mark as current stage**, **Move stage back**, and the **Stage history** clock icon. Use **Hide** or **Show guidance** to close or reopen your next step and the **Qualified**, **Owner**, **Brand** and **First email** checklist. Choose **See why** beside the fit score for more detail.
- A Manager or the owning BDA can choose an active brand in the Companies table, checklist or Profile, even before a check. The menu shows available scores and the suggestion. The first email attempt fixes the brand. If there are no active brands, a Manager can choose **Add a brand** to open **Settings → Brands**.
- **Profile tab:** **Company DNA**, **Deal** / **Sales** panel (with inline edits), **Deals** related list, **Contacts** (with buying roles), **Tasks**, and **Where it came from** (source, campaign, and **UTM tags**).
- **Right column & other tabs:** **Activity** timeline in the right column (with **Task**, **Note**, **Email** for BDAs/Managers, and **Call** tabs), plus the **Outreach**, **Qualification** (rule-by-rule evidence), and **Activity** (team comments and chronological timeline) tabs.

### My tasks and the Ask IMT button

The round **Ask IMT** button sits at the bottom right of every active project page, and **My tasks** is an icon in the top bar with a count of tasks that are overdue or due today. Both are hidden on **Projects**, **Settings**, **Setup checklist**, and archived projects.

- Open **Project → My tasks** or click the **My tasks** icon in the top bar to open a short list (**Open My tasks** opens the full page).
- Filter by **Open**, **Overdue**, **Today**, **Upcoming**, **No date**, or **Completed**. Managers can also use the teammate filter (**My tasks**, each active project teammate, or **Owner removed**) and choose **Assigned to** when creating a task.
- Click **Add a task** on **My tasks**, click **New** on a company's **Tasks** list (opening **New task**), or use the inline **Activity → Task** tab, enter a title, optional **Due in your local time (optional)**, and optional **Company (optional)**, then click **Add task**.
- Tick a checkbox to complete a task, untick it to reopen a completed task, or click **Delete** → **Confirm** to delete a task you own (Managers can also complete, reopen, or delete teammates' tasks). Open tasks whose owner left the workspace show an **Owner removed** badge.

### Opening Ask IMT

Click the round **Ask IMT** button at the bottom right of any active project page.
- **Start my day** loads immediately and uses no AI. It lists your top priorities and due tasks (`1 task is due` / `<N> tasks are due` with a **Show** link to **My tasks**).
- **Ask IMT** lets you ask questions, prepare actions with **Confirm** cards, draft emails, and look up **Approved answers**. It uses the **Assistant chat** model chosen under **Models by task** in **Settings → AI → AI provider** (which follows **Workspace default** unless overridden). Chat stays locked until it is unlocked on the server, an OpenAI-compatible AI provider and key are saved, that exact provider, endpoint, and Assistant chat model passes the Assistant AI test, and a Manager turns on **Enable assistant chat** in **Settings → Assistant**.

### Settings menu

Open **Workspace → Settings** for a group overview and any outstanding setup steps. Select a group to open its first section and the section list. Choose **All settings** to return to the group cards. Choosing a section shows only its cards on the right and updates the URL (`#settings?section=<id>`).

- **Groups and sections:**
  - **Your account:** **Password and sign-in**, **Appearance** (**Your view**: light/dark mode and spacing)
  - **Workspace:** **Company profile** (with **Open setup guide** outside **View as**), **Company theme**, **Projects**, **Team**, **Team guide book**
  - **Sales process:** **CRM fields and pipeline**, **Qualification**, **Contact rhythm**, **Company DNA**, **Lists**, **Working hours**, **Targets**, **Weekly audits**, **Alerts**
  - **Email and outreach:** **Mailboxes**, **Brands**, **System email**, **Company videos**, **WhatsApp**, **Website status**
  - **AI:** **AI provider** (with **Models by task**), **Assistant**, **Assistant quality**, **AI service log**, **AI workers**, **Bulk import**, **AI cost**, **Jev**
  - **Lead sources:** **Google Places**, **Hybrid discovery**, **Upwork**, **Chrome extension**
  - **Integrations:** **Calendar**, **Slack**
  - **Security and audit:** **Sign-up domains**, **Audit history**, **Request history**
- **Find a setting:** Type a section name or keyword (such as `logo`, `model`, or `smtp`) in **Find a setting** at the top of the menu to filter the list.
- **Role visibility:** Each role sees only the sections that contain cards available to it. Managers open on **Company profile**. BDAs and Sales open on **Password and sign-in** and see **Your account** (**Password and sign-in**, **Appearance**), **Sales process → CRM fields and pipeline** (**Monday summary email** and read-only **Monthly revenue targets**), **Lead sources → Chrome extension** (when enabled), and — when configured or available — **Email and outreach → Website status** and **Integrations** (**Calendar**, **Slack**). In **View as**, personal integration sections (**Website status**, **Calendar**, **Slack**) and Manager-only self sections (**Workspace → Company theme**, **Audit history**, **Request history**) are hidden.
- **Phone layout:** On narrow screens, the left link list is replaced above the content by a grouped section picker dropdown (below **Find a setting**) instead of a fixed sidebar.

### Page help and action info

Every page, tab, and Settings section includes built-in guidance in plain English:
- **Navigation hints:** Hover over or `Tab` to any sidebar item, sub-page tab, or Settings link (**Open setup guide** in **Workspace → Company profile** and **Workspace → Company profile** in **Workspace → Company theme**; **Audit history** and **Assistant quality** are regular left-menu items) to see a one-line description of what it does. Moving the pointer away, tabbing away, or pressing `Escape` closes it.
- **How this page works:** Click **How this page works** near a page or section heading to expand **What it does**, **How to use it** (3–6 short steps), and a role note for your active role (**Manager note:**, **BDA note:**, or **Sales note:**). When a Manager turns **Team guide book** on (or on the sandbox), it also shows a **Team Guide Book** section link (`Team Guide Book: <section>`) that opens in a new tab, and the **Account menu** shows **Guide book** (or **Testing guides** on the sandbox). When **Team guide book** is off on a non-sandbox install, those links are hidden. The panel starts collapsed by default, closes again when you switch pages or tabs, and closes on `Escape`. It also works in **View as** (showing the viewed role's note).
- **Action info icons (`i`):** Look for the small info button (`i`) beside action buttons and dropdown menu items — including disabled actions and read-only **View as** controls. It sits outside the action button so reading a tip never triggers the action. Hover with a mouse, focus with `Tab`, or tap on a phone or tablet to read the tip. Tapping pins the tip open until you tap it again, tap outside, or press `Escape`.

---

## 3. Manager chapter

As a **Manager**, you reach every project, oversee team performance, set the rules and voice of the workspace, and control safety and integrations. For full step-by-step Manager instructions on every parity feature, see [Chapter 1 of the Parity Team Guide](parity/user-guide.md#chapter-1-manager).

### Projects, team, and targets

- **Projects (`Workspace → Projects`):** Searchable table with **New project** to create a project and row menus for **Open project** and **Delete project…**. Edit project details or click **Archive project** from **Project settings** on **Reports and setup → Overview**; assign team members or **Restore** archived projects in **Workspace → Settings**.
- **Team (`Workspace → Settings`):** Invite teammates, assign projects, change roles, or remove accounts. Removing an account ends its sessions and returns assigned leads to the pool while keeping history. The last active Manager cannot be demoted or removed.
- **Targets (`Settings → Sales process → Targets` and `Settings → Sales process → CRM fields and pipeline`):** Set weekly activity targets and **Monthly revenue targets** per project, month, and currency, then click **Save targets**.
- **Monday summary email (`Settings → Sales process → CRM fields and pipeline`):** Toggle **Monday summary email** on or off to receive Monday 08:00 workspace-time counts and links for all active projects.
- **My tasks (`Project → My tasks` and top bar icon):** Track your own follow-ups, use **Filter by teammate** (**My tasks**, each active project teammate, or **Owner removed**), assign tasks to active project members (**Assigned to**), and complete, reopen, or delete tasks.
- **Pipeline, Deals, and Contacts:** Review **Companies** (saved views and **No activity for** filters) and **Pipeline → Kanban** (**What moved since Monday**, **Forecast · Monthly revenue for this month and next**, and stage moves). On any handed-over company, edit inline **Deal** fields, manage multiple **Deals** with structured **Won** / **Lost** reasons and **Competitor**, reassign Sales hand-offs (which moves open deals owned by the previous Sales person to the new owner), and manage **Contacts** with **Buying role** labels and the right-column **Activity** timeline.

### Training, rule suggestions, Training coach, and Approved answers

- **Training (`Project → Training`):** Upload reference documents (PDF, DOCX, Markdown, text, notes, or web pages), analyze them, edit draft criteria and exclusions, and click **Publish** when ready.
- **Required criteria (`Project → Training`):** Tick the rules every customer must meet, then click **Publish**. IMT won't recommend a company that misses one, however high it scores. A person can still qualify it with a written reason.
- **Rule suggestions:** Review server-computed patterns from won/lost and replied/not-a-fit outcomes, edit or dismiss them, approve batches into one published version, and start project-wide requalification (**Requalify leads**, Manager only — shows the AI token/cost estimate and remaining monthly budget before starting).
- **Training coach (`Project → Training`):** Save any edits first, then expand **Training coach**. Click **Review saved rules**, type a customer description and click **Propose draft rules**, or click **Draft rules from this document with AI** on an uploaded document. Review the **Confirm** card in **Ask IMT** and click **Confirm** to save to your draft rubric. Optional **Must have** flags are for human review only and do not change fit-score weights. Saving a draft never publishes it — click **Publish** separately in **Training**.
- **Approved answers (`Checks and answers → Approved answers`):** Create and maintain Q&A pairs for each active brand (**New answer** / **Edit**). Set status to **Draft**, **Approved**, or **Retired**. Only **Approved** answers on active brands are quoted by **Ask IMT** (with `[Answer #id]` citations). Answers on an archived brand show `Brand archived · not quoted in chat` and can only be retired or moved to an active brand.

### Lead flow: Assignment rules, Duplicates, Inquiries, and Website forms

**Daily share** is off by default. In **Reports and setup → Assignment rules**, a Manager can choose project BDAs, enter a daily total from 1 to 1,000 and optionally limit it to one country. Select **Enable daily share** and **Save daily share**. For 100 companies and two BDAs, each gets 50 if enough are ready. The extra company goes to the person with fewer open companies.

To share unevenly, type a percentage beside each BDA, such as 70 and 30. The total must be 100. The whole day follows the percentages, including later top-ups, and each person gets a fair part of the best companies. **Split evenly** goes back to equal parts. Use **Add group** to share only companies that match your conditions.

At 08:00 workspace time, IMT starts with unassigned New companies that have a current check. It takes Qualified first, then Needs review, highest score first within each group. It skips archived companies, outreach holds and Not a fit. Incoming rules still run first, so leave companies unassigned on import to use Daily share.

The panel shows today’s counts, ready companies and the next run. Confirm **Give out today's share now** to start early. IMT checks every minute from 08:00 until the total is reached or the day ends. Edits keep today’s count. Missed days do not carry over. Each BDA gets one bell update per hand-out. If someone leaves, the remaining BDAs share the work in proportion to their percentages. If nobody is available, Managers get one alert to choose someone else.

- **Assignment rules (`Reports and setup → Assignment rules`):** Build ordered rules matching country, industry, lane, channel, campaign, service fit, brand, or inquiry flag. Select **Add group** to combine more conditions with any or all, as in the Companies filters. New companies have no score yet, so score conditions match when you apply rules to unassigned. Assign matching companies to a specific active BDA/Manager, an even-share BDA group (**Fewest open companies among…**), or **Leave unassigned** (never Sales or removed accounts). Use the test form to check a sample company, then click **Apply rules to unassigned** to preview matches and **Confirm (N)** to apply them. Rules also run automatically whenever an unassigned company arrives. Applying rules never overwrites an existing owner.
- **Duplicates (`Reports and setup → Duplicates`):** Review possible duplicate pairs (same domain, name, email domain, phone, or close name in the same country). Mark pairs **Different companies** or **Decide later**, or click **Same company — merge** to review and merge two records in one transaction.
  - Pre-qualification pairs never reveal locked phone numbers (`Same phone number` is shown instead).
  - If either company already sent an email and locked its brand, that brand is marked `(fixed)` and cannot be switched.
  - Merging keeps all contacts with their true field origins (`Website` vs manual), keeps the surviving company's current video (moving the other video to history), moves all history, DNA, calls, emails, deals, tasks, and submissions, keeps suppressions intact, and logs the merge in **Audit history**.
- **Inquiries (`Find companies → Inquiries`):** Track incoming **They came to us** companies across **New**, **Waiting for a check**, **Overdue**, and **Contacted us again**. If an inquiry waits more than 4 working hours without action, active Managers get one bell alert (`Inquiry waiting over 4 working hours without action`) and see it in **Start my day** (you can also click **Check overdue now**).
- **Website forms (`Reports and setup → Website forms`):** Create forms for your own website, set allowed origins and daily limits, copy the ready-to-paste HTML snippet (with spam trap and required consent checkbox), and use the row menu to **Rotate link** whenever needed. Both website forms and hosted campaign forms (`/c/:token`) capture **UTM tags** (`Source`, `Medium`, `Campaign`, `Content`, `Term`) and show them in **Where it came from**.

### Brand voice kit, templates, sequences, Outbox, and reports

- **Brand voice and proof kit (`Settings → Brands`):** Expand **Voice and proof kit** on any brand. Add **Tone rules**, **Approved proof points** (each requires an internal source note that stays inside IMT and never goes to AI), and **Banned phrases**. Every AI email, sequence, and reply draft removes banned phrases automatically (`Removed banned phrases — …`) and flags unverified numbers (`Verify these numbers before sending — …`).
- **Mailbox signature:** In the mailbox settings, set the From name and choose a signature **Style**: **Plain text**, **Side by side** or **Stacked**. The designed styles take a name, job title, company, phone, website, a PNG or JPEG logo up to 200 KB and up to 3 links. First emails always use the plain text version. The team can see signatures but only a Manager can change them.
- **Templates & snippets (`Project → Sequences → Templates & snippets`):** Click **New template** to create **Draft** templates (`Whole project` or `Only me`), test them with **Preview** against a real company (checking **First-email check**), inspect **Revisions** (`v1`, `v2`, …), and click **Approve** or **Retire**. Editing an **Approved** template automatically saves a new revision. Create shared or personal `/` **Snippets** too.
- **Sequences (`Project → Sequences`):** Build up to 4 steps. On Steps 2–4, set `If no reply` actions: follow-up email, **Create a call task**, **Create a task**, or **Stop sequence**. Steps marked `If no reply` stop and never fire once a reply arrives. Use **Pause** (with optional **Resume on date** and reason) and **Resume early** to pause or restart a single company without affecting others. Activate a sequence with **Review & start** only when the project has a ready mailbox and copy address.
- **Send later & Outbox (`Sequences → Outbox`):** Review queued emails across **Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, and **Cancelled**. Click **Edit / Reschedule** or **Cancel to draft**; for your own **Blocked** or **Cancelled** items, click **Restore draft** to recover the text (only the original sender can restore a blocked or cancelled message to drafts). See [Chapter 7](#7-safety-rules) for AI draft approval and send-time safety rules.
- **Campaigns & Payback (`Project → Campaigns`):** Only Managers create or edit campaigns, set an optional **Actual cost** and **Currency**, and add, update, or remove **Campaign members**. Open any campaign to check **Payback**: **Cost**, **Companies**, **Qualified**, **Replies**, **Wins**, **Revenue won — First-touch** (100% credited to each won company's first campaign), and **Revenue won — Even-split** (split evenly across every campaign a won company belongs to).
- **Email reports (`Sequences → Email reports`):** Compare **Results by template revision**, **Results by sequence step**, and **Best send times (recipient time zone)** (estimated by country; slots below the minimum sample display `too few`). **All emails** shows the project’s overall rates. Open counts are approximate. Open and click rates use only emails sent with counting on (**3 of 12** means 3 of 12 counted emails).
- **Check quality (`Checks and answers → Do our checks find good customers?`):** Inspect how fit scores convert to replies, calls, wins, and revenue by **Score band** (`0–49`, `50–59`, `60–79`, `80–100`), **Training version**, **Service**, **Source**, and **Month**. Companies checked fewer than 30 days ago appear under **Too new**, and groups with fewer than 10 mature companies show **Too few to tell**.

### Monitoring, replies, quality, and audit

- **Inbox (`Project → Inbox`):** Review matched replies and `Possible unsubscribe mention — review in Inbox before blocking.` notes. An opt-out is always honoured, even for archived companies; possible opt-outs on archived companies wait in **Inbox** for a person to confirm. Only a Manager can click **Remove this block** to undo a mistaken automatic reply block (logged in Audit history; never restarts stopped sequences).
- **Deals & hand-offs:** Reassigning a company's Sales hand-off automatically moves open deals owned by the previous Sales person to the new Sales owner.
- **Monitoring & Ask IMT:** Open **Ask IMT → Start my day** for ranked Manager warnings: hand-offs waiting, unanswered replies, overdue inquiries (>4 working hours), paused mailboxes, stalled calls/proposals (7+ days), reply-rate drops (>30% vs prior 4 weeks), unassigned companies, and the BDA with the most checks waiting. Use **Ask IMT** for numbers questions, **Confirm** action cards (including assigning up to 50 unassigned companies, reopening `Not a fit`, and changing campaign status), **Email help** and reply triage, **Find companies like this**, **Fill missing details**, **Prepare for this call**, and **Why contact this company now?** briefs (see [Chapter 6](#6-the-assistant)). Use `Ctrl+K` (`⌘+K` on Mac) for plain-English company filters.
- **Team guide book (`Settings → Team guide book`):** Turn **Show the guide book to everyone signed in** **On** or **Off** for any install (default **Off**; saves immediately and logs in **Audit history**). When **On**, every signed-in Manager, BDA, and Sales user can open the guide book, release notes, and team user guides from **How this page works** and **Guide book** in the **Account menu**. Test guides and sample CSV files stay sandbox-only. On the sandbox, all guides are always available as **Testing guides** even when this switch is **Off**.
- **Alerts & integrations (`Settings`):** Configure **Real-time alert webhooks** per project (6 events; **Booked call starting in 15 minutes** and **BDA callback due now** stay **Bell only**), set up workspace **Calendar** and **Slack** apps, use **Add to calendar** on booked calls, and connect **Company status in Chrome** (see [Chapter 8](#8-admin-settings-integrations-and-one-time-upgrade-step)).
- **Assistant quality (`Settings → Assistant quality`):** Switch between **7**, **30**, and **90** days to view **Questions asked**, **People using it**, **Thumbs up rate**, **AI cost this month**, **By skill** (including failure attribution), **Usage by person**, and **Latest evaluation** (`Passed`, `Failed`, or `Not run`). No private chat text is ever shown.
- **Audit history (`Settings → Audit history`):** Filter workspace actions and sign-in history by **Person**, **Project**, **Action**, and **From** / **To** dates, then click **Filter**, **Reset**, or **Download CSV** (`audit-history.csv`).

---

## 4. BDA chapter

As a **BDA**, you work inside projects assigned to you. Your job is to bring in strong companies, check their Company DNA, qualify them honestly, start conversations, and hand interested prospects to Sales. For full step-by-step BDA instructions on every parity feature, see [Chapter 2 of the Parity Team Guide](parity/user-guide.md#chapter-2-bda).

### Your daily routine

1. Open **Today**. **Start here** shows your first suggestion and counts that open the corresponding queues. **After that** lists more suggestions and due tasks beside **This week** and the scorecard. In **Calls**, **Call now** shows the first due company in the filtered list. **Start the call** opens the outcome form. Dial separately. You can also click **Ask IMT → Start my day** to see your companies to check, replies, calls due, and due tasks (**Show** links to **My tasks**). Manage personal and company follow-ups in **Project → My tasks** or the **My tasks** icon in the top bar.
2. Open **Companies** (starts on **Mine** by default). Switch to **Unassigned** and click **Take it** to claim new companies, filter by **No activity for** 7, 14, or 30 days, and use **View actions** to save, customize **Columns**, **Pin**, or share your own saved views. You can also press `Ctrl+K` (`⌘+K` on Mac) for plain-English filters, or check **Pipeline → Kanban** to move companies across allowed BDA stages.
3. Check **Find companies → Inquiries** so **They came to us** leads are checked within 4 working hours. Watch for **Contacted us again** badges and bell alerts on companies you own, and toggle **Monday summary email** in **Settings → Sales process → CRM fields and pipeline**.

### Finding and enriching companies

- **Add companies:** Add one company, log an inquiry, capture public job posts from Chrome into **Signals**, or click **Upload a database** to import CSV/TSV/JSON/XLSX files (with optional quick-screening and `Also in <Project>` warnings for other projects you can reach). Check **Where it came from** on company pages for captured **UTM tags** from website or campaign forms.
- **Ask IMT prospecting:** Ask **Ask IMT** to `"Find 10 companies like Harbor Valley Dental"` or `"Fill missing details"` for up to 50 companies. Every paid run shows upfront cost estimates and requires **Confirm search** / **Confirm research**, then **Confirm import (N)** or **Confirm updates (N companies, M changes)** with per-company and per-field selection. See [Chapter 6](#6-the-assistant).
- **Duplicates (`Reports and setup → Duplicates`):** Mark unrelated pairs **Different companies** or postpone with **Decide later**. Ask a Manager whenever two real duplicates should be merged.

### Checking Company DNA and qualifying

1. Open an assigned company to check **Company DNA** on **Profile**, and open **Qualification** to gather public website sources and run qualification against the published training rules.
2. When qualifying more than one company at once — from **Companies** (**Run AI qualification**), **Upload a database** (**Qualify imported leads**), **Discover companies** (**Import & qualify (`<N>`)**), or **Signals** (**Accept & qualify selected**) — review the cost confirmation dialog (estimated tokens, estimated USD cost or `Price not set.`, active model, and remaining monthly budget) before clicking **Start checks** (or **Import and start checks** / **Accept and start checks**). When **Email a code before bulk AI runs** is **On** (the default), clicking the start button emails a 6-digit verification code to your own account email via **System email**; enter it in **Verification code** within 10 minutes and click **Verify and start checks**. Checking a single company never needs a code, but runs one at a time per person. Follow progress or stop after the current company in **Analysis running**. BDAs are limited by the workspace **Companies per BDA batch** (default `10`) and **Company checks per BDA per rolling hour** (default `30` across all projects, counting both single checks and companies checked inside batches); ask a Manager for larger batches or project-wide requalification.
3. Click **Why contact this company now?** (below the company’s next step, in the **Companies** row menu, or **Ask IMT**) on any `New`, `Assigned`, or `Qualified` company for a short, cited summary of why it fits and what to check next. Click **Copy brief** if needed.
4. Make the human check decision: mark the company **Qualified** (unlocking contact email and phone numbers) or **Not a fit** (with a required reason).
   - IMT recommends **Qualified** from a fit score of **70**. It shows **Needs review** for **50 to 69**, or when the company misses a rule your Manager marked under **Required criteria**. You can still decide differently, but you must explain why.
   - `Missing evidence could change the decision` usually means IMT could not read the company's website. Open the address yourself. If it is wrong or dead, correct **Website** on the company and check it again. If the company has closed or sits outside your target country, mark it **Not a fit**.
   - `New check disagrees` means a newer check no longer supports a qualified company. Its scheduled mail is paused. The company's BDA or a Manager chooses **Keep qualified** or moves it back.
5. Once qualified, open **Contacts** on the company's **Profile** tab to add or update people — click **New** (opening **New contact**) or **Edit**, or click **View all** to open **All contacts** — and set each person's **Buying role** (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, `Other`). Changing a contact's email stops queued sequences for that contact automatically. Use the right-column **Activity** timeline (`Task`, `Note`, `Email`, `Call`) to review history and log follow-ups directly from the company page.

### Outreach, templates, Send later, and sequences

1. Choose the company's **Brand** before your first email (it locks on the first send attempt).
2. Open the email composer on a qualified company:
   - Click **Templates** to pick a Manager-approved template, or save your own drafts (`Whole project` draft or `Only me` personal template) in **Sequences → Templates & snippets**.
   - Click **Snippet (/)** or type `/` in the editor to insert reusable text blocks.
   - Or open **Ask IMT**, click **+** beside the message box, and click **Draft a first email**, **Draft a reply**, or **Draft a follow-up after a call**, then click **Confirm and open composer**.
   - Under **Company contacts**, tick up to **3 people**, most senior first. Each person gets a separate email, two working hours apart.
3. If AI drafted or improved your message, review it carefully (check any voice kit warning banner for removed banned phrases or flagged numbers) and click **Approve AI draft** before scheduling. Editing an approved AI draft clears approval until you approve it again.
4. Send right away, or click **Send later** to pick a working day and time in the recipient's estimated time zone (`Estimated <time zone>`).
5. Track scheduled emails in **Sequences → Outbox** (**Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, **Cancelled**). Use **Edit / Reschedule**, **Cancel to draft**, or **Restore draft**. To change approved AI copy in **Outbox**, click **Cancel to draft** and approve the revised message in drafts.
6. Enroll qualified companies into active **Sequences**. To pause just one company, click **Pause** (optional **Resume on date** and reason) on the sequence or the company's **Outreach** tab; click **Resume early** to restart it.
7. Check **Sequences → Email reports** to see which template revisions, sequence steps, and estimated send times get the best human replies.

### Replies, calls, practice, and giving to Sales

- **Inbox (`Project → Inbox`):** Answer replies or use **Ask IMT → + → Triage the latest reply** to classify a reply and open the right **Confirm** card. If you see `Possible unsubscribe mention — review in Inbox before blocking.`, read it and click **Unsubscribe** if the person wants to opt out. An opt-out is always honoured, even for archived companies; possible opt-outs on archived companies wait in **Inbox** for a person to confirm.
- **Practice, Ask IMT, & answers:** Ask **Ask IMT** pipeline, scorecard, campaign, sequence, or revenue questions, use **Confirm** cards for allowed BDA actions, and rate answers with thumbs up or down. Click **Practice a call** inside **Ask IMT** on any company page to rehearse privately (only you can see your practice chat), and click **Prepare for this call** on any company with a booked call. Search **Checks and answers → Approved answers** or ask **Ask IMT** `"Find an approved answer about…"` for cited answers.
- **Give to Sales:** When a prospect is ready for Sales, click **Give to Sales** (or ask **Ask IMT** to propose it), enter a clear **Note for Sales**, and confirm. Queued outreach sequences stop automatically; **Qualified** or **Contacted** companies move to **Replied** (companies already at **Replied** or **Audit sent** keep their stage).
- **After hand-off & personal tools:** You can still read all **Deals**, **Pipeline** forecasts, and **Campaigns → Payback**, update **Next step** on companies you own, receive bell reminders (`BDA callback due now`, `Booked call starting in 15 minutes`), and click **Add to calendar** on **Calls** or **Profile → Sales** for a booked call on a company you own. Connect your own **Calendar** sync, **Slack** alerts (`/imt` and DMs), and **Company status in Chrome** in **Settings** (see [Chapter 8](#8-admin-settings-integrations-and-one-time-upgrade-step)).

### What a BDA cannot do

- Reach unassigned projects (they answer `404`), open **Sales leads**, **Mailbox**, **Assignment rules**, **Website forms**, **Do our checks find good customers?**, **Audit history**, **Assistant quality**, or **Real-time alert webhooks**.
- Assign companies to another person, reopen a **Not a fit** company, merge duplicates, create or edit **Campaigns** or manage **Campaign members**, **Approve** / **Retire** templates, edit **Voice and proof kit**, use **Training coach**, edit **Approved answers**, click **Remove this block**, or create/edit/close **Deals** (except **Next step** on your own company).

---

## 5. Sales chapter

As **Sales**, you work inside projects assigned to you. Your sidebar focuses on **Sales leads**, **Calls**, **Companies**, **Pipeline**, and **My tasks**, plus read-only **Overview**, **Campaigns**, and **Approved answers** under **More**. For full step-by-step Sales instructions on every parity feature, see [Chapter 3 of the Parity Team Guide](parity/user-guide.md#chapter-3-sales).

### Taking hand-offs and booking calls

1. Check **Today**, **Sales leads**, **My tasks** (or the **My tasks** icon in the top bar), or **Ask IMT → Start my day** for waiting hand-offs, booked calls, stalled offers, and due tasks. You can also save custom views on **Companies**, use `Ctrl+K` (`⌘+K` on Mac) with filters such as `mine` or `overdue calls`, and toggle **Monday summary email** in **Settings → Sales process → CRM fields and pipeline**.
2. On **Sales leads** (or a company's **Profile → Sales** panel), click **Take** on an unassigned hand-off. Taking is first come, first served.
3. Book a call inside workspace working hours (at most one active booked call per company; calls can be booked only at **Replied**, **Audit sent**, **Call booked**, or **Later** once its return date arrives). Watch your **Notifications** bell (and optional Slack DM) for `Sales hand-off waiting over 2 working hours` and `Booked call starting in 15 minutes`.
4. Click **Add to calendar** on **Sales leads → Call booked**, **Calls**, or the company's **Profile → Sales** panel to download `call-<id>.ics`. If you reschedule with **Move call**, downloading again updates the same calendar event. Or connect automatic one-way calendar sync in **Settings → Calendar**, opt into **Slack** alerts and `/imt`, and connect **Company status in Chrome** (see [Chapter 8](#8-admin-settings-integrations-and-one-time-upgrade-step)).

### Preparing and practising for calls

- Click **Prepare for this call** below the company’s next step, on **Sales leads**, on **Calls**, or by typing `Prepare for this call` in **Ask IMT**. You get a cited brief covering *Who they are*, *Qualification*, *What happened so far*, *Hand-off*, *Deal* (open forecast + closed terms), *Open questions*, *Three questions to ask*, and *Possible objections and answers*. Click **Copy brief** to copy it (**Copied**).
- Click **Practice a call** in **Ask IMT** on any company page to rehearse discovery and objections privately. You can also ask **Ask IMT** Sales numbers questions (hand-offs, scorecard, revenue), use **Confirm** cards for allowed Sales actions, and rate answers with thumbs up or down.
- Browse **More → Approved answers** or ask **Ask IMT** `"Find an approved answer about…"` for approved company responses with `[Answer #id]` citations.
- Check **Contacts** (read-only) for each person's **Buying role**, **Where it came from** for **UTM tags**, **More → Campaigns** (read-only **Campaign members** and **Payback**), and **Activity** to review history or log a **Task**, **Note**, or **Call**.

### Managing deals, proposals, and forecast

1. On a handed-over company's **Profile → Deal** panel, edit **Expected value per month**, **Currency**, **Close date**, **Confidence** (`Likely`, `Possible`, `Long shot`, or `No confidence`), and **Next step** inline.
2. When you send an offer on a company at `Replied` or later, move it to **Proposal** using **Pipeline → Kanban** (drag or open its card menu and click **Move to…** / **Move company…** to open **Move \<company\> to…**), **Path → Mark as current stage**, or a **Confirm** card in **Ask IMT**.
3. To track more than one opportunity for the same customer (such as a renewal or phase 2), scroll to **Deals** and click **New deal**. Enter **Deal name**, **Expected value per month**, **Currency**, **Expected close date**, **Confidence**, and **Next step**.
4. Record outcomes in **Call result**, **Won**, **Lost**, or **Mark won** / **Mark lost** inside **Deals**:
   - Pick a structured **Reason**:
     - **Won:** `Price`, `Speed`, `Quality of proof`, `Relationship`, `Other`
     - **Lost:** `Price`, `Timing`, `Chose a competitor`, `No budget`, `No reply`, `Not a fit`, `Other`
   - Optionally enter **Competitor (optional)** in **Deals** (or **Competitor** in the Sales dialog when `Chose a competitor` is chosen).
   - In the Sales dialog, add a **Deal note** if helpful; in **Deals**, click **Confirm won** or **Confirm lost** to save.
   - Closed deals are protected from accidental overwrites in the legacy Sales dialog (`This opportunity has already closed.`). If a company has multiple deals, close or edit each deal directly inside **Deals**.
5. If a prospect asks to reconnect later, set **Later** with a return date. On that date, the company returns to you automatically (or to **New** if the owner left).
6. Open **Pipeline** to inspect **What moved since Monday** and **Forecast · Monthly revenue for this month and next** (`Likely` 70%, `Possible` 40%, `Long shot` 10%).
7. You can also click **Add companies** on **Companies** to **Add an inquiry** or **Add one company**, and watch for **Contacted us again** bell alerts if one of your handed-over companies submits a form again.

### Company intro videos

Open the company's **Outreach** tab and find **Intro videos**. Managers and BDAs on the project can make and share videos once the company is **Qualified**. Before **Replied**, the company must also meet the minimum video score (70 by default). Sales can make and share videos after hand-off at **Replied** or later. **View as** is read-only.

You'll need a service on the company's brand, a quoted fact from **Company DNA** and the project's **Sender details**. If facts are missing, click **Open Company DNA**. A Manager or the company's BDA can click **Run the DNA check** or **Run again**. Ask a Manager to set up the [sender details and video rules](#sender-details-and-video-rules).

1. Pick one service and click **Write script**. IMT drafts five scenes.
2. Read the **Angle** and each scene. Check the quotes with **View source**. Edit the wording, keep to the number of words shown below the script and click **Save changes**.
3. Click **Approve and make video**. IMT plans the screens and makes the video. Allow up to 15 minutes, plus any time spent **Waiting its turn**. When it says **Ready**, watch it through. Nothing has been sent.
4. Click **Share by private link**, then **Copy**. Copy it now, as the link appears only once. Anyone with the link can watch. **Stop sharing** turns it off. **Make a new link** replaces it. Both stop the old link working, even in emails already sent.
5. To email the video, leave sharing on and click **Use in email**. This replaces the current video reply. IMT must already have sent an introduction to the company's saved email address. Check the recipient and message, then click **Send the video**. Managers and BDAs can edit the email and must keep the link. Sales can send only the prepared reply unchanged.

Changing the company’s stage leaves shared links working. If the stage, score, brand or services change, look under **Other videos** below the services. You can still watch a ready video, **Stop sharing** or **Delete** it.

If you see **Failed**, read the message, correct the problem and click **Try again**. **Write again** replaces the script and video. On a ready video, **Edit script** lets you change the words and approve them again. To remove the ready video and its script, click **Delete** and confirm. All three actions stop sharing.

A Manager sets how long the videos are under **Settings → Video hosts → Length of company videos**: any range from 45 to 120 seconds (60 to 90 by default).

### Prepared video replies

After a company is handed over at `Replied` or later, you can send a prepared video reply from the company's **Outreach** tab or **Ask IMT → + → Draft a reply** (plus **Triage the latest reply**). Click **Confirm and open composer** to review before sending. Approved project templates and shared snippets are read-only for reference; **Sequences**, **Outbox**, and cold outreach emails remain with BDAs and Managers.

### What Sales cannot do

- Open unassigned projects, **Inbox**, **Sequences**, **Outbox**, **Email reports**, **Signals**, **Training**, **Review queue**, **Mailbox**, **Research log**, **Inquiries**, **Duplicates**, **Assignment rules**, **Website forms**, **Do our checks find good customers?**, or workspace admin settings.
- Send cold outreach emails, schedule **Send later**, run qualification checks, edit contacts, assign BDAs, reassign Sales hand-offs/deals to another Sales person, edit another Sales person's open deals, run **Why contact this company now?**, **Find companies like this**, **Fill missing details**, or **Training coach**.

---

## 6. The assistant

Click the round **Ask IMT** button at the bottom right of any active project page.

### Start my day vs Ask IMT

- **Start my day** needs no AI and works whenever a project is active. It shows role-specific priorities plus your overdue and due-today tasks (`Show` links to **My tasks**).
- **Ask IMT** uses your workspace's OpenAI-compatible AI provider and the model set for **Assistant chat** under **Models by task** in **Settings → AI → AI provider** (which follows **Workspace default** unless overridden). Chat stays locked until it is unlocked on the server (`IMT_ASSISTANT_CHAT=1`), an OpenAI-compatible provider and key are saved, that exact provider, endpoint, and Assistant chat model passes the Assistant AI test (`This model has not passed the chat test yet, so chat stays locked.`), and a Manager turns on **Enable assistant chat** in **Settings → Assistant**. See [Models by task](#models-by-task) and the [Assistant Team Guide](assistant/user-guide.md) for the exact unlock steps.

### Suggested here

Above **Start my day**, the **Assistant** panel shows up to 5 ranked suggestions tailored to the page or company you are viewing:

- **List pages vs a company page:** On list pages (**Companies**, **Review queue**, **Pipeline**, **Signals**, **Campaigns**, **Sequences**, **Inbox**, **Calls**, and **My tasks**), the section is titled **Suggested here** and links directly to the page already filtered to the exact counted rows (for example `Past the close date` or `Stalled deals` on **Pipeline**, `Waiting replies` in **Inbox**, or `Missing call outcomes` on **Calls**). On a company page, the title switches to **For \<company\>** and proposes stage-specific next steps (such as assigning a `New` company, running a check, finding a decision-maker, drafting a first email, following up, logging a call outcome, setting a close date, or opening overdue tasks). On **Today**, **Sales leads**, **Overview**, and other views without page-specific queues, it stays hidden because **Start my day** already covers them.
- **Fixed rules, zero AI cost on load:** Every suggestion is computed on the server from existing IMT data using fixed rules and never calls an AI model when a page or company loads.
- **`Uses AI` items call AI only on click:** Suggestions that send a prompt to **Ask IMT** (**Why contact this company now?** and **Prepare for this call**) are tagged **`Uses AI`** with an `i` info icon and call AI only when you click them.
- **Roles, View as, and archived projects:** Suggestions follow your stored role and project membership (Sales never sees BDA/Manager-only actions or **Why contact this company now?**). In **View as**, suggestions reflect the viewed person read-only (`View …` on company pages) with **`Uses AI`** items omitted; archived projects hide the **Assistant** panel (`409` on direct API requests). See the [Assistant Team Guide](assistant/user-guide.md#suggested-here) for examples by page.

### What Ask IMT can do

| Capability | Manager | BDA | Sales |
|---|---|---|---|
| Numbers questions (pipeline, scorecard, revenue) | All project data | All project data | Hand-offs, scorecard, revenue |
| Campaign & sequence numbers | Yes | Yes | No |
| **Confirm** action cards & **Proposed changes** | All allowed actions (incl. assign up to 50, reopen `Not a fit`, campaign status) | Own allowed actions (call, next step, stage, give to Sales, enroll sequence) | Own allowed actions (call, next step, move to `Proposal`, set `Later`) |
| **Email help** (drafts & reply triage) | All drafts + triage | All drafts + triage | Prepared video reply + triage |
| **Prepare for this call** brief | Yes | Yes | Yes |
| **Why contact this company now?** brief | Yes (`New`/`Assigned`/`Qualified`) | Yes (`New`/`Assigned`/`Qualified`) | No |
| **Find companies like this** & **Fill missing details** | Yes | Yes | No |
| **Training coach** (explicit training requests only) | Yes | No | No |
| **Practice a call** (private per user) | No | Yes | Yes |
| **Approved answers** lookup (`[Answer #id]`) | Yes | Yes | Yes |
| Thumbs up / down feedback | Yes | Yes | Yes |

### What the assistant cannot do

- **Never writes without your click.** Every change appears as a **Confirm** card showing `Before → After`. Nothing changes until you click **Confirm**. Cards expire after 15 minutes and stay visible in **Proposed changes**.
- **Never sends emails automatically.** Email drafts always open in the composer (**Confirm and open composer**) so you can review, edit, and send (or approve before **Send later**).
- **Never runs first checks on assistant imports.** **Choose companies to import** imports the companies you tick — it does not run qualification checks automatically.
- **Never changes personal contacts during website research.** **Fill in missing details** only fills company fields (`Website`, `Industry`, `Employees`, `Country`, and `Services` as research evidence).
- **Never hijacks normal questions into Training coach.** **Training coach** runs only when a Manager asks an explicit training, rubric, or rule-drafting request. Normal company and email questions stay on their own skills.
- **Never fabricates citations.** Approved answers are quoted only from **Approved** entries on active brands in the current project with real `[Answer #id]` tags. Forged citations are rejected automatically.
- **Never shares private chats.** Conversations and **Practice a call** threads are private to your account, project, and role. Even Managers cannot read teammates' chats.

### Working with Confirm cards, Find companies, and Fill missing details

1. **Upfront estimates:** Before any paid web search or website research runs, the card shows the provider (**Tavily** or **Google Places**), estimated API credits/requests and USD cost, remaining monthly API cap, **Maximum estimated AI cost** and tokens, and assistant tokens left this month.
2. **Processing controls:** While a search or research card is running, it displays `Processing… Checking for results.` with two buttons:
   - **Check status** — refresh the run's progress immediately.
   - **Stop** — stop any further steps cleanly. Runs also settle cleanly after a server restart.
3. **Choosing what to save:**
   - On **Choose companies to import**, `Already in this project` rows are disabled and `Also in another project you can access` warns you. Tick the rows you want and click **Confirm import (N)**.
   - On **Fill in missing details**, tick whole companies or individual fields (`Field · Empty → New value → Source link`) and click **Confirm updates (N companies, M changes)**.

4. **Expired or unfinished cards:** Select **Prepare updated proposal** or **Try again**. IMT uses today's records and asks you to confirm again. See [Cards and pick lists](assistant/user-guide.md#cards-and-pick-lists).

### Privacy rules for the assistant

IMT strips sensitive data before anything leaves the server to the AI provider:
- **Never sent:** contact names, contact email addresses, phone numbers, teammates' real names (replaced with `you`, `nobody`, `Person 1`), free-text task titles (only the due count is shared), voice-kit internal source notes, deleted comments, cleared notes, closed deal names, or any text containing the word `private` (in notes, call notes, or deal fields).
- **Email and reply text:** Only sent when you explicitly ask to draft or triage that one message — and reply triage strips quoted history, common sign-offs/signatures (including names with accents or titles such as Dr., while keeping booking links usable), mobile footers, and contact details (including personal details in URLs) first.
- **Keep in mind:** Whatever you type into the chat box goes to the AI provider as typed, and public website quotes may still mention names. Do not paste passwords or private customer data into chat.

### Spending limits, monthly budget, and feedback

- **Monthly workspace token budget:** Set by a Manager (default `5,000,000` tokens per UTC month). IMT reserves estimated tokens before each AI call and settles the actual cost afterward.
- **Per-card spending limits:** Each **Fill in missing details** card enforces its own maximum estimated spending limit and shows **Recorded AI cost** once finished. If a run stops partway at its limit, you can still save the selected verified results right away; IMT lists the remaining company IDs with a new estimate so you can ask for and confirm a separate run.
- **No double charges:** Concurrent searches share one durable monthly API cap, failed paid confirmations cannot double-charge on retry, and saving already-paid results still succeeds even if the remaining monthly token budget reaches zero.
- **Per-person pace limits:** One active turn at a time, up to 20 messages per 15 minutes across projects.
- **Rating answers:** Use the thumbs-up or thumbs-down buttons below every **Ask IMT** answer. For thumbs down, choose a reason (**Wrong facts**, **Not useful**, **Too long**, **Unsafe or private**, or **Other**). Ratings feed **Settings → Assistant quality** in aggregate without exposing chat text.

---

## 7. Safety rules

These rules are enforced by the IMT server on every request.

### View as (Manager-only read-only mode)

- Only a Manager can switch **View as** in the top bar to preview what a specific BDA or Sales person sees.
- While **View as** is active, every write action — creating, editing, assigning, moving stages, sending or scheduling email, logging calls, managing tasks, sending **Ask IMT** messages, confirming cards, submitting thumbs feedback, connecting integrations, or downloading `.ics` invites — is blocked (`403`).
- Sensitive Manager and personal integration panels (**Workspace → Company theme**, **Audit history**, **Request history**, **Calendar**, **Slack**, and **Website status** / **Company status in Chrome**) are hidden while **View as** is on.
- Starting and ending **View as** are logged in **Audit history**, and it ends automatically on sign-out.

### Archived projects

- Archiving a project makes it hidden from default lists and strictly read-only. You can still open it to read past records.
- Every write route on an archived project — including creating, editing, reordering, or deleting that project's **DNA questions** — is refused (`409 This project is archived. Restore it first.`).
- No emails, sequences, inbox syncs, alerts, Slack DMs, or calendar syncs run for an archived project. The **My tasks** icon, the round **Ask IMT** button and **Add to calendar** are hidden.
- **One deliberate Manager exception:** Managers may still invite people or update team project membership for an archived project in **Settings**, so the right team is ready before clicking **Restore**.
- Deleting a project is Manager-only, requires typing the exact project name, and first writes a verified database snapshot. Workspace-wide recipient history (deliveries, bounces, suppressions, unsubscribes) stays intact even after a project is deleted.

### Unsubscribe, bounces, and the 3-email workspace limit

- **Unsubscribe links** in every outreach email block that email address across the whole workspace immediately.
- **Automatic reply unsubscribe:** When a matched reply's newly written text clearly asks to stop emails (in English, German, French, or Spanish), IMT blocks that address across the workspace right away, stops active sequences for that address, and notifies the company owner (for active companies). An opt-out is always honoured, even for archived companies (unless a Manager explicitly reversed it); possible opt-outs on archived companies wait in **Inbox** for a person to confirm. Quoted earlier emails, forwarded blocks, IMT footers, and negations (`"Don't unsubscribe me"`) are ignored. Unclear mentions stay in **Inbox** for human review (`Possible unsubscribe mention — review in Inbox before blocking.`).
- **Undoing a mistaken auto-block:** Only a Manager can click **Remove this block** in **Inbox** (audited; never restarts stopped sequences; old replies will not re-block it). Manual **Unsubscribe**, link unsubscribes, and hard bounces cannot be undone with this button.
- **Hard bounces & mailbox health:** Permanent bounces stop sequences for that address, suppress it, and mark the lead **BOUNCED**. A mailbox that exceeds the workspace bounce threshold, or has 3 bounces in its last 20 emails (both numbers can be changed under the sending rules), or that fails SPF/DKIM/DMARC checks, pauses automatically until a Manager resumes it.
- **Who a new email goes to:** IMT fills **To** with the best saved address: a decision-maker whose email is on the company's website or was typed by a person, then the company's general email (greeted as **Hello [company] team**), then another confirmed person, then a decision-maker from an imported list. Other people from an imported list are never chosen for you: they stay in the list with the note **From an imported list, unconfirmed**, and **To** stays empty until you pick someone. A saved draft and a running sequence keep the address they already have.
- **3-email workspace cap:** Individual emails and sequences share a workspace-wide limit of three outreach emails per recipient address — even across different projects or if a company is deleted and re-imported.

### First email rules, brand locks, and AI draft approval

- **First email rules:** A company's very first email must be **plain text**, **under 80 words**, with **no links, no images, no attachments, and no open-tracking pixel**.
- **Email tracking:** Managers choose **Count opens** and **Count link clicks** in **Project settings → Email tracking** (both on by default). Each sequence keeps its own **Count opens**. Tracked links can make cold emails more likely to land in spam, opens are approximate because some mail apps load images by themselves, and plain text emails are never tracked.
- **What happened to an email:** The company’s **Outgoing email history** shows one status per email (**Unsubscribed**, **Bounced**, **Replied**, **Clicked**, **Opened** or **Sent**), with times, counts and the links clicked. Clicks that look like a security scanner are shown as possibly automatic and never counted. Opening or clicking in your own copy counts too.
- **No placeholders:** Every email is refused if it contains an unfilled placeholder (`{…}`, `[…]`, `<…>`, `%…%`, `XXX`, `Lorem ipsum`, or unresolved `{{field}}`).
- **Brand lock:** A company's brand locks on its first email attempt and cannot be changed afterward.
- **Qualified gate in Outbox & Duplicates:** If a company moves back behind the qualification gate (`New`, `Assigned`, or `Not a fit`), **Outbox** hides its recipient email and subject (`Contact locked`) and disables editing/restoring, and **Duplicates** hides locked phone numbers (`Same phone number`).
- **Server-side AI approval for Send later:** Any draft created or improved by AI requires clicking **Approve AI draft** on that exact saved message before **Send later** will accept it. Editing an approved AI draft clears approval until you approve it again. In **Outbox**, approved AI copy cannot be edited inline — click **Cancel to draft**, edit it in Drafts, and approve it again before rescheduling.
- **Atomic Send later checks:** Scheduled emails are claimed atomically so cancelling or rescheduling never double-sends. Right before delivery, IMT rechecks sender role, project access, archive state, brand lock, lead revision, qualification gate, suppressions, 3-email cap, mailbox health/daily cap, first-email rules, and AI approval. Any blocked email moves to **Blocked** with the exact reason without overwriting a newer draft.

### Bulk AI qualification guard rails

Every bulk AI qualification run requires an explicit confirmation step with a live estimate before the server starts checking companies:

- **Where the confirmation dialog appears (all five bulk entry points):**
  1. **Companies (`Project → Companies`):** select companies and click **Run AI qualification** → **Run AI qualification** dialog (**Start checks**).
  2. **Database import (`Upload a database`):** after importing, click **Qualify imported leads** → **Run AI qualification** dialog (**Start checks**).
  3. **Online discovery (`Discover companies`):** select candidates and click **Import & qualify (`<N>`)** → **Import and qualify** dialog (**Import and start checks**; duplicates are skipped).
  4. **Signals (`Project → Signals`):** select posts and click **Accept & qualify selected** → **Accept and qualify** dialog (**Accept and start checks**; multiple signals for one company count as one check).
  5. **Project-wide requalification (`Project → Training` or the requalification banner on `Companies`, Manager only):** click **Requalify `<N>` leads**, **Requalify now**, or **Requalify every lead…** → **Requalify leads** dialog (**Requalify `<N>` leads**).
- **What the confirmation shows:** The company count (`Check <N> companies with AI.`), estimated tokens, active model, estimated USD cost (`About <tokens> tokens, about $<cost> on <model>.`) or `Price not set.` with a **Model prices (Manager)** link to **Settings → AI → AI cost** when model prices are missing, and `Monthly qualification budget remaining — <$amount | No limit>`. If the estimate exceeds the remaining budget, a notice warns `The estimate exceeds the remaining budget. Checks stop when the budget runs out.` Each estimate stays tied to that exact count, model, and price table for 5 minutes; if anything changes before starting, IMT asks you to `Review the new qualification estimate and confirm again.` Jobs run in the background one company at a time so you can leave the page and follow progress or stop after the current company in **Analysis running**. Archived companies are skipped, and the dialog is unavailable for **Sales** and in **View as**.
- **Emailed verification code before bulk runs (default on):** Under **Settings → Sales process → Qualification → AI qualification limits**, **Email a code before bulk AI runs** is **On** by default (Manager only; applies across all projects to both Managers and BDAs).
  - **How the code step works:** Whenever more than one company is being checked and this switch is **On**, the confirmation dialog shows `We will email you a verification code before starting these checks.` Clicking the start button emails a 6-digit code to **your own account email** via **System email** (button shows `Sending code...`) and locks your selection while showing `Check your account email for a six-digit code. It expires in 10 minutes.`, the **Verification code** field, and **Verify and start checks**.
  - **What the email contains:** Your workspace name, the company count, the project name, the active AI model, the estimated tokens and USD cost (or `Cost is unknown because the model has no price.`), the 6-digit code, its 10-minute expiry, and a warning (`If you did not start this, tell your Manager.`).
  - **Expiry, tries, and resend limits:** Each code works once for that exact selection, expires after **10 minutes**, and allows up to **5 wrong tries** (`Incorrect verification code. Try again.`, then `Five incorrect attempts. Request a new verification code.`). If a code is wrong or expired on an import or signal acceptance, nothing is imported or started. After a 60-second wait (`Resend available after 60 seconds`), click **Resend code** to send a fresh code; each new code replaces the previous one. Resends are limited to **1 request per 60 seconds** (`Wait 60 seconds between code requests.`) and **5 requests per rolling hour** per person (`You can request five codes per hour. Try again later.`).
  - **System email must work:** While **Email a code before bulk AI runs** is **On**, bulk runs are refused until **System email** is set up and delivering mail (`Set up System email in Settings to receive the code.`, or the plain-English System email delivery error) and the person starting the run has an account email (`Ask your Manager to add your account email to receive the code.`). Unticking **Email a code before bulk AI runs** and clicking **Save limits** lets bulk runs start straight after the cost estimate without emailing a code.
  - **Single checks and View as:** Checking **one company** never asks for a verification code (even when the switch is **On**), but each person can run only **one single check at a time** (`One check at a time`). Neither **Sales** nor a Manager using **View as** can request a verification code or start bulk checks.
- **BDA batch size and rolling hourly cap:** Managers configure both under **Settings → Sales process → Qualification → AI qualification limits**. By default, **Companies per BDA batch** is `10` (range `1`–`500`) and **Company checks per BDA per rolling hour** is `30` (minimum `1`). If a BDA selects more than the batch cap (for example, 11 companies at the default of 10), the dialog shows `Choose up to 10 companies per run. Ask a Manager to run a larger batch.` with the start button disabled. The rolling hourly cap counts every company qualification check a BDA starts across **all projects** in the last 60 minutes — both single-company checks and each company started inside a batch — showing `BDA limit of <cap> company checks per rolling hour reached.` and stopping a running BDA batch cleanly if reached.
- **Manager-only large runs:** Managers are not subject to the BDA batch cap (explicit selection jobs allow up to `500` companies) or the rolling hourly cap, and **only Managers** can start project-wide requalification (**Leads needing requalification**, **Also leads never analysed**, or **Every lead in the project**; BDAs see `Ask an administrator to requalify them.`). **Sales** cannot run qualification.
- **Optional monthly qualification spending limit:** Managers can set **Monthly qualification limit (USD)** under **Settings → Sales process → Qualification → AI qualification limits** (or leave it blank for `No limit`).
  - **What counts:** Priced AI qualification spending across **all projects** in the workspace for the current UTC calendar month (resets on the 1st of each month UTC), matching **AI cost** for qualification — including failed qualification calls that reported token usage. Deleting a company or project does **not** erase recorded monthly spend. Usage on a model with no saved price counts tokens only and does **not** count toward or block the USD limit. Active in-progress calls also reserve their estimated cost so concurrent runs cannot overshoot together (`Remaining qualification budget is reserved by checks in progress. Try again later.`).
  - **What happens when reached:** The confirmation dialog shows `Monthly qualification budget remaining — $0.00` and alert `Monthly qualification limit reached.` with the start button disabled, and new single or bulk checks are refused. Any check already in progress can finish (which may take recorded spend slightly over the limit), and a running bulk job stops before starting its next company.
  - **Manager notification:** Active **Managers** receive one bell notification (`Monthly qualification limit of $<limit> reached for <YYYY-MM> (UTC).`) linking straight to **Settings → AI → AI cost**. BDAs and Sales do not receive this alert.
- **Setting model prices for dollar estimates:** Open **Settings → AI → AI cost** (or follow **Model prices (Manager)** in a confirmation dialog or **Set model prices** in **Settings → Sales process → Qualification**), enter **Input ($ / 1M)** and **Output ($ / 1M)** in US dollars per million tokens under **Model prices**, and save. Until prices are set, estimates display `Price not set.` (never `$0.00`).

---

## 8. Admin: settings, integrations, and one-time upgrade step

### Core workspace settings (`Workspace → Settings`)

Managers configure the workspace in **Settings**:
- **Team guide book:** Only Managers see the **Show the guide book to everyone signed in** switch (default **Off**). In **View as**, Settings hides the entire card and the server rejects changes (`403`). Changing the switch saves immediately (`Team guide book setting saved.`) and logs in **Audit history**. When **On**, every signed-in user (Manager, BDA, and Sales) can open the **Team Guide Book**, release notes, and team user guides from **How this page works** and **Guide book** in the **Account menu**. Turning it **Off** hides those links and blocks saved guide links (`404`). Test guides and sample CSV test data stay sandbox-only (`404` on other installs). On the sandbox, all guides stay available as **Testing guides** even when the switch is **Off** (`All guides stay available on the sandbox even when this switch is off.`).
- **System email (`Settings → Email and outreach → System email`):** Mail sender used **only** for sign-up links, password resets, bulk AI verification codes, test emails (**Send test email**), and the **Monday summary email** (never as a fallback for project outreach). Supports **Port** `465 — TLS` or `587 — STARTTLS`; passwords are encrypted at rest and never shown again. If a send or test fails (in **System email**'s `Last send failed:` banner or in **Mailboxes**), IMT reports a plain-English reason — never exposing raw server text, credentials, or message bodies:
  - **Certificate name mismatch:** `The mail server's certificate does not match this SMTP host. Use the server name your email host gives for secure mail (for example server123.web-hosting.com).` **Shared-hosting tip:** On shared hosting, `mail.<domain>` often presents the host's shared server certificate instead of your domain name. Replace `mail.<domain>` in **SMTP host** with your hosting provider's actual mail server name (for example `premium140-3.web-hosting.com`), save, and test again with **Send test email**.
  - **Untrusted certificate:** `The mail server's certificate could not be trusted. Ask your email host for the secure SMTP server name.`
  - **Wrong sign-in:** `The mail server refused the username or password.`
  - **Host not found:** `The SMTP host could not be found. Check the host name.`
  - **Connection or port error:** `Could not connect to the mail server. Check the host and port (465 for TLS, 587 for STARTTLS).`
  - **Other rejection:** `The mail server rejected the message. Check the SMTP settings and try again.`
- **Sign-up domains:** Exact domains allowed for self-sign-up (never subdomains or look-alike domains).
- **Qualification (`Settings → Sales process → Qualification`):** Set the suggested **Qualifying score** (default `60`) and configure **AI qualification limits** (**Email a code before bulk AI runs**, default **On**; **Companies per BDA batch**, default `10`; **Company checks per BDA per rolling hour**, default `30` across all projects; optional **Monthly qualification limit (USD)**, blank for `No limit`, with a **Set model prices** link to **AI cost**), then click **Save limits** (Manager only; logged in **Audit history**). See [Bulk AI qualification guard rails](#bulk-ai-qualification-guard-rails) for full rules.
- **AI provider & Jev:** Configure Google Gemini or an OpenAI-compatible provider (plus OpenRouter Jev for fast screening). Keys are encrypted at rest and never returned to the browser. Click **Save and connect** or **Check connection** to test your saved provider and workspace default model.
- **Models by task:** Keep all five AI task groups on **Workspace default** or pick a separate model per task on the same provider and key (see [Models by task](#models-by-task) below).
- **Assistant settings & Assistant quality:** Control **Enable assistant chat** and monthly token limits in **Settings → Assistant**, and review aggregate quality in **Settings → Assistant quality**. **Settings → Assistant** displays the active **Chat model** chosen under **Models by task**. Chat stays locked until the server enables `IMT_ASSISTANT_CHAT=1`, an OpenAI-compatible AI provider and key are saved, that exact provider, endpoint, and Assistant chat model passes the Assistant AI test (`IMT_ASSISTANT_TESTED`), and a Manager switches **Enable assistant chat** on.
- **AI cost (`Settings → AI → AI cost`):** Review monthly AI spend by feature and project, and set **Model prices** (**Input ($ / 1M)** and **Output ($ / 1M)** in US dollars per million tokens). Saved prices power dollar estimates in bulk qualification confirmation dialogs and count priced qualification spend against **Monthly qualification limit (USD)**. Unknown prices stay **Not priced** / `Price not set.` (never `$0.00`).
- **Brands:** Add or archive workspace brands and configure each brand's **Voice and proof kit**.
- **Mailboxes (`Project → Outreach → Mailbox` or `Settings → Email and outreach → Mailboxes`):** Each mailbox belongs to one project and one brand (with optional BDA owner). No cross-brand or workspace fallback exists. Failed SMTP tests and sends use the same plain-English SMTP error messages and shared-hosting server-name tip listed under **System email** above.
- **Working hours, Targets, and CRM fields and pipeline:** Set workspace booking hours (**Working hours**), weekly activity targets (**Targets**), and **Monthly revenue targets** (**CRM fields and pipeline**).
- **Alerts (`Settings → Sales process → Alerts`):** Configure **Real-time alert webhooks** per project for hand-offs waiting (>2 working hours), deals **Won** / **Lost**, and paused mailboxes. (**Booked call starting in 15 minutes** and **BDA callback due now** are always **Bell only**.) Use **Send test** to verify a webhook URL. Webhooks never send contact emails or phone numbers.
- **DNA questions & Company refresh:** Manage workspace and per-project Company DNA questions (archived projects' questions are locked and hidden from editing).

#### Sender details and video rules

As a Manager, open **Settings → Email and outreach → Company videos** and choose the **Project**.

1. Under **Sender details**, add one to three approved lines about your team. Keep each to 90 characters or fewer. Fill in **Person**, **Job title**, **Website** and **Email**.
2. Check the **Reply line** and both meeting lines. IMT picks the meeting line by the company's country. Choose a PNG logo up to 1 MB and click **Save sender details**.
3. Under **Video rules**, check **Active rules**. IMT uses the project's rules first, then the workspace rules, then its own. To change them, choose **This project** or **The workspace** under **Edit rules for**. Type your rules or click **Upload .md file**, then **Save as a new version**. In **Version history**, click **View** to read an older version or **Use this version** to bring it back.
4. Under **Video hosts**, check **Minimum score before a reply**. If you change it, click **Save video settings**. This score applies across the workspace.

#### AI service log (`Settings → AI → AI service log`, Manager only)

Use this page when AI work on the in-house **agy** and **Codex** services is slow or failing. Projects that use their own API key don't appear here. It lists each request with the service used (**agy** or **Codex**), the time taken and the result, and totals the failures and timeouts. Open a time to see where it was spent. The log starts on 22 December 2026 and never shows company details or prompts.

Daily AI work on these projects runs on **agy**: checks, company DNA, research, drafts, training, videos and next best action. After a passing problem IMT asks agy once more, so one job can show two attempts. If a Manager chose fallback workers, they come next, and each try is its own row. If nobody can do it, IMT says why and gives the reset time when it knows it. A check of several companies then stops and keeps the companies that are left. Start it again to finish them. **Codex** and Claude work only when they are on the fallback list or attached to a bulk import. Rows from before 24 December 2026 can still show a handover from agy to Codex.

#### Bulk import

Managers outside **View as** can open **Settings → AI → Bulk import** and choose **New bulk import**. Name the import and choose a project, services and countries from the library. Countries with the most companies left for the ticked services come first, with the number beside each. **Select all** ticks every service, or every country with companies left, and after a search only the matches. **Clear** unticks them. Split up to 20,000 companies evenly over the pairs that have library files or set whole percentages for up to 40 service and country pairs. The preview gives an upper limit. IMT skips duplicates and keeps your filters even if the library runs short.

On **AI workers**, **When agy can't answer** sets who takes daily work when agy is full or fails. It starts empty, so agy does everything. Select **Add fallback**, pick a worker, use **Up** and **Down** to set the order, then **Save order**. A full or failing agy passes work at once to the first worker with a free place, so several can work side by side. When all are full, the work waits for the first free place. A worker that is paused, signed out, offline or at its limit is skipped. Claude helps with company checks, research and Company DNA only. Bulk imports ignore this list. Ask IMT chat uses only an engine that passed the chat test, never Claude.

To add a worker, choose **agy**, **Codex** or **Claude** under **Add a worker** and select **Add worker**. Open the sign-in link. For agy and Claude, approve access and paste the code back into IMT. For Codex, type the code IMT shows on the OpenAI page, then select **Check sign-in**. An added agy worker shares the daily work with agy at once. Put it on the fallback list if it should only help there. Codex and Claude workers wait until you put them on the list or attach them to a bulk import. To name a worker, type a **Name** on its card and select **Save**. Clear it to go back to the usual name. Names are only for your team. IMT allows 4 Claude, 2 extra agy and 2 extra Codex workers, and 6 added workers in all, because each one keeps server memory for itself. A second worker on the same Google, ChatGPT or Claude account, or on the same family plan, shares that account's limit. It adds places, not more usage. The first agy and Codex cannot be deleted.

Under **Who checks the companies**, keep **agy only** or pick **Choose workers** and tick agy, Codex or Claude. Codex and Claude work only when you tick them. Imports saved earlier with **All available workers** now use agy only until you choose workers. Set a start time in the workspace time zone. Limits and pauses in **AI workers** still apply. Pausing agy there also holds a check of several companies. At the stop time, unchecked companies wait for the next run of this import. Leave companies unassigned or share them between project members.

Choose **Save and start** to run now or **Save** to schedule it. **Run now** adds a run without changing the schedule. Choose **Non-stop, one run after another** to start a new run whenever one ends. Stop the current run to end the cycle, and choose **Run now** to start it again. After a fault IMT waits 15 minutes, and when it finds no new companies it waits an hour. Runs for the same project wait in line. Pause, resume or stop a run at the top of the page. Schedules run at most once per local date. If the stop time has passed, IMT records a missed run. If another Manager changed the import, check the refreshed settings before starting again.

IMT retries a failed company behind the others and marks it **Failed** after three attempts. A worker at its limit or offline leaves the attempt count unchanged. Five different companies failing in a row give that worker a ten-minute break. Companies carried over for selected people stay reserved for them during the run.

**Handled elsewhere** counts companies checked outside the run, archived or removed. **History** keeps the final counts, including potential partners separate from **Not a target**, and explains shortfalls for each pair. Choose **Show more** for 20 older runs.

**Keep part of the weekly limit.** In the import's **Workers** step, tick **Keep part of each worker’s weekly limit** and set the percent. When a worker is down to that much and would run out before its weekly reset, the import stops using it and the others carry on. Daily work can still use it. For agy, the percent comes on top of the share the project's AI settings leave to other tools. You can change this during a run.

### Appearance and project branding

#### Company theme (`Settings → Workspace → Company theme`) and Your view (`Settings → Your account → Appearance`)

- **Company theme (`Settings → Workspace → Company theme`, Manager only):** Only a Manager outside **View as** can open **Workspace → Company theme** (`#settings?section=company-theme`) and pick the workspace colour theme (**BDA**, **Sales**, and **View as** hide the section from the menu and block `PUT /api/workspace/theme` with `403`). Clicking a theme saves immediately, applies to everyone's workspace and the sign-in page, and logs in **Audit history**. Every theme uses a deep sidebar in both light and dark mode:
  - **Innovista Teal** — The original colours, with a deep sidebar (default)
  - **Midnight Indigo** — Calm and corporate
  - **Saffron Sunrise** — Warm and energetic
  - **Berry** — Bold, for marketing teams
  - **Harbour Blue** — Clean and familiar
  - **Forest** — Earthy and quiet
- **Your view (`Settings → Your account → Appearance`, all roles):** Every person (including in **View as**) can open **Your account → Appearance** (`#settings?section=appearance`) to set **Mode** (**Light**, **Dark**, or **Match my computer**) and **Spacing** (**Comfortable** or **Compact**, which tightens rows and controls to fit more on screen). Changes take effect immediately and are saved in this browser only. People waiting for their first project can open **Appearance** from the waiting screen too. Both screens share the **How this page works** summary: *"Set the company colours for everyone, and your own brightness and spacing."*
- **Company logo and app name:** Changing the company name, product name, or workspace logo stays under **Settings → Workspace → Company profile** (`#settings?section=workspace`).
- **Status colours never change:** Theme and project colour choices never alter status colours (good/qualified, warning, or error/not-a-fit indicators stay the same in every theme).

#### Project branding (`Reports and setup → Overview → Project settings`)

Managers can give each active project its own logo and colour under **Branding** in **Project settings** (hidden for BDAs, Sales, and **View as**):

- **Project logo:** Click **Upload logo** (or **Replace logo**) to add a **PNG or JPEG up to 200 KB and 1,200 px wide**, or click **Remove logo** to show the project's initials instead. Logo changes save immediately. Only people who can open that project can load its logo (unassigned projects return `404`).
- **Project colour:** Pick one of the ready-made colour swatches, click **Company theme** to follow the workspace theme, or type a hex code (`#RRGGBB`) in **Custom colour**.
- **Readability check and suggestion:** Every project colour must keep white text readable (`4.5 : 1` contrast or higher; valid colours show `Readable: white text passes <ratio> : 1`). An invalid value shows `Enter a colour like #0F6E6A.`. If a colour is too light, IMT refuses it with a darker suggestion (`Too light for white text. Try <colour>` and a **Use \<colour\>** button; the server returns `400` with `This colour is too light for white text. Try <colour>.`).
- **Top stripe and saving:** Tick or untick **Show a thin project-colour stripe across the top of every page** (on by default), then click **Save branding**. Saving branding updates the colour and stripe for everyone who can open the project without affecting research settings or the training revision.
- **Where project colour shows:**
  - **Project badge** (logo or coloured initials) in the project switcher, **Overview**, **Projects** library, and quick search.
  - **Top stripe** across the top of every page while the project is open (when the stripe checkbox is ticked).
  - **Project chips** in **Notifications**, **Analysis running** activity, and cross-project **Settings** tables (such as **Audit history**, **Request history**, **AI cost**, **Mailboxes**, **Company DNA**, **Hybrid discovery**, **Chrome extension**, and **Team** / archived project lists).
- **Archived projects:** Archived projects cannot be rebranded (`409`). Restore the project first to change its logo, colour, or stripe.

### Models by task

Open **Workspace → Settings → AI → AI provider** (**Models by task** sits directly below **AI provider**). Only **Managers** can see or edit this panel; it is hidden for **BDA** and **Sales** (and hidden in **View as**; direct API requests return `403`).

Every task uses the **same AI provider, endpoint, and encrypted API key** saved under **AI provider**. You only choose which model handles each type of work.

#### The five task groups

| Task group | What it runs |
|---|---|
| **Sorting and screening** | Sort replies, screen imports, assess discovered companies and read buying signals. |
| **Research and qualification** | Research companies and check them against your training. |
| **Writing and replies** | Write emails, replies, proposals and video scripts. |
| **Company DNA and training** | Read company sources and suggest training rules. |
| **Assistant chat** | Answer questions and use Assistant tools. |

#### Choosing, testing, and resetting models

- **Workspace default:** Every row starts on **Workspace default**, following the main model saved under **AI provider**. The header badge reads **All default** until you save an override, then shows **`<N> custom`**.
- **Choosing a model:** Pick a model from your provider's list, or select **Enter model ID…** to type a model ID (starts with a letter or digit; letters, digits, and `. _ : / -` only; up to **120 characters**; API keys, URLs, and Decisions models are refused). Leaving an **Enter model ID…** box empty shows **`Enter a model ID or choose Workspace default.`**, disables **Test**, hides that row's cost figures, and will not save until you enter a valid model ID or choose **Workspace default**.
- **Testing connectivity:** Click **Test** beside any row to check that the chosen model responds (`Responded · <model> · <ms> ms` or `Test failed: …`). **Test** validates the model ID and refuses invalid or API-key-like names before sending any request (and ignores stale results if you change the row or reload). This connectivity test never unlocks Assistant chat.
- **Saving and resetting:** Click **Save models** to save (`Models by task saved.`). Click **Use defaults for all** then **Save models** to put every task back on **Workspace default**. If another Manager saved or the workspace AI provider or endpoint changed before you save, IMT refuses the stale save (`409`) and shows **`Settings changed, reload`** with a **Reload** button.

#### Month spend and cost estimates

- Each task row shows **Estimated cost** per 100 typical units (based on your monthly average once at least 5 completed items exist this month, or a standard assumption before then — such as 100 candidate assessments or replies sorted, 100 company checks, 100 email drafts or drafting requests including funnels, 100 DNA checks or DNA requests including website refreshes, or 100 chat turns) and **Spent this month** (recorded calendar-month spend for that task).
- **Spent this month** includes failed AI calls that were charged (reported token usage), while failed calls without tokens never blank out a month's spend.
- After picking a new model in the dropdown, **Estimated cost** shows **`Save to estimate`** until you click **Save models**.
- Models without saved input and output prices show **`Not priced`** (never `$0.00`). Click **Model prices** at the top of the panel to jump to **AI cost** and add prices; saving prices refreshes estimates automatically, and usage recorded earlier this month before prices were saved is priced from your current saved prices (while already-recorded charges keep their stored cost).

#### Changing the AI provider

- Rotating your API key or changing the workspace default model on the **same** provider keeps your saved **Models by task** overrides intact.
- When **Assistant chat** inherits **Workspace default**, changing the workspace default model in **AI provider** shows a warning (`Assistant chat inherits the workspace default model. Changing it may lock Assistant chat until this model passes the AI test.`) and opens **`Change workspace default model?`** (**Cancel** / **Save and connect**). (If **Assistant chat** has its own custom model override, changing **Workspace default** on the same provider does not warn or affect chat.)
- Switching to a **different AI provider** (or changing the base URL under **Other**) shows warnings in **AI provider** (that saved **Models by task** overrides will be cleared, and that `Switching the AI provider affects Assistant chat. Assistant chat may stay locked until this model passes the AI test.`), prompts **`Change AI provider?`** when Assistant chat is affected, and automatically clears all saved **Models by task** overrides back to **Workspace default** when saved (recorded in **Audit history**).

#### Assistant chat model rule

- **Assistant chat** uses whatever model is active on the **Assistant chat** row in **Models by task** (either its custom override or **Workspace default**). Changing any of the other four tasks does not affect chat, and changing the workspace default model does not lock chat while **Assistant chat** has its own custom override.
- Chat stays locked until that **exact** provider, endpoint, and **Assistant chat** model passes the server-side Assistant AI test (`scripts/assistant-eval.ts`) and an administrator sets `IMT_ASSISTANT_TESTED` to the printed key and restarts the server.
- The **Assistant chat** row shows live **Chat status** (such as `Chat is on (passed AI test)`, `Passed AI test (chat is off)`, `Needs AI test`, or `May need AI test after saving`) and a **How to test** button explaining the exact server step. Saving changes in **Settings → Assistant** refreshes this status automatically without clearing unsaved task edits.
- If you change the **Assistant chat** model when chat is ready, tested-off, or enabled, IMT displays a neutral warning banner (`Changing Assistant chat from <current> to <next>: Assistant chat may stay locked until this model passes the AI test.`) and opens a **`Change Assistant chat model?`** confirmation dialog (**Cancel** / **Save model change**) before saving (`Assistant chat may stay locked until this model passes the AI test and the server is updated with its test key.`).
- If the **Assistant chat** model changes while a chat turn is already running, IMT refuses the stale answer (`409`) without saving it.

#### Practical advice on picking models

- **Sorting and screening:** Use a cheaper, faster model for high-volume reply sorting, import screening, discovery assessment, and signals.
- **Research and qualification:** Use a stronger model where accuracy drives fit scores and evidence.
- **Writing and replies:** Use a capable writing model.
- **Company DNA and training:** Leave on **Workspace default** or choose a strong model for reading websites and documents.
- **Assistant chat:** On OpenAI, **Assistant chat** needs a model that can call tools with reasoning off. `gpt-6-luna`, `gpt-6-sol`, and `gpt-6.1-terra` work. `gpt-6.1-sol`, `gpt-6.2-sol`, and Astra models cannot use Assistant tools and show **`The selected AI model cannot use Assistant tools. Choose another model for Assistant chat.`** Chat still unlocks only after the chosen model passes the Assistant AI test.
- **Simplest setup:** Leave every task on **Workspace default** if you want one model to price and test.

### Integrations

#### Calendar (`.ics` invites and one-way sync)

- **Manual `.ics` invites:** Work out of the box with no setup. Click **Add to calendar** on **Sales leads → Call booked**, **Calls**, or a company's **Profile → Sales** panel to download `call-<id>.ics` (30-minute UTC slot, company name, channel, and IMT link — never contact email or phone). Moving a call and downloading again updates the existing calendar event.
- **Automatic one-way sync (`Settings → Calendar`):**
  1. Manager expands **Workspace calendar app**, copies `<origin>/calendar/return` into the Google or Microsoft OAuth app, enters the client ID and client secret, and saves.
  2. Each team member opens **Settings → Calendar** and clicks **Connect my Google calendar** or **Connect my Microsoft calendar** (and **Disconnect** anytime).
  3. New, moved, and cancelled Sales calls assigned to that person sync automatically from IMT to their calendar (company name, time, and IMT link only — never call channel, notes, or contact details). Sync is one-way: editing in Google or Microsoft Calendar does not change IMT. Replacing or removing the workspace app disconnects everyone.

#### Slack (`Settings → Slack`)

1. Manager expands **Workspace Slack app**, points the `/imt` slash command URL to `<origin>/slack/command`, grants bot scopes `commands`, `users:read`, `users:read.email`, `im:write`, and `chat:write`, pastes the **Bot token** and **Signing secret**, and clicks **Save app**.
2. Each team member opens **Settings → Slack** and ticks **Also send my alerts to Slack** to receive their eligible IMT alerts as Slack DMs (title and IMT link only — never contact details).
3. In Slack, type `/imt` followed by the exact company name (for example `/imt Pinecrest Machinery`) for a private reply visible only to you, scoped strictly to your assigned projects.

#### Chrome extension (`Settings → Lead sources → Chrome extension` and `Settings → Email and outreach → Website status`)

- **Capturing job posts:** Install the IMT Chrome extension (**Open Chrome Web Store** or **Download Chrome extension**). On a public job post, click the extension toolbar icon → **Send to IMT**, review the post in IMT (**Review captured post**), pick the project, and click **Save post** into **Signals**.
- **Company status while browsing (`Settings → Email and outreach → Website status`, card heading **Company status in Chrome**):** Click **Connect Chrome** (or **Reconnect Chrome** / **Disconnect Chrome**). Opening the extension on any company website checks that domain against your accessible projects and displays `In IMT: <Stage> · Owner <Owner> · <Age>`, next step, and a link to open it in IMT. Access ends automatically when you sign out of IMT or restart Chrome.

### One-time stage migration step for existing installations

If you are upgrading an existing IMT workspace that already contains leads from before the single-stage model, run this one-time migration carefully:

1. **Back up and dry-run:** Stop writes to the workspace and make a verified backup of both the SQLite database and the encryption key. With the new code, run:
   ```sh
   npm run stages:dry-run -- <path-to-database-copy>
   ```
   Review the printed stage, hand-off, and brand counts before proceeding.
2. **Rehearse, then apply once:** Rehearse the upgrade on an isolated copy in sandbox first. For each approved upgrade (sandbox or production), set `IMT_STAGE_MIGRATION=apply` in the environment of that single Compose deployment. The default is empty, and startup refuses unmigrated leads before making any schema changes.
3. **Verify and clear the flag:** Check `GET /api/health`, compare the migration log with your reviewed dry-run counts, and verify snapshots. Remove `IMT_STAGE_MIGRATION` from the environment, recreate the app container, and confirm a healthy restart. If anything fails after migration starts, restore the verified backup before starting the previous release.

---

## 9. Sandbox test checklist

For the full 24-section acceptance test script covering every feature and server guardrail, see the **[Parity Sandbox Test Guide](parity/test-guide.md)**. (Earlier phase walkthroughs are indexed in `docs/guides/README.md` in the repository.)

Before rolling out a release, run this **38-item quick smoke test** in a sandbox workspace using three separate browser profiles (**Manager**, **BDA**, **Sales**) and fictional `.example` companies (such as `pinecrest.example` and `harbor.example`) across one active shared project (**Project Alpha**), one unassigned project (**Project Beta**), and one archived project (**Project Gamma**). Never test on real customers.

| # | Role | Quick check | Expected result | Pass / Fail |
|---|---|---|---|---|
| 1 | Manager | Collapse and expand the left rail; check the **Daily work**, **Find companies**, **Outreach**, **Checks and answers** and **Reports and setup** groups. | Sidebar collapses/expands cleanly and shows all Manager items including **My tasks**, **Inquiries**, **Duplicates**, **Assignment rules**, **Website forms**, **Do our checks find good customers?**, and **Approved answers**. | |
| 2 | BDA | Open **Project Alpha → Companies**, apply **Filters → No activity for 14 days**, and use **View actions → Save as new view** and **Pin**. | Default view opens on **Mine**; saved view persists, pins at top, and only the view owner can **Share with project**, **Rename**, or **Delete** a private view. | |
| 3 | Manager | Open **Pipeline → Kanban**, inspect deal cards, and drag a qualified company forward and back. | Cards show owner initials, days in stage, fit score, expected monthly value, close date, and **Stalled** badge; backward/Not-a-fit moves open **Move to \<Stage\>**. | |
| 4 | Sales | Open **Pipeline → Kanban** and move a handed-over `Replied` company to **Proposal**; try moving a `New` company. | Moving `Replied` → `Proposal` succeeds; pre-`Replied` moves are blocked. | |
| 5 | BDA | Open a `New` company and inspect **Contacts**, then mark it **Qualified** on a current check. | Email and phone show `Locked` before qualification and unlock once a person marks it **Qualified**. | |
| 6 | BDA | On a qualified company's **Contacts** list, click **New** (opening **New contact**), assign a **Buying role** (`Decision maker`), and log a **Note** and **Task** in **Activity**. | Contact saves with `Added by <BDA>` badge and buying role; timeline shows the new note and task. | |
| 7 | Sales | Open **My tasks** (and the **My tasks** icon in the top bar), create a task due today linked to a company, and check **Start my day**. | Task appears in **My tasks**, the top bar list, the company **Tasks** list, and **Start my day** (`Show` link); checking it off moves it to **Completed**. | |
| 8 | Sales | On a handed-over company's **Profile → Deal** panel, edit **Expected value per month**, **Close date**, **Confidence**, and **Next step**. | Fields save inline without changing qualification score or stage; stale concurrent edits return `409`. | |
| 9 | Sales | Under **Deals**, click **New deal**, create a second deal, then click **Mark lost** with `Chose a competitor` and **Competitor (optional)**, and click **Confirm lost**. | Both deals appear in **Deals**; closed deal shows reason and competitor; legacy Sales dialog refuses to overwrite closed deals. | |
| 10 | Manager | Set **Monthly revenue targets** in **Settings → Sales process → CRM fields and pipeline** and open **Pipeline → Forecast · Monthly revenue for this month and next**. | **What moved since Monday** and **Forecast** show **Target**, **Won**, **Expected**, **Weighted** (70%/40%/10%), **No confidence**, and `No date` count across all open deals. | |
| 11 | Manager | In **Settings → Brands → Voice and proof kit**, add a tone rule, an **Approved proof point** with an internal source note, and a **Banned phrase**. | Kit saves; internal source notes never leave IMT to AI; banned phrases are stripped and unverified numbers flagged on AI drafts. | |
| 12 | BDA | Create a `Whole project` **Draft** template and an `Only me` template in **Templates & snippets**, then insert a `/` snippet in the email composer. | Draft and personal templates save; **Approve** / **Retire** are hidden for BDA (`403`); `Only me` stays private; `/` inserts snippets cleanly. | |
| 13 | BDA | Generate an AI draft in the composer, try **Send later** before approving, then click **Approve AI draft** and schedule for tomorrow in the recipient's estimated time zone. | Unapproved AI draft cannot be scheduled (`409`); after **Approve AI draft**, it appears in **Sequences → Outbox → Scheduled** with `Estimated <time zone>`. | |
| 14 | BDA | Edit an approved AI draft in the composer; also open an AI-origin email in **Outbox → Edit / Reschedule** and test **Cancel to draft**. | Editing in the composer clears AI approval; **Outbox** refuses inline AI text edits (`To edit approved AI copy, cancel to draft and approve the revised message.`); **Cancel to draft** moves it to **Cancelled** safely. | |
| 15 | Manager | Move a company with a scheduled email back behind the qualification gate and inspect **Sequences → Outbox**. | **Outbox** hides the locked email address, displays `Contact locked`, and disables editing or restoring. | |
| 16 | Manager | Create a sequence with Step 2 `If no reply → Create a task`, enroll two qualified companies, **Pause** one company, and verify a reply stops `If no reply` steps. | Only the paused company pauses (`Paused`); **Resume early** restarts it; `If no reply` steps never run after a reply arrives. | |
| 17 | Manager | Set **Actual cost** on a campaign, add **Campaign members**, and check **Payback** and **Sequences → Email reports**. | **Payback** shows First-touch and Even-split won revenue; **Email reports** shows template revisions, sequence steps, and **Best send times** (estimated recipient time zone with `too few` on small slots). | |
| 18 | Manager | Inject a clear opt-out reply (`"Please remove me from your list"`), an unclear reply (`"Should I unsubscribe?"`), and test **Remove this block** in **Inbox**. | Clear opt-out blocks immediately and stops sequences; unclear mention stays in **Inbox** for review; only Manager can click **Remove this block** (BDA gets `403`). | |
| 19 | Manager | Open **Reports and setup → Assignment rules**, create a country rule, test it, and click **Apply rules to unassigned** then **Confirm (N)**. | Matching unassigned companies assign automatically; owned companies are untouched; Sales is never assigned. | |
| 20 | Manager | Open **Reports and setup → Duplicates** on two `New` companies sharing a phone number, then test **Same company — merge** on a true duplicate pair. | Locked pair shows `Same phone number` (no raw digits); merge preserves fixed brands `(fixed)`, contact field origins, surviving video, history, and suppressions. | |
| 21 | Manager | Create a **Website form**, submit it with consent and `utm_source=linkedin`, and repeat-submit a campaign form for an existing company. | New inquiry shows **They came to us** and **UTM tags** in **Where it came from**; repeat submission adds **Contacted us again** badge and alerts owner without overwriting fields. | |
| 22 | Manager | Open **Checks and answers → Do our checks find good customers?** and check score bands, **Too new**, and **Too few to tell**. | Tables render with `(count/checked)` figures; BDA and Sales get `403`. | |
| 23 | BDA & Sales | Press `Ctrl+K`, type `qualified uae no email xyzzy` (BDA) or `mine overdue calls` (Sales), and press `Enter`. | Chips match understood words, ignored words show under **Not understood: …**, and **Companies** opens filtered. | |
| 24 | Manager | Open **Ask IMT**, ask a numbers question, propose an action (**Confirm** card), and verify **Proposed changes** and thumbs feedback. | Teammate names are masked; nothing writes until **Confirm**; thumbs rating saves and appears in **Settings → Assistant quality** (`GET /api/settings/assistant/quality`, `403` for BDA/Sales). | |
| 25 | BDA | Run **Find companies like this** and **Fill missing details** in **Ask IMT**, checking cost estimates, **Check status** / **Stop** while processing, no first-check option on import, and per-field selection on updates. | Upfront **Maximum estimated AI cost** and caps display; **Check status** and **Stop** work while processing; imports offer no first checks; updates apply only ticked companies and fields (`Confirm updates (N companies, M changes)`). | |
| 26 | Manager | Use **Training coach** on **Training** (and verify a normal email question does not trigger coach), then add an **Approved** answer in **Checks and answers → Approved answers** and ask **Ask IMT** for it. | Coach takes only explicit training requests and saves draft rules without publishing; **Ask IMT** quotes only **Approved** active-brand answers with `[Answer #id]`. | |
| 27 | Sales & BDA | Click **Prepare for this call** (Sales) and **Why contact this company now?** (BDA), plus **Practice a call** (BDA or Sales). | Cited briefs open with **Copy brief** and omit contact details, `private` text, deleted comments, and closed deal names; **Practice a call** stays private per user; Sales gets `403` on **Why contact this company now?**. | |
| 28 | Sales & Manager | Click **Add to calendar** on a booked call; verify **Settings → Calendar**, **Slack** (`/imt`), **Company status in Chrome**, and **Real-time alert webhooks**. | `.ics` downloads with no contact email/phone; Manager configures workspace apps while BDA/Sales see only personal **Connect** / opt-in toggles; **Booked call starting in 15 minutes** and **BDA callback due now** stay **Bell only**. | |
| 29 | Manager | Turn on **View as** (as BDA or Sales) and try editing, sending, confirming an Assistant card, submitting feedback, downloading `.ics`, or opening **Audit history**. | Every write, Assistant message/confirm/feedback, `.ics` download, and **Audit history** (`GET /api/admin/audit`) is hidden or blocked (`403`). | |
| 30 | All roles | Open **Project Beta** (unassigned, as BDA/Sales) and **Project Gamma** (archived, as all roles); test DNA question edits on **Project Gamma** and Manager inviting a user onto **Project Gamma**. | Unassigned project answers `404` everywhere. Archived project is read-only (`409` on writes and DNA question changes), hides utility bar and **Add to calendar**, while Manager can still invite users and set project membership for **Project Gamma**. | |
| 31 | All roles | Open **Companies**, a company tab, **Pipeline**, and **Settings** (including **View as**); expand **How this page works**, switch tabs/pages, and hover, `Tab`-focus, and tap `i` info icons beside active and disabled actions. | **How this page works** starts collapsed, closes again when switching pages/tabs, shows only the active (or viewed) role's note, and shows **Team Guide Book** links when **Team guide book** is on or on the sandbox (hidden when off on non-sandbox installs). Every `i` info icon shows its tip without running the action and closes on `Escape` or outside tap. | |
| 32 | Manager, BDA & Sales | Open **Models by task** under **Settings → AI → AI provider** as Manager (and confirm BDA/Sales do not see it, `403` on API); test empty **Enter model ID…** and invalid **Test** refusal, save a custom model, click **Use defaults for all**, test a `409` stale save after another tab saves or the provider changes, test changing **Assistant chat** to trigger **Change Assistant chat model?**, confirm changing **Workspace default** while chat inherits it warns in **AI provider**, and confirm switching **AI provider** clears overrides. For OpenAI **Assistant chat**, confirm a compatible tool model (`gpt-6-luna`, `gpt-6-sol`, or `gpt-6.1-terra`) works after passing the Assistant AI test, while `gpt-6.1-sol`, `gpt-6.2-sol`, or an Astra model shows `The selected AI model cannot use Assistant tools. Choose another model for Assistant chat.` | Only Manager sees **Models by task**. Empty manual entry shows **`Enter a model ID or choose Workspace default.`**, invalid **Test** names are refused before sending, stale saves show **`Settings changed, reload`** with **Reload**, changing a tested chat model prompts **Change Assistant chat model?** (**Save model change**), **AI provider** warns when changing an inherited default (**Change workspace default model?**), switching **AI provider** clears saved overrides back to **Workspace default**, and incompatible OpenAI chat models show the tool-support error while chat unlocks only after passing the Assistant AI test. | |
| 33 | Manager, BDA & Sales | Open **Settings → Team guide book** as a Manager. Confirm the card is hidden for BDA and Sales accounts and both `GET` and `PUT` to `/api/settings/guide-book` return `403` for them. In **View as**, confirm the card is hidden and a direct `PUT` returns `403`. Return to your own view. Toggle **Show the guide book to everyone signed in** **On** and **Off**. Refocus another signed-in window after each change and check the **Account menu** and **How this page works** on both a non-sandbox install and the sandbox. | Default is **Off** on non-sandbox installs (links hidden; `/api/guides` returns `404`). Turning it **On** saves immediately, logs in **Audit history**, and lets every signed-in role open **Guide book**, release notes, and user guides while test guides and test CSVs stay `404`. On the sandbox, all guides remain available as **Testing guides** even when the switch is **Off**. | |
| 34 | Manager, BDA & Sales | As a Manager, open **Settings → Workspace → Company theme** and switch **Company theme** (for example to **Midnight Indigo** or **Saffron Sunrise**), then open **Settings → Your account → Appearance** to test **Your view** (**Light**, **Dark**, **Match my computer**; **Comfortable**, **Compact**). Check BDA and Sales accounts and the sign-in page, and test **View as**. | The chosen **Company theme** applies for all roles and on the sign-in page, logs in **Audit history**, and leaves status colours unchanged. **Your view** saves in that browser only and stays usable in **View as**. **BDA**, **Sales**, and **View as** hide **Workspace → Company theme** from the menu and block `PUT /api/workspace/theme` (`403`). | |
| 35 | Manager & BDA | On **Project Alpha**, open **Reports and setup → Overview → Project settings → Branding** as Manager. Enter a too-light **Custom colour** (such as `#FFFF99`), click **Use \<colour\>**, and click **Save branding**. Click **Upload logo** (valid PNG or JPEG) then **Remove logo**. Untick **Show a thin project-colour stripe across the top of every page** and click **Save branding**. Confirm **Project settings** is hidden on **Project Gamma** (archived) and direct branding/logo requests (`PUT /api/projects/<gammaId>/branding`, `PUT`/`DELETE /api/projects/<gammaId>/logo`) return `409`, and check as a BDA without access to **Project Beta** requesting `GET /api/projects/<betaId>/logo`. | Too-light colour is refused with `Too light for white text. Try <colour>` (and server `400`: `This colour is too light for white text. Try <colour>.`); **Use \<colour\>** selects a readable shade and **Save branding** updates the badge, stripe, and chips. **Upload logo** and **Remove logo** save immediately. Unticking the stripe hides the top stripe. Archived **Project Gamma** refuses branding and logo changes (`409`). A BDA without **Project Beta** gets `404` on its logo. | |
| 36 | Manager, BDA & Sales | Open **Assistant** on **Companies**, **Pipeline**, **Signals**, **Campaigns**, **Sequences**, **Inbox**, **Calls**, **My tasks**, **Today**, and company pages across stages (plus **View as**, unassigned **Project Beta**, and archived **Project Gamma**), checking **Settings → AI → AI cost** and **Settings → AI → Assistant quality** before and after browsing. | **Suggested here** (and **For \<company\>** on a company page) shows up to 5 role-filtered suggestions above **Start my day** (hidden on **Today**), links open lists filtered to the exact counted rows, and opening pages adds zero AI usage or cost; items tagged **`Uses AI`** run only when clicked. **View as** shows read-only suggestions with **`Uses AI`** items omitted, **Project Beta** returns `404`, and **Project Gamma** hides **Assistant** (`409` on `/api/projects/<gammaId>/assistant/suggestions`). | |
| 37 | Manager, BDA & Sales | Test bulk AI qualification guard rails and clearer SMTP errors: open **Settings → Sales process → Qualification → AI qualification limits** as Manager (default **Companies per BDA batch** `10`, **Company checks per BDA per rolling hour** `30`, **Monthly qualification limit (USD)** blank / `No limit`; hidden and `403` for BDA, Sales, and `PUT` in **View as**). Check bulk confirmation dialogs (**Companies → Run AI qualification**, **Upload a database → Qualify imported leads**, **Discover companies → Import & qualify**, **Signals → Accept & qualify selected**, and Manager **Requalify leads**) both before and after setting **Model prices** in **Settings → AI → AI cost**. Select 11 companies as BDA vs Manager; verify the BDA rolling hourly cap; trigger the monthly USD limit and check Manager bell alerts; and test an SMTP error (such as a certificate mismatch on `mail.<domain>`) in **Settings → Email and outreach → System email**. | Every bulk run opens the confirmation dialog showing tokens, model, USD estimate (or `Price not set.` with **Model prices (Manager)** link, never `$0.00`), and remaining budget. BDA selecting 11 companies sees `Choose up to 10 companies per run. Ask a Manager to run a larger batch.` with start disabled (`403` via API), while Manager is allowed for 11+ and project-wide requalification. Hitting the BDA hourly cap refuses further checks (`429`); hitting the monthly USD limit shows `Monthly qualification limit reached.`, disables start (`409`), stops running batches before the next company, and notifies active Managers with a bell link to **Settings → AI → AI cost**. Failed SMTP tests show the specific plain-English cause (such as using the host's secure mail server name like `premium140-3.web-hosting.com` when the certificate does not match `mail.<domain>`) without leaking credentials. | |
| 38 | Manager, BDA & Sales | Test the emailed verification code before bulk AI runs: confirm **Email a code before bulk AI runs** defaults to **On** in **Settings → Sales process → Qualification → AI qualification limits**. With working **System email** and an account email, trigger a bulk run (2+ companies) and inspect the emailed 6-digit code; test 5 wrong tries, an expired code, **Resend available after 60 seconds** / **Resend code** (and 5-per-hour limit), turning the setting **Off** and back **On**, breaking or clearing **System email**, running two single-company checks at once, and trying to request a code in **View as** or as Sales. | With the setting **On**, bulk runs email a 6-digit code to the caller's own account email via **System email** (showing workspace name, company count, project, model, estimated tokens/cost, code, 10-minute expiry, and Manager warning), and **Verify and start checks** starts the run. Wrong codes fail 4 times with `Incorrect verification code. Try again.` and lock on the 5th (`Five incorrect attempts. Request a new verification code.`), expired codes are refused, resends enforce 60-second and 5-per-hour limits (newest code wins), turning the setting **Off** skips the code step, broken/unconfigured **System email** refuses bulk runs, single checks need no code and allow one at a time per person (`One check at a time`), and **View as** and **Sales** cannot request codes. | |

---

## 10. Glossary

- **Approved answer:** A Manager-approved Q&A entry stored in **Checks and answers → Approved answers** for an active brand. **Ask IMT** quotes it with an `[Answer #id]` citation.
- **Assignment rule:** A Manager-defined rule in **Reports and setup → Assignment rules** that automatically assigns incoming unassigned companies to a BDA, Manager, or even-share group.
- **BDA (`researcher`):** Business Development Associate. Finds companies, checks Company DNA, qualifies leads, runs outreach, and hands interested companies to Sales.
- **Brand lock:** Once the first email attempt goes out to a company, its workspace brand is locked (`fixed`) and cannot be changed, even during a duplicate merge.
- **Buying role:** A contact's role in a buying decision (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, or `Other`).
- **Company DNA:** Structured answers about a company pulled from stored website and internal company sources (including company notes, team comments, calls, replies, uploaded list data, and signals, with supporting quotes and contact details redacted), used to support human qualification.
- **Confirm card:** An interactive preview card in **Ask IMT** (`Before → After`) that expires after 15 minutes. No record change or paid search/research runs until you click **Confirm**.
- **Contact locked:** The state of a company in **New**, **Assigned**, or **Not a fit** where contact email addresses and phone numbers are hidden (`Locked` on company screens, `Contact locked` in **Outbox**, `Same phone number` in **Duplicates**).
- **Deal / Opportunity:** A tracked commercial opportunity on a handed-over company with **Expected value per month**, **Currency**, **Expected close date**, **Confidence**, **Next step**, and structured **Won** / **Lost** reasons and **Competitor**. A company can have multiple deals.
- **First-touch vs Even-split payback:** Two ways **Campaigns → Payback** credits won revenue. **First-touch** gives 100% of a won company's revenue to its first campaign; **Even-split** divides it equally across every campaign the company belongs to.
- **Fit score:** A 0–100 score from evaluating a company against the project's published training rules. It guides human qualification (default threshold 60) but never marks a company **Qualified** automatically.
- **Forecast weights:** The confidence multipliers used in **Pipeline → Forecast**: `Likely` = 70%, `Possible` = 40%, `Long shot` = 10%. Deals with `No confidence` count only toward **Expected** (unweighted).
- **Hand-off (Give to Sales):** Passing a qualified company from a BDA or Manager to Sales with a required **Note for Sales**. Queued outreach sequences stop automatically; **Qualified** or **Contacted** companies move to **Replied** (companies already at **Replied** or **Audit sent** keep their stage).
- **How this page works:** The collapsible plain-English help panel under every IMT page, sub-tab, and Settings section (starts closed by default, collapses again on page switch, includes a role note for your active role, and includes a **Team Guide Book** link when **Team guide book** is on or on the sandbox), paired with `i` action info icons beside buttons and menu items.
- **If no reply step:** A sequence step (Steps 2–4) that sends a follow-up email, creates a call task, creates a follow-up task, or stops the sequence — and never runs once a reply arrives.
- **Inquiry (`They came to us`):** An inbound company from a manual inquiry, hosted campaign form (`/c/:token`), or **Website form**. Sorts ahead of outbound companies and escalates to Managers if untouched after 4 working hours.
- **Models by task:** Manager-only setting (under **Settings → AI → AI provider**) for choosing separate AI models across five task groups (**Sorting and screening**, **Research and qualification**, **Writing and replies**, **Company DNA and training**, and **Assistant chat**) on the same workspace AI provider and key, or leaving tasks on **Workspace default**.
- **Outbox (`Sequences → Outbox`):** The queue for **Send later** emails across **Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, and **Cancelled**.
- **Path:** The horizontal stage bar on a company page showing progress, **Mark as current stage**, **Move stage back**, **Stage history**, and **Hide** or **Show guidance**.
- **Qualification gate:** The server-enforced rule blocking emails, calls, sequences, and unlocked contact details until a person marks a company **Qualified** on a current check.
- **Saved view:** A reusable filtered column layout on **Companies** or **Pipeline** that you can **Pin** or share via **Share with project** (and unshare with **Stop sharing**).
- **Sequence (`Project → Sequences`):** A scheduled multi-step follow-up workflow (up to 4 steps) sent through the project's own brand mailbox.
- **Signal (`Project → Signals`):** A captured public job post or buying signal suggesting a company may need one of your services.
- **Snippet (`/`):** A short reusable text block stored in **Templates & snippets** and inserted in the email composer by typing `/` or clicking **Snippet (/)**.
- **Stage:** The single current status of a company (`New`, `Assigned`, `Qualified`, `Contacted`, `Replied`, `Audit sent`, `Call booked`, `Proposal`, `Won`, `Lost`, `Later`, or `Not a fit`).
- **Team guide book (`Settings → Team guide book`):** Manager-only switch (**Show the guide book to everyone signed in**, default **Off**). When **On**, signed-in users open the guide book, release notes, and user guides from **How this page works** and **Guide book** in the **Account menu** (test guides and test data stay sandbox-only). On the sandbox, all guides stay available as **Testing guides**.
- **UTM tags:** Marketing source tags (`Source`, `Medium`, `Campaign`, `Content`, `Term`) captured on **Website forms** and hosted campaign forms and shown in **Where it came from**.
- **View as:** A Manager-only, read-only preview mode showing IMT as a specific BDA or Sales teammate sees it. Blocks all writes, Assistant chat/feedback, `.ics` downloads, and **Audit history**.
- **Voice and proof kit:** Per-brand **Tone rules**, **Approved proof points** (with internal-only source notes), and **Banned phrases** configured in **Settings → Brands** and applied to AI email, sequence, and reply drafts.
