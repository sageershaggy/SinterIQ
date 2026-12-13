# IMT Phase 3 Team Guide

**Sandbox URL:** https://imt.sb.zengineeringapp.com
**Build covered:** **Pending** — drafted before Phase 3 sandbox deployment (sandbox build commit and screenshots will be added after deployment).
**UI development status:** Campaigns (3.1), Public campaign form (3.2), "They came to us" priority (3.3), Company page tabs (3.4), and Weekly scorecard (3.6) are live in code. Scheduled DNA refresh (3.5) server rules are implemented; its UI controls (**Company refresh** in Settings, **Refresh now** and schedule note on Profile, and **What changed** on Today) are still in development and marked **Pending** below.
**Roles:** Manager (`sb-manager`), BDA (`sb-bda`), and Sales (`sb-sales`).

> **Safety note:** Never share passwords or API keys in chat or documents. Every example in this guide uses fictional sandbox test data only. Do not send outbound emails or messages to real prospects from the sandbox.

---

## What is new in Phase 3

Phase 3 adds online campaign forms as a new inbound way in, puts inbound companies ahead of the queues, brings each company onto four clear tabs around its Company DNA, tracks website changes within strict cost limits, and adds the weekly scorecard:

1. **Campaigns, lanes, and channels (3.1):** A Manager creates online campaigns inside a project with a **Name**, **Brand**, **Service**, **Where it runs** (ad channel), **For which companies** (lane), optional assignee (**Who checks the leads?**), **Page title**, **Short intro**, **Consent wording**, optional **Privacy link**, and **Daily cap**. Every company can also carry a **Lane** and **Channel** (set by import, by campaign, or from the company header).
2. **The public campaign form (3.2):** Starting a campaign makes a hosted form live at `/c/<token>` for anyone clicking an ad. It collects **Company**, **Your name**, **Work email**, **Phone**, **What do you need?**, and a required consent tick box, with rate limits, spam checks, daily caps, and no data leaked back to the visitor. Managers see a 14-day **Form activity** strip and can open **Submissions** to review consent records or click **Erase this person's details**.
3. **"They came to us" priority in the queues (3.3):** Companies that arrived through a campaign form or an inquiry (**Phone call**, **Email**, or **By hand**) carry a **They came to us** chip while at **New** or **Assigned** and sort ahead of found companies, oldest first, in **No person yet** and **Check these companies**. Every company page shows a **Where it came from** panel.
4. **Four company page tabs around DNA (3.4):** The nine older company tabs are now four tabs: **Profile**, **Outreach**, **Qualification**, and **Activity**. **Profile** combines the **Check** panel, **Company DNA** (stored sources, quoted answers, and **LinkedIn not added yet** from Phase 1), and five structured DNA fact cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**), each fact backed by a source and date. Old bookmarked tab links still open the right tab and section.
5. **Scheduled DNA refresh and "What changed" (3.5 — server implemented, UI in development):** Under the 13 December 2026 owner decision, scheduled DNA refresh **starts disabled by default**. When a Manager enables it, IMT re-reads only the website already on companies with a current qualification of `50` or more (`80+` weekly, `50` to `79` monthly), inside the off-peak window (**22:00 to 06:00 Asia/Dubai**), capped at **25 refreshes per day** and **2,000,000 tokens per month**. AI runs only when a page actually changes (one small change-note call, never web search or domain discovery). When a material change is found, IMT **only suggests requalification to the owner** and waits for an explicit click by an authorised person — it **never** queues or runs automatic requalification.
6. **Weekly scorecard by lane, brand, and channel (3.6):** A weekly summary strip sits above **Pipeline** and **Companies**, with a one-line summary on **Today** (`This week: <n> contacts, <rate> replies, <n> positive` · **Open scorecard**). Opening the **Monday review scorecard** shows the last 6 Monday-to-Monday weeks against workspace targets — including the Phase 3 **Reply rate** target of **4%** — with a switch for **All**, **By lane**, **By brand**, and **By channel**.

**Navigation in Phase 3:**
- **Workspace group (left sidebar):** **Today**, **Projects**, **Settings**.
- **Project group (Manager):** **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Sales leads**, **Training**.
- **Project group (BDA):** **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Training**.
- **Project group (Sales):** **Sales leads**, **Calls**, **Companies**, **Pipeline**.
- **More group:** **Overview**, **Review queue** (Manager and BDA), **Mailbox** (Manager only), **Research log** (Manager and BDA), and **Campaigns** (Sales, read-only).
- **View as switch (Manager only):** **Top right** of the top bar (`Manager | BDA | Sales`, read-only).

---

## Manager guide

> *[Screenshot pending — capture after Phase 3 sandbox deploy: `img/manager-campaigns.png` — Campaigns page with status chips, 14-day Form activity strip, and New from campaigns]*

### What you see in Phase 3

- **Project → Campaigns:** Full campaign table (**Campaign**, **Brand and service**, **Leads**, **Qualified**, **Interested**, **Status**), **New campaign** button, row actions (**Open the form**, **Submissions**, **Start** / **Pause**, **Edit**), 14-day **Form activity** strip per campaign, and **New from campaigns** below.
- **Settings → Lanes, channels and consent wording:** Workspace lists for **Lanes** (up to 20), **Channels** (up to 20; channels ending in `ad` appear in campaign setup), and **Default consent wording**.
- **Settings → Weekly targets:** Workspace targets for the **Monday review scorecard** (default `Reply rate (%)` = `4`, `Bounce rate max (%)` = `2`).
- **Settings → Company refresh *(UI pending)*:** Master switch (starts off), score bands, intervals, daily cap (`25`), monthly token limit (`2,000,000`), off-peak Dubai window (`22:00` to `06:00`), and monthly usage.
- **Today, Pipeline, and Companies:** The **This week** scorecard line on **Today**, the scorecard strip and **Open scorecard** table above **Pipeline** and **Companies**, and **They came to us** chips on warm inbound companies.
- **Company page:** Four tabs (**Profile**, **Outreach**, **Qualification**, **Activity**), editable **Lane** and **Channel** chips in the header, and **Where it came from** on the Profile right column.

### Daily routine

1. Open **Today** to check the **This week** scorecard line, the stage strip, and **No person yet** — assign warm **They came to us** companies first.
2. Open **Campaigns** to review live campaigns, check **Form activity (14 days)** for any spikes in **Blocked as spam**, **Refused**, or **Closed for today**, and review **New from campaigns**.
3. On Mondays, open **Pipeline** (or **Companies**) and click **Open scorecard** to run the **Monday review scorecard** across **All**, **By lane**, **By brand**, and **By channel**.
4. Once **Company refresh** UI is live *(pending)*, check **Settings → Company refresh** if a notification says the daily or monthly limit was reached, and check **Today → What changed** for recent company updates.

### Step-by-step jobs

#### 1. Manage lanes, channels, and default consent wording

1. Open **Settings** from the left sidebar and scroll to **Lanes, channels and consent wording**.
2. Under **Lanes**, type a new lane (up to 40 characters, max 20 lanes) and click **Add**, or click the remove (`×`) button on a lane you no longer want to offer. Removing a lane keeps it visible on companies that already use it.
3. Under **Channels**, add or remove channels (max 20). Any channel name ending in `ad` (for example `LinkedIn ad`, `Google Search ad`) is automatically offered when creating an online campaign.
4. Under **Default consent wording**, review or edit the plain-text consent wording (20 to 600 characters, no HTML; you may use `{brand}` and `{service}` placeholders) and click **Save consent wording**.

> **Important:** Have your legal advisor or project approver sign off on the default consent wording before starting your first live production campaign.

#### 2. Create, start, pause, and rotate an online campaign

1. Open **Campaigns** from the project sidebar and click **New campaign**.
2. Fill in the dialog:
   - **Name** (unique inside this project)
   - **Brand** and **Service** (from that brand's services)
   - **Where it runs** (ad channel) and **For which companies** (lane)
   - **Who checks the leads?** — choose a project BDA/Manager, or leave **Share evenly later** so new companies land in **No person yet**
   - **Page title** (optional; defaults to the campaign name) and **Short intro** (optional one-liner)
   - **Consent wording** (pre-filled from workspace default, 20–600 characters, plain text)
   - **Privacy link (optional)** (must start with `https://`) and **Daily cap** (1 to 2000, default `200`)
3. Click **Save campaign**. You see `Campaign saved as a draft`. Draft campaigns answer `404` (`This form is not available.`) until started.
4. Click **Start** on the campaign row. Confirm **Start this campaign? The form becomes public to anyone with the link.** and click **Start**. Status changes to **Live**.
5. Click **Open the form** to open the hosted public form (`/c/<token>`) in a new tab and copy its link for your ad.
6. To stop taking entries at any time, click **Pause**. The public link immediately returns `This form is not available.`
7. To replace a leaked or old link, click the **Edit** pencil on the campaign row, scroll to **Form link**, and click **New link**. The old link stops working immediately and the new URL appears once for you to copy.

#### 3. Monitor form activity and erase a submission's personal details

1. Under each campaign row on **Campaigns**, read the **Form activity (14 days)** strip: **Companies**, **Repeats**, **Blocked as spam**, **Refused**, and **Closed for today**.
2. Click **Submissions** on a campaign row to view recent submissions (`New company` or `Repeat`, date, campaign revision `v<n>`, visitor's words, and exact recorded consent text with timestamp).
3. If someone asks for their details to be erased, click **Erase this person's details** on their submission (or erase the contact from the company page). IMT blanks their name, email, phone, and message across the submission and intake record while keeping the anonymised consent timestamp and text as proof.

#### 4. Work "They came to us" companies first

1. Inbound companies from a public campaign form or **Add companies → Add an inquiry** (**Phone call**, **Email**, or **By hand**) automatically carry the **They came to us** chip while at **New** or **Assigned**.
2. On **Companies**, open **Filters → Sort** and pick **Waiting longest first (they came to us first)** (used automatically in the **No person yet** queue). Warm inbound companies appear first, oldest first, showing the way in, time, **Waiting `<n>` h** (turns warning style after 4 working hours), and up to 120 characters of what they asked.
3. On a company's **Profile** tab, check the **Where it came from** panel on the right. To correct a mistake while the company is before **Contacted**, click the `…` options button and choose **It did not come to us** or **It came to us**.
4. To set or change a company's **Lane** or **Channel**, click the lane or channel chip in the company header, choose the values, and click **Save** (or pick optional **Lane** and **Channel** during **Upload a database**).

#### 5. Read the four company page tabs

Open any company to see four tabs:
- **Profile:** **Check** panel, **Company DNA** (stored sources, quoted AI answers, **LinkedIn not added yet**), five structured DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer** — click any `<source> · <date>` pill to see the exact quote and link), missing details / research report, and Company details. Right column: **With Sales** (if handed off), **Brand**, **Contact plan**, **Where it came from**, and **Contacts**.
- **Outreach:** Jump menu for **Email**, **Sequences**, and **Calls** stacked on one page.
- **Qualification:** Quick decision card on top, then collapsible **Reasoning**, **Evidence**, **History**, and **Training feedback** sections.
- **Activity:** Comments and stage history on top, followed by the unified chronological **Activity timeline** (stage moves, comments, qualification runs, reviews, feedback, research passes, field history, sequences, emails, and calls) and **Pages read during research**.

> *[Screenshot pending — capture after Phase 3 sandbox deploy: `img/company-four-tabs.png` — Company page showing the 4-tab bar, Lane/Channel chips, Profile DNA cards, and Where it came from]*

#### 6. Scheduled DNA refresh and "What changed" *(UI in development)*

> **Status:** The server rules, spend caps, and tests for Task 3.5 are built under the 13 December 2026 owner decision. The **Settings → Company refresh**, **Profile → Refresh now**, and **Today → What changed** UI panels are still in development and will be verified after deployment.

How scheduled DNA refresh works once the UI is connected:
1. **Starts off by default:** Scheduled refresh is disabled until a Manager turns it on in **Settings → Company refresh**.
2. **Initial guardrails (owner decision):**
   - **Daily cap:** `25` refreshes per UTC day across the workspace.
   - **Monthly spend limit:** `2,000,000` tokens per UTC month across the workspace (counts change-note calls).
   - **Off-peak window:** `22:00` to `06:00` Dubai time (`Asia/Dubai`).
   - **Cadence:** Companies with a current qualification score of `80+` refresh weekly (every 7 days); scores `50` to `79` refresh monthly (every 30 days). Companies below `50`, without a website, stale, archived, or in **Not a fit** / **Lost** / **Won** are never refreshed automatically.
3. **Zero wasted spend:** IMT reads only the website already on the company (never web search or domain discovery) and compares sentence hashes. If nothing changed, zero AI tokens are spent. If more than 60% of home-page sentences changed, IMT records one rebuild note without calling AI. Only real non-personal sentence changes trigger one small AI summary call.
4. **No automatic requalification:** If a change is material, IMT notifies the company's owner suggesting a fresh check and sets a requalification suggestion flag. Only an explicit click by a Manager or owning BDA starts a new check.
5. **At a cap:** When the daily count or monthly token limit is hit, IMT pauses refreshes, records one audit line and one notification per cause per day, and resumes automatically when you raise the cap or when the next UTC day/month starts.

#### 7. Run the Monday review scorecard and set weekly targets

1. Open **Pipeline** (or **Companies**) and look at the weekly strip at the top: **Contacts this week**, **Positive replies**, **Calls held**, and **Proposals out**, each with its `Target <n>`.
2. Click **Open scorecard** (or click **Open scorecard** on the **This week** line at the top of **Today**).

> *[Screenshot pending — capture after Phase 3 sandbox deploy: `img/monday-scorecard.png` — Monday review scorecard showing 6 weeks, targets, and By lane / By brand / By channel breakdown]*

3. Read the **Monday review scorecard** table (last 6 Monday-to-Monday weeks in the workspace timezone):
   - Columns: **Week**, **New contacts**, **Reply rate**, **Positive replies**, **Audits sent**, **Calls booked**, **Proposals**, **Wins**, **Bounce rate**.
   - Met targets display a green tick (`✓`). A rate with zero denominator shows `–` (never `0%` or `NaN`). A bounce rate above target shows a warning chip.
4. Use the segmented buttons **All**, **By lane**, **By brand**, and **By channel** to break down each week. Click any week row to expand or collapse its sub-rows (`No lane`, `No brand yet`, and `Not set` appear last in muted text).
5. To adjust targets, click **Edit targets** (or open **Settings → Weekly targets**), update the numbers (default **Reply rate (%)** is `4`, **Bounce rate max (%)** is `2`), and click **Save targets**.

---

## BDA guide

> *[Screenshot pending — capture after Phase 3 sandbox deploy: `img/bda-came-to-us-queue.png` — BDA Check queue with They came to us chip, waiting time, and company words]*

### What you see in Phase 3

- **Today:** The **This week** scorecard line at the top (`This week: <n> contacts, <rate> replies, <n> positive` · **Open scorecard**), plus your day counts and **My tasks**. *(Once Task 3.5 UI lands, **What changed** for your companies will also appear here.)*
- **Companies & Check queue:** Warm inbound companies carry the **They came to us** chip, way in + time, **Waiting `<n>` h**, and up to 120 characters of what they asked, sorted ahead of found companies when using **Waiting longest first (they came to us first)**.
- **Campaigns (read-only):** You can view every campaign's counts, 14-day **Form activity** strip, and **New from campaigns** list, without **New campaign**, **Open the form**, **Submissions**, **Start/Pause**, or **Edit**.
- **Company page (4 tabs):** **Profile**, **Outreach**, **Qualification**, and **Activity**, plus editable **Lane** and **Channel** chips and **Where it came from** toggle on companies you own.
- **Pipeline & Companies scorecard:** You can open the **Monday review scorecard** and switch **All / By lane / By brand / By channel** (without **Edit targets**).

### Daily routine

1. Open **Today** and check **My tasks** — handle **They came to us** companies first before working older database leads.
2. On each assigned company, work from the **Profile** tab: read **Where it came from**, inspect **Company DNA** and the five DNA fact cards, run **Check the company**, and mark **Qualified** or **Not a fit**.
3. Confirm the company's **Lane** and **Channel** chips in the header (they feed the weekly scorecard) and review the **Brand** panel.
4. Move to the **Outreach** tab to send your first email, start a sequence, or log calls. Use **Qualification** if you need detailed rule reasoning, source evidence, run history, or **Training feedback**, and **Activity** for comments and full history.
5. If a notification tells you a company's website had a material change, open its **Profile** tab, review the **What changed** notes, and decide yourself whether to click **Check the company** again.

### Step-by-step jobs

#### 1. Handle a "They came to us" company

1. Open **Companies** filtered to **Mine** and stage **Assigned**, sorted by **Waiting longest first (they came to us first)**.
2. Companies with the **They came to us** chip sit at the top, oldest first. If a company has waited 4 or more working hours, the **Waiting** chip turns warning colour.
3. Click the company to open its **Profile** tab. Read the **Where it came from** card on the right to see how they arrived (`Campaign form`, `Phone call`, `Email`, or `Typed in`), which campaign brought them, and what they asked.
4. If the company is actually a cold record (or a found company that later phoned in) and is still before **Contacted**, click `…` on **Where it came from** and pick **It did not come to us** or **It came to us**.
5. Once you contact the company (**Contacted** or later), the **They came to us** chip disappears automatically so active queues stay clean.

#### 2. Set lane and channel on companies you own

1. Open a company you own. In the header, click the **Lane** chip (or `No lane`) or **Channel** chip (or `Not set`).
2. Pick the right **Lane** and **Channel** from the workspace lists (or choose `No lane` / `Not set` to clear) and click **Save**.
3. Updating lane or channel is team bookkeeping — it never changes the company's qualification score, decision, or revision.

#### 3. Navigate the four company page tabs and keyboard shortcuts

1. Click **Profile**, **Outreach**, **Qualification**, or **Activity** — or focus a tab and use the **Left / Right arrow**, **Home**, and **End** keys to move between them.
2. On **Profile**:
   - Read the five DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**).
   - Click any `<source> · <date>` button under a fact to expand the exact quote and source link.
   - Before a company is **Qualified**, **What to offer** shows a **Contact details locked** card and hides email/phone while keeping public company facts visible so you can finish your check.
3. On **Outreach**:
   - Use the jump pills (**Email**, **Sequences**, **Calls**) at the top to jump straight to that section.
   - Before the company is **Qualified**, **Sequences** and the **Email** composer show the qualified gate lock.
4. On **Qualification**:
   - **Quick decision** sits at the top, followed by collapsible **Reasoning**, **Evidence**, **History**, and **Training feedback** sections.
5. On **Activity**:
   - Add comments and view stage history at the top, or scroll the unified **Activity timeline** below.
6. Any old link or bookmark (such as `/overview`, `/email`, `/campaigns`, `/calls`, `/reasoning`, `/evidence`, `/history`, `/feedback`, or `/comments`) opens the matching new tab and scrolls straight to that section.

#### 4. Review "What changed" and requalification suggestions *(3.5 UI pending)*

1. When IMT detects real website changes on one of your companies, up to three plain notes appear in **Profile → What changed** with source, date, and quoted sentence (and a notification arrives).
2. If the change is material, IMT notifies you suggesting a new check. IMT **never** requalifies automatically — review the change notes first, then click **Check the company** yourself only if a fresh check is warranted.
3. Once the **Refresh now** button is live on **Profile** *(pending)*, you can trigger a manual refresh (allowed once every 6 hours per company, within workspace daily and monthly caps).

---

## Sales guide

> *[Screenshot pending — capture after Phase 3 sandbox deploy: `img/sales-company-tabs.png` — Sales view of the 4 company tabs and Monday review scorecard]*

### What you see in Phase 3

- **Today:** The **This week** scorecard line at the top (`This week: <n> contacts, <rate> replies, <n> positive` · **Open scorecard**), above your Sales day counts and queues.
- **Pipeline & Companies:** The weekly scorecard strip and **Open scorecard** table (**All**, **By lane**, **By brand**, **By channel**) so you can see weekly calls booked, calls held, proposals, and wins alongside BDA outreach.
- **More → Campaigns (read-only):** You can see the project's campaigns, their counts, 14-day **Form activity**, and **New from campaigns**.
- **Company page (4 tabs):**
  - **Profile:** Read **Company DNA**, the five DNA fact cards (with quotes and dates), **Where it came from** (to see the prospect's original inquiry words), **Brand**, **Contact plan**, **With Sales**, and **Lane** / **Channel** chips (read-only).
  - **Outreach:** Shows **Replies** and **Calls** only (no Email composer, no outcome form, and no **Sequences** section).
  - **Qualification:** Read-only **Reasoning**, **Evidence**, and **History** (no **Training feedback** form).
  - **Activity:** Full timeline and team comments.

### Daily routine

1. Open **Today** to check the **This week** scorecard line and your **New leads: take one** queue.
2. When taking a company handed off from a campaign or inquiry, check **Profile → Where it came from** and the **What to offer** / **What changed** DNA cards before your call so you open with the prospect's own words and latest context.
3. Use **Outreach → Replies** and **Outreach → Calls** to review prior conversation history and log Sales calls.
4. On Mondays, open **Pipeline → Open scorecard** to check weekly **Calls booked**, **Calls held**, **Proposals**, and **Wins** by lane, brand, or channel.

---

## What you cannot do, and why

The server enforces every rule below even if someone calls an API route directly:

| Rule | Who it applies to | Why the server enforces it |
|---|---|---|
| **Only Managers create, edit, start, pause, rotate, or erase submissions on campaigns** | BDA and Sales | Campaign forms are public endpoints (`403 Administrator access required.` / `403 Sales cannot do this.`). Any project member can read campaign counts and leads; non-members get `404`. |
| **Public campaign forms reveal nothing and cannot be framed or called cross-origin** | Anyone on `/c/<token>` | Unknown, malformed, draft, or paused campaign tokens all return one identical `404` page. Valid new entries, duplicates, and silent spam drops all return one identical thank-you page. Responses never echo visitor input, never set `Access-Control-*` headers, set `X-Frame-Options: DENY` and `frame-ancestors 'none'`, and load no scripts. |
| **Public form requires consent and enforces strict limits** | Anyone on `/c/<token>` | Missing consent, missing company, missing both email and phone, invalid values, or an expired time token return `400` with an empty form. Bodies over 8 KB return `413`; non-urlencoded bodies return `415`; wrong `Origin` returns `403`; per-IP, per-campaign, and daily caps return `429`. |
| **A duplicate campaign submission never alters an existing company** | Public form | Protects existing qualification scores, stages, owners, brands, and archive state. The duplicate is logged as a repeat submission and intake event only. |
| **No contact email or phone before Qualified (including campaign leads and DNA)** | Everyone (including Managers) | New campaign leads start at `New` (or `Assigned`) with contact email and phone blanked (`contact_locked`) until a person marks them **Qualified**. `GET .../dna` never returns contact email or phone at any stage. |
| **"They came to us" mark cannot be changed after Contacted or by Sales / another BDA** | Sales (`403`), non-owning BDA (`403`), everyone once `Contacted` or later (`409`) | The priority mark is only for intake queues before first contact and never changes qualification. |
| **Lane and channel edits are for Manager or owning BDA only** | Sales (`403`), non-owning BDA (`403`) | Prevents accidental reclassification of another person's companies (`400` if the value is not in workspace lists). |
| **Sales cannot run DNA refresh, edit targets, or use the Email composer / Sequences** | Sales | Sales routes are deny-by-default (`403 Sales cannot do this.`). Settings changes require Manager (`403 Administrator access required.`). |
| **Scheduled DNA refresh starts off, never searches the web, and never requalifies automatically** | System & everyone | Owner decision (13 Dec 2026): starts disabled, capped at 25 refreshes/day and 2,000,000 tokens/month during 22:00–06:00 Dubai time, reads only the saved website, stores sentence hashes instead of full page text, strips personal details, and only suggests requalification for an explicit human click. |
| **Manual DNA refresh enforces cooldown and caps** | Manager and BDA | One refresh at a time per company (`409 A refresh is already running for this company.`), 6-hour per-company cooldown (`409 Refreshed less than 6 hours ago.`), and workspace daily/monthly caps. |
| **Weekly scorecard returns aggregates only and never changes past weeks on archive** | Everyone | Protects privacy (no company names, emails, or notes in scorecard responses) and keeps weekly history accurate even if a company is archived later. Only Managers edit weekly targets (`403` for BDA and Sales). |
| **No writes while in View as mode** | Manager in **View as** | **View as** is strictly read-only (`403` on every write until clicking **Back to my view**). |
