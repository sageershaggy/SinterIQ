# IMT Phase 2 Team Guide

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
**Roles:** Manager, BDA, and Sales.

> **Safety note:** Never share passwords or API keys in chat or documents. Every screenshot and example in this guide comes from the sandbox using test data only.

---

## What is new in Phase 2

Phase 2 upgrades Step 4 (**Choose brand**) and Step 5 (**Contact**) so each BDA can contact companies at steady volume within the sending limits:

1. **Several mailboxes per project, tagged by brand (2.1):** A Manager can connect multiple mailboxes to one project, tag each with a brand and an optional owner (or leave it as a shared mailbox). IMT picks the sending BDA's own healthy mailbox for that company's brand first, then a shared mailbox of that brand. There is no cross-brand fallback.
2. **Daily cap, rotation, and warm-up (2.2):** Every mailbox has a daily cap (`10` to `50`) and an optional warm-up ramp (default 21 days: Week 1 = `10`, Week 2 = `15`, Week 3 = `20`). IMT spreads emails evenly across healthy mailboxes and resets counts at midnight in the workspace timezone (`Asia/Dubai` by default).
3. **Sending health: DNS checks, bounce rate, and auto-pause (2.3):** IMT checks `SPF`, `DKIM`, and `DMARC` when a mailbox is saved or when a Manager clicks **Check domain DNS**. Any failing DNS record stops sending. If a mailbox's bounce rate goes above `2%` over the rolling 7-day window (once at least `50` emails have been sent), IMT pauses it automatically until a Manager clicks **Resume**.
4. **Scored brand suggestion with plain reason (2.4):** The company's **Brand** panel (`Match out of 100`) scores each active brand from `0` to `100` using the company's check result, shows a one-line reason, and marks the top match **Suggested** (or **Weak match** below `30`).
5. **Contact rhythm with call tasks (2.5):** Sequences now support up to **4 steps**, mixing emails and call tasks. The default workspace rhythm is **Day 1: Email**, **Day 2: Call task**, **Day 4: Email**. Due call steps create tasks under **Calls → Calls due** with the company's call opener.
6. **First-email guards (2.6):** The first email to a company must be plain text, under `80` words, with no links, attachments, or inline images. Every email (first, follow-up, or reply) is blocked if an unfilled placeholder like `{First name}` or `[Company]` is left in the subject or body. Four live checks appear under the editor.
7. **Daily email target per BDA (2.7):** Each BDA has a daily outreach email target (default `55`, range `50` to `60` on working days). In build 7, the **Emails today** target card and the Manager's **Business development today** target/capacity table appear on **Overview**, while per-role day counts and task queues appear on **Today**.
8. **Inbox for owners (2.8):** BDAs and Managers get an **Inbox** under **Outreach** for replies already matched to a company. Each BDA sees only replies for their own companies, sees how long each reply has waited in working hours, can reply inline, and can click **Interested** to open **Give to Sales** pre-filled with the reply text.

**Navigation note in build 7:**
- The Manager's **View as** switch (`Manager | BDA | Sales`) sits at the **top right** of the top bar.
- **Overview** holds the BDA **Emails today** target card and the Manager **Business development today** email target and capacity table.
- **Today** holds each role's daily counts, stage strip, **No person yet**, **My tasks**, and Sales queues.

---

## Manager guide

The **View as** switch is at the top right. Select a role to open a read-only view.

![Manager role switch](img/manager-switcher.png)

### What you see in Phase 2

- **Top bar (top right):** Project switcher, **View as** (`Manager | BDA | Sales`), notifications, and account menu.
- **Project sidebar:** **Today**, **Overview**, **Prospecting** (**Lead research**, **Campaigns**, **Review queue**, **Signals**), **Outreach** (**Calls**, **Sales leads**, **Email funnels**, **Inbox**, **Mailbox**), and **Knowledge** (**Training library**, **Research history**).
- **Workspace settings:** **Mailboxes** (with **Sending rules**), **Brands**, **Contact rhythm**, **Working hours**, **Research team**, and **Team activity**.

### Daily routine

1. Open **Today** in your active project to check the stage strip, assign any companies in **No person yet**, and review **Business development today** and **Sales today** counts.
2. Open **Overview** to check each BDA's progress against the daily email target (`Emails today` and **Business development today**) and spot any `Short by` capacity gaps or `paused` mailbox warnings.
3. Open **Workspace settings → Mailboxes** (or **Outreach → Mailbox** inside a project) to check DNS pills, warm-up progress, daily caps, and any mailbox paused automatically for bounces.
4. Open **Outreach → Inbox** to check replies waiting longer than 90 working minutes and any replies under the **No owner** group.
5. Open **Outreach → Mailbox** to check unmatched incoming mail and link it to the right company if needed.
6. Use **View as** at the **top right** whenever you want to inspect what a specific BDA or Sales person sees, in read-only mode.

### Step-by-step jobs

#### 1. Add and manage mailboxes per brand

1. Open **Workspace settings** from the left sidebar and scroll to **Mailboxes**, or open **Outreach → Mailbox** inside a project.
2. Click **Add mailbox**.

![Mailboxes section header with Ready status badge and Add mailbox button](img/manager-mailboxes.png)

3. Fill in the mailbox details:
   - Choose the **Brand** (for example `Innovista Digital` or `Second brand`).
   - Choose **Owner (leave empty for a shared mailbox)**. Pick a BDA or Manager for a personal mailbox, or leave **Shared mailbox** selected.
   - Enter **SMTP host**, **Port** (`587 — STARTTLS`, `465 — TLS`, or `2525 — STARTTLS`), **Username**, **Password**, **Sender name**, **Sender address**, **Reply-to (optional)**, and **Copy every outreach email to** (required before activating email funnels).
   - Set **Starting daily cap (10 to 50)** (default `25`).
   - Under **Warm-up**, choose **This mailbox is new, warm-up starts today** or **Already warmed outside the app**.
   - Enter **DKIM selector** if your provider gave you one, or leave it blank so IMT checks common selectors.
   - Add your **Signature** including a postal address.
4. Click **Check domain DNS** to verify `SPF record`, `DKIM signing key`, and `DMARC policy`.
   - `Passed` means the record is valid. Under DMARC, `Monitoring only` means `p=none` (passes, but does not enforce rejection).
   - `Not found` stops sending and shows `Fix the record at your domain host, then check again.`
   - `Could not check` means the lookup timed out or no common DKIM selector matched; it shows a warning without blocking save.
5. Click **Add mailbox**. IMT saves the mailbox, runs the DNS check automatically, and encrypts the password at rest.
6. After saving, you can click **Send a test** to verify SMTP delivery, and configure incoming IMAP polling in the panel below so replies flow into **Inbox**.
7. On the **Mailboxes** table, use the **`-` / `+` daily cap stepper** (steps of `5`, between `10` and `50`) to adjust a mailbox's target cap, or click **Edit**, **Pause**, or **Switch off**.

#### 2. Set workspace Sending rules

1. Open **Workspace settings → Mailboxes** and scroll to the **Sending rules** card.

![Sending rules card showing Workspace timezone, Warm-up length, Weekly ramp, bounce auto-pause settings, and BDA daily target](img/manager-rules.png)

2. Review or update:
   - **Workspace timezone** (default `Asia/Dubai`) — controls midnight cap resets and daily target days immediately without a server restart.
   - **Warm-up length (days)** (default `21`) and **Weekly ramp** (default Week 1 `10`, Week 2 `15`, Week 3 `20`; click **Add week** to extend).
   - **Auto-pause bounce rate (%)** (default `2`), **Minimum sends before pausing** (default `50`), and **Bounce window (days)** (default `7`).
   - **Daily emails per BDA** (default `55`), **Target range minimum** (`50`), and **Target range maximum** (`60`).
3. Click **Save sending rules**. Wait for the toast `Sending rules saved.`

#### 3. Handle a paused mailbox

- When a mailbox's bounce rate goes above the threshold (over `2%` with at least `50` sends in the last `7` days), IMT pauses it automatically.
- The row shows **Paused** and a warning chip: `Paused automatically: <rate>% bounced (<bounced> of <sent>)` with a **Resume** link.
- Fix the cause first (check list quality and DNS records).
- Click **Resume** on the mailbox row. Resuming clears the pause and starts a fresh bounce window from that moment so older bounces do not pause it again. If any DNS record is `fail`, IMT refuses with `Fix the DNS record first.`

#### 4. Set the Contact rhythm and build a 4-step sequence

1. Open **Workspace settings** and scroll to **Contact rhythm**.

![Contact rhythm card showing Day 1 Email, Day 2 Call task, Day 4 Email, Add step, and Save contact rhythm](img/manager-rhythm.png)

2. Review the default steps: **Day 1** (`Email`, `0` days after start), **Day 2** (`Call task`, `1` day after previous), and **Day 4** (`Email`, `2` days after previous).
3. Click **Add step** to add up to a 4th step (Email or Call task), or adjust delays and remove later steps. Step 1 is always an email.
4. Click **Save contact rhythm**.
5. Inside a project, open **Outreach → Email funnels** and create or edit a funnel.
6. Click **Start from the contact rhythm** to load the workspace steps into the sequence.
   - Step 1 shows the four live first-email checks (`Plain text`, `No links`, `<n> of 80 words`, `Nothing left to fill in`).
   - Any **Call task** step has **What to do** (required) and **Script hint** (optional), with the reminder: `The company’s call opener from its check also shows on the task.`
7. Save the funnel and activate it once the project has a ready mailbox with a copy address (`Copy every outreach email to`).

#### 5. Track BDA email targets and view as another role

1. Open **Overview** inside your project to see the **Business development today** table: **Person**, **Emails** (`<n> of 55` with progress bar on working days, or `No target today` on weekends), and **Mailboxes** (`<capacity> / day`, `Short by <n>`, `<n> paused`).
2. Open **Today** to see the full day activity counts across Business development and Sales.
3. To see the workspace as a BDA or Sales person, click **BDA** or **Sales** in the **View as** switch at the **top right** of the top bar. If there is more than one person in that role, pick the person from the menu. A status bar appears at the top; click **Back to my view** when done.

---

## BDA guide

![BDA counts on Today](img/bda-day.png)

### What you see in Phase 2

- **Today:** Your greeting, 4 day cells (**Emails today**, **Calls today**, **Companies checked**, **Ready for first email**), **Interested companies today**, and **My tasks**.
- **Overview:** Your **Emails today** target card (`<n> of 55` and `Target 50 to 60 a day` on working days, or `No target today` on weekends), plus capacity warnings if your mailboxes cannot cover the target or if one is paused.
- **Outreach → Calls:** A **Calls due** section at the top for call tasks created by your contact sequences, above your calling queue.
- **Outreach → Inbox:** Replies matched to companies you own, with waiting age and one-screen triage.
- **Company page:** The scored **Brand** panel (`Match out of 100`), the **Contact plan** strip (`Done`, `Next`, `Waiting`, `Skipped`), and the Email Composer with the live first-email checklist.

### Daily routine

1. Open **Outreach → Inbox** first. Answer or triage every reply in **Waiting** within **2 working hours** (before the wait chip turns warning style at `90` working minutes).
2. Open **Overview** to check your **Emails today** target and mailbox capacity, then open **Today** to see your **My tasks** queue.
3. Open **Outreach → Calls** and work any **Calls due** tasks created by your active contact sequences.
4. Work through your **Check these companies** list: run the check, mark **Qualified** or **Not a fit**, review the **Brand** suggestion, and send the first email (starting a contact sequence where appropriate).

### Step-by-step jobs

#### 1. Check your daily email target

1. Open **Overview** in your project and look at the **Emails today** card.

![BDA Emails today card on Overview showing count and No target today on a non-working day](img/bda-target.png)

2. On working days (Monday to Friday, `Asia/Dubai`), the card shows `<sent> of 55`, `Target 50 to 60 a day`, and a progress bar. On non-working days, it shows `No target today`.
3. Only sent outreach emails (composer sends and sequence emails you enrolled) count toward your target. Replies and failed sends do not count.
4. If your own ready mailboxes have less daily capacity than the target, the card shows: `Your mailboxes allow <n> today. The target needs one more mailbox.` If one of your mailboxes is paused, it tells you so you can ask a Manager to check it.

#### 2. Choose the brand from the scored Brand panel

1. After qualifying a company, open the **Brand** panel (`Match out of 100`) on the company page.
2. Read each brand's score (`0` to `100`), its services list, and the one-line reason (for example `<Service> fits well. The check rated it Good.` or `Nothing this brand offers matches what the check found.`).
3. The top brand carries the **Suggested** chip. If every brand scores under `30`, you see **Weak match** and `No clear match. Choose the brand you want to use.`
4. Leave the suggested brand in use or click **Use this brand** on the other brand. You see `Emails go out as <Brand>`.
5. You can also click **Change brand** beside the sender line inside the Email Composer, as long as the first email has not been sent yet.
6. Once the first email is sent, the brand locks (`Brand is fixed after the first email, so replies stay in one thread.`).

#### 3. Send a first email that passes all four guards

1. Open the Email Composer on a **Qualified** company and pick a contact sequence (for example your project's Day 1 / Day 2 / Day 4 sequence) or **One-off email**.
2. Check the **From** line: it reads `Sending as <Name> <<address>> (<Brand>)`. IMT picked your healthiest mailbox for that brand automatically. If no mailbox is ready for that brand or all reached today's cap, the composer shows the exact reason and disables sending.
3. Write your subject and message. Watch the live checklist underneath the editor:
   - **Plain text** — no bold, italics, headings, lists, block designs, attachments, or inline images.
   - **No links** — no `<a>` links, `https://`, or `www.` addresses. (A bare company domain shows a warning only.)
   - **`<n> of 80 words`** — keep the body under `80` words (`79` words or fewer).
   - **Nothing left to fill in** — replace every placeholder like `{First name}`, `[Company]`, `<<name>>`, `%NAME%`, `XXX`, `Lorem ipsum`, or missing `{{merge_field}}`.
4. If starting a sequence, review the scheduled follow-up dates and times (each step must be at least 12 hours after the previous step).
5. Click **Send**. When the first email leaves, the brand locks and the company's **Contact plan** strip updates to show Step 1 as **Done** and Step 2 as **Next** or **Waiting**.
6. On second and later emails to the same company, links, formatting, attachments, and longer text are allowed; only **Nothing left to fill in** remains enforced.

#### 4. Work due call tasks

1. Open **Outreach → Calls**.
2. At the top, open the **Calls due** section. Each card shows the company name, step label (such as `Day 2: Call`), task title, optional `Hint`, the company's `Call opener`, and contact phone number.
3. Call the contact, then click **Log the call** to record the outcome and notes. Logging the call closes the task automatically and marks that step **Done** on the company's **Contact plan**.
4. If the call is no longer needed, click **Skip** to close the task as **Skipped**.
5. If the prospect replies, opts out, bounces, or is given to Sales before the call is due, the sequence stops and the call task disappears automatically.

#### 5. Triage replies in Inbox and Give to Sales in two clicks

1. Open **Outreach → Inbox** from the left sidebar.

![BDA Inbox filter tabs showing Waiting, Interested, and All with counts](img/bda-inbox.png)

2. Check the header: it shows `<n> waiting` and `Target: reply within 2 working hours`.
3. Use the three tabs: **Waiting** (oldest waiting reply first), **Interested**, and **All**.
   - Each waiting row shows a working-hours wait chip (`40m`, `1h 50m`). At `90` working minutes it switches to warning style.
   - Out-of-office messages (`Snoozed`) and delivery failure reports (`Bounced`) do not clutter **Waiting**.
4. Click a reply to read the full plain-text thread in the middle pane.
   - To answer directly, write in the reply box (or click **Draft with AI**) and click **Send reply**. The reply goes from the same mailbox that received it, ignores the daily outreach cap, and marks the message handled so it leaves **Waiting**.
5. Use the **Classify** buttons on the right pane:
   - **Interested:** Marks the reply `Interested` and immediately opens the **Give to Sales** dialog pre-filled with the reply text. Pick **Anyone in Sales** (or a named Sales person), review **What they want**, and click **Give to Sales**. The company moves to **Replied**, queued sequences stop, the reply leaves **Waiting**, and the right pane updates to **With Sales**. (If you close the dialog without sending to Sales, you see `Marked interested. <company> is waiting to be given to Sales.`)
   - **Question:** Marks it `Question` and leaves it in **Waiting** until you reply or mark it handled.
   - **Not now** / **Not interested:** Sets the category and marks it handled (`Archived`).
   - **Unsubscribe:** Marks it handled and suppresses the recipient address workspace-wide so no future email can go to that address.
   - **Mark as handled:** Clears the reply from **Waiting** without changing its category.

---

## Sales guide

![Sales queues on Today](img/sales-day.png)

### What you see in Phase 2

Sales does not send cold emails, manage mailboxes, or work BDA sequences. Your workspace stays focused on **Today**, **Overview**, **Lead research**, **Calls**, and **Sales leads**.

What Phase 2 improves for you:
- **Faster, cleaner hand-offs from Inbox:** When a BDA marks a reply **Interested** in their **Inbox**, **Give to Sales** opens right away with the prospect's reply text already filled into **What they want**. Those companies land straight in **Sales leads → New** with the context you need before the call.
- **Scored Brand panel (read-only):** When you open a company page, the **Brand** panel shows each brand's score out of `100`, the plain reason, and which brand is in use (or fixed after the first email), so you know which brand the prospect spoke with.
- **Contact plan strip (read-only):** On a company page, you can see the **Contact plan** steps (`Done`, `Next`, `Waiting`, `Skipped`) to know what emails or calls happened before the hand-off.

### Daily routine

1. Open **Today** (or **Sales leads → New**) to take newly handed-off companies within the working-hours response target.
2. Open the company page to read the **With Sales** hand-off note, the **Brand** panel, and any prior replies on the company's email history.
3. Click **Take**, then **Schedule call** inside working hours, run the call, and record **Call result** (`Send an offer`, `Won`, `Lost`, `Later`, or `No answer`).

---

## What you cannot do, and why

The server enforces every rule below even if someone tries to call an API route directly:

| Rule | Who it applies to | Why the server enforces it |
|---|---|---|
| **No email or call before Qualified** | Everyone (including Managers) | Companies at `New`, `Assigned`, or `Not a fit` keep contact email and phone locked (`contact_locked`) and refuse sends, calls, and sequences with `Check and qualify this company first.` (or `This company was marked not a fit.`). |
| **No cross-brand mailbox fallback** | Everyone | A company's brand decides its sender. If no mailbox for that brand is ready, sending is refused rather than silently switching to another brand's address. |
| **No changing brand after the first email** | Everyone | Once the first email attempt starts, the brand is locked (`Brand is fixed after the first email, so replies stay in one thread.`). |
| **No exceeding a mailbox's effective daily cap** | Outreach sends (composer and sequences) | Protects domain reputation and enforces weekly warm-up ramps. When all mailboxes of a brand hit their cap, outreach pauses until midnight in the workspace timezone. Replies to incoming messages are never blocked by the cap. |
| **No sending from a DNS-failing, paused, or IMAP-errored mailbox** | Everyone | Prevents sending from broken DNS (`SPF`/`DKIM`/`DMARC` fail), high-bounce domains (auto-paused above `2%`), or mailboxes whose reply sync is failing (so sequences do not keep emailing someone who already replied). |
| **No links, formatting, attachments, or 80+ words in a first email** | Everyone (including Managers) | Cold first emails must be plain text under `80` words with no links, attachments, or inline images, and no open-tracking pixel. Replies and follow-ups allow links, formatting, and longer text. |
| **No unfilled placeholders in any email** | Everyone, every email (first, follow-up, reply, and funnel step) | Prevents embarrassing blanks such as `{First name}`, `[Company]`, `<<name>>`, `%NAME%`, `XXX`, `Lorem ipsum`, or unresolved `{{merge_field}}`. |
| **BDAs and Sales cannot view or change mailboxes, sending rules, or contact rhythm** | BDA and Sales | Mailbox credentials, DNS checks, caps, bounce pauses, and workspace rules are Manager-only (`403`). Passwords are encrypted at rest and never returned by any route. |
| **BDAs see only their own Inbox replies, call tasks, and daily email progress** | BDA | Keeps each BDA focused on their own pipeline and prevents reading another BDA's replies, call tasks, or daily target counts (`403`). Unmatched mail stays in **Mailbox** (Manager-only). |
| **Sales cannot open Inbox, Email funnels, Mailbox, call tasks, or daily email progress** | Sales | Sales does not send cold outreach or manage BDA sequences (`403 Sales cannot do this.` / `403 Sales cannot view daily email progress.`). |
| **No changes while in View as mode** | Manager in **View as** | **View as** is strictly read-only. Every write request answers `403` until the Manager clicks **Back to my view**. |
| **No deleting a mailbox that has history** | Manager | Mailboxes with sent emails, incoming mail, or recorded bounces cannot be deleted (`Switch it off instead; its history stays.`) so audit and recipient history stay intact. |
