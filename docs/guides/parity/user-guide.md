# IMT team guide — workspace, CRM, outreach, Assistant, and integrations

This guide explains everything built in Innovista Marketing Tool (IMT) across the workspace refresh, CRM tools, email and campaign workflows, Assistant actions and coaching, integrations, lead flow, and reporting.

It has one chapter for each role:

- [Chapter 1: Manager](#chapter-1-manager)
- [Chapter 2: BDA](#chapter-2-bda)
- [Chapter 3: Sales](#chapter-3-sales)

All examples use made-up companies and people such as **Pinecrest Machinery**, **Harbor Valley Dental**, **Maya Patel**, **Samir Khan**, `pinecrest.example`, and `harbor.example`.

## What is covered in this guide

Every feature below is wired into IMT screens and navigation:

- **Refreshed layouts & CRM tools:** unified page headers and responsive tables across workspace and project screens, saved list views and inactivity filters on **Companies** and **Pipeline**, **Kanban** cards with deal values and stage moves, inline **Deal** fields, multiple **Deals** per company, structured **Won**/**Lost** reasons and competitors, **Forecast** and **Monthly revenue targets**, **Contacts** with buying roles, **Activity** timeline, **My tasks** (page + bottom-right dock), and **Monday summary email**.
- **Outreach, sequences, and campaigns:** **Templates & snippets**, **Brand voice and proof kit**, **Send later** and **Outbox**, per-company sequence pause and `If no reply` branches, **Campaign members** and **Payback** attribution, and **Email reports** (**Results by template revision**, **Results by sequence step**, and **Best send times**).
- **Assistant & coaching:** **Start my day** (with Manager warnings and due tasks), **Ask IMT** numbers questions, **Confirm** cards and **Proposed changes**, **Email help** and reply triage, **Find companies like this**, **Fill missing details**, **Training coach**, **Practice a call**, **Approved answers**, thumbs feedback, **Assistant quality**, and **Prepare for this call** / **Why contact this company now?** briefs.
- **Integrations & safety:** automatic reply unsubscribe blocking and **Real-time alert webhooks**, **Add to calendar** `.ics` invites on **Sales leads**, **Calls**, and the company **Sales** panel, one-way **Google** / **Microsoft** calendar sync, **Slack** alerts and `/imt`, **Company status in Chrome**, and **Audit history**.
- **Lead flow & reports:** **Assignment rules**, **Duplicates** (plus `Also in <Project>` warnings), **Inquiries** inbox (plus `Contacted us again` badges and 4-hour overdue escalation), **Website forms** with **UTM tags**, and **Do our checks find good customers?**.
- **AI qualification guard rails & clearer email errors:** cost confirmation dialogs before every bulk AI qualification run, an emailed 6-digit verification code via **System email** before bulk runs (**Email a code before bulk AI runs**, default **On**), one-at-a-time single checks, configurable BDA batch size and rolling hourly cap, Manager-only large/project-wide runs, optional monthly USD qualification limit with Manager alerts, **Model prices** in **Settings → AI → AI cost**, and plain-English email server error messages in **System email** and **Mailboxes**.

## Rules that apply to every role

- **View as is read-only.** Only a Manager can use **View as**. While **View as** is active, every edit, send, assign, save, delete, Assistant chat message, feedback rating, calendar invite download, and Audit history view is blocked.
- **Archived projects open read-only.** You can still open an archived project to read records. You cannot add, edit, assign, move stages, send email, schedule sends, log calls, manage tasks, edit that project's DNA questions, download calendar invites, or open the bottom-right **Assistant**. Managers may still invite people or update project membership for an archived project in **Settings** to prepare the team before restoring it.
- **Never test on real customers.** Use made-up names like `Pinecrest Machinery` and `.example` company domains such as `pinecrest.example` or `harbor.example` when practising.

---

# Chapter 1: Manager

As a **Manager**, you reach every active project, see all team numbers, manage workspace settings, approve templates and answers, and control safety and integration tools.

## 1. Workspace layout, saved views, and Kanban board

### What it is for

Gives the whole workspace consistent headers, compact responsive tables, custom saved company/pipeline views, inactivity filters, and a **Kanban** board where you can scan deal values and move cards across allowed stages.

### Where to find it

- **Left rail:** click **Collapse navigation** or **Expand navigation** at the top of the sidebar (or **Open navigation** on small screens).
  - **Workspace:** **Today**, **Projects** (searchable table with row action menus), **Settings** (account security, **Monday summary email**, **Project · Targets**, **Chrome extension**, **Company status in Chrome**, **Calendar**, **Slack**, **Brands**, **Mailboxes**, **Real-time alert webhooks**, **Assistant quality**, and **Audit history**).
  - **Project pages, by group:** **Daily work** (**Companies**, **My tasks**, **Inbox**, **Calls**, **Pipeline**, **Sales leads**), **Find companies** (**Lead Library**, **Signals**, **Inquiries**), **Outreach** (**Campaigns**, **Sequences**, **Mailbox**), **Checks and answers** (**Review queue**, **Training**, **Approved answers**, **Do our checks find good customers?**) and **Reports and setup** (**Overview**, **Research log**, **Duplicates**, **Assignment rules**, **Website forms**).
- **Top bar:** breadcrumb path, **Search or jump to…** (`Ctrl+K` or `⌘+K`), **Analysis running** indicator, **Notifications** bell, **View as** menu, and your account menu.
- **Refreshed screens across IMT:** **Today**, **Inbox**, **Calls**, **Signals**, **Training**, **Projects**, **Mailbox**, **Research log**, **Inquiries**, **Duplicates**, **Assignment rules**, **Website forms**, **Audit history**, and **Real-time alert webhooks** (plus the **Weekly scorecard** embedded in **Companies → Summary** and **Pipeline**) all share the same page header, compact responsive tables (with mobile field labels), count badges, and row menus.
- **Companies** (`Project → Companies`): view picker (**All companies**, **Mine**, **Unassigned**, plus your pinned and shared saved views), **View actions** menu, collapsible **Summary** box, **Filters** (including **No activity for** 7, 14, or 30 days), and compact table.
- **Company page:** compact header with six key fields (**Stage**, **Owner**, **Brand**, **Fit score**, **Lane**, **Service**), horizontal **Path** bar, collapsible **Guidance**, **Deal** / **Sales** panel, **Deals** related list, **Contacts**, **Tasks**, and **Activity** timeline.
- **Pipeline** (`Project → Pipeline`): **What moved since Monday** + **Forecast** strip, saved view picker, inactivity/owner/sort filters, and **Kanban** / **Table** tabs.
- **Bottom-right utility bar:** **My tasks** quick dock and **Assistant** button on every active project page.

### Step by step

1. Open **Companies**. Use the view picker next to the title to switch between **All companies**, **Mine**, **Unassigned**, or a saved view.
2. Filter the list (for example, open **Filters** and choose **No activity for 14 days**), then open **View actions** and click **Save as new view**.
3. Use **View actions** to adjust **Columns**, **Pin** / **Unpin** a view so it sits at the top of your list, **Save** changes, **Rename**, **Share with project** (or **Stop sharing** on a shared view), or **Delete** it.
4. Open **Pipeline** and switch between **Kanban** and **Table**. Each **Kanban** card shows the company name, owner initials, days in stage, fit score, expected monthly value, close date (highlighted if past due), and a **Stalled** badge when inactive.
5. To change a company's stage from **Kanban**, drag the card to an allowed column or open its card menu and click **Move to…** (or **Move company…** on a deal card) to open **Move \<company\> to…**. Moving backward or to **Not a fit** opens **Move to \<Stage\>** so you can enter a reason (required for **Not a fit**).
6. Click any company such as **Pinecrest Machinery**. Use the horizontal **Path** (**Mark as current stage**, **Move stage back**, and the **Stage history** clock icon) or open **Guidance** to see the next step.
7. Use the bottom-right utility bar on any active project page to open **My tasks** or **Assistant**.

### What you cannot do

- Only the person who created a private saved view can **Share with project**, **Rename**, or **Delete** it; another teammate's private view is hidden even from Managers (Managers can only **Stop sharing** or **Delete** shared views).
- You cannot move a company to a disallowed stage from **Kanban** or **Path** (for example, skipping the check from `New`/`Assigned`, or setting `Won`, `Lost`, `Call booked`, or `Later` outside the **Sales** dialogs).
- The bottom-right utility bar is hidden on **Projects**, **Settings**, **Setup checklist**, and archived projects.
- While using **View as** or inside an archived project, you cannot save views, move cards, move stages, or edit any company.

## 2. Unsubscribe handling and alerts

### What it is for

IMT stops emailing people who reply asking to opt out, alerts the right person when something needs fast action, and lets you send key events to a Slack, Discord, or generic JSON webhook (or personal Slack DMs — see Section 14).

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

## 3. Calendar invite files and one-way calendar sync

### What it is for

Downloads a standard `.ics` calendar file for a booked Sales call, or automatically pushes booked, moved, and cancelled Sales calls straight into each team member's **Google** or **Microsoft** calendar.

### Where to find it

- **Manual invite (`.ics`):** **Add to calendar** button on **Sales leads → Call booked**, on **Calls**, and on a company page's **Profile → Sales** panel.
- **One-way calendar sync:** **Workspace → Settings → Calendar**.

### Step by step

1. To download an `.ics` file, click **Add to calendar** on any booked Sales call from **Sales leads → Call booked**, **Calls**, or the company's **Profile → Sales** panel.
2. Open `call-<id>.ics` in Outlook, Google Calendar, or Apple Calendar. It creates a 30-minute UTC event (`Call with Pinecrest Machinery`) with the channel (Phone or Video meeting) and a link back to IMT. If the call is moved with **Move call**, downloading again keeps the same calendar ID and increments its update number so your calendar updates the existing event.
3. To enable automatic one-way sync for the workspace, open **Settings → Calendar** and expand **Workspace calendar app**.
4. Copy the displayed return address (`<origin>/calendar/return`) into your Google or Microsoft OAuth app, pick the provider, enter the client ID and client secret, and save.
5. Once saved, click **Connect my Google calendar** (or **Connect my Microsoft calendar**) to connect your own calendar. New, moved, or cancelled Sales calls assigned to you sync automatically. If a sync fails, **Settings → Calendar** shows a warning badge (`Calendar not updated`) with a link to the call.
6. Click **Disconnect** at any time to stop syncing to your calendar, or use **Workspace calendar app** to replace or remove the workspace app.

### What you cannot do

- Calendar invites (`.ics`) include only the company name, time, call channel, and IMT link; automatic synced calendar events include only the company name, time, and IMT link (never call channel, notes, contact email, or phone number).
- Sync is one-way from IMT to your calendar: editing or deleting an event in Google or Microsoft Calendar does not move or cancel the call in IMT.
- Replacing or removing **Workspace calendar app** disconnects everyone and clears pending calendar updates (existing events remain on calendars).
- You cannot download a calendar invite or change calendar settings while using **View as**, and **Add to calendar** is hidden on archived projects or completed/cancelled calls.

## 4. Audit and sign-in history

### What it is for

Shows a searchable log of important workspace actions, successful sign-ins, and failed sign-ins, with CSV export for review.

### Where to find it

**Workspace → Settings → Audit history** (or click the **Audit history** jump button near the top of **Settings**).

### Step by step

1. Open **Settings** and jump to **Audit history**.
2. Filter by **Person** (`All people` or one account; removed accounts show `— removed`), **Project** (`All projects`, `Workspace only`, or one project), **Action** (`All actions` or one plain-English action), and **From** / **To** dates.
3. Click **Filter** to run the search, or **Reset** to clear all filters.
4. Read the **Time**, **Person**, **Project**, **Action**, and **Details** columns. Use **Previous** and **Next** to page through results (50 rows per page).
5. Click **Download CSV** to save `audit-history.csv` (up to 10,000 rows matching your current filters).

### What you cannot do

- You cannot open **Audit history** or download the CSV while using **View as** (the section is hidden and the server blocks the request).
- Audit history never stores passwords, raw email bodies, comment text, hand-off notes, or call notes.
- You cannot edit or delete audit rows.

## 5. Deals, multiple opportunities, forecast, and monthly revenue targets

### What it is for

Tracks open deal forecasts (expected value, close date, confidence, next step), multiple deals on one customer, structured Won/Lost reasons and competitors, monthly revenue targets, pipeline movement, and Monday summary emails.

### Where to find it

- **Open deal fields & Next step:** **Deal** / **Sales** panel on a company's **Profile** tab.
- **Several deals per company:** **Deals** related list on a company's **Profile** tab.
- **Structured Won/Lost reasons & competitor:** **Call result**, **Won**, and **Lost** dialogs on **Sales leads** or the company page, and **Mark won** / **Mark lost** inside a deal modal.
- **Pipeline movement & Forecast:** **Project → Pipeline** (**What moved since Monday** and **Forecast · Monthly revenue for this month and next**).
- **Monthly revenue targets & Monday summary email:** **Workspace → Settings → Account** (**Monday summary email**) and **Project · Targets** (**Monthly revenue targets**), plus **Settings → Weekly targets** for weekly activity targets.

### Step by step

1. Open a handed-over company such as **Pinecrest Machinery**. In the **Deal** panel on **Profile**, click the edit icon beside **Expected value per month**, **Currency**, **Close date**, **Confidence** (`Likely`, `Possible`, `Long shot`, or `No confidence`), or **Next step**, type the new value, and save.
2. Scroll to the **Deals** related list to see every deal on the company (Stage, Monthly value, Close date, Owner). Click **New deal** to add a second or renewal deal, enter **Deal name**, **Expected value per month**, **Currency**, **Expected close date**, **Confidence**, **Sales owner**, and **Next step**, and save.
3. Click any deal name to edit an **Open** deal, or click **Mark won** / **Mark lost**. Choose a structured **Reason** (`Won`: `Price`, `Speed`, `Quality of proof`, `Relationship`, `Other`; `Lost`: `Price`, `Timing`, `Chose a competitor`, `No budget`, `No reply`, `Not a fit`, `Other`), optionally enter **Competitor (optional)** in **Deals** (or **Competitor** in the Sales call/deal dialog when `Chose a competitor` is chosen), add a **Deal note** in the Sales dialog if helpful, and save (**Confirm won** / **Confirm lost** in **Deals**).
4. Reassigning a company's Sales hand-off automatically moves open deals owned by the previous Sales person to the new Sales owner.
5. Open **Pipeline** to inspect **What moved since Monday** (**New offers**, **Close dates pushed**, **Deals won**, **Deals lost** — click **New offers** or **Close dates pushed** to filter **Companies** to those records). Expand **Forecast · Monthly revenue for this month and next** to compare **Target**, **Won**, **Expected**, **Weighted** (`Likely` 70%, `Possible` 40%, `Long shot` 10%), and **No confidence** by currency across all open deals, plus `No date · N deals outside the forecast`.
6. Open **Settings → Account** and toggle **Monday summary email** on or off to receive counts and links for each of your active projects at 08:00 on Mondays in the workspace time zone.
7. Expand **Project · Targets** in **Settings**, choose a project and month, enter **Monthly revenue targets** per currency, and click **Save targets**.

### What you cannot do

- You cannot add a deal before a company has been given to Sales (`Give this company to Sales to add a deal.`).
- Closed deals (**Won** or **Lost**) are protected from overwrites in the legacy Sales dialog (`This opportunity has already closed.`); when a company has multiple deals, close or edit each deal directly inside **Deals** (`Choose the deal to close in the company Deals list.`).
- Changing deal fields or next step never changes a company's qualification score, fit decision, or stage.
- If two people edit open deal fields at the same time, the older save is rejected (`Someone else changed this. Refresh first.`).
- You cannot edit deals, targets, or Monday summary settings in **View as** or on an archived project.

## 6. Contacts with buying roles and record activity timeline

### What it is for

Keeps track of multiple people at a company (for example, `Maya Patel — Decision maker` and `Samir Khan — Finance`) with where each detail came from, and puts all tasks, stage moves, calls, emails, and hand-offs in one **Activity** timeline on the company page.

### Where to find it

- **Contacts** related list on a company's **Profile** tab.
- **Activity** timeline in the right column of a company page.

### Step by step

1. Open a company such as **Harbor Valley Dental** and scroll to **Contacts**.
2. Review Name, Title, **Buying role** (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, `Other`), Email, Phone, and Source (`Website` or `Added by <person>`). Click **View all** to open **All contacts** if there are many.
3. Click **New** (opening **New contact**) or **Edit** on an existing contact to add or update contact details and choose a **Buying role**. If you enter a blank field for an existing website-sourced contact, IMT keeps the website value instead of erasing it.
4. If you change a contact's email address, IMT stops queued email sequences for that contact automatically. Erasing a contact also erases personal fields on matching campaign form submissions.
5. Scroll to **Activity** on the same page to scan tasks, stage moves, calls, emails, and hand-offs in chronological order. Use the **Task**, **Note**, **Email**, and **Call** tabs inside **Activity** to log a follow-up right from the record.

### What you cannot do

- While a company is in **New**, **Assigned**, or **Not a fit**, contact emails and phone numbers stay locked and display `Locked` (`Check and qualify this company first.`).
- You cannot add, edit, or erase contacts or log activity in **View as** or on an archived project.

## 7. My tasks

### What it is for

Gives everyone a clean follow-up task list — standalone or linked to a company — with due dates, quick access from the bottom-right utility bar, and overdue/due-today reminders in **Start my day**.

### Where to find it

- **Project → My tasks** in the left rail (full page).
- **My tasks** button in the bottom-right utility bar on any active project page (quick slide-over dock with **Open My tasks** link).
- **Tasks** related list and **Activity → Task** tab on any company page.
- **Assistant → Start my day** (shows overdue and due-today tasks with a **Show** link to **My tasks**).

### Step by step

1. Open **Project → My tasks** (or click **My tasks** in the bottom-right utility bar).
2. Use the **Task filter** dropdown to switch between **Open**, **Overdue**, **Today**, **Upcoming**, **No date**, and **Completed**, and use **Filter by teammate** (**My tasks**, each active project teammate, or **Owner removed**) to review everyone's tasks in the project. Open tasks whose owner left the workspace display an **Owner removed** badge.
3. Click **Add a task** on **My tasks**, click **New** on a company's **Tasks** list (opening **New task**), or use the inline **Activity → Task** tab, enter a title, optional **Due in your local time (optional)**, choose **Assigned to** (an active member of the project), and optional **Company (optional)**, then click **Add task**.
4. Tick a task's checkbox to mark it complete, untick it to reopen a completed task, or click **Delete** → **Confirm** to delete a task.

### What you cannot do

- You cannot assign a task to someone who does not belong to that project or to a removed account.
- Task titles are shown in the **Start my day** panel only; IMT never sends free-text task titles to the AI provider (only the due-task count is shared).
- You cannot create, edit, complete, reopen, or delete tasks in **View as** or on an archived project.

## 8. Email templates, snippets, Brand voice kit, Send later, and Outbox

### What it is for

Lets teams share Manager-approved email templates with version history, insert reusable `/` text snippets, enforce a Brand voice and proof kit across AI drafts, and schedule individual emails to send during the recipient's working hours with an **Outbox** to review or cancel them.

### Where to find it

- **Templates & snippets:** **Project → Sequences → Templates & snippets** tab (and **Templates** / **Save as template** / **Snippet (/)** inside the email composer).
- **Brand voice and proof kit:** **Workspace → Settings → Brands**, expand **Voice and proof kit** on any brand.
- **Send later & Outbox:** **Send later** inside any company's email composer, and **Project → Sequences → Outbox** tab.

### Step by step

1. Open **Sequences → Templates & snippets**. Under **Templates**, filter by status (**Draft**, **Approved**, **Retired**) or purpose (**First email**, **Follow-up**, **Reply**, **Meeting**).
2. Click **New template** (or **Save as template** from the email composer), set **Name**, **Purpose**, **Brand**, **Availability** (`Whole project` or `Only me`), subject, preview text, and body. Check the **First-email check** badge to catch links, images, or word-count issues early.
3. In an email, click **Merge field** to see what each field is, where it comes from and what it says for this company. Fields that hold a phrase, such as `{{site_health_issue}}`, must be checked before you send: click **Fix and humanize**, read the result, then **Use this version**. It fixes grammar and spelling in the whole email and rewords stiff lines so they sound like a person. You can use it on any email, and it starts by itself when you choose a template with these fields. `{{greeting}}`, `{{company_short}}` and `{{meeting_line}}` are ready to send as they are: they give a greeting with the contact's name, the company name without LLC or Ltd, and the meeting line for the company's country from your video sender details. Sequence emails fill these fields in when they send and are not checked, so use names and links there.
4. Click **Preview** to test merge fields against a real company in the project, or **Revisions** to inspect saved revisions (`v1`, `v2`, …). Editing an **Approved** template automatically saves a new revision.
5. Click **Approve** so BDAs and Managers see the template under **Approved templates** in the email composer, or **Retire** when it should no longer be used. `Only me` templates stay private to their owner across all template routes.
6. Switch to **Snippets** to create reusable text blocks with a shortcut (for example `/pricing` or `/intro`), set to `Whole project` or `Only me`. In the email editor, click **Snippet (/)** or type `/` directly in the message to pick and insert a snippet.
7. To set up a brand's voice, go to **Settings → Brands**, expand **Voice and proof kit**, add **Tone rules**, **Approved proof points** (each with a required internal source note — source notes stay inside IMT and are never sent to AI providers), and **Banned phrases** (banned phrases are removed automatically and unverified numbers are flagged across AI email, sequence, and reply drafts), then save.
8. To schedule an email, open the email composer on a qualified company. If the draft was created or improved by AI, review it and click **Approve AI draft** first (approval is recorded on the server for that exact saved draft; editing it clears approval until you approve it again). Click **Send later**, choose a working day and time in the recipient's estimated time zone (`Estimated <time zone>`), and confirm.
9. Open **Sequences → Outbox** to monitor queued messages across **Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, and **Cancelled**. Click **Edit / Reschedule** to change the time (and text for non-AI drafts; to change approved AI copy, click **Cancel to draft** and approve the revised draft before scheduling again), or **Cancel to draft** to pull a scheduled email back to drafts. For your own **Blocked** or **Cancelled** items, click **Restore draft** to recover the text (only the original sender can restore a blocked or cancelled message to drafts).

### What you cannot do

- Scheduling never bypasses IMT sending rules: the worker claims each due email atomically and rechecks sender role and project access, archived project/company status, lead revision, brand lock, the qualified gate, suppressions, the 3-email workspace cap, mailbox health and daily caps, first-email rules, and server-side AI approval right before delivery.
- A cancelled or rescheduled message cannot double-send. If a scheduled message fails a rule at send time it moves to **Blocked** with the reason and restores to Drafts only when no newer draft exists.
- If a company moves back behind the qualification gate, **Outbox** hides its locked recipient email address, replaces the subject with `Contact locked`, and disables editing or restoring.
- You cannot create, approve, retire, schedule, reschedule, or cancel templates, snippets, voice kits, or outbox emails in **View as** or on an archived project.

## 9. Sequence pause and branches, campaign payback, and email reports

### What it is for

Lets you pause a single company in a sequence without stopping everyone else, add `If no reply` follow-up tasks or stop branches to sequences, track campaign cost and revenue payback, and compare template revisions, sequence steps, and best send times.

### Where to find it

- **Per-company sequence pause & `If no reply` branches:** **Project → Sequences** (sequence editor and enrollment list) and each company's **Outreach** tab.
- **Campaign members & payback:** **Project → Campaigns** (click a campaign).
- **Email reports:** **Project → Sequences → Email reports** tab.

### Step by step

1. To build a branching sequence, open **Sequences**, create or edit a sequence, and on Steps 2–4 choose an `If no reply` action: send a follow-up email, **Create a call task**, **Create a task** (follow-up research/action task), or **Stop sequence**. Steps marked `If no reply` stop and do not fire once a reply arrives.
2. To pause just one company in a running sequence, open the sequence's enrollment table (or that company's **Outreach** tab) and click **Pause**. Optionally pick a **Resume on date** (or leave blank to pause indefinitely) and add a reason, then click **Pause company**. Click **Resume early** at any time to restart it.
3. Open **Campaigns** and create or edit a campaign to record an optional **Actual cost** and **Currency**.
4. Click a campaign to open its detail view. Manage **Campaign members** (add companies, update each company's **Member status**, or remove members) and review **Payback**: **Cost**, **Companies**, **Qualified**, **Replies**, **Wins**, **Revenue won — First-touch** (100% credited to each won company's first campaign), and **Revenue won — Even-split** (divided equally across every campaign a won company belongs to).
5. Open **Sequences → Email reports** to compare:
   - **Results by template revision** (Sent, Human replies, Positive, Calls booked, Hand-offs, Bounces, Unsubscribes, Opens approx.)
   - **Results by sequence step** (same metrics per sequence and step)
   - **Best send times (recipient time zone)** heatmap (weekday × hour reply rates in the estimated local time zone for each recipient's country; slots below the minimum sample display `too few`).

### What you cannot do

- Pausing one company never pauses other companies in the sequence, and an unsubscribe, hard bounce, or matching stop-on-reply still stops a paused enrollment immediately.
- Open counts in **Email reports** are approximate (only follow-up sequence emails with **Count opens** enabled carry the open pixel; first emails never do).
- You cannot edit sequences, pause/resume enrollments, edit campaign costs/members, or save changes in **View as** or on an archived project.

## 10. Assistant numbers, Start my day, Confirm cards, Email help, and Ctrl+K filters

### What it is for

Gives you ranked morning warnings and due tasks in **Start my day**, factual numbers answers in **Ask IMT**, human-confirmed action cards (**Confirm** / **Cancel**) with a **Proposed changes** history, guided **Email help** and reply triage on company pages, and instant plain-English company filtering via `Ctrl+K`.

### Where to find it

- **Start my day**, **Ask IMT**, **Proposed changes**, and **Email help:** click **Assistant** in the bottom-right corner on any active project page.
- **Plain-English filters:** click **Search or jump to…** in the top bar or press `Ctrl+K` (`⌘+K` on Mac).
- **Manual filter bar:** **Companies → Filters** (including **Channel**, **Email address**, **Calls** overdue, and **No activity for**).

### Step by step

1. Click **Assistant** in the bottom-right corner. On **Start my day** (uses no AI), review your Manager warnings and your own due/overdue tasks (`1 task is due` / `<N> tasks are due` with a **Show** link to **My tasks**):
   - Companies waiting for a Sales person
   - Unanswered replies in **Inbox**
   - Inquiries waiting more than 4 working hours
   - Paused mailboxes
   - Stalled booked calls or proposals (no call, email, reply, or note for 7 days)
   - Reply rate down by more than 30% compared with the prior 4 weeks (minimum 20 companies emailed)
   - Companies with no person assigned
   - The BDA with the most companies waiting to be checked
2. Switch to **Ask IMT** (when Assistant chat is enabled and tested in **Settings**) to ask numbers questions (`"How many companies are in each stage by brand?"`, `"Show this week's scorecard against targets"`, `"How did our campaigns perform in the last 30 days?"`, `"Compare our active sequences"`, `"What revenue did we win this month?"`).
3. Ask **Ask IMT** to prepare an action — for example, assigning up to 50 unassigned companies, logging a call, setting a **Sales next step**, moving a stage, setting a **Later** date, giving a company to Sales (**Note for Sales**), reopening a **Not a fit** company, enrolling in a sequence, or pausing/starting a campaign (**Change campaign status**). Review the **Confirm** card (showing `Before → After` and any skipped rows), fill any required note/date/reason, and click **Confirm** or **Cancel**. Cards expire 15 minutes after creation.
4. Click **Proposed changes** in the **Ask IMT** header to view all pending, done, expired, and cancelled Confirm cards in this project.
5. On any company page, expand **Email help** inside **Ask IMT** and click **Draft a first email**, **Draft a reply**, **Draft a follow-up after a call**, or **Triage the latest reply**. For a draft, click **Confirm and open composer** to review and edit it in the email composer before sending. Reply triage strips quotes, common sign-offs/signatures, mobile footers, and known contact details before AI, classifies the latest reply, and proposes the matching Confirm card while preserving the incoming reply link (`reply_to_message_id`) in the composer.
6. Press `Ctrl+K` (`⌘+K` on Mac), type a plain filter such as `qualified uae no email` or `overdue calls mine`, check the chips under **Show filtered companies** (ignored words appear under **Not understood: ...**), and press `Enter`.

### What you cannot do

- **Ask IMT** never changes records on its own — every write requires you to click **Confirm** on the card, and every email draft opens in the composer rather than sending automatically.
- **Ask IMT** stays locked until chat is unlocked on the server (`IMT_ASSISTANT_CHAT=1`), an OpenAI-compatible AI provider and key are saved in **Settings**, that exact provider, endpoint, and Assistant chat model passes the Assistant AI test (`IMT_ASSISTANT_TESTED`), and a Manager turns on **Enable assistant chat** in **Settings → Assistant**. Without that, only **Start my day** is available.
- **Ask IMT** never sends teammates' real names to the AI provider (it uses labels like `you`, `nobody`, or `Person 1`) and never sends your free-text task titles to the AI (only the count).
- Campaign and sequence metrics look back at most 90 days; `Ctrl+K` uses fixed rules rather than AI.
- **Assistant** is hidden on archived projects, and **Ask IMT** cannot send messages or confirm cards while in **View as**.

## 11. Find companies like this and Fill missing details

### What it is for

Lets Managers and BDAs use **Ask IMT** to discover new prospect companies matching an existing company (**Find companies like this**) or research public company websites to fill missing company details (**Fill missing details**), with upfront cost estimates and two-step confirmation before any paid call or record change.

### Where to find it

**Ask IMT** inside the bottom-right **Assistant** drawer on any active project page (Manager and BDA only).

### Step by step

1. To find look-alike companies, ask **Ask IMT** (for example, `"Find 10 companies like Pinecrest Machinery"`).
2. Review the **Find companies** card: it shows the search provider (**Tavily** or **Google Places**), estimated API credits/requests and USD cost, remaining monthly API cap, **Maximum estimated AI cost** and tokens, and remaining monthly assistant tokens. Click **Confirm search** (or **Cancel**). While running, the card shows `Processing… Checking for results.` with **Check status** and **Cancel** buttons.
3. When results return (**Choose companies to import**), review the candidate list: duplicates are flagged (`Already in this project` — disabled from import — or `Also in another project you can access`). Tick the companies you want, check source links, and click **Confirm import (N)** (imports do not run first checks automatically).
4. To enrich missing company facts (never contact details), open a company or ask **Ask IMT** to fill missing details for up to 50 companies. Review the **Fill in missing details** card with **Maximum estimated AI cost** and remaining tokens, then click **Confirm research** (while running, use **Check status** or **Cancel**).
5. Review each verified change (`Field · Empty → New value → Source link`), tick the specific companies and individual fields you want to apply, and click **Confirm updates (N companies, M changes)**. Services found are saved as research evidence while personal contact details stay untouched.

### What you cannot do

- **Find companies like this** and **Fill missing details** never run paid search or website research without your **Confirm** click, and waiting cards expire after 15 minutes.
- Concurrent searches share one durable monthly API cap; a failed paid confirmation cannot double-charge on retry; each research card enforces its estimated spending limit (if it stops partway, you can still save selected results and ask for a separate proposal for remaining company IDs); and saving already-paid results succeeds even if the remaining monthly token budget reaches zero.
- **Fill missing details** never overwrites personal contact details (name, email, phone) or researches person profile pages.
- Unavailable in **View as** or on archived projects.

## 12. Training coach, Practice calls, and Approved answers

### What it is for

Helps Managers draft and review qualification rules with AI (**Training coach**), lets BDAs and Sales rehearse prospect calls privately (**Practice a call**), and gives the whole team a Manager-approved Q&A library (**Approved answers**) that **Ask IMT** can quote with citations.

### Where to find it

- **Training coach:** **Project → Training** (expand **Training coach** below the rubric, or click **Draft rules from this document with AI** on an uploaded training document in the source library). Also linked as **Training coach** inside **Ask IMT**.
- **Approved answers:** **Checks and answers → Approved answers** in the left rail, and the **Approved answers** link inside **Ask IMT**.

### Step by step

1. In **Training**, save any in-progress rubric edits first, then expand **Training coach**.
2. Click **Review saved rules** to get feedback on your current criteria and exclusions, type a customer description or rule change and click **Propose draft rules**, or click **Draft rules from this document with AI** beside any uploaded training document.
3. Review the proposed draft-rule **Confirm** card in **Ask IMT** (showing added or updated rules and any optional **Must have** display flags). Click **Confirm** to save the changes to your draft rubric.
4. Notice the reminder on the card and in **Training**: **Must have** flags are for human review only and do not change fit-score weights. Saving a draft never publishes it — click **Publish** in **Training** separately when you are ready.
5. Open **Checks and answers → Approved answers** to manage the project's answer library. Search by question, brand, or tags, filter by **Status** (`Draft`, `Approved`, `Retired`), and click **New answer** (or **Edit** on a row) to enter a question, answer, brand, tags, and status.
6. In **Ask IMT**, ask `"Find an approved answer about…"` — IMT matches only **Approved** answers from active brands in the current project and quotes them with `[Answer #id]` citations (any forged citation is rejected). Answers tied to an archived brand show `Brand archived · not quoted in chat`. **Training coach** responds only to explicit training or rubric requests so normal company and email questions stay on their own skills.

### What you cannot do

- Saving draft rules from **Training coach** never publishes them automatically or changes scores until you run **Publish** in **Training**.
- **Ask IMT** never quotes `Draft` or `Retired` answers, or answers belonging to another project or an archived brand.
- Managers do not see the **Practice a call** button in **Ask IMT** (that role-play tool is for BDAs and Sales), and Managers cannot read teammates' private practice conversations.
- You cannot use **Training coach** or create/edit **Approved answers** in **View as** or on an archived project.

## 13. Assistant feedback and quality screen

### What it is for

Lets every user rate Assistant answers with thumbs up or thumbs down (with a short reason), and gives Managers an aggregate quality dashboard without exposing private chat conversations.

### Where to find it

- **Rating answers:** thumbs-up and thumbs-down buttons underneath every **Ask IMT** answer.
- **Manager dashboard:** **Workspace → Settings → Assistant quality** (or click the **Assistant quality** jump button near the top of **Settings**).

### Step by step

1. After receiving an answer in **Ask IMT**, click thumbs up if it helped, or thumbs down and pick a reason (**Wrong facts**, **Not useful**, **Too long**, **Unsafe or private**, or **Other**). You can update your rating later.
2. To review team-wide quality, open **Settings → Assistant quality**.
3. Switch the time period between **7**, **30**, and **90** days (or click **Refresh**).
4. Review the four summary KPIs: **Questions asked**, **People using it**, **Thumbs up rate**, and **AI cost this month**.
5. Check the **By skill** table (Skill, Uses, Up, Down, Top down reason, Avg answer time, Failures — attributed to the actual selected skill), the **Usage by person** table (Person, Role, Questions, Last used), and the **Latest evaluation** card (`Passed`, `Failed`, or `Not run`).

### What you cannot do

- **Assistant quality** shows aggregate counts and ratings only — Managers can never read teammates' private chat questions or transcripts.
- You cannot submit or change thumbs feedback while using **View as** or on an archived project.

## 14. Slack integration and Chrome extension company status

### What it is for

Delivers your eligible IMT alerts as direct messages in **Slack**, lets you look up a company in Slack with `/imt`, and shows whether the website you are browsing is already in IMT directly inside the Chrome extension popup.

### Where to find it

- **Slack setup & opt-in:** **Workspace → Settings → Slack**.
- **Chrome company status pairing:** **Workspace → Settings → Company status in Chrome**, and the IMT Chrome extension popup.

### Step by step

1. To set up Slack for the workspace, open **Settings → Slack** and expand **Workspace Slack app**.
2. In your Slack app configuration, point the `/imt` slash command request URL to `<origin>/slack/command` and grant bot permissions `commands`, `users:read`, `users:read.email`, `im:write`, and `chat:write`.
3. Paste the **Bot token** and **Signing secret** in IMT and click **Save app** (later you can **Replace app** or **Remove app**).
4. Tick **Also send my alerts to Slack** to receive your eligible IMT alerts by Slack DM (IMT matches your work email; DMs contain only the alert title and a link back to IMT).
5. In Slack, type `/imt` followed by the exact company name (for example `/imt Pinecrest Machinery`). Slack shows a private reply visible only to you with the company's status and link.
6. To see company status while browsing websites, install the IMT Chrome extension, open **Settings → Company status in Chrome**, and click **Connect Chrome** (or **Reconnect Chrome** / **Disconnect Chrome**).
7. When you open the Chrome extension on a company website, it checks the current tab's domain against your accessible IMT projects and shows matching records (`In IMT: <Stage> · Owner <Owner> · <Age>`, next step, and a link to open in IMT).

### What you cannot do

- Slack DMs and `/imt` never reveal companies from projects you cannot reach, never fire for archived projects or removed accounts, and never include personal contact emails or phone numbers.
- Replacing or removing **Workspace Slack app** turns off Slack alerts for everyone.
- Chrome extension status access ends automatically when you sign out of IMT or restart Chrome (reconnect in **Settings**).
- You cannot configure Slack, toggle your Slack preference, or connect/disconnect Chrome while using **View as**.

## 15. Assignment rules with preview

### What it is for

Automatically assigns new companies to the right person (or the person with the fewest open checks in a chosen group) based on country, industry, lane, channel, campaign, service fit, brand, or inquiry flag.

### Where to find it

**Reports and setup → Assignment rules** in the left rail (Manager only). Rules also run automatically in the background whenever an unassigned company arrives (manual add, inquiry, Chrome extension, CSV/XLSX import without "share evenly", online search, accepted signal, hosted campaign form, or website form).

### Step by step

1. Open **Reports and setup → Assignment rules** inside your project.
2. Create rules in priority order, matching any combination of country, industry, lane, channel, campaign, service fit, brand, or inquiry flag, and choose either a specific active BDA/Manager or an even-share group.
3. Enable, disable, reorder, or edit rules as needed.
4. Use the built-in test form to test a sample company against your rules and see which rule wins.
5. Click **Apply rules to unassigned** to preview which existing unassigned companies match, inspect the list, and click **Confirm (N)** to apply the rules.

### What you cannot do

- Applying rules never reassigns a company that already has an owner.
- Rules only assign to active BDAs or Managers in that project (never to Sales or removed accounts; inactive assignees are skipped so the next matching rule runs).
- You cannot create, edit, reorder, or apply rules in **View as** or on an archived project.

## 16. Duplicate review and merge

### What it is for

Finds companies that look like the same business (same website domain, same name, same business email domain, same phone number, or very similar name in the same country), warns when a domain already exists in another project you can reach (`Also in <Project>`), and merges two records into one without losing history.

### Where to find it

- **Reports and setup → Duplicates** in the left rail.
- Cross-project `Also in <Project>` warnings also appear during **Companies → Add companies → Upload a database** (import preview) and inside Chrome extension capture.

### Step by step

1. Open **Reports and setup → Duplicates** inside your project to review possible duplicate pairs and their match reasons.
2. Mark unrelated businesses as **Different companies** or postpone with **Decide later** (you can reveal postponed pairs again when needed).
3. On a true duplicate pair, click **Same company — merge**, choose which company to keep (the older company by default), and pick field-by-field values (name, website, country, city, industry, employees, brand, and contact details).
4. Confirm the merge. IMT moves contacts, emails, replies, calls, comments, company DNA, qualification history, stage history, hand-off, deals/opportunities, tasks, audits, and submissions onto the surviving company in one transaction (keeping the surviving company's current video and moving the other video to history), keeps all email suppressions intact, and logs the merge in **Audit history**.

### What you cannot do

- Locked contact phone numbers and emails are never revealed on pre-qualification duplicate pairs (`Same phone number` is shown instead of raw digits).
- Merging preserves a fixed brand lock on either company (marked `(fixed)` so it cannot be switched), respects locked contacts, and keeps each contact's true field origin (`Website` vs manually added).
- You cannot merge records or change duplicate decisions in **View as** or on an archived project.

## 17. Inquiries inbox, inbound escalation, and repeat contact

### What it is for

Groups all incoming `They came to us` inquiries in one screen, alerts Managers if an inquiry waits over 4 working hours without action, and highlights and alerts the owner right away when an existing company submits a form again.

### Where to find it

- **Find companies → Inquiries** in the left rail (groups inquiries into **New**, **Waiting for a check**, **Overdue**, and **Contacted us again**).
- **Contacted us again** badge on the **Companies** table and inside the company page header.
- Top-bar **Notifications** bell and **Assistant → Start my day** Manager warnings.

### Step by step

1. Open **Find companies → Inquiries** to review incoming companies across **New**, **Waiting for a check**, **Overdue**, and **Contacted us again**.
2. Watch your **Notifications** bell and **Start my day** warnings for `Inquiry waiting over 4 working hours without action (<wait>).` (sent once per overdue inquiry to active Managers).
3. When an existing company submits a hosted campaign form or website form again, IMT keeps the existing company details intact, adds the **Contacted us again** badge on **Companies** and the company header, and sends a bell alert (`Contacted us again via <Campaign>.`) to the Sales owner (if handed over), otherwise the assigned BDA/Manager, otherwise active Managers.
4. Click any inquiry or alert to assign an owner, run a check, or follow up.

### What you cannot do

- Escalation sends only one alert per overdue inquiry (it does not spam repeat alerts).
- Archived projects are skipped automatically.
- You cannot run escalation actions or edit records in **View as** or on an archived project.

## 18. Website forms with UTM

### What it is for

Lets your own website contact form send inquiries straight into IMT while recording marketing tags (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`) and displaying them on the company page.

### Where to find it

- **Setup & snippets:** **Reports and setup → Website forms** in the left rail (Manager only).
- **Hosted campaign forms:** `/c/:token` links copied from **Project → Campaigns** also capture UTM tags automatically.
- **Saved UTM tags:** **Where it came from** panel on the company page (**UTM tags** list: `Source`, `Medium`, `Campaign`, `Content`, `Term`).

### Step by step

1. Open **Reports and setup → Website forms** to create a website form, set allowed website origins and a daily submission limit, and copy its ready-to-paste HTML snippet (which includes the hidden spam trap field and required consent checkbox).
2. Use the overflow action menu on a form row to edit settings, copy the snippet again, **Rotate link** (invalidating the old public endpoint immediately), or delete the form.
3. For hosted campaign forms, append UTM query parameters to the copied `/c/:token` link (for example `?utm_source=linkedin&utm_campaign=spring`).
4. When a visitor submits either form, IMT creates a `New` company marked **They came to us** (or records a repeat submission if the company already exists) and displays any captured **UTM tags** inside the company's **Where it came from** panel.

### What you cannot do

- A repeat form submission never overwrites details on an existing company.
- Public submissions require consent, enforce rate and daily limits, and return the same neutral page whether a company was new, a repeat, or dropped as spam.
- You cannot create, edit, rotate, or delete website forms in **View as** or on an archived project.

## 19. "Do our checks find good customers?" report

### What it is for

Checks whether companies with higher fit scores actually turn into qualified leads, replies, positive replies, booked calls, won deals, and revenue — broken down by score band, training version, service, source, and month.

### Where to find it

**Checks and answers → Do our checks find good customers?** in the left rail (Manager only).

### Step by step

1. Open **Checks and answers → Do our checks find good customers?** inside your project.
2. Review conversion tables across **Score band** (`0–49`, `50–59`, `60–79`, `80–100`), **Training version**, **Service**, **Source**, and **Month**.
3. Companies checked fewer than 30 days ago appear separately under **Too new** so fresh checks do not distort mature conversion rates.
4. Any group with fewer than 10 mature checked companies is flagged **Too few to tell**. Every percentage displays the raw `(count/checked)` figures behind it.

### What you cannot do

- This report is read-only; it never changes fit scores, stages, or training rules.

## 20. Prepare for this call and Why contact this company now? briefs

### What it is for

Gives you a short, cited one-company brief before a booked call (**Prepare for this call**) or before reaching out to an early-stage company (**Why contact this company now?**). Every bullet cites its IMT source (`[Source]`) and unsupported bullets are dropped before you see them.

### Where to find it

- **Prepare for this call:**
  - **Sales leads:** on any row with a booked call.
  - **Calls:** on any row at stage `Call booked`.
  - **Company page:** directly in the company header when a call is booked.
  - **Ask IMT:** type `Prepare for this call` (while on a company page) or `Prepare for this call with Pinecrest Machinery`.
- **Why contact this company now?:**
  - **Companies:** row **Actions** menu on an unarchived company at `New`, `Assigned`, or `Qualified`.
  - **Company page:** directly in the company header on an unarchived company at `New`, `Assigned`, or `Qualified`.
  - **Ask IMT:** type `Why contact this company now?` (while on that company page).

### Step by step

1. Make sure Assistant chat is unlocked (the configured OpenAI-compatible model has passed the AI chat test) and **Enable assistant chat** is turned on in **Settings → Assistant**.
2. Click **Prepare for this call** (or **Why contact this company now?**) on a matching company.
3. The **Ask IMT** drawer opens in a fresh conversation and returns a structured card:
   - **Prepare for this call** covers: *Who they are*, *Qualification*, *What happened so far*, *Hand-off*, *Deal* (including open deal forecast values, close dates, confidence, and next steps, plus closed deal terms, reasons, and competitors), *Open questions*, *Three questions to ask*, and *Possible objections and answers*.
   - **Why contact this company now?** covers: *Why it fits*, *Why now*, *What is missing*, *Next step*, and *Question to investigate*.
4. Click **Copy brief** to copy the plain text to your clipboard (the button changes to **Copied**).

### What you cannot do

- Briefs never send contact names, contact emails, phone numbers, teammates' names, full email bodies, closed deal names, text containing the word `private` (across notes, call notes, or deal fields), deleted comments, cleared notes, tasks, or other companies to the AI provider.
- **Why contact this company now?** is refused for companies already past `Qualified` (for example `Contacted` or `Replied`) or archived.
- You cannot generate a brief while using **View as** or inside an archived project.

## 21. Bulk AI qualification guard rails and clearer email errors

### What it is for

Shows an upfront token and dollar estimate before every bulk AI qualification run, confirms bulk runs with a 6-digit verification code emailed to your own account email via **System email** (on by default), keeps single checks to one at a time per person, lets Managers cap BDA batch sizes, BDA rolling hourly checks, and workspace monthly AI qualification spending, and explains failed email server sends in plain English without leaking credentials.

### Where to find it

- **Bulk qualification confirmation dialog** (appears before every bulk AI check):
  - **Project → Companies:** select companies and click **Run AI qualification** (**Run AI qualification** dialog → **Start checks**).
  - **Upload a database** (**Companies** or **Today**): after importing, click **Qualify imported leads** (**Run AI qualification** dialog → **Start checks**).
  - **Discover companies** (**Companies → Add companies → Find online** or **Today**): select candidates and click **Import & qualify (`<N>`)** (**Import and qualify** dialog → **Import and start checks**).
  - **Project → Signals:** select signals and click **Accept & qualify selected** (**Accept and qualify** dialog → **Accept and start checks**).
  - **Project → Training** (and the **Companies** requalification banner, Manager only): click **Requalify `<N>` leads**, **Requalify now**, or **Requalify every lead…** (**Requalify leads** dialog → **Requalify `<N>` leads**).
- **Qualification limits:** **Workspace → Settings → Sales process → Qualification** (card **AI qualification limits**).
- **Model prices:** **Workspace → Settings → AI → AI cost** (**Model prices** section — also linked as **Set model prices** in **Qualification** and **Model prices (Manager)** inside unpriced confirmation dialogs).
- **System email and clearer email errors:** **Workspace → Settings → Email and outreach → System email** (sends bulk verification codes, invites, password resets, and Monday summaries; shows **Send test email** and `Last send failed:` alerts), **Settings → Workspace → Team** (where each teammate's account email is stored), and **Outreach → Mailbox** / **Settings → Email and outreach → Mailboxes**.

### Step by step

1. Open **Settings → Sales process → Qualification** and scroll to **AI qualification limits**:
   - **Email a code before bulk AI runs** (default **On**): requires a 6-digit verification code sent via **System email** before checking more than one company across **all projects** (applies to both Managers and BDAs). Make sure **System email** is set up and working, and that every person who runs bulk checks has an email address on their account in **Settings → Workspace → Team**. Untick this box and click **Save limits** if your team does not want the emailed code step.
   - **Companies per BDA batch** (default `10`, range `1`–`500`): sets the most companies a BDA can check in a single batch run. Managers are not subject to this BDA cap (explicit selections allow up to `500`, and only Managers can start project-wide requalification).
   - **Company checks per BDA per rolling hour** (default `30`, minimum `1`): limits total company qualification checks a BDA can start across **all projects** in the last 60 minutes, counting both single-company checks and each company started inside a batch.
   - **Monthly qualification limit (USD)** (blank by default for `No limit`, steps of `$0.01`): sets an optional workspace-wide USD cap across all projects that resets on the 1st of each month (UTC).
   - Click **Save limits** (`Qualification limits saved.`, logged in **Audit history**).
2. To see dollar estimates and enforce the monthly USD limit, open **Settings → AI → AI cost** (or click **Set model prices** / **Model prices (Manager)**). Under **Model prices**, enter **Model** (or click a `+ <model>` chip under **Models seen:**), **Input ($ / 1M)**, and **Output ($ / 1M)** in US dollars per million tokens, and save. Until prices are set for the active qualification model, confirmation dialogs show `About <tokens> tokens on <model>. Price not set.` (never `$0.00`), and unpriced usage counts tokens only without counting toward or blocking the USD limit.
3. Before starting any bulk run — selected companies, imported leads, Discovery **Import & qualify**, **Signals → Accept & qualify selected**, or project-wide **Requalify leads** — check the confirmation dialog and complete the emailed code step when required:
   - The dialog shows `Check <N> companies with AI.`, estimated tokens and USD cost on the active model, and `Monthly qualification budget remaining — <$amount | No limit>`.
   - If the estimate exceeds the remaining budget, it warns `The estimate exceeds the remaining budget. Checks stop when the budget runs out.`
   - When **Email a code before bulk AI runs** is **On** and more than one company is selected, the dialog also shows `We will email you a verification code before starting these checks.` Click the start button (**Start checks**, **Import and start checks**, **Accept and start checks**, or **Requalify `<N>` leads**) to email a 6-digit code to your own account email via **System email** (button shows `Sending code...`).
   - Open the email sent to your account address. It contains the workspace name, company count, project name, active AI model, estimated tokens and cost (or `Cost is unknown because the model has no price.`), your 6-digit verification code, its 10-minute expiry, and a warning to tell your Manager if you did not start the run.
   - In the dialog (`Check your account email for a six-digit code. It expires in 10 minutes.`), type the 6 digits into **Verification code** and click **Verify and start checks**.
   - Each code works once for that exact selection, stays valid for **10 minutes**, and allows up to **5 wrong tries** (`Incorrect verification code. Try again.`, then `Five incorrect attempts. Request a new verification code.`). If a code is rejected on an import or signal acceptance, nothing is imported or started.
   - If the email does not arrive or the code expires, wait 60 seconds (`Resend available after 60 seconds`) and click **Resend code**. You can request at most **1 code every 60 seconds** (`Wait 60 seconds between code requests.`) and **5 codes per rolling hour** (`You can request five codes per hour. Try again later.`). Each new code replaces any earlier code for that selection.
   - When **Email a code before bulk AI runs** is **Off**, clicking the start button starts checks directly without sending an email.
   - Checking a **single company** never asks for a verification code (even when the setting is **On**), but each person can run only **one single check at a time** (`One check at a time`).
   - Bulk jobs run in the background one company at a time; use **Analysis running** in the top bar to follow progress or stop after the current company. Archived companies are skipped.
4. Understand what happens when **Monthly qualification limit (USD)** is reached:
   - Priced AI qualification spending across all projects for the current UTC month (including failed calls that reported token usage; deleting a company or project never erases recorded spend) counts toward the limit.
   - Any check already in progress can finish (which may take recorded spend slightly over the limit), while a running batch stops before its next company.
   - Confirmation dialogs show `Monthly qualification budget remaining — $0.00` and alert `Monthly qualification limit reached.` with the start button disabled, and new single or bulk checks are blocked until the next month or until you raise or clear the limit.
   - Active **Managers** receive a bell notification (`Monthly qualification limit of $<limit> reached for <YYYY-MM> (UTC).`) linking straight to **Settings → AI → AI cost**.
5. When configuring **Settings → Email and outreach → System email** (or a project **Mailbox**), click **Send test email** (or test the mailbox). While **Email a code before bulk AI runs** is **On**, bulk runs are refused until **System email** is set up and working (`Set up System email in Settings to receive the code.`, or the System email delivery error) and the person starting the run has an account email (`Ask your Manager to add your account email to receive the code.`). If sending fails, IMT shows a specific plain-English cause without showing passwords or raw mail server text:
   - **Certificate name mismatch:** `The mail server's certificate does not match this SMTP host. Use the server name your email host gives for secure mail (for example server123.web-hosting.com).` **Shared-hosting tip:** If `mail.<domain>` fails with a certificate mismatch, enter the hosting server's own secure mail hostname from your hosting panel (for example `premium140-3.web-hosting.com`) in **SMTP host**, save, and test again.
   - **Untrusted certificate:** `The mail server's certificate could not be trusted. Ask your email host for the secure SMTP server name.`
   - **Wrong sign-in:** `The mail server refused the username or password.`
   - **Host not found:** `The SMTP host could not be found. Check the host name.`
   - **Connection or port problem:** `Could not connect to the mail server. Check the host and port (465 for TLS, 587 for STARTTLS).`
   - **Other rejection:** `The mail server rejected the message. Check the SMTP settings and try again.`

### What you cannot do

- Bulk estimates expire after 5 minutes (or immediately if the model, prices, or matched count change); stale confirmations ask you to `Review the new qualification estimate and confirm again.` and refresh the quote.
- While **Email a code before bulk AI runs** is **On**, you cannot start any bulk run (more than one company) until **System email** is set up and working and your account has an email address.
- You cannot reuse an expired code, a code after 5 wrong tries, or an older code after requesting a new one (`This code is expired or unavailable for this selection. Request a new code.`).
- You cannot run more than one single-company check at a time per person (`One check at a time`).
- You cannot edit **AI qualification limits**, save **Model prices**, request a verification code, confirm a bulk run, or edit **System email** while using **View as** or on an archived project.

---

# Chapter 2: BDA

As a **BDA** (`researcher`), you work only in projects assigned to you. You find companies, check company DNA, qualify leads, send or schedule emails, log BDA calls, answer replies, practise calls, and hand interested companies to Sales.

## 1. Workspace layout, saved views, and Kanban board

### What it is for

Keeps your own companies first, gives you custom saved list views and inactivity filters, lets you move allowed cards on **Kanban**, and keeps **My tasks** and **Assistant** docked at the bottom right.

### Where to find it

- **Left rail:**
  - **Workspace:** **Today**, **Projects**, **Settings** (account security, **Monday summary email**, **Calendar**, **Slack**, **Chrome extension**, and **Company status in Chrome**).
  - **Project pages, by group:** **Daily work** (**Companies**, **My tasks**, **Inbox**, **Calls**, **Pipeline**), **Find companies** (**Lead Library**, **Signals**, **Inquiries**), **Outreach** (**Campaigns**, **Sequences**), **Checks and answers** (**Review queue**, **Training**, **Approved answers**) and **Reports and setup** (**Overview**, **Research log**, **Duplicates**).
- **Companies:** opens on **Mine** by default. Use the view picker and **View actions** to switch or save custom views.
- **Pipeline:** **What moved since Monday** + **Forecast** strip, saved views, and **Kanban** / **Table** tabs.
- **Bottom-right utility bar:** **My tasks** dock and **Assistant** button on active assigned projects.

### Step by step

1. Open **Companies**. Your view starts on **Mine**. Switch to **Unassigned** to pick up new work using **Take it**, or open **Filters** to filter by **No activity for 7 / 14 / 30 days**.
2. Use **View actions** to **Save as new view**, choose **Columns**, **Pin** / **Unpin**, **Rename**, **Share with project** (or **Stop sharing**), or **Delete** views you own.
3. Open **Pipeline** to inspect **Kanban** cards (with expected monthly value, close date, and **Stalled** badge). Drag a card or open its card menu and click **Move to…** (or **Move company…** on a deal card) to open **Move \<company\> to…** and move across allowed BDA stages.
4. Click **My tasks** or **Assistant** in the bottom-right utility bar on any active assigned project page.

### What you cannot do

- You cannot open unassigned projects (they appear as not found).
- You cannot see **Sales leads**, **Mailbox**, **Assignment rules**, **Website forms**, **Do our checks find good customers?**, or workspace admin sections in **Settings**.
- You cannot **Share with project**, **Rename**, or **Delete** another person's private saved view.
- You cannot assign a company to another teammate (you can only **Take it** when unassigned or release your own).
- You cannot use **View as** (Manager only), or make changes / open **Assistant** in an archived project.

## 2. Unsubscribe handling and alerts

### What it is for

Protects recipients automatically when they reply asking to stop emails, and sends you bell (and optional Slack) reminders when your own callbacks or calls need attention.

### Where to find it

- **Project → Inbox** to read matched replies and possible unsubscribe suggestions.
- Top-bar **Notifications** bell for alerts on companies you own.

### Step by step

1. When a recipient clearly replies asking to stop emails, IMT blocks their address automatically, stops active sequences for them, and sends you a bell alert if you own the company: `<Company>: asked not to be emailed again. Further emails are blocked.`
2. If **Inbox** shows `Possible unsubscribe mention — review in Inbox before blocking.`, read the reply yourself. If they really want off your list, click **Unsubscribe** to confirm the block.
3. Watch your **Notifications** bell for `BDA callback due now` (fires at 09:00 on your callback date) and `Booked call starting in 15 minutes` (if you own a booked call).

### What you cannot do

- You cannot click **Remove this block** on an automatic reply block (Manager only).
- You cannot open **Settings → Real-time alert webhooks** or change bell/webhook settings.
- You cannot send emails or confirm unsubscribes on an archived project.

## 3. Calendar invite files and one-way calendar sync

### What it is for

Lets you download a `.ics` calendar invite for a booked Sales call on a company you own, or connect your own **Google** or **Microsoft** calendar once your Manager sets up the workspace calendar app.

### Where to find it

- **Add to calendar** button on **Calls** and on the **Profile → Sales** panel of a company you own.
- **Settings → Calendar** (shown once your Manager has saved **Workspace calendar app**).

### Step by step

1. After you hand a company to Sales and a call is booked, open **Calls** or the company's **Profile → Sales** panel. If you own the lead or call, click **Add to calendar** to download `call-<id>.ics`.
2. If your Manager enabled workspace calendar sync, open **Settings → Calendar** and click **Connect my Google calendar** (or **Connect my Microsoft calendar**). Click **Disconnect** whenever you want to turn sync off.

### What you cannot do

- You cannot open the **Sales leads** page, or book, move, or record results for Sales calls.
- You cannot download a calendar invite for a company owned by another BDA.
- You cannot configure **Workspace calendar app** (Manager only).

## 4. Audit and sign-in history

### What it is for

Workspace security log for Managers.

### Where to find it

Not available to BDAs.

### Step by step

No steps for BDAs. Your own sign-ins and key project actions are recorded automatically for Managers to review.

### What you cannot do

- You cannot view **Audit history** or download `audit-history.csv` (Manager only).

## 5. Deals, multiple opportunities, forecast, and monthly revenue targets

### What it is for

Lets you see how much revenue your handed-over companies and deals are generating, read the pipeline forecast, keep **Next step** up to date on companies you own, and opt in or out of the **Monday summary email**.

### Where to find it

- **Companies → Summary** and **Pipeline** (**What moved since Monday**, **Forecast · Monthly revenue for this month and next**, **Monthly revenue added**, **Lost this month**, **Recurring now**, clickable deals drawer).
- Company **Profile → Deal / Sales** panel and **Deals** related list (read-only for deals; **Next step** editable on companies you own).
- **Settings → Account → Monday summary email**.

### Step by step

1. Open **Pipeline** to review **What moved since Monday** and expand **Forecast · Monthly revenue for this month and next**.
2. Open a company you own and handed to Sales. View all open, won, or lost deals in the **Deals** related list (including structured Won/Lost reasons and competitor names).
3. In the **Deal** panel on a company you own, click the edit icon beside **Next step** to update the agreed next step.
4. Open **Settings → Account** to toggle **Monday summary email** on or off.

### What you cannot do

- You cannot create deals, edit expected value, expected close date, or confidence, or close deals as **Won** or **Lost** (`Only Sales or a Manager can change a deal.`).
- You cannot edit **Next step** on a company owned by another BDA.
- You cannot edit weekly activity targets or **Monthly revenue targets** (Manager only).
- You cannot change anything in an archived project.

## 6. Contacts with buying roles and record activity timeline

### What it is for

Lets you store and update multiple contacts with buying roles on a company, and track all activity in one timeline.

### Where to find it

**Contacts** related list on a company's **Profile** tab and the right-column **Activity** timeline.

### Step by step

1. Qualify the company first to unlock contact emails and phone numbers.
2. In **Contacts**, click **New** (opening **New contact**) or **Edit** on an existing contact to add or update a person's name, title, **Buying role** (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, `Other`), email, and phone.
3. Review or erase contacts as needed; changing a contact's email automatically stops queued sequences for that contact.
4. Use the **Activity** timeline tabs (**Task**, **Note**, **Email**, **Call**) to log follow-up work straight from the company page.

### What you cannot do

- You cannot see contact emails or phone numbers while a company is in **New**, **Assigned**, or **Not a fit** (`Locked`).
- You cannot add, edit, or erase contacts in an archived project.

## 7. My tasks

### What it is for

Lets you keep personal follow-up tasks linked to companies in your assigned projects, visible on **My tasks**, in the bottom-right dock, on company pages, and in **Start my day**.

### Where to find it

- **Project → My tasks** in the left rail.
- Bottom-right utility bar **My tasks** dock.
- Company page **Tasks** related list and **Activity → Task** tab.
- **Assistant → Start my day** (overdue and due-today tasks with a **Show** link).

### Step by step

1. Open **My tasks** (full page or bottom-right dock) and filter by **Open**, **Overdue**, **Today**, **Upcoming**, **No date**, or **Completed**.
2. Click **Add a task** on **My tasks**, click **New** on a company's **Tasks** list (opening **New task**), or use the inline **Activity → Task** tab, enter a title, optional due date/time, and optional linked company, then click **Add task**.
3. Tick a task to mark it complete, untick it to reopen a completed task, or click **Delete** → **Confirm** to delete your own tasks.

### What you cannot do

- You cannot create, edit, complete, reopen, or delete another person's tasks (you can read tasks attached to a company in your project, but only edit your own).
- You cannot create or change tasks in an archived or unassigned project.

## 8. Email templates, snippets, Brand voice kit, Send later, and Outbox

### What it is for

Lets you use Manager-approved email templates, save drafts or personal templates and snippets, insert `/` snippets in the composer, and schedule emails for the recipient's working hours with **Outbox** control.

### Where to find it

- **Project → Sequences → Templates & snippets** tab, and inside any company's email composer (**Templates**, **Save as template**, **Snippet (/)**).
- **Send later** in the email composer, and **Project → Sequences → Outbox** tab.

### Step by step

1. Open **Sequences → Templates & snippets** to browse approved project templates, preview them against a company (**Preview**), inspect **Revisions**, or click **New template** to create a **Draft** template or `Only me` personal template.
2. Under **Snippets**, create your own `Only me` snippets or use `Whole project` snippets. Inside the email editor, click **Snippet (/)** or type `/` to insert one.
3. In a qualified company's email composer, choose an approved template or write your message. If AI drafted or improved the text, review it carefully and click **Approve AI draft** first (tracked on the server for that exact saved draft; editing it requires approving again).
4. Click **Send later**, choose a working day and time in the recipient's estimated time zone (`Estimated <time zone>`), and confirm.
5. Open **Sequences → Outbox** to check **Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, and **Cancelled** emails, and click **Edit / Reschedule**, **Cancel to draft**, or **Restore draft** on your messages. To edit approved AI copy, click **Cancel to draft** and approve the revised draft before scheduling again.

### What you cannot do

- You cannot **Approve** or **Retire** project templates (Manager only) — drafts you create stay **Draft** until a Manager approves them, and `Only me` templates remain private to their owner.
- You cannot edit **Settings → Brands → Voice and proof kit** (Manager only), though its tone rules, approved proof points (never its internal source notes), and banned phrases automatically apply to your AI drafts.
- Sending rules are rechecked right before scheduled delivery, and **Outbox** hides locked recipient email addresses and subjects (`Contact locked`) if a company is not qualified.
- You cannot schedule or send emails in an archived project.

## 9. Sequence pause and branches, campaign payback, and email reports

### What it is for

Lets you pause or resume an individual company in a sequence, work with `If no reply` follow-up tasks, view **Campaign members** and **Payback** read-only, and read **Email reports**.

### Where to find it

- **Project → Sequences** (enrollments & **Email reports** tab) and each company's **Outreach** tab.
- **Project → Campaigns** (read-only campaign details, **Campaign members**, and **Payback**).

### Step by step

1. On a sequence enrollment or a company's **Outreach** tab, click **Pause** to pause just that company (optional **Resume on date** and reason), or click **Resume early** to restart it.
2. Open **Campaigns** and click a campaign to view **Campaign members** and **Payback** (**Cost**, **Companies**, **Qualified**, **Replies**, **Wins**, **Revenue won — First-touch**, and **Revenue won — Even-split**).
3. Open **Sequences → Email reports** to check **Results by template revision**, **Results by sequence step**, and **Best send times (recipient time zone)** (estimated by country, with `too few` on small slots).

### What you cannot do

- You cannot activate, pause, or edit whole sequences, or create/edit campaigns, set **Actual cost**, or add, update, or remove **Campaign members** (Manager only).
- You cannot pause or resume enrollments in an archived project.

## 10. Assistant numbers, Start my day, Confirm cards, Email help, and Ctrl+K filters

### What it is for

Gives you your daily BDA queue and due tasks in **Start my day**, numbers answers and **Confirm** cards in **Ask IMT**, **Email help** and reply triage on company pages, and `Ctrl+K` plain-English filters.

### Where to find it

- **Assistant** button in the bottom-right corner on active assigned projects (**Start my day**, **Ask IMT**, **Proposed changes**, **Email help**).
- **Search or jump to…** (`Ctrl+K` / `⌘+K`) in the top bar.

### Step by step

1. Click **Assistant** to check **Start my day** (companies to check, replies, calls due, and your overdue/due-today tasks with a **Show** link to **My tasks**).
2. In **Ask IMT**, ask numbers questions (`"How many qualified companies are in each lane?"`, `"Show this week's scorecard"`, `"How did our campaigns perform in the last 30 days?"`, `"Compare our sequence variants"`, `"What revenue did we win this month?"`).
3. Ask **Ask IMT** to propose allowed BDA actions — such as logging a call, updating **Next step** on a company you own, moving an allowed stage, giving your company to Sales (**Note for Sales**), or enrolling in a sequence — and click **Confirm** or **Cancel** on the card (or check **Proposed changes**).
4. On a company page, expand **Email help** in **Ask IMT** and click **Draft a first email**, **Draft a reply**, **Draft a follow-up after a call**, or **Triage the latest reply**. Reply triage strips quotes, signatures, mobile footers, and contact details before AI and keeps the reply link when opening the composer. Click **Confirm and open composer** to review and edit any draft before sending.
5. Press `Ctrl+K` (`⌘+K` on Mac), type a filter such as `qualified germany no email` or `mine overdue calls`, check the preview chips, and press `Enter`.

### What you cannot do

- You do not see Manager-only warnings (paused mailboxes, slowest BDA, reply-rate drops) in **Start my day**.
- You cannot confirm Manager-only actions (such as assigning companies to other teammates, reopening `Not a fit`, or pausing/starting campaigns) or Sales-only actions (such as setting `Later`).
- You cannot enable or configure Assistant chat settings (Manager only), and **Assistant** is hidden on archived projects.

## 11. Find companies like this and Fill missing details

### What it is for

Lets you ask **Ask IMT** to discover new companies similar to a good fit in your project or fill missing website facts for up to 50 companies, with upfront API/token estimates and two-step confirmation.

### Where to find it

**Ask IMT** inside the bottom-right **Assistant** drawer on any active assigned project.

### Step by step

1. Ask **Ask IMT** `"Find 10 companies like Harbor Valley Dental"` (or any company in your project).
2. Check the **Find companies** card (provider, estimated API credits/cost, remaining cap, **Maximum estimated AI cost**, and remaining tokens) and click **Confirm search** (while running, use **Check status** or **Cancel**).
3. Review the returned candidates (**Choose companies to import** — `Already in this project` rows cannot be re-imported; `Also in another project you can access` warns you), tick the ones you want, and click **Confirm import (N)** (imports do not run first checks automatically).
4. To fill missing website facts on the open company or up to 50 companies, ask **Ask IMT** to fill missing details, click **Confirm research** (**Check status** and **Cancel** appear while running), review each verified `Empty → New value → Source link` change, tick the specific companies and fields to apply, and click **Confirm updates (N companies, M changes)**.

### What you cannot do

- Paid search or research never runs without your **Confirm** click, per-card spending limits and workspace monthly API/token caps are enforced, and saving already-paid results still succeeds if remaining monthly tokens reach zero.
- **Fill missing details** never alters personal contact details.
- Unavailable on archived or unassigned projects.

## 12. Training coach, Practice calls, and Approved answers

### What it is for

Lets you rehearse calls privately against an AI prospect (**Practice a call**) and look up Manager-approved answers (**Approved answers**).

### Where to find it

- **Practice a call:** button inside **Ask IMT** when viewing a company page.
- **Approved answers:** **Checks and answers → Approved answers** in the left rail, and the **Approved answers** link inside **Ask IMT**.

### Step by step

1. Open a company such as **Harbor Valley Dental**, open **Assistant → Ask IMT**, and click **Practice a call**.
2. Practise your opener and objection handling. The AI uses only that company's website quotes and your current practice conversation. Your practice transcript stays private to your account.
3. Open **Checks and answers → Approved answers** to search questions, brands, or tags, or ask **Ask IMT** `"Find an approved answer about…"` to get an exact **Approved** answer from an active brand with an `[Answer #id]` citation.

### What you cannot do

- You cannot use **Training coach** or **Draft rules from this document with AI** (Manager only).
- You cannot create, edit, approve, or retire **Approved answers** (Manager only — read-only for BDAs).
- You cannot see another teammate's **Practice a call** sessions.
- Unavailable on archived projects.

## 13. Assistant feedback and quality screen

### What it is for

Lets you rate each **Ask IMT** answer so Managers can improve quality across skills.

### Where to find it

Thumbs-up and thumbs-down buttons directly below every **Ask IMT** answer.

### Step by step

1. Click thumbs up if an **Ask IMT** answer was helpful, or click thumbs down and choose a reason (**Wrong facts**, **Not useful**, **Too long**, **Unsafe or private**, or **Other**).
2. Click the other thumb later if you want to change your rating.

### What you cannot do

- You cannot open **Settings → Assistant quality** (Manager only).
- You cannot rate answers on an archived project.

## 14. Slack integration and Chrome extension company status

### What it is for

Lets you opt into Slack DMs for your own eligible alerts, look up companies in Slack with `/imt`, and see IMT company status inside the Chrome extension popup.

### Where to find it

- **Settings → Slack** (shown once a Manager configures the workspace Slack app).
- **Settings → Company status in Chrome** (when the Chrome extension is installed).

### Step by step

1. Open **Settings → Slack** and tick **Also send my alerts to Slack** to receive your eligible alerts (`BDA callback due now`, `Booked call starting in 15 minutes`) as Slack DMs.
2. In Slack, type `/imt` followed by the exact company name to see a private reply visible only to you (limited to projects you are assigned to).
3. Open **Settings → Company status in Chrome** and click **Connect Chrome**. When you open the Chrome extension on a company website, it shows whether that domain is already in any project assigned to you (`In IMT: <Stage> · Owner <Owner> · <Age>`).

### What you cannot do

- You cannot configure, replace, or remove **Workspace Slack app** (Manager only).
- `/imt` and Chrome company status never show companies from unassigned projects.
- Chrome status disconnects automatically when you sign out or restart Chrome.

## 15. Assignment rules with preview

### What it is for

Automatically assigns incoming companies to the right BDA without waiting for manual assignment.

### Where to find it

Runs automatically in the background whenever new unassigned companies arrive.

### Step by step

1. When you add a company, import a file without picking an owner, or a form inquiry arrives, IMT checks the Manager's assignment rules and assigns it automatically if a rule matches.
2. If you are assigned by a rule, the company appears in your **Mine** view and triggers a bell notification.

### What you cannot do

- You cannot open **Reports and setup → Assignment rules** or create, edit, test, preview, or apply rules (Manager only).

## 16. Duplicate review and merge

### What it is for

Lets you check possible duplicate pairs in your assigned projects, see `Also in <Project>` warnings during imports or Chrome capture, and mark pairs as **Different companies** or **Decide later** before a Manager decides whether to merge.

### Where to find it

- **Reports and setup → Duplicates** in the left rail.
- `Also in <Project>` warnings in **Upload a database** import preview and Chrome extension capture.

### Step by step

1. Open **Reports and setup → Duplicates** to review possible duplicate pairs in your project.
2. Mark unrelated companies as **Different companies** or postpone with **Decide later**.
3. Ask a Manager when two records really are the same business and should be merged.

### What you cannot do

- You cannot preview or run a merge (Manager only).
- You cannot see unassigned projects in cross-project `Also in <Project>` checks, and locked contact phone numbers are never shown on pre-qualification pairs (`Same phone number` appears instead of raw digits).

## 17. Inquiries inbox, inbound escalation, and repeat contact

### What it is for

Gives you one **Inquiries** screen for incoming `They came to us` leads and notifies you immediately if a company you own submits a form again.

### Where to find it

- **Find companies → Inquiries** in the left rail.
- **Contacted us again** badge on **Companies** and the company header, plus top-bar **Notifications** bell.

### Step by step

1. Open **Find companies → Inquiries** to view incoming companies grouped under **New**, **Waiting for a check**, **Overdue**, and **Contacted us again**.
2. Watch for the **Contacted us again** badge and bell notifications (`Contacted us again via <Campaign>.`) on companies you own.
3. Check and follow up on new inquiries within 4 working hours so they do not escalate to a Manager.

### What you cannot do

- You cannot trigger manual overdue escalation (Manager only) and do not receive the 4-hour overdue escalation bell alerts (those go to Managers).

## 18. Website forms with UTM

### What it is for

Captures incoming website and campaign form leads with UTM source tags and displays them on the company page.

### Where to find it

- Incoming leads appear in **Companies** and **Find companies → Inquiries** marked **They came to us**.
- Captured **UTM tags** (`Source`, `Medium`, `Campaign`, `Content`, `Term`) appear in each company's **Where it came from** panel.

### Step by step

1. Review new **They came to us** companies in **Find companies → Inquiries** or **Companies** as usual.
2. Open the company's **Where it came from** panel to see which campaign or **UTM tags** brought them in, plus any repeat submissions.

### What you cannot do

- You cannot open **Reports and setup → Website forms** or create, edit, copy snippets for, rotate, or delete website forms (Manager only).

## 19. "Do our checks find good customers?" report

### What it is for

Manager-only check-quality report.

### Where to find it

Not available to BDAs.

### Step by step

No steps for BDAs.

### What you cannot do

- You cannot view this report (Manager only; the server returns `403`).

## 20. Prepare for this call and Why contact this company now? briefs

### What it is for

Gives you a cited brief before a call (**Prepare for this call**) or a quick summary explaining why an early-stage company is worth contacting now (**Why contact this company now?**).

### Where to find it

- **Why contact this company now?:** **Companies** row **Actions** menu, the company header (on an unarchived company at `New`, `Assigned`, or `Qualified`), or **Ask IMT** (`Why contact this company now?`).
- **Prepare for this call:** **Calls** (on any row at `Call booked`), the company header (when a call is booked), or **Ask IMT** (`Prepare for this call`).

### Step by step

1. Open **Companies** (or a `Qualified` company page such as **Harbor Valley Dental**) and click **Why contact this company now?**.
2. Read the cited sections (*Why it fits*, *Why now*, *What is missing*, *Next step*, *Question to investigate*) in **Ask IMT** and click **Copy brief** if needed.
3. For a company with a booked call, click **Prepare for this call** in the company header or on **Calls** to read the full brief (including open deal forecast details).

### What you cannot do

- You cannot run **Why contact this company now?** on a company past `Qualified` (`Contacted`, `Replied`, `Call booked`, `Proposal`, `Won`, `Lost`, `Later`, `Not a fit`) or archived.
- Briefs require Assistant chat to be unlocked (after the configured model passes the AI chat test) and turned on by a Manager in **Settings → Assistant**, and cannot run in an archived project.

## 21. Bulk AI qualification guard rails and clearer email errors

### What it is for

Shows you the estimated tokens, cost, and remaining monthly qualification budget before every bulk AI run, confirms bulk runs with a 6-digit code sent to your own account email via **System email** (when turned on, the default), keeps single checks to one at a time, keeps BDA runs within your workspace's batch and rolling hourly limits, and protects the workspace monthly qualification budget.

### Where to find it

- **Project → Companies:** select companies and click **Run AI qualification** (**Run AI qualification** dialog → **Start checks**).
- **Upload a database** (**Companies** or **Today**): after importing, click **Qualify imported leads** (**Run AI qualification** dialog → **Start checks**).
- **Discover companies** (**Companies → Add companies → Find online** or **Today**): select candidates and click **Import & qualify (`<N>`)** (**Import and qualify** dialog → **Import and start checks**).
- **Project → Signals:** select posts and click **Accept & qualify selected** (**Accept and qualify** dialog → **Accept and start checks**; multiple signals for one company count as one check).

### Step by step

1. Trigger any bulk AI check from **Companies**, **Upload a database**, **Discover companies**, or **Signals**.
2. Read the confirmation dialog:
   - Check the company count (`Check <N> companies with AI.`), estimated tokens, active model, and estimated USD cost (or `Price not set.` if a Manager has not saved model prices in **Settings → AI → AI cost** yet).
   - Check `Monthly qualification budget remaining — <$amount | No limit>`.
3. Stay within your workspace's BDA batch size (default `10` companies per run). If you select more than the cap (for example, 11 companies with the default of 10), the dialog warns `Choose up to 10 companies per run. Ask a Manager to run a larger batch.` and disables the start button.
4. Click **Start checks** (or **Import and start checks** / **Accept and start checks**):
   - When your workspace requires email verification (on by default) and you are checking more than one company, the dialog shows `We will email you a verification code before starting these checks.` Clicking the start button sends a 6-digit code to your own account email via **System email**.
   - Check your account email. The message shows the workspace name, company count, project name, active AI model, estimated tokens and cost (or a note that the model has no price), the 6-digit code, its 10-minute expiry, and a reminder to tell your Manager if you did not start the run.
   - Enter the 6 digits in **Verification code** within **10 minutes** and click **Verify and start checks**. Each code works once for that selection and allows up to **5 wrong tries** (`Incorrect verification code. Try again.`, then `Five incorrect attempts. Request a new verification code.`). If you need a new code, wait 60 seconds (`Resend available after 60 seconds`) and click **Resend code** (up to **1 request per 60 seconds** and **5 per rolling hour**; requesting a new code replaces the earlier one).
   - If **Email a code before bulk AI runs** is turned off by a Manager, clicking the start button starts checks right away.
   - Checks run in the background one company at a time; use **Analysis running** in the top bar to watch progress or stop after the current company.
5. For **single-company checks**, no emailed code is needed, even when bulk email verification is on. However, you can run only **one single check at a time** (`One check at a time`).
6. Keep track of your rolling hourly allowance (default `30` company checks per rolling hour across all projects, counting both single checks and each company checked inside a batch). If you reach it, IMT shows `BDA limit of <cap> company checks per rolling hour reached.` and stops any running batch cleanly until earlier checks age past 60 minutes.

### What you cannot do

- While **Email a code before bulk AI runs** is **On**, you cannot start a bulk run if **System email** is not set up or is not delivering mail, or if your account has no email address — ask your Manager to fix **System email** or add your account email.
- You cannot run more than one single-company check at a time (`One check at a time`).
- You cannot start a batch larger than **Companies per BDA batch** (default `10`) or start project-wide requalification (**Training** shows `Ask an administrator to requalify them.`). Ask a Manager to run larger batches or project-wide requalification.
- You cannot open or change **Settings → Sales process → Qualification → AI qualification limits** (including **Email a code before bulk AI runs**), **Settings → AI → AI cost** (**Model prices**), or **Settings → Email and outreach → System email** (Manager only).
- Once **Monthly qualification limit (USD)** is reached, the confirmation dialog shows `Monthly qualification limit reached.` with the start button disabled, new checks are blocked, and only Managers receive the budget-reached bell notification.

---

# Chapter 3: Sales

As **Sales**, you reach only projects assigned to you and focus on handed-over companies, booked calls, proposals, multiple deals, and closed revenue.

## 1. Workspace layout, saved views, and Kanban board

### What it is for

Gives you a clean workspace focused on **Sales leads**, **Calls**, **Companies**, **Pipeline**, and **My tasks**, with saved views, inactivity filters, **Kanban** deal cards, and the bottom-right utility bar.

### Where to find it

- **Left rail:**
  - **Workspace:** **Today**, **Projects**, **Settings** (account security, **Monday summary email**, **Calendar**, **Slack**, **Chrome extension**, and **Company status in Chrome**).
  - **Daily work:** **Sales leads**, **Calls**, **Companies**, **Pipeline**, **My tasks**.
  - **More:** **Overview**, **Campaigns** (read-only), **Approved answers** (read-only).
- **Companies:** opens on **All companies** by default; use the view picker and **View actions** to create and pin custom views (such as `Mine` with **No activity for 7 days**).
- **Pipeline:** **What moved since Monday** + **Forecast** strip, saved views, and **Kanban** / **Table** tabs.
- **Bottom-right utility bar:** **My tasks** dock and **Assistant** button on active assigned projects.

### Step by step

1. Start on **Today** or **Sales leads** to review new hand-offs and booked calls.
2. Open **Companies** to filter or save custom views via **View actions**, or click **Add companies** for **Add an inquiry** or **Add one company**.
3. Open **Pipeline** to inspect **Kanban** deal values, close dates, and **Stalled** badges. On a company at `Replied` or later, you can move it to **Proposal** using **Kanban** (drag or open its card menu and click **Move to…** / **Move company…** to open **Move \<company\> to…**) or the company page **Path** (**Mark as current stage**).
4. Use the bottom-right utility bar on any active assigned project to open **My tasks** or **Assistant**.

### What you cannot do

- You cannot open unassigned projects (they appear as not found).
- You cannot open **Inbox**, **Sequences**, **Signals**, **Training**, **Review queue**, **Mailbox**, **Research log**, **Inquiries**, **Duplicates**, **Assignment rules**, **Website forms**, **Do our checks find good customers?**, or workspace admin sections in **Settings**.
- On **Companies**, you cannot **Upload a database**, **Find online**, **Archive**, **Export**, assign BDAs, run AI qualification, or delete companies.
- On **Path** or **Kanban**, you cannot move a company before `Replied`, and you cannot set `Qualified`, `Not a fit`, `Call booked`, `Won`, `Lost`, or `Later` outside the **Sales** dialogs.
- You cannot **Share with project**, **Rename**, or **Delete** another person's private saved view, use **View as** (Manager only), or make changes / open **Assistant** in an archived project.

## 2. Unsubscribe handling and alerts

### What it is for

Alerts you when a new Sales hand-off has waited more than 2 working hours without being taken or when one of your booked calls starts in 15 minutes.

### Where to find it

Top-bar **Notifications** bell (and optional Slack DMs — see Section 14).

### Step by step

1. Check the **Notifications** bell for:
   - `Sales hand-off waiting over 2 working hours` (sent to Managers and project Sales when a hand-off has not been taken).
   - `Booked call starting in 15 minutes` (sent to your bell 15 minutes before a booked call, or right away if booked less than 15 minutes ahead).
2. Click an alert to jump straight to the company or **Sales leads**.

### What you cannot do

- You cannot open **Inbox**, confirm unsubscribes, click **Remove this block**, or open **Settings → Real-time alert webhooks**.

## 3. Calendar invite files and one-way calendar sync

### What it is for

Downloads a standard `.ics` calendar file for any booked Sales call in your assigned project, or syncs your booked, moved, and cancelled Sales calls automatically to your **Google** or **Microsoft** calendar.

### Where to find it

- **Manual invite (`.ics`):** **Add to calendar** button on **Sales leads → Call booked**, on **Calls**, and on a company page's **Profile → Sales** panel.
- **One-way calendar sync:** **Workspace → Settings → Calendar** (shown once a Manager sets up the workspace calendar app).

### Step by step

1. Click **Add to calendar** on any booked call from **Sales leads → Call booked**, **Calls**, or the company's **Profile → Sales** panel to download `call-<id>.ics`.
2. If you reschedule using **Move call**, click **Add to calendar** again so your calendar updates the existing event (`SEQUENCE` increments on the same ID).
3. For automatic sync, open **Settings → Calendar** and click **Connect my Google calendar** (or **Connect my Microsoft calendar**). New, moved, and cancelled Sales calls assigned to you sync automatically. Click **Disconnect** whenever you want to stop syncing.

### What you cannot do

- Calendar invites and synced events never include personal contact emails or phone numbers.
- Editing an event inside Google or Microsoft Calendar does not move or cancel the call in IMT (sync is one-way from IMT).
- You cannot download an invite for a completed, missed, or cancelled call, or on an archived project.
- You cannot configure **Workspace calendar app** (Manager only).

## 4. Audit and sign-in history

### What it is for

Workspace security log for Managers.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot view **Audit history** or download `audit-history.csv` (Manager only).

## 5. Deals, multiple opportunities, forecast, and monthly revenue targets

### What it is for

Lets you manage open deal forecasts, add multiple deals for one customer, close deals with structured Won/Lost reasons and competitor names, track your pipeline forecast, and receive the **Monday summary email**.

### Where to find it

- **Sales leads**, the company page's **Profile → Deal / Sales** panel, and the **Deals** related list.
- **Pipeline** (**What moved since Monday** and **Forecast · Monthly revenue for this month and next**) and **Companies → Summary**.
- **Settings → Account → Monday summary email**.

### Step by step

1. Open **Sales leads** (or a company's **Profile → Sales** panel) and click **Take** on an unassigned hand-off.
2. In the **Deal** panel on **Profile**, click the edit icons to set **Expected value per month**, **Currency**, **Close date**, **Confidence** (`Likely`, `Possible`, `Long shot`, or `No confidence`), and **Next step**.
3. In the **Deals** related list, click **New deal** to add an additional opportunity for the same customer (for example, a phase-2 rollout or renewal), or click an existing open deal you own to update it or click **Mark won** / **Mark lost**.
4. In **Call result**, **Won**, **Lost**, or **Mark won** / **Mark lost**, pick a structured **Reason** (`Won`: `Price`, `Speed`, `Quality of proof`, `Relationship`, `Other`; `Lost`: `Price`, `Timing`, `Chose a competitor`, `No budget`, `No reply`, `Not a fit`, `Other`), optionally enter **Competitor (optional)** in **Deals** (or **Competitor** in the Sales dialog when `Chose a competitor` is picked), add a **Deal note** in the Sales dialog if helpful, and save (**Confirm won** / **Confirm lost** in **Deals**).
5. Open **Pipeline** to review **What moved since Monday** and expand **Forecast · Monthly revenue for this month and next** (showing **Target**, **Won**, **Expected**, **Weighted**, and **No confidence** per currency across all open deals, plus `No date · N deals outside the forecast`).
6. Open **Settings → Account** to toggle **Monday summary email** on or off.

### What you cannot do

- You cannot reassign a Sales hand-off or deal to another Sales person (only a Manager can change Sales ownership), and you cannot edit open deals or hand-offs owned by another Sales person.
- Closed deals (**Won** or **Lost**) are protected from overwrites in the legacy Sales dialog (`This opportunity has already closed.`); when multiple deals exist, close or edit each deal in **Deals** instead.
- You cannot edit weekly activity targets or **Monthly revenue targets** (Manager only).
- You cannot edit deals or forecasts in an archived project.

## 6. Contacts with buying roles and record activity timeline

### What it is for

Lets you view unlocked contacts and their buying roles on qualified companies, and track all calls, tasks, notes, and stage moves in one **Activity** timeline.

### Where to find it

**Contacts** related list on a company's **Profile** tab and the right-column **Activity** timeline.

### Step by step

1. Open a handed-over company and scroll to **Contacts** to check each person's title, **Buying role** (`Decision maker`, `Champion`, `Technical`, `Finance`, `Gatekeeper`, `Other`), email, phone, and source.
2. Scroll to **Activity** to review stage moves, calls, emails, tasks, and the hand-off, or add a **Task**, **Note**, or **Call** right from the record.

### What you cannot do

- You cannot add, edit, set buying roles on, or delete contacts (`Sales cannot do this.`). Ask a BDA or Manager to update contacts.
- You cannot see contact emails or phone numbers on companies still in **New**, **Assigned**, or **Not a fit** (`Locked`).

## 7. My tasks

### What it is for

Lets you keep personal follow-up tasks linked to companies in your assigned projects, accessible from the sidebar, bottom-right utility bar, company pages, and **Start my day**.

### Where to find it

- **Project → My tasks** in the left rail.
- Bottom-right utility bar **My tasks** dock.
- Company page **Tasks** related list and **Activity → Task** tab.
- **Assistant → Start my day** (overdue and due-today tasks with a **Show** link).

### Step by step

1. Open **My tasks** (full page or bottom-right dock) and filter by **Open**, **Overdue**, **Today**, **Upcoming**, **No date**, or **Completed**.
2. Click **Add a task** on **My tasks**, click **New** on a company's **Tasks** list (opening **New task**), or use the inline **Activity → Task** tab, enter a title, optional due date/time, and optional linked company, then click **Add task**.
3. Tick a task to mark it complete, untick it to reopen a completed task, or click **Delete** → **Confirm** to delete your own tasks.

### What you cannot do

- You cannot create, edit, complete, reopen, or delete another person's tasks.
- You cannot create or edit tasks in an archived or unassigned project.

## 8. Email templates, snippets, Brand voice kit, Send later, and Outbox

### What it is for

Gives Sales read-only access to approved project templates and snippets (for reference alongside video replies) while keeping bulk outreach, template management, and **Outbox** scheduling with BDAs and Managers.

### Where to find it

- **Outreach** tab on a handed-over company at `Replied` or later for prepared video replies.
- Read-only API access (`GET /templates`, `GET /snippets`) for approved project templates and shared snippets; Sales does not have the **Sequences** screen or the regular email composer.

### Step by step

1. After a company is handed over at `Replied` or later, use the **Outreach** tab (or **Ask IMT → Email help → Draft a reply**) when you need to send a prepared video reply.

### What you cannot do

- You cannot open **Sequences**, **Templates & snippets**, **Outbox**, or **Email reports**, create or edit templates/snippets, schedule **Send later** emails, or edit **Brand voice and proof kit** (`Sales cannot do this.`).
- You cannot send cold outreach emails — only a prepared video reply after hand-off at `Replied` or later.

## 9. Sequence pause and branches, campaign payback, and email reports

### What it is for

Lets you see which campaigns brought in handed-over companies and how campaigns are paying back, read-only.

### Where to find it

**More → Campaigns** in the left rail (read-only).

### Step by step

1. Open **More → Campaigns** and click any campaign to view its **Campaign members** and **Payback** totals (**Revenue won — First-touch** and **Revenue won — Even-split**).

### What you cannot do

- You cannot create, edit, pause, or start campaigns, edit **Actual cost**, add or remove **Campaign members**, or open **Sequences** / **Email reports** (`Sales cannot do this.`).

## 10. Assistant numbers, Start my day, Confirm cards, Email help, and Ctrl+K filters

### What it is for

Shows your booked calls, waiting hand-offs, stalled offers, and due tasks in **Start my day**, answers Sales numbers questions in **Ask IMT**, proposes allowed Sales **Confirm** cards, helps with prepared video replies and reply triage, and filters **Companies** via `Ctrl+K`.

### Where to find it

- **Assistant** button in the bottom-right corner on active assigned projects (**Start my day**, **Ask IMT**, **Proposed changes**, **Email help**).
- **Search or jump to…** (`Ctrl+K` / `⌘+K`) in the top bar.

### Step by step

1. Click **Assistant** to check **Start my day** (booked calls, waiting hand-offs, stalled offers, and your overdue/due-today tasks with a **Show** link to **My tasks**).
2. In **Ask IMT**, ask Sales numbers questions (`"How many hand-offs are in each stage?"`, `"Show this week's scorecard"`, `"What revenue did we win this month?"`).
3. Ask **Ask IMT** to prepare an allowed Sales action — such as logging a call, setting **Next step** on your deal, moving a handed-over company to **Proposal**, or setting a **Later** return date — and click **Confirm** or **Cancel** (or inspect **Proposed changes**).
4. On a handed-over company page at `Replied` or later, expand **Email help** in **Ask IMT** to click **Draft a reply** (prepared video reply only) or **Triage the latest reply** (which strips quotes, signatures, and contact details before AI and preserves the incoming reply link), then click **Confirm and open composer** to review before sending.
5. Press `Ctrl+K` (`⌘+K` on Mac) and type a filter such as `mine proposal` or `overdue calls`. For Sales, `mine` filters by your **Sales owner** hand-offs and `overdue calls` matches your overdue booked Sales calls.

### What you cannot do

- In **Ask IMT**, Sales cannot view campaign results or sequence results, and pipeline numbers show hand-offs only.
- Under **Email help**, Sales can only prepare a video reply (`Sales can only use a prepared video reply.`) and cannot draft cold first emails or follow-up outreach emails.
- You cannot confirm BDA or Manager actions (assigning leads, enrolling in sequences, giving to Sales, reopening `Not a fit`, changing campaign status).
- **Assistant** is hidden on archived projects.

## 11. Find companies like this and Fill missing details

### What it is for

BDA and Manager prospecting and website enrichment tools.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot run **Find companies like this** or **Fill missing details** (`Sales cannot do this.`).

## 12. Training coach, Practice calls, and Approved answers

### What it is for

Lets you rehearse upcoming Sales calls privately (**Practice a call**) and look up Manager-approved answers (**Approved answers**).

### Where to find it

- **Practice a call:** button inside **Ask IMT** when viewing a company page.
- **Approved answers:** **More → Approved answers** in the left rail, and the **Approved answers** link inside **Ask IMT**.

### Step by step

1. Open a company such as **Pinecrest Machinery**, open **Assistant → Ask IMT**, and click **Practice a call**.
2. Rehearse your discovery questions and objection responses privately (uses only that company's website quotes and your current practice chat; never changes the company record).
3. Open **More → Approved answers** to browse approved Q&A by brand or tags, or ask **Ask IMT** `"Find an approved answer about…"` to receive an **Approved** answer from an active brand with an `[Answer #id]` citation.

### What you cannot do

- You cannot open **Training** or use **Training coach** (`Sales cannot do this.`).
- You cannot create, edit, approve, or retire **Approved answers** (Manager only — read-only for Sales).
- You cannot view another teammate's practice sessions, or run practice calls in an archived project.

## 13. Assistant feedback and quality screen

### What it is for

Lets you rate each **Ask IMT** answer with thumbs up or thumbs down.

### Where to find it

Thumbs-up and thumbs-down buttons directly below every **Ask IMT** answer.

### Step by step

1. Click thumbs up if an answer helped, or click thumbs down and pick a reason (**Wrong facts**, **Not useful**, **Too long**, **Unsafe or private**, or **Other**).

### What you cannot do

- You cannot open **Settings → Assistant quality** (Manager only).
- You cannot rate answers on an archived project.

## 14. Slack integration and Chrome extension company status

### What it is for

Lets you receive your Sales alerts as Slack DMs, check a company in Slack with `/imt`, and see company status in the Chrome extension popup.

### Where to find it

- **Settings → Slack** (shown once a Manager configures the workspace Slack app).
- **Settings → Company status in Chrome** (when the Chrome extension is installed).

### Step by step

1. Open **Settings → Slack** and tick **Also send my alerts to Slack** to receive your eligible Sales alerts (`Sales hand-off waiting over 2 working hours`, `Booked call starting in 15 minutes`) as Slack DMs.
2. In Slack, type `/imt` followed by the exact company name to see a private reply visible only to you (limited to projects you are assigned to).
3. Open **Settings → Company status in Chrome** and click **Connect Chrome** to see whether a website you visit is already in IMT (`In IMT: <Stage> · Owner <Owner> · <Age>`).

### What you cannot do

- You cannot configure, replace, or remove **Workspace Slack app** (Manager only).
- `/imt` and Chrome company status never show companies from unassigned projects.
- Chrome status disconnects automatically when you sign out or restart Chrome.

## 15. Assignment rules with preview

### What it is for

Routes new companies to BDAs automatically when they enter a project.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales. Assignment rules only assign BDA/Manager ownership, never Sales ownership.

### What you cannot do

- You cannot view, edit, test, preview, or apply assignment rules (`Sales cannot do this.`).

## 16. Duplicate review and merge

### What it is for

Keeps project company lists clean before outreach.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot view **Duplicates**, record duplicate decisions, run cross-project duplicate checks, or merge records (`Sales cannot do this.`).

## 17. Inquiries inbox, inbound escalation, and repeat contact

### What it is for

Notifies you right away if a company handed over to you submits a campaign or website form again, and flags it with a **Contacted us again** badge.

### Where to find it

Top-bar **Notifications** bell and the **Contacted us again** badge on **Companies** and the company header.

### Step by step

1. If a company you own in Sales submits a form again, IMT sends you a bell alert (`Contacted us again via <Campaign>.`) and displays the **Contacted us again** badge on the company.
2. Open the company to follow up before your next call or offer.

### What you cannot do

- You cannot open **Find companies → Inquiries** or trigger escalation (`Sales cannot do this.`).
- You do not receive the 4-hour overdue BDA inquiry escalation alerts (those go to Managers).

## 18. Website forms with UTM

### What it is for

Brings website form leads into IMT with UTM marketing tags.

### Where to find it

Captured **UTM tags** appear in the **Where it came from** panel on the company page. Website form setup is not available to Sales.

### Step by step

1. Open a handed-over company that arrived via a form and check **Where it came from** to see its **UTM tags** (`Source`, `Medium`, `Campaign`, `Content`, `Term`).

### What you cannot do

- You cannot open **Reports and setup → Website forms** or create, edit, copy snippets for, rotate, or delete website forms (`Sales cannot do this.`).

## 19. "Do our checks find good customers?" report

### What it is for

Manager-only report on how well BDA checks predict won deals.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot view this report (`Sales cannot do this.`).

## 20. Prepare for this call and Why contact this company now? briefs

### What it is for

Gives you a short, cited brief before a booked call (**Prepare for this call**) covering who the company is, why they qualified, what happened before hand-off, open and closed deal details, three questions to ask, and likely objections.

### Where to find it

- **Sales leads:** on any row with a booked call (**Prepare for this call** button).
- **Calls:** on any row at stage `Call booked` (**Prepare for this call** button).
- **Company page:** directly in the company header when a call is booked (**Prepare for this call** button).
- **Ask IMT:** open **Assistant** and type `Prepare for this call` (while on a company page) or `Prepare for this call with Pinecrest Machinery`.

### Step by step

1. Open **Sales leads**, **Calls**, or the company page for a company with a booked call such as **Pinecrest Machinery**.
2. Click **Prepare for this call**.
3. Read the cited card in **Ask IMT** (*Who they are*, *Qualification*, *What happened so far*, *Hand-off*, *Deal* — including open deal forecast values, close dates, confidence, and next steps — *Open questions*, *Three questions to ask*, and *Possible objections and answers*).
4. Click **Copy brief** to copy the text to your clipboard (**Copied**).

### What you cannot do

- You cannot run **Why contact this company now?** (`Only a BDA or Manager can ask why to contact a company.`).
- Briefs require Assistant chat to be unlocked (after the configured model passes the AI chat test) and turned on by a Manager in **Settings → Assistant**, and cannot run in an archived project.

## 21. Bulk AI qualification guard rails and clearer email errors

### What it is for

Qualification cost confirmation, emailed verification codes before bulk runs, BDA batch and hourly caps, monthly qualification spending limits, **Model prices**, and **System email** / **Mailbox** setup are Manager and BDA tools.

### Where to find it

Not available to Sales.

### Step by step

No steps for Sales.

### What you cannot do

- You cannot run single or bulk AI qualification checks, open bulk confirmation dialogs, request verification codes, view or change **AI qualification limits**, edit **Model prices**, or configure **System email** or project **Mailboxes**.
