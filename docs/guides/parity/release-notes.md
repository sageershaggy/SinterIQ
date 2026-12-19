# Innovista Marketing Tool (IMT) — Sales Team Release Notes

This update brings a cleaner workspace, full deal and forecast tracking, safer email tools, smarter lead flow, calendar and Slack connections, and an expanded built-in **Assistant**.

The core IMT rule has not changed: **no email or call goes out before a person checks and qualifies the company.**

## Latest changes

- **Page-aware Assistant suggestions (`Suggested here`):** The **Assistant** panel now shows up to 5 ranked, rule-based suggestions above **Start my day** tailored to the screen you are on (**Suggested here** on list pages such as **Companies**, **Review queue**, **Pipeline**, **Signals**, **Campaigns**, **Sequences**, **Inbox**, **Calls**, and **My tasks**, and **For \<company\>** on a company page; hidden on **Today** and views already covered by **Start my day**). Suggestions run from fixed rules on existing IMT data at zero AI cost on page load; link items open the matching list already filtered to the counted rows, while items tagged **`Uses AI`** (**Why contact this company now?** and **Prepare for this call**) call AI only when clicked. Suggestions respect stored roles and project access, stay read-only for the viewed person in **View as** (with **`Uses AI`** items omitted), and remain hidden on archived projects (`409` on direct API requests).
- **Colour themes and project branding (`Settings → Workspace → Company theme`, `Settings → Your account → Appearance`, and `Project settings → Branding`):** Managers (outside **View as**) can open **Settings → Workspace → Company theme** to choose one of six workspace themes — **Innovista Teal**, **Midnight Indigo**, **Saffron Sunrise**, **Berry**, **Harbour Blue**, or **Forest** — with a deep sidebar in light and dark mode that applies to everyone and the sign-in page while keeping status colours unchanged. Everyone (including in **View as**) can open **Settings → Your account → Appearance** to set **Your view** (**Light**, **Dark**, or **Match my computer**; **Comfortable** or **Compact**) saved in their browser; company logo and app name stay under **Settings → Workspace → Company profile**. On active projects, Managers can set a project **Branding** logo (PNG or JPEG up to 200 KB and 1,200 px wide, saved immediately and readable only by people with access to that project), pick a swatch or custom `#RRGGBB` colour (too-light colours are refused with a readable suggestion), and toggle **Show a thin project-colour stripe across the top of every page** before clicking **Save branding**. Project colour appears on the project badge, optional top stripe, and chips in notifications, activity lists, and cross-project settings tables; archived projects cannot be rebranded.
- **Settings menu (`Workspace → Settings`):** Settings now uses a left-hand menu of grouped sections (**Your account**, **Workspace**, **Sales process**, **Email and outreach**, **AI**, **Lead sources**, **Integrations**, and **Security and audit**) with a **Find a setting** search box at the top. Each role sees only the sections that hold cards visible to it, chosen sections stay in the URL (`#settings?section=<id>`), and narrow screens replace the sidebar list with a grouped section picker dropdown above the content.
- **Kanban Full screen (`Pipeline → Kanban`):** Click **Full screen** on the **Kanban** tab to expand the **Kanban board** to fill the window (and enter browser full screen where allowed) while keeping your current **Filter by owner**, **No activity for**, and **Sort companies** filters and drag and drop working the same. Click **Exit full screen**, press `Escape`, or open a company link to return to **Pipeline** with the same filters (not shown on archived projects; works for all roles including **View as**).
- **Team guide book switch (`Settings → Team guide book`, Manager only):** Managers can switch **Show the guide book to everyone signed in** **On** or **Off** on any install (default **Off**, saves immediately). When **On**, every signed-in user opens the **Team Guide Book**, release notes, and user guides from **How this page works** and **Guide book** in the **Account menu**. Test guides and test CSV files stay sandbox-only. On the sandbox, all guides stay available as **Testing guides** even when the switch is **Off**.
- **Page help and action info icons:** Open **How this page works** under any page, sub-tab, or Settings section heading. It starts collapsed by default, collapses again whenever you switch pages or tabs, and shows **What it does**, **How to use it**, a role note matching your active (or **View as**) role, and — when **Team guide book** is on or on the sandbox — a **Team Guide Book** link (hidden when off on non-sandbox installs). Hover over or `Tab` to sidebar items, tabs, or Settings links (**Open setup guide** and **Workspace → Company profile**) for one-line hints, and hover, `Tab`-focus, or tap any `i` info icon beside an action or menu item (including disabled actions) to read what it does without running it.
- **Models by task (`Settings → AI → AI provider`, Manager only):** Keep all AI work on **Workspace default**, or choose a separate model (up to 120 characters) on the same workspace provider and key for each of five task groups: **Sorting and screening**, **Research and qualification**, **Writing and replies**, **Company DNA and training**, and **Assistant chat**. Leaving **Enter model ID…** empty shows **`Enter a model ID or choose Workspace default.`**, **Test** refuses invalid or API-key-like names before sending, and stale saves after another Manager saves or the provider changes return `409` (**`Settings changed, reload`**). Each row shows **Estimated cost** per 100 typical units (or **Not priced** until prices are saved under **AI cost**) and **Spent this month** — including failed AI calls that were charged, with usage recorded before prices were saved priced from current prices — plus **Use defaults for all** to reset. Switching the AI provider (or custom base URL) automatically clears saved task overrides back to **Workspace default**. **Assistant chat** uses its own task model and stays locked until that exact provider, endpoint, and model passes the Assistant AI test; changing the chat model displays a neutral warning (`Assistant chat may stay locked until this model passes the AI test`) and asks you to confirm **Change Assistant chat model?** (**Save model change**), and **AI provider** also warns and asks to confirm **Change workspace default model?** when changing the workspace default while **Assistant chat** inherits it.
- **OpenAI model compatibility for Assistant chat:** On OpenAI, **Assistant chat** needs a model that can call tools with reasoning off. `gpt-6-luna`, `gpt-6-sol`, and `gpt-6.1-terra` work. `gpt-6.1-sol`, `gpt-6.2-sol`, and Astra models cannot use Assistant tools and show **`The selected AI model cannot use Assistant tools. Choose another model for Assistant chat.`** Chat still unlocks only after the chosen model passes the Assistant AI test.
- **Assistant AI test reports every scenario:** Running the Assistant evaluation script (`scripts/assistant-eval.ts`) now evaluates the exact **Assistant chat** model saved under **Models by task** and continues through every scenario group instead of stopping on the first failed turn, recording each non-OK HTTP response with its status code and reason (while still stopping immediately if the spending limit is reached and refusing to issue an unlock key if any scenario fails).
- The Companies screen and back links now say **companies** consistently. Validation messages explain what to correct, including when a check is out of date.
- A reply cannot unlock an unchecked company. Archived companies block outreach changes, and unsubscribe requests still take effect.
- Sales can book calls only at **Replied**, **Audit sent**, **Call booked** or **Later**, subject to the usual ownership and working hours checks.
- Privacy screening now catches more personal details in URLs and reply signatures, including names with accents or titles such as Dr. Booking links remain usable.
- After a database upgrade, new companies no longer reuse retired company IDs. Old links stay separate from new records.

---

## 1. In one minute: the 10 biggest changes

1. **Cleaner workspace and Kanban pipeline:** Every screen uses compact tables, a collapsible left sidebar, saved views on **Companies**, a **Kanban** board on **Pipeline**, and a bottom-right bar for **My tasks** and **Assistant**.
2. **Multiple deals and revenue forecasts:** Track several **Deals** per company with monthly value, expected close date, confidence, next step, and **Won** or **Lost** reasons. **Pipeline** now shows **What moved since Monday** and **Forecast · Monthly revenue for this month and next**, and BDAs can see deal values and forecasts too.
3. **Contacts with buying roles and My tasks:** Add manual contacts with a **Buying role**, review a full **Activity** timeline on each company, and manage personal follow-ups from **My tasks** or the bottom-right dock.
4. **Templates, snippets, Brand voice kit, and Send later:** Save approved email templates and **Snippet (/)** shortcuts, set per-brand **Tone rules**, **Approved proof points**, and **Banned phrases**, schedule emails with **Send later**, and track them in **Sequences → Outbox**.
5. **Smarter sequences, campaign payback, and email reports:** Pause a single company in a sequence, add follow-up actions if there is no reply, track **Actual cost** and **Payback** on **Campaigns**, and review **Sequences → Email reports**.
6. **Automatic reply opt-outs and real-time alerts:** Clear opt-out replies block that email address across the workspace right away. Get bell alerts (and optional webhooks or Slack messages) for waiting hand-offs, wins, losses, paused mailboxes, overdue inquiries, and upcoming calls.
7. **Automated lead flow and check quality:** Route new companies with **Assignment rules**, clean up **Duplicates** with **Same company — merge**, track incoming leads in **Inquiries** and **Website forms**, and check scoring accuracy in **Do our checks find good customers?**.
8. **Calendar, Slack, and Chrome status:** Click **Add to calendar** on any booked call, turn on one-way **Google** or **Microsoft** calendar sync, look up companies in Slack, and see live company status while browsing in Chrome.
9. **Actionable Assistant with Confirm cards:** **Ask IMT** now proposes record updates with **Confirm** cards, helps draft and triage emails, finds and enriches companies with upfront cost estimates, prepares call briefs, coaches training rules, runs private practice calls, and quotes **Approved answers**.
10. **Quick plain-English search:** Press Ctrl+K (or Cmd+K on Mac) in **Search or jump to…** to jump to screens or filter **Companies** in plain English, such as qualified companies with no email or your own overdue calls.

---

## 2. What's new for Managers

- **Saved views, Kanban, and cleaner screens:** **Projects** is now a searchable table. **Today**, **Inbox**, **Calls**, **Signals**, **Training**, **Mailbox**, and **Research log** share the same compact layout. Use **Pipeline → Kanban** to scan expected values, past-due close dates, and **Stalled** badges at a glance.
- **Revenue targets and Monday summaries:** Set **Monthly revenue targets** and toggle **Monday summary email** on or off in **Settings → Sales process → CRM fields and pipeline**. Compare **Target**, **Won**, **Expected**, and **Weighted** monthly revenue in **Pipeline**.
- **Brand voice and approved templates:** Open **Settings → Brands → Voice and proof kit** to add **Tone rules**, **Approved proof points** (with internal source notes that stay inside IMT), and **Banned phrases**. In **Sequences → Templates & snippets**, click **New template**, test templates with **Preview**, inspect **Revisions**, and **Approve** or **Retire** project templates.
- **Campaign payback and reporting:** Only Managers create or edit **Campaigns**, set **Actual cost**, and manage **Campaign members**. Compare **Revenue won — First-touch** and **Revenue won — Even-split** under **Payback**, and open **Sequences → Email reports** and **More → Do our checks find good customers?** to see which messages and fit-score bands win business.
- **Lead flow controls:** Set up **More → Assignment rules** and click **Apply rules to unassigned** then **Confirm (N)**. Merge duplicate records safely in **More → Duplicates → Same company — merge**. Watch overdue inquiries (over 4 working hours) in **More → Inquiries**, and create **More → Website forms** with **UTM tags** and **Rotate link**.
- **Team task management:** In **Project → My tasks**, filter by teammate (including **Owner removed**), assign tasks to active project members, and complete, reopen, or delete tasks.
- **Safer outreach and alerts:** Review unclear opt-out mentions in **Inbox**. If an automatic reply block was triggered by mistake, only a Manager can click **Remove this block**. Choose **Bell** and **Webhook** delivery per project in **Settings → Sales process → Alerts** (**Real-time alert webhooks**; 15-minute call reminders and BDA callbacks stay **Bell only**).
- **Oversight, team guide book, models by task, quality, and integrations:** Read ranked warnings in **Assistant → Start my day**. Turn **Settings → Team guide book** (**Show the guide book to everyone signed in**) on or off for your workspace (default **Off**; test guides stay sandbox-only). Review sign-ins and actions in **Settings → Audit history** (with **Download CSV**). Choose separate models per task group and review monthly spend and estimates under **Models by task** in **Settings → AI → AI provider**. Check adoption and feedback in **Settings → Assistant quality**, and connect workspace apps in **Settings → Calendar** and **Settings → Slack**.
- **Training coach and Approved answers:** Expand **Training coach** in **Training** to review saved rules or draft new ones from a description or uploaded document. Publish **Approved** Q&A entries in **More → Approved answers** so **Ask IMT** can quote them.

---

## 3. What's new for BDAs

- **Faster daily list and saved views:** **Companies** opens on **Mine** by default. Filter by **No activity for** 7, 14, or 30 days, customize **Columns**, and use **View actions → Save as new view** and **Pin** to keep your working queues at the top.
- **Better pre-contact context:** Click **Why contact this company now?** from **Companies**, the company header, or **Ask IMT** on any New, Assigned, or Qualified company for a short, cited summary of why it fits and what to check next.
- **Contacts, buying roles, and tasks:** Once a company is **Qualified**, add or edit contacts under **Contacts** and label each person's **Buying role** (Decision maker, Champion, Technical, Finance, Gatekeeper, or Other). Log a **Note** or **Task** in **Activity**, and track your to-do list in **My tasks**.
- **Easier, safer email writing:** Pick Manager-approved templates with **Templates**, or insert reusable blocks with **Snippet (/)**. Use **Ask IMT → Email help** to draft messages or triage replies. Schedule emails for working hours in the recipient's estimated time zone with **Send later**.
- **Outbox and per-company sequence pause:** Track queued sends in **Sequences → Outbox** (**Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, **Cancelled**), and use **Edit / Reschedule** or **Cancel to draft** when plans change. Use **Pause** and **Resume early** to pause one company in a sequence without stopping everyone else.
- **Full revenue visibility:** You can now view open and closed **Deals**, **Pipeline** forecasts, and **Campaigns → Payback** in your assigned projects. You can also update **Next step** and click **Add to calendar** for booked calls on companies you own.
- **Inquiries, duplicates, and Chrome status:** Watch **More → Inquiries** and **Contacted us again** badges so inbound prospects are checked within 4 working hours. Mark unrelated pairs **Different companies** or **Decide later** in **More → Duplicates**. Turn on **Company status in Chrome** in **Settings → Email and outreach → Website status** to see whether a website is already in IMT while browsing.

---

## 4. What's new for Sales

- **One-click call preparation:** Click **Prepare for this call** right in the company header (as well as on **Sales leads**, **Calls**, and in **Ask IMT**) for a cited brief covering who they are, qualification evidence, hand-off context, deal details, three questions to ask, and likely objections. Click **Copy brief** to take it into your notes.
- **Calendar invites and sync:** Click **Add to calendar** on **Sales leads → Call booked**, **Calls**, or the company's **Profile → Sales** panel to download a calendar invite file. Moving a call with **Move call** updates the same invite, or connect automatic one-way sync in **Settings → Calendar**.
- **Inline deal editing and multiple deals:** Edit **Expected value per month**, **Currency**, **Close date**, **Confidence**, and **Next step** directly in the company **Deal** panel. Use **Deals → New deal** when one customer has more than one opportunity (such as a second phase or renewal).
- **Structured win/loss tracking and Kanban moves:** Record **Reason** and **Competitor** details when closing a deal **Won** or **Lost**. Drag handed-over **Replied** companies to **Proposal** on **Pipeline → Kanban**. Check **What moved since Monday** and **Forecast** on **Pipeline**.
- **My tasks, Activity, and Buying roles:** Keep follow-ups in **My tasks** (and the bottom-right dock). Check contact **Buying role** labels on the company page, view **UTM tags** under **Where it came from**, and log a **Task**, **Note**, or **Call** from **Activity**.
- **Prepared video replies and call practice:** Use **Ask IMT → Email help** to draft a prepared video reply or triage the latest reply after hand-off. Search **More → Approved answers**, and rehearse tough conversations privately with **Practice a call**.
- **Timely alerts and Slack lookup:** Get bell alerts (and optional Slack messages) when a Sales hand-off waits over 2 working hours or a booked call starts in 15 minutes. Use the Slack **/imt** command to check any company in your assigned projects.

---

## 5. The assistant

Open **Assistant** from the bottom-right utility bar on any active project page.

### What it can now do

- **Start my day (works without AI):** Shows your daily priorities, due tasks with a **Show** link to **My tasks**, and ranked Manager warnings right away.
- **Numbers and Confirm cards:** Ask plain-English questions about pipeline stages, weekly scorecards, campaigns, sequences, and revenue. When you ask the assistant to make a change (such as assigning companies, updating **Next step**, moving a stage, handing over to Sales, or pausing a campaign), it shows a **Confirm** card (**Before → After**, valid for 15 minutes) listed under **Proposed changes**.
- **Email help:** Draft a first email, a reply (prepared video replies only for Sales), or a follow-up after a call with **Confirm and open composer**, or run **Triage the latest reply** to classify an incoming reply and open the matching **Confirm** card.
- **Find and fill companies (Managers and BDAs):** Ask **Find companies like this** or **Fill missing details**. Before any paid search or website research runs, the card shows the provider, upfront maximum estimated cost, and remaining monthly limits, with **Check status** and **Cancel** buttons while it runs. You tick the exact companies or fields you want before clicking **Confirm import** or **Confirm updates**.
- **Training coach (Managers only):** From **Training**, click **Review saved rules**, **Propose draft rules**, or **Draft rules from this document with AI** to save draft rules via a **Confirm** card (with an optional **Must have** display flag). Normal company and email questions stay out of **Training coach**.
- **Practice a call (BDAs and Sales):** Rehearse discovery and objections on any company page in a private thread using only that company's public website quotes.
- **Approved answers (all roles):** Ask **Ask IMT** for an approved answer to get exact Manager-approved wording with a source citation, and rate any answer with thumbs up or thumbs down.

### What the assistant never does

- **Never changes IMT without your click:** Every record change and paid search waits for you to click **Confirm**.
- **Never sends emails on its own:** Drafts always open in the email composer for your review.
- **Never steps outside your role:** It logs your calls with a call **Confirm** card, searches only companies already in your project (Sales are told plainly that external search is not available to them), and tells a BDA that campaigns are managed by a Manager.
- **Never runs first checks on imported companies:** **Find companies like this** only imports the companies you select.
- **Never edits personal contacts during website research:** **Fill missing details** only fills company fields, never a person's email or phone.
- **Never publishes training rules automatically:** **Training coach** saves drafts only; a Manager must click **Publish** separately in **Training**.
- **Never shares private chats or sensitive data:** Chats and **Practice a call** threads stay private to you (even Managers cannot read them). Contact names, emails, phones, teammate names, task titles, internal proof-kit notes, deleted comments, cleared notes, closed deal names, and any text marked "private" are stripped before reaching AI.

### When Ask IMT chat unlocks

**Start my day** works right away on every active project. **Ask IMT** uses the **Assistant chat** model chosen under **Models by task** in **Settings → AI → AI provider** (or **Workspace default** if not overridden). On OpenAI, choose a model that can call tools with reasoning off (`gpt-6-luna`, `gpt-6-sol`, and `gpt-6.1-terra` work; `gpt-6.1-sol`, `gpt-6.2-sol`, and Astra models cannot use Assistant tools). Chat stays locked until chat is unlocked on the server, an OpenAI-compatible AI provider and key are saved in **Settings**, that exact provider, endpoint, and Assistant chat model passes the Assistant AI test, and a Manager turns on **Enable assistant chat** in **Settings → Assistant**.

---

## 6. Things that work differently now

- **AI email drafts must be approved before Send later:** Any email drafted or improved by AI needs **Approve AI draft** clicked before you can schedule it with **Send later**. Editing an approved AI draft clears approval until you approve it again. To edit approved AI copy already scheduled in **Outbox**, click **Cancel to draft**, edit it in drafts, and approve it again before rescheduling.
- **Archived projects open read-only:** Archived projects can still be opened to read records, but every change is blocked — including adding, editing, reordering, or deleting that project's **DNA questions**. The bottom-right **My tasks** and **Assistant** bar and **Add to calendar** are hidden, and no alerts, Slack messages, calendar syncs, or scheduled emails run. Managers can still invite people or update team membership for an archived project in **Settings** before clicking **Restore**.
- **Assistant imports do not run first checks:** Importing companies from **Find companies like this** adds them as **New** companies without running qualification checks automatically. You decide which companies to check and when.
- **Sales see Prepare for this call on the company page:** When a company has a booked call, Sales now see **Prepare for this call** directly in the company header, as well as on **Sales leads**, **Calls**, and in **Ask IMT**.
- **BDAs now see deal values and forecasts:** Deal amounts, **Pipeline** forecasts, **Monthly revenue targets**, and **Campaigns → Payback** are visible to BDAs across their assigned projects. BDAs can also update **Next step** on companies they own.
- **Clear opt-out replies block automatically:** When a reply's newly written text clearly asks to stop emails (ignoring quoted history, footers, and negations), IMT blocks that address across the workspace right away and stops active sequences. Unclear mentions stay in **Inbox** for review, and only a Manager can undo a mistaken auto-block with **Remove this block**.
- **Multiple deals replace single-deal overwrites:** A company can now hold several **Deals**. Closed deals cannot be overwritten from the older Sales result dialog; when a company has more than one deal, close or edit each deal inside **Deals**.
- **Private saved views stay private until the owner shares them:** Only the person who created a private view on **Companies** or **Pipeline** can **Rename**, **Share**, or **Delete** it.
- **View as blocks every write and admin screen:** While a Manager uses **View as**, all edits, **Ask IMT** messages, feedback buttons, calendar downloads, and **Audit history** are hidden or refused.

---

## 7. Before you start in the sandbox

Before rolling these changes out to live customer projects, walk through the new screens in the sandbox workspace:

1. Sign in with three separate browser profiles — one **Manager**, one **BDA**, and one **Sales** account — so you can check each role's view and permissions.
2. Use made-up companies and example email addresses across one active shared project, one unassigned project, and one archived project. Never send test emails, Slack messages, or calendar invites to real customers.
3. Keep the full reference manual and step-by-step test script open alongside your session:
   - Read [the IMT Team Guide Book](../imt-guide-book.md) for full day-to-day instructions for Managers, BDAs, and Sales.
   - Follow [the Sandbox Test Guide](test-guide.md) to tick off every feature, role boundary, and safety check before launch.
