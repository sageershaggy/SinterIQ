# IMT Phase 3 Team Guide

> **Menu change, December 2026:** the project pages are now grouped as **Daily work**, **Find companies**, **Outreach**, **Checks and answers** and **Reports and setup** for Managers and BDAs, and **Daily work** and **More** for Sales. Where this guide describes the older menu, use the [guide book](../imt-guide-book.md#left-navigation-rail).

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
**Roles:** Manager (`sb-manager`), BDA (`sb-bda`), and Sales (`sb-sales`).

> **Safety note:** Never share passwords or API keys in chat or documents. Every example in this guide uses fictional test data only. Do not send emails or messages to real prospects from the sandbox.

---

## What is new in Phase 3

Phase 3 adds online campaign forms as a new way for companies to reach you, puts those warm companies ahead of the queues, brings each company onto four clear tabs around its Company DNA, tracks website changes within clear monthly limits, and adds the weekly scorecard:

1. **Campaigns, lanes, and channels (3.1):** A Manager creates online campaigns inside a project with a **Name**, **Brand**, **Service**, **Where it runs** (ad channel), **For which companies** (lane), optional assignee (**Who checks the leads?**), **Page title**, **Short intro**, **Consent wording**, optional **Privacy link**, and **Daily cap**. Every company can also carry a **Lane** and **Channel** (set by import, by campaign, or from the company header).
2. **The public campaign form (3.2):** Starting a campaign makes its hosted form link live for anyone clicking an ad. It collects **Company**, **Your name**, **Work email**, **Phone**, **What do you need?**, and a required consent tick box, with spam checks, daily limits, and no details shown back to the visitor. Managers see a 14-day **Form activity** strip and can open **Submissions** to review consent records or click **Erase this person's details**.
3. **"They came to us" priority in the queues (3.3):** Companies that arrived through a campaign form or an inquiry (**Phone call**, **Email**, or **By hand**) carry a **They came to us** chip while at **New** or **Assigned**. They sort ahead of found companies, oldest first, in **Reports and setup → Overview → No person yet** (Manager) and **Reports and setup → Overview → Check these companies** (BDA). Every company page shows a **Where it came from** panel.
4. **Four company page tabs around DNA (3.4):** The nine older company tabs are now four tabs: **Profile**, **Outreach**, **Qualification**, and **Activity**. **Profile** combines the **Check** panel, **Company DNA** (stored sources, quoted answers, and **LinkedIn not added yet**), and five DNA fact cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**), each fact backed by a source and date. Old bookmarked links still open the right tab and section.
5. **Company refresh and "What changed" (3.5):** Under the 13 December 2026 owner decision, scheduled refresh starts **Off** by default in **Settings → Company refresh**. When a Manager switches it **On**, IMT re-reads only the website already saved on companies scored `50` or more (`80+` weekly, `50` to `79` monthly), during off-peak hours (**22:00 to 06:00 Dubai time**), capped at **25 refreshes per day** and **2,000,000 tokens per month**. AI runs only when a page actually changes to write short change notes (never searching the web or looking for new websites). When a meaningful change is found, IMT shows **Material change detected** to the company's owner or a Manager and waits for them to click **Requalify** — it **never** requalifies automatically. Recent updates also appear in **Today → What changed**.
6. **Weekly scorecard by lane, brand, and channel (3.6):** A weekly summary strip sits at the top of **Pipeline** and **Companies**, with a one-line summary on **Today** (`This week: <n> contacts, <rate> replies, <n> positive` · **Open scorecard**). Opening the **Monday review scorecard** shows the last 6 Monday-to-Monday weeks against workspace targets — including the Phase 3 **Reply rate** target of **4%** — with a switch for **All**, **By lane**, **By brand**, and **By channel**.

**Navigation in Phase 3:**
- **Start page:** Every role lands on **Today** after sign-in.
- **Workspace group (left sidebar):** **Today**, **Projects**, **Settings**.
- **Project group (Manager):** **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Sales leads**, **Training**.
- **Project group (BDA):** **Companies**, **Campaigns**, **Signals**, **Pipeline**, **Sequences**, **Inbox**, **Calls**, **Training**.
- **Project group (Sales):** **Sales leads**, **Calls**, **Companies**, **Pipeline**.
- **More group (collapsed by default):**
  - **Manager:** **Overview**, **Review queue**, **Mailbox**, **Research log**.
  - **BDA:** **Overview**, **Review queue**, **Research log**.
  - **Sales:** **Overview**, **Campaigns** (read-only).
- **View as switch (Manager only):** **Top right** of the top bar (`Manager | BDA | Sales`, read-only; shows a top bar with **Back to my view**).

---

## Manager guide

![Manager Campaigns toolbar with New campaign](img/manager-campaigns.png)

### What you see in Phase 3

- **Project → Campaigns:** Full campaign table (**Campaign**, **Brand and service**, **Leads**, **Qualified**, **Interested**, **Status**), **New campaign** button, row actions (**Open the form**, **Submissions**, **Start** / **Pause**, **Edit**), 14-day **Form activity** strip per campaign, and **New from campaigns** below.
- **Project → Pipeline:** Stage cards across the whole project, an owner filter (**Filter by owner**), **Open in Companies**, the company list, and the weekly scorecard strip at the top.
- **Settings → Lanes, channels and consent wording:** Workspace lists for **Lanes** (up to 20), **Channels** (up to 20; channels ending in `ad` appear in campaign setup), and **Default consent wording**.
- **Settings → Company refresh:** **Off / On / Paused** badge, **Monthly token usage**, **Today's refreshes**, **Enable scheduled company refresh** (starts off), weekly and monthly score thresholds and intervals, **Daily refresh limit** (`25`), **Spend limit for refreshes (tokens a month)** (`2,000,000`), off-peak Dubai hours (`22:00` to `06:00`), and **Save refresh settings**.
- **Settings → Weekly targets:** Workspace targets for the **Monday review scorecard** (default **Reply rate (%)** = `4`, **Bounce rate max (%)** = `2`).
- **Today and Reports and setup → Overview:** On **Today**, the **This week** scorecard line sits at the top and **What changed** (`Last 7 days · all companies`) sits at the bottom. On **Reports and setup → Overview → No person yet**, warm **They came to us** companies sort ahead of found companies, oldest first.
- **Company page:** Four tabs (**Profile**, **Outreach**, **Qualification**, **Activity**), editable **Lane** and **Channel** chips in the header, **Where it came from** in the right column, and **What changed** on **Profile** with **Refresh now**, schedule note, and **Material change detected** → **Requalify** when relevant.

### Daily routine

1. Open **Today** to check the **This week** scorecard line, the stage strip, and **What changed** (`Last 7 days · all companies`). Open **Reports and setup → Overview → No person yet** to assign warm **They came to us** companies first.
2. Open **Campaigns** to check live campaigns, scan **Form activity (14 days)** for spikes in **Blocked as spam**, **Refused**, or **Closed for today**, and review **New from campaigns**.
3. On Mondays, open **Pipeline** (or **Companies**) and click **Open scorecard** to review the **Monday review scorecard** across **All**, **By lane**, **By brand**, and **By channel**.
4. Check **Settings → Company refresh** if a pause banner warns that the daily or monthly refresh limit was reached.

### Step-by-step jobs

#### 1. Manage lanes, channels, and default consent wording

1. Open **Settings** from the left sidebar and scroll to **Lanes, channels and consent wording**.
2. Under **Lanes**, type a new lane (up to 40 characters, max 20 lanes) and click **Add**, or click the remove (`×`) button on a lane you no longer want to offer. Removing a lane keeps it visible on companies that already use it.
3. Under **Channels**, add or remove channels (max 20). Any channel name ending in `ad` (for example `LinkedIn ad`, `Google Search ad`) is offered automatically when creating an online campaign.
4. Under **Default consent wording**, review or edit the plain-text consent wording (20 to 600 characters, no formatting tags; you may use `{brand}` and `{service}` placeholders) and click **Save consent wording**.

> **Important:** Have your legal advisor or project approver sign off on the default consent wording before starting your first live production campaign.

#### 2. Create, start, pause, and replace an online campaign link

1. Open **Campaigns** from the project sidebar and click **New campaign**.
2. Fill in the dialog:
   - **Name** (unique inside this project)
   - **Brand** and **Service** (from that brand's services)
   - **Where it runs** (ad channel) and **For which companies** (lane)
   - **Who checks the leads?** — choose a project BDA or Manager, or leave **Share evenly later** so new companies land in **No person yet**
   - **Page title** (optional; defaults to the campaign name) and **Short intro** (optional one-liner)
   - **Consent wording** (pre-filled from workspace default, 20–600 characters, plain text)
   - **Privacy link (optional)** (must start with `https://`) and **Daily cap** (1 to 2000, default `200`)
3. Click **Save campaign**. You see `Campaign saved as a draft`. Draft campaign links show `This form is not available.` until started.
4. Click **Start** on the campaign row. Confirm **Start this campaign? The form becomes public to anyone with the link.** and click **Start**. Status changes to **Live**.
5. Click **Open the form** to open the hosted public form in a new tab and copy its link for your ad.
6. To stop taking entries at any time, click **Pause**. The public link immediately shows `This form is not available.`
7. To replace a leaked or old link, click the **Edit** pencil on the campaign row, scroll to **Form link**, and click **New link**. The old link stops working at once and the new link appears for you to copy.

#### 3. Monitor form activity and erase a submission's personal details

1. Under each campaign row on **Campaigns**, read the **Form activity (14 days)** strip: **Companies**, **Repeats**, **Blocked as spam**, **Refused**, and **Closed for today**.
2. Click **Submissions** on a campaign row to view recent entries (`New company` or `Repeat`, date, campaign version `v1`, `v2`, …, visitor's words, and exact recorded consent text with timestamp).
3. If someone asks for their details to be erased, click **Erase this person's details** on their submission (or erase the contact from the company page). IMT blanks their name, email, phone, and message across the submission and company intake history while keeping the anonymised consent timestamp and wording as proof.

#### 4. Work "They came to us" companies first

1. Inbound companies from a public campaign form or **Add companies → Add an inquiry** (**Phone call**, **Email**, or **By hand**) automatically carry the **They came to us** chip while at **New** or **Assigned**.
2. Open **Reports and setup → Overview → No person yet** to see unassigned warm inbound companies sorted at the top, oldest first, showing the way in, time, **Waiting `<n>` h** (turns warning style after 4 working hours), and up to 120 characters of what they asked. Click **Assign** or **Assign all** to hand them to a BDA.
3. On **Companies**, warm inbound rows at **New** or **Assigned** also display the **They came to us** chip, arrival time, waiting time, and what they asked.
4. On a company's **Profile** tab, check **Where it came from** on the right. To correct a mistake while the company is before **Contacted**, click `…` and choose **It did not come to us** or **It came to us**.
5. To set or change a company's **Lane** or **Channel**, click the lane or channel chip in the company header, choose the values, and click **Save** (or pick optional **Lane** and **Channel** during **Upload a database**).

#### 5. Read the four company page tabs

Open any company to see four tabs:
- **Profile:** **Check** panel, **Company DNA** (stored sources, quoted AI answers, **LinkedIn not added yet**), five DNA fact cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer** — click any `<source> · <date>` chip to see the exact quote and link), missing details / research report, and Company details. Right column: **With Sales** (if handed off), **Brand**, **Contact plan**, **Where it came from**, and **Contacts**.
- **Outreach:** Jump pills for **Email**, **Sequences**, and **Calls** stacked on one page.
- **Qualification:** Quick decision card on top, then collapsible **Reasoning**, **Evidence**, **History**, and **Training feedback** sections.
- **Activity:** Comments and stage history on top, followed by the unified chronological **Activity timeline** and **Pages read during research**.

#### 6. Manage Company refresh and "What changed"

1. Open **Settings** from the left sidebar and scroll to **Company refresh**.
   - By default (owner decision, 13 December 2026), scheduled refresh starts **Off** (**Enable scheduled company refresh** unchecked).
   - At the top of the panel, check **Monthly token usage** (`<n> used this month of <limit> tokens`) and **Today's refreshes** (`<n> of <limit>`).
2. Review the starting guardrails:
   - **Weekly refresh minimum score:** `80` · **Weekly interval (days):** `7`
   - **Monthly refresh minimum score:** `50` · **Monthly interval (days):** `30` (companies scoring below `50`, without a website, archived, stale, or in **Not a fit** / **Lost** / **Won** are never refreshed automatically)
   - **Daily refresh limit:** `25` refreshes a day across the workspace
   - **Spend limit for refreshes (tokens a month):** `2,000,000` tokens a month across the workspace (set to `0` to pause all refreshes)
   - **Off-peak start hour** (`22`) and **Off-peak end hour** (`6`) — `Off-peak window: 22:00 to 06:00 Dubai time. Set both hours equal to allow any time.`
3. When you are ready to turn scheduled refresh on, tick **Enable scheduled company refresh**, adjust any numbers if needed, and click **Save refresh settings**. You see `Company refresh settings saved.` and the badge switches to **On**.
   - Even while scheduled refresh is **Off**, Managers and BDAs can still run manual refreshes within the daily and monthly limits.
4. **How IMT avoids wasted spend:** IMT reads only the website already saved on the company (never searching the web or hunting for new domains). If nothing changed, zero AI tokens are spent. If the whole site was rebuilt, IMT records one plain rebuild note without calling AI. Only genuine non-personal changes trigger one small AI summary call (up to 3 notes per refresh).
5. **When a limit is reached:** The **Company refresh** badge turns **Paused** and shows a warning banner:
   - `Refresh is paused: monthly limit reached. Raise it or wait for the 1st.`
   - `Refresh is paused: daily limit reached. Raise it or wait for tomorrow (UTC).`
   - `Refresh is paused: configure an AI provider in Settings first.`
   Raise the limit and click **Save refresh settings**, or wait for the next day or the 1st of the next month — refreshing resumes automatically.
6. **Review recent changes on Today:** Scroll to **What changed** (`Last 7 days · all companies`) at the bottom of **Today**. Hover over `<Source> · <date>` to preview the quote, or click the company name or **Profile** to open its **Profile** tab.
7. **Refresh manually or requalify after a material change:** On any company's **Profile → What changed** card:
   - Read up to 4 newest change notes (hover or click `<Source> · <date>` to view the exact quote and page link) and check the schedule note at the bottom (for example `Refreshes weekly while the score is 80 or more. Next on 16 Dec`).
   - Click **Refresh now** to check that company's website immediately (`Refresh started. We will tell you if something changed.`). You can refresh a company once every 6 hours while workspace limits allow; if disabled, the reason appears next to the button and in the card footer.
   - If a meaningful change was found, a **Material change detected** notice appears showing the current score stays as-is until you choose to click **Requalify**. IMT **never** requalifies automatically.

#### 7. Run the Monday review scorecard and set weekly targets

1. Open **Pipeline** (or **Companies**) and check the weekly strip at the top: **Contacts this week**, **Positive replies**, **Calls held**, and **Proposals out**, each with its `Target <n>`.
2. Click **Open scorecard** (or click **Open scorecard** on the **This week** line at the top of **Today**, which opens **Companies** with the scorecard expanded).

![Six weeks on the Manager scorecard](img/monday-scorecard.png)

3. Read the **Monday review scorecard** table (last 6 Monday-to-Monday weeks):
   - Columns: **Week**, **New contacts**, **Reply rate**, **Positive replies**, **Audits sent**, **Calls booked**, **Proposals**, **Wins**, **Bounce rate**.
   - Met targets show a green tick (`✓`). When there is nothing to divide by (for example, zero emails sent), the rate shows `–` (never `0%`). A bounce rate above target shows a warning chip.
4. Switch between **All**, **By lane**, **By brand**, and **By channel** to break down each week. Click any week row to expand or collapse its sub-rows (`No lane`, `No brand yet`, and `Not set` appear last in muted text).
5. To adjust targets, click **Edit targets** (or open **Settings → Weekly targets**), update the numbers (default **Reply rate (%)** is `4`, **Bounce rate max (%)** is `2`), and click **Save targets**.

---

## BDA guide

![BDA Campaigns toolbar without the creation button](img/bda-campaigns.png)

### What you see in Phase 3

- **Today:** The **This week** scorecard line at the top (`This week: <n> contacts, <rate> replies, <n> positive` · **Open scorecard**), your day counts and **My tasks** in the middle, and **What changed** (`Last 7 days · your companies`) at the bottom with a **Profile** button on each row.
- **Reports and setup → Overview → Check these companies:** Your assigned companies waiting for a check, sorted automatically with **They came to us** first, oldest first, showing the way in, time, **Waiting `<n>` h**, and up to 120 characters of what they asked, plus **View all** to open that sorted queue in **Companies**.
- **Campaigns (read-only):** You can view every campaign's counts, 14-day **Form activity** strip, and **New from campaigns** list, without **New campaign**, **Open the form**, **Submissions**, **Start/Pause**, or **Edit**.
- **Pipeline & Companies:** **Pipeline** shows stage counts, owner filter, company list, and the weekly scorecard strip. You can open the **Monday review scorecard** on **Pipeline** or **Companies** and switch **All / By lane / By brand / By channel** (without **Edit targets**).
- **Company page (4 tabs):** **Profile**, **Outreach**, **Qualification**, and **Activity**, plus editable **Lane** and **Channel** chips and **Where it came from** toggle on companies you own, and **Profile → What changed** with **Refresh now**, schedule note, and **Material change detected** → **Requalify** on your own companies.

### Daily routine

1. Open **Today** and check **My tasks** and **What changed** (`Last 7 days · your companies`). Open **Reports and setup → Overview → Check these companies** to handle warm **They came to us** companies before older database leads.
2. On each assigned company, work from the **Profile** tab: read **Where it came from**, inspect **Company DNA** and the five DNA fact cards, run **Check the company**, and mark **Qualified** or **Not a fit**.
3. Confirm the company's **Lane** and **Channel** chips in the header (they feed the weekly scorecard) and review the **Brand** panel.
4. Move to the **Outreach** tab to send your first email, start a sequence, or log calls. Use **Qualification** for rule reasoning, source evidence, run history, or **Training feedback**, and **Activity** for comments and full history.
5. When **Today → What changed** or a notification flags a website update on one of your companies, open its **Profile → What changed** card, read the quoted notes, and if **Material change detected** appears, decide yourself whether to click **Requalify**.

### Step-by-step jobs

#### 1. Handle a "They came to us" company

1. Open **Reports and setup → Overview → Check these companies** (click **View all** to open the full sorted list in **Companies**).
2. Companies with the **They came to us** chip sit at the top, oldest first. If a company has waited 4 or more working hours, the **Waiting** chip turns warning colour.
3. Click **Check** (or the company name) to open its **Profile** tab. Read **Where it came from** on the right to see how they arrived (`Campaign form`, `Phone call`, `Email`, or `Typed in`), which campaign brought them, and what they asked.
4. If a company is actually a cold record (or a found company that later phoned in) and is still before **Contacted**, click `…` on **Where it came from** and pick **It did not come to us** or **It came to us**.
5. Once you contact the company (**Contacted** or later), the **They came to us** chip disappears automatically so active queues stay clean.

#### 2. Set lane and channel on companies you own

1. Open a company you own. In the header, click the **Lane** chip (or `No lane`) or **Channel** chip (or `Not set`).
2. Pick the right **Lane** and **Channel** from the workspace lists (or choose `No lane` / `Not set` to clear) and click **Save**.
3. Updating lane or channel is team bookkeeping — it never changes the company's qualification score or decision.

#### 3. Navigate the four company page tabs and keyboard shortcuts

1. Click **Profile**, **Outreach**, **Qualification**, or **Activity** — or focus a tab and use the **Left / Right arrow**, **Home**, and **End** keys to move between them.
2. On **Profile**:
   - Read the five DNA cards (**Who they are**, **How they sell**, **What's weak**, **What changed**, **What to offer**).
   - Click any `<source> · <date>` chip under a fact to expand the exact quote and source link.
   - Before a company is **Qualified**, **What to offer** shows a **Contact details locked** card and hides email and phone while keeping public company facts visible so you can finish your check.
3. On **Outreach**:
   - Use the jump pills (**Email**, **Sequences**, **Calls**) at the top to jump straight to that section.
   - Before the company is **Qualified**, **Sequences** and the **Email** composer stay locked until you qualify the company.
4. On **Qualification**:
   - **Quick decision** sits at the top, followed by collapsible **Reasoning**, **Evidence**, **History**, and **Training feedback** sections.
5. On **Activity**:
   - Add comments and view stage history at the top, or scroll the unified **Activity timeline** below.
6. Any old link or bookmark (such as `/overview`, `/email`, `/campaigns`, `/calls`, `/reasoning`, `/evidence`, `/history`, `/feedback`, or `/comments`) opens the matching new tab and scrolls straight to that section.

#### 4. Review "What changed", refresh manually, and decide on requalification

1. Check **Today → What changed** (`Last 7 days · your companies`) to see recent website changes on your companies. Hover over `<Source> · <date>` to see the quote, or click **Profile** to open the company.
2. On **Profile → What changed**, read up to 4 newest notes, hover or click `<Source> · <date>` to see the exact quoted sentence and page link, and check the schedule note at the bottom (`Refreshes weekly while the score is 80 or more. Next on <date>`, `Refreshes monthly while the score is 50 to 79. Next on <date>`, or `Not refreshed: score below 50`).
3. If IMT detects a meaningful website change on a company you own, a **Material change detected** notice appears with a **Requalify** button. Your company's current score stays as-is until you choose to click **Requalify** — IMT **never** requalifies automatically. (You will not see the **Requalify** suggestion on another BDA's company, and the button stays disabled if project training is not yet published.)
4. To check a company's website right away, click **Refresh now** in the **What changed** header. You see `Refresh started. We will tell you if something changed.` Manual refresh is allowed once every 6 hours per company while workspace daily and monthly limits allow; if blocked (for example, no website, archived, recently refreshed, or limit reached), the button is disabled and shows the exact reason.

---

## Sales guide

![Sales scorecard with monthly revenue](img/sales-scorecard.png)

### What you see in Phase 3

- **Today:** The **This week** scorecard line at the top (`This week: <n> contacts, <rate> replies, <n> positive` · **Open scorecard**), your Sales day counts and queues in the middle, and **What changed** (`Last 7 days · your companies`) at the bottom showing recent website changes on companies handed off to you, each linking straight to **Profile**.
- **Pipeline & Companies:** **Pipeline** sits in your **Project** sidebar with stage cards, **Filter by owner**, company list, and the weekly scorecard strip at the top (also shown on **Companies**). Open the **Monday review scorecard** (**All**, **By lane**, **By brand**, **By channel**) to track weekly calls booked, calls held, proposals, and wins alongside BDA outreach (without **Edit targets**).
- **More → Campaigns (read-only):** View the project's campaigns, their counts, 14-day **Form activity**, and **New from campaigns**.
- **Company page (4 tabs):**
  - **Profile:** Read **Company DNA**, the five DNA fact cards (including **What changed** notes, quotes, and refresh schedule note — read-only, with no **Refresh now** or **Requalify** buttons), **Where it came from** (to see the prospect's original inquiry words), **Brand**, **Contact plan**, **With Sales**, and **Lane** / **Channel** chips (read-only).
  - **Outreach:** Shows **Replies** and **Calls** only (no Email composer, no outcome form, and no **Sequences** section).
  - **Qualification:** Read-only **Reasoning**, **Evidence**, and **History** (no **Training feedback** form).
  - **Activity:** Full timeline and team comments.

### Daily routine

1. Open **Today** to check the **This week** scorecard line, your **New leads: take one** queue, and **What changed** (`Last 7 days · your companies`) for fresh website news on your active deals.
2. When taking a company handed off from a campaign or inquiry, read **Profile → Where it came from**, **What to offer**, and **What changed** before your call so you open with the prospect's own words and latest context.
3. Use **Outreach → Replies** and **Outreach → Calls** to review prior conversation history and log Sales calls.
4. On Mondays, open **Pipeline → Open scorecard** to check weekly **Calls booked**, **Calls held**, **Proposals**, and **Wins** by lane, brand, or channel.

---

## What you cannot do, and why

The server enforces every rule below even if someone tries to bypass the screen:

| Rule | Who it applies to | Why the server enforces it |
|---|---|---|
| **Only Managers create, edit, start, pause, replace links on, or erase submissions for campaigns** | BDA and Sales | Campaign forms are public entry points and consent records. Any project member can read campaign counts and leads; people outside the project cannot see them at all. |
| **Public campaign forms reveal nothing and cannot be embedded elsewhere** | Anyone opening a campaign form link | Unknown, invalid, draft, or paused links all show the same `This form is not available.` page. New entries, repeats, and spam drops all show the same thank-you page. Visitor text is never echoed back, no browser scripts run, and the form cannot be placed inside another site. |
| **Public forms require consent and enforce spam and daily limits** | Anyone submitting a campaign form | Missing consent, missing company name, missing both email and phone, or an expired page are rejected with an empty form. Rapid submissions and campaigns past their daily cap are blocked cleanly. |
| **A repeat campaign submission never alters an existing company** | Public form | Protects existing scores, stages, owners, brands, and archive status. Repeats are recorded as a repeat submission and intake entry only. |
| **No contact email or phone before Qualified (including campaign leads and DNA)** | Everyone (including Managers) | New campaign leads start at **New** (or **Assigned**) with email and phone locked until a person marks them **Qualified**. Company DNA never includes contact email or phone at any stage. |
| **"They came to us" cannot be changed after Contacted or by Sales / another BDA** | Sales, non-owning BDA, and everyone once Contacted or later | The priority mark is only for intake queues before first contact and never changes qualification. |
| **Lane and channel edits are for Manager or owning BDA only** | Sales and non-owning BDA | Prevents changing another person's company classification and only allows values from the workspace lists. |
| **Sales cannot refresh websites, edit settings or targets, or use the Email composer / Sequences** | Sales | Keeps Sales focused on hand-offs, calls, and deals. Settings (**Lanes, channels and consent wording**, **Company refresh**, **Weekly targets**) are Manager-only. |
| **Scheduled company refresh starts off, never searches the web, and never requalifies automatically** | System and everyone | Owner decision (13 December 2026): starts **Off**, capped at 25 refreshes a day and 2,000,000 tokens a month during 22:00–06:00 Dubai time, reads only the saved website without storing full page text or personal details, and only suggests **Requalify** to the owning BDA or a Manager for an explicit click. |
| **Manual company refresh enforces a 6-hour cooldown and workspace limits** | Manager and BDA | Prevents duplicate refreshes (`A refresh is already running for this company.`), limits manual clicks to once every 6 hours per company (`Refreshed less than 6 hours ago.`), and respects the workspace daily and monthly limits. |
| **Weekly scorecard shows totals only and never changes past weeks when a company is archived** | Everyone | Protects privacy (no company names, emails, or notes in scorecard totals) and keeps weekly history accurate even if a company is archived later. Only Managers edit weekly targets. |
| **No changes while in View as mode** | Manager in **View as** | **View as** is strictly read-only. Every edit button, setting, refresh trigger, and **Requalify** button stays disabled until you click **Back to my view**. |
