# IMT Assistant Team Guide

> **Full manual:** For complete day-to-day instructions for Managers, BDAs, and Sales, see **Chapter 6 (The assistant)** of the [IMT Team Guide Book](../imt-guide-book.md#6-the-assistant). For step-by-step verification checks, see the [Assistant test guide](test-guide.md).

The round **Ask IMT** button sits at the bottom right of every active project page, and **My tasks** is an icon in the top bar with a count of tasks that are overdue or due today. Both are hidden on **Projects**, **Settings**, **Setup checklist**, and archived projects.

### Finding your way around the panel

- **A new chat** greets you, then lists questions that fit the open page. Click one to put it in the message box, then send it. **Suggested here** and **Start my day** come below.
- **An open conversation** uses the whole panel. A few short follow-up buttons sit above the message box. Click **New chat** (the pencil at the top) to go back to the greeting, **Suggested here**, **Start my day** and **How this page works**.
- **Conversations** (the clock at the top) opens your earlier chats, and the arrows make the panel wider.
- **Looking at …** under the title shows the page or company Ask IMT is using. On a company, click the small **×** to ask without it.
- **The + button** beside the message box holds **Proposed changes**, **Approved answers**, **Training coach** (Managers), **Practice a call** (BDA and Sales, on a company) and the email help drafts (on a company).
- **Enter** sends, and **Shift+Enter** starts a new line.
- Click the line under the message box to read **What is sent to the AI**.

Inside the panel are three parts:

- **Suggested here** — sits above **Start my day** in a new chat, adapts to the page or company you have open (`For <company>` on a company page), uses fixed rules from data already in IMT, and costs nothing when a page loads.
- **Start my day** — loads immediately, uses no AI, and spends zero AI credits. It shows your ranked priorities for the current project, your overdue and due-today tasks (`1 task is due` / `<N> tasks are due` with a **Show** link to **My tasks**), and — for Managers — ranked warnings across the project (waiting Sales hand-offs, unanswered replies, overdue inquiries over 4 working hours, paused mailboxes, stalled calls/proposals, reply-rate drops, unassigned companies, and the BDA with the most checks waiting).
- **Ask IMT** — an AI assistant for the current project. It uses the **Assistant chat** model chosen under **Settings → Models by task** (which follows **Workspace default** unless overridden) and unlocks once that exact model passes the Assistant AI test and a Manager switches **Enable assistant chat** on in **Settings → Assistant**.

---

## Suggested here

**Suggested here** sits above **Start my day** inside the **Assistant** panel and highlights up to 5 ranked next steps for the exact screen you are viewing. Each row shows a short title, a plain reason, a count when it covers multiple records, and one action button. Suggestions refresh automatically when you switch pages, open another company, or make a change in IMT.

### List pages vs a company page

- **On list pages** (**Companies**, **Review queue**, **Pipeline**, **Signals**, **Campaigns**, **Sequences**, **Inbox**, **Calls**, and **My tasks**), the heading reads **Suggested here**. Clicking a link suggestion opens that page already filtered to the exact rows counted in the suggestion (and on **Calls**, Sales call items jump straight to the matching **Sales leads → Call booked** filter).
- **On a company page**, the heading changes to **For \<company\>** and shows record-level next steps based on that company's stage, check status, contacts, replies, booked calls, deals, and overdue tasks.
- **On Today, Sales leads, Overview, and other views** without page-specific rules, the section stays hidden so it does not repeat **Start my day**.

### Examples by page

| Screen | What **Suggested here** looks for |
|---|---|
| **Companies** & **Review queue** (Manager & BDA) | `Needs review`, `Assign companies` (Manager only), `Never checked`, `Outdated checks`, `Ready for first contact` (assigned, qualified, has email, no outreach yet), and `Decision-makers needed` (qualified without a primary email). |
| **Pipeline** | `Past the close date`, `Stalled deals` (no activity for at least 14 days), `Proposals awaiting reply`, and `Missing next steps`. |
| **Signals** (Manager & BDA) | `New signals` (still need triage) and `New companies` (named signals without a matching company). |
| **Campaigns** & **Sequences** (Manager & BDA) | `Waiting replies` (campaign or sequence replies waiting), `Draft campaigns` (Manager only), `Sequences with bounces`, `Sequences on hold` (paused enrolments), and `Draft sequences` (Manager only). |
| **Inbox** (Manager & BDA) | `Waiting replies` (more than four working hours have passed) and `Replies without an owner` (Manager only). |
| **Calls** & **My tasks** | On **Calls**: `Missing call outcomes` and `Booked calls today` (Manager & Sales; link to **Sales leads**), plus `Overdue callbacks` and `Callbacks today` (Manager & BDA). On **My tasks**: `Overdue tasks` and `Due later today`. |
| **Company page** (`For <company>`) | Depends on stage, facts, and role: `Log the call outcome` (booked time passed without a result); `Open the thread` (waiting reply at `Replied`); `Overdue tasks` on the company; `Revisit this company` (`Later` past revisit date); `Book a call` (`Replied` hand-off with no call booked); **Prepare for this call** (tagged **`Uses AI`**, at `Call booked` or with a booked call); `Set a close date` and `Set the next step` (`Proposal`); `Record why in a comment` (`Won` / `Lost` without a recorded reason); `Assign this company` (Manager) / `Take this company` (BDA) at unassigned `New`; `Run a check` / `Run a new check` (`New` / `Assigned`); `Find a decision-maker` or `Draft the first email` (`Qualified`); `Fill in company details` (missing website, industry, or country); **Why contact this company now?** (tagged **`Uses AI`**, for Manager & BDA at `New` / `Assigned` / `Qualified`); and `Make and log a follow-up call` or `Follow up by email` (`Contacted` when the contact rhythm is due and no reply has arrived). |

### Fixed rules, zero AI cost on load, and `Uses AI` items

- **Fixed rules, no AI cost on load:** Every suggestion is worked out on the server by fixed rules from data already in IMT's database — the same way **Start my day** works. Opening or switching between pages and companies never calls an AI model and spends zero AI credits or tokens.
- **Items tagged `Uses AI`:** Most suggestions are plain navigation links that never touch AI. Any suggestion that runs an **Ask IMT** prompt (**Why contact this company now?** and **Prepare for this call**) is tagged **`Uses AI`** with an `i` info icon. It places the prompt into **Ask IMT** and calls AI **only when you click it**. (If **Ask IMT** chat is locked or switched off, `Uses AI` prompts stay unavailable until a Manager unlocks chat.)

### Roles, View as, and archived projects

- **Roles and project scope:** Suggestions follow your stored role and assigned projects. For example, **Sales** sees only actions Sales is allowed to take (**Pipeline**, **Calls**, **My tasks**, and allowed company-page suggestions including **Prepare for this call** — never assigning BDAs, running checks, cold outreach, **Why contact this company now?**, or BDA-only screens).
- **View as:** While a Manager uses **View as**, **Suggested here** shows read-only suggestions for the viewed person's role and data (company-page links switch to read-only `View …` descriptions) and omits **`Uses AI`** items.
- **Archived projects:** The entire **Assistant** panel (including **Suggested here**) is hidden on archived projects, and direct requests return `409` (`This project is archived. Restore it first.`). Archived companies return `404`.

---

## Summary of what Ask IMT can do

Type **What can I do?** to get this as a list of buttons for the page you are on. Opening the list uses no AI.

- **Speech bubble:** asks at once.
- **Pencil:** puts a sentence in the message box. Finish it and send it. Words you already typed stay.
- If a line needs a company and none is open, IMT asks you to choose one.
- **Show all** opens the rest of a group. You see only what your role allows.
- A click never changes data. A change is prepared as a card and happens only when you press **Confirm**.

| Capability | Manager | BDA | Sales |
|---|---|---|---|
| Pipeline, scorecard, and revenue numbers | All project data | All project data | Hand-offs, scorecard, revenue |
| My tasks, shared company tasks, Calls, and company activity | Yes | Yes | Yes |
| Campaign status and company counts | Yes | Yes | Yes |
| Campaign results by date range | Yes | Yes | No |
| Sequence counts and Inbox counts | Yes | Yes | No |
| Team workload | Yes | No | No |
| **Create task** / **Complete task** | Create for yourself, complete any open project task | Own tasks | Own tasks |
| **Update company details**, **Pause sequence** / **Resume sequence** | Yes | Yes | No |
| **Create sequence draft** / **Create campaign draft** | Yes | No | No |
| **Schedule email** with project sending enabled | Yes | Companies you own | No |
| **Confirm** action cards & **Proposed changes** | All allowed actions (assign up to 50, reopen `Not a fit`, campaign status, and more) | Own allowed actions (log call, next step, stage, give to Sales, enroll sequence) | Own allowed actions (log call, next step, move to `Proposal`, set `Later`) |
| **Email help** (drafts & reply triage) | All drafts + triage | All drafts + triage | Prepared video reply + triage |
| **Prepare for this call** brief | Yes | Yes | Yes |
| **Why contact this company now?** brief | Yes (`New` / `Assigned` / `Qualified`) | Yes (`New` / `Assigned` / `Qualified`) | No |
| **Find companies like this** & **Fill missing details** | Yes | Yes | No |
| **Training coach** (explicit training requests only) | Yes | No | No |
| **Practice a call** (private role-play) | No | Yes | Yes |
| **Approved answers** lookup (`[Answer #id]`) | Yes | Yes | Yes |
| Thumbs up / down feedback | Yes | Yes | Yes |

---

## Look things up in Ask IMT

Open **Assistant → Ask IMT** in the project you want to check. Try these questions.

| Ask | What IMT can look up |
|---|---|
| “What tasks are due?” or “What tasks are open for this company?” | Your tasks or the company's shared tasks, with counts, open or done status, due dates, and company links. |
| “Which calls are coming up?” | Your Calls queue, including the latest outcome, last call, next action, and booked time. |
| “How many companies qualified in each campaign?” | Campaign names, status, and total, qualified, and interested company counts. |
| “How many are queued in each sequence?” | Sequence names, status, and enrolled, queued, and converted counts. |
| “How many replies are waiting?” | Inbox counts for waiting, interested, and all replies, with company links. |
| “Who has the most checks on the team?” | Managers can compare ownership, checks, calls, emails sent, and Sales hand-offs. |
| “What happened most recently at this company?” | One company's activity, newest first. You get event types and dates, including calls, stage changes, and comments. |

These lookups keep mailbox text, saved task titles and notes, and comment text out of the AI engine. Contact details stay locked before qualification. Team members appear to the engine as `you` or `Person 1`, and person records as `Person's record #…`. Company names can appear. A card can show you the real assignee or saved task title. Keep personal details out of anything you type yourself.

## Ask for a change

Ask directly in your message. A question about a task or an instruction in a record doesn't authorize a change. Use the open company, give its name, or type its number. **Typed company numbers take priority** over the open company and earlier links. Check the target on the card.

| Try this in Ask IMT | What to check before you click **Confirm** |
|---|---|
| “Create a task for company 12 to Review terms.” | **Create task** copies the title from your message. You can include a due date. The task is yours. |
| “Complete task 27.” | **Complete task** shows the saved title and `Open → Done`. Give the task number even when its company is open. |
| “Update the city for company 12 to Lyon.” | **Update company details** shows the old and new values. You can change website, industry, city, country, size (employee count), and services. |
| “Pause sequence 4 for company 12.” | **Pause sequence** affects just this company's queued enrollment. Give the sequence name or number. Include a future date or leave it paused indefinitely. |
| “Resume sequence 4 for company 12.” | **Resume sequence** shows `Paused → Queued` for that company alone. |

Each reply can hold **one card**. Choose **Confirm** to apply it or **Decline** to leave things alone. Ask separately for the next change. For a group action such as assignment, explicitly ask for several companies and select up to **50**. IMT checks each assignment again at Confirm. If another person took a company, look for **Skipped** and the reason beside it. The remaining eligible rows still go through.

### Cards and pick lists

- **Waiting for you** at the top of the panel means a card or question needs your answer.
- **Pick lists:** When Ask IMT needs you to choose, pick an answer. If you can pick several, tick them and select **Prepare for N selected**. A single choice is sent as soon as you pick it. Companies with an up-to-date check show their fit score. You can also type your own answer, or select **Skip**. Picking never changes a record. You still confirm the card that follows.
- **Expired cards:** A card stays open for 15 minutes. After that, select **Prepare updated proposal** for a new card based on today's records.
- **Cards that didn't finish:** The card says why. Select **Try again**, or **Edit and retry** to change your request first. Send or clear any message you are already writing before you use **Edit and retry**.
- **Skipped companies:** After a group change, open `Changed N of M` to see which companies were skipped and why.
- **No internet:** Your message shows **Queued** and sends once when you are back. Keep the panel open, or select the stop button to take it back.

### Create a sequence draft (Manager)

Try “Make a 3-step sequence for distributors: intro, case study after 4 days, call after 7.” Check the name, audience, and each step's channel, wait and instructions. **Uses AI** means **Confirm** asks AI to write the emails and saves a draft. Choose **Open draft** to review the wording and timing in the editor. Starting the sequence is a separate step.

Changing the timing of a live sequence creates a draft copy. The original keeps running unchanged. Neither kind of draft offers **Undo**.

### Create a campaign draft (Manager)

Try “Create a campaign called Spring seals Germany.” You can include a lane from your workspace. Check the name, type, lane, channel, brand and service on the card. **Confirm** saves the campaign as a draft. Choose **Open draft** to continue in the editor. You still need to add companies and start the campaign separately. There’s no **Undo** for creating a draft.

### Schedule an email (Manager or BDA)

**Allow sending from Ask IMT** starts **off** for each project. A Manager can turn it on under **Settings → Assistant → Assistant tools** after choosing the project. Turning it off also blocks confirmation of open send cards.

Open a qualified company with a saved email address. As a BDA, choose one you own. Try “Send this company this email: subject ‘Seal kits’ body ‘May I send you a short overview of our new seal kits?’” Check **To**, **From**, **Brand**, the subject, full message, **Sender footer** and **Earliest send** in the recipient’s time zone. For writing help alone, ask “Draft a first email” and choose **Confirm and open composer**.

**Confirm and schedule** puts the email in **Outbox** for a working time at least 10 minutes after you confirm. Check **Send time** on the completed card. **Undo** cancels the unchanged, queued email for 10 minutes from confirmation, even if delivery is scheduled much later. Once the email has gone out, IMT can’t recall it.

### Undo a change

Look for **Undo** on the completed card. You have **10 minutes from Confirm**, provided the record stays unchanged. Undo removes a task you created, reopens a task you completed, or restores the previous company details. Eligible assignments, next steps, and stage changes can also offer **Undo**. Look for **Undone**. To reverse a sequence pause or resume, ask for the opposite action and confirm its card.

<!-- BEGIN Track B1–B4 -->
## Filtered groups, companies, Sales calls and tasks

Use one request per message. Check the project, names and numbers before **Confirm**. A filtered card lists up to 50 matches. Its list stays fixed while you review it. Check the total and any skipped rows before continuing.

### BDA assignment or Sales assignment

Managers can ask “Give Priya all unassigned Germany companies” or “Assign the unassigned companies in Germany to Priya please.” Check the country and recipient. For Sales, specify the Sales queue and an eligible Sales person.

### Move stage

Try “Mark qualified companies in Food with a score below 40 as Not a fit.” Check the starting stage, industry and score limit. A score of 40 is outside this group. Enter the required **Reason** for the eligible companies.

### Set Later date

Managers and Sales can ask “Move all Replied companies to Later until next Monday.” Check **Return on** and the eligible Sales hand-offs. You can also give a date such as “1 March” or “March 1st.” Choose a future date within 365 days. Confirming cancels any booked call on the affected hand-offs.

### Create company

All three roles can ask “Create a company named Kelnivo Ltd in Germany.” You can include a website, industry and size. Leave out personal contacts. A matching name or domain appears as a skipped duplicate.

### Add comment

Ask “Add a comment on company 12: Ask about samples.” Check the exact wording after the colon. Everyone on the project can read the saved comment. All three roles can add one.

### Archive companies

Managers and BDAs can ask “Archive companies 12 and 13.” Confirming stops active sequences for those companies. There is no **Undo**.

### Restore companies

Managers and BDAs can ask “Restore archived company 12.” Use the archived company's number. Check the stage it will return to. Stopped sequences stay stopped.

### Take Sales lead

As Sales, ask “Take the Sales lead for company 12.” This claims an unowned hand-off for you. If someone takes it first, refresh **Sales leads**.

### Book Sales call

Sales and Managers can ask “Book a Sales call for company 12 next Tuesday at 10:00 UTC.” Pick a future time within working hours. Managers need an assigned Sales owner. Sales can book their own lead or take an unowned one when booking.

### Reschedule Sales call

Open the company and ask “Reschedule call 34 to next Wednesday at 10:00 UTC.” Check the call number, old time and new time. **Undo** can restore the previous slot while the booking is unchanged.

### Record Sales call result

As the Sales owner or a Manager, ask “Record the result of booked call 34 for company 12 as Send an offer.” Enter any required details directly on the card, such as a return date for Later or a new time for No answer. A recorded result has no **Undo**.

### Update tasks

All three roles can edit their own tasks. Try “Rename task 27 to Review samples” or “Move my overdue tasks to Monday.” Check each title and date. The overdue request changes due dates for up to 50 tasks. **Undo** restores the previous values.

### Reopen task

Ask “Reopen task 27” for one of your completed tasks. Check the title and number. **Undo** restores its original completion.

### Delete task

Ask “Delete task 27” for one of your own tasks. Check the saved title carefully. **Confirm** permanently deletes it without **Undo**.
<!-- END Track B1–B4 -->

## Assistant tools and activity (Manager)

In **Settings → Assistant**, **Enable assistant chat** controls workspace chat. The separate workspace tool switch is on the server. Setting `ASSISTANT_TOOLS=off` disables tools across projects. Chat can still answer without looking up records or preparing changes.

1. Under **Assistant tools**, choose **Project**. **Enable tools for this project** saves immediately and applies to open cards too. The workspace switch takes priority.
2. Under **People**, check **Turn off Assistant** beside one person to block tools in this project, even for a Manager. Clear it to restore their usual permissions.
3. Set **Daily tool limit per person** and click **Save limit**. Each person starts with 300 runs per project per day. Choose a whole number from 50 to 5,000. One question can use several runs. Cached results count. The limit resets at midnight UTC (5:30 am in India).
4. Under **Assistant activity**, filter by **Person** or **Outcome** (`OK`, `Refused`, or `Error`). Use **Refresh** for recent runs or **Load older** for earlier ones. The log keeps 180 days of tool activity, including confirmations, cancellations, and undos. Check **Refusal code** when a run fails. Project alerts flag five refusals or three daily limit hits by one person in the past hour.

## Key rules and safeguards

- **Nothing changes without your click:** Every record update, draft-rule save, and paid search/research step appears as a **Confirm** card (`Before → After`, valid for 15 minutes, tracked under **Proposed changes**). Paid runs show upfront cost estimates and caps before you click **Confirm search** / **Confirm research**, with **Check status** and **Stop** controls while running.
- **Drafts never send automatically:** **Email help** drafts open in the email composer via **Confirm and open composer** so you can review, edit, and approve before sending or scheduling.
- **Safe imports and website research:** **Find companies like this** lets you tick candidates (`Confirm import (N)`) without automatically running qualification checks. **Fill missing details** reads public company websites to propose company-field updates (`Confirm updates (N companies, M changes)`) and never modifies personal contact details.
- **Stays within your role and project:** Ask **Ask IMT** to log a call you made and it prepares a call **Confirm** card instead of sending you to the company page. It searches only companies already in this project; when you ask Sales for new companies outside IMT, it says plainly that external search is not available to your role. Ask about campaigns as a BDA and it explains that a Manager manages them under **Campaigns**.
- **Training coach stays on training:** Managers open **Training coach** in **Project → Training** to review saved rules, propose draft rules, or draft rules from an uploaded document. Confirmed changes save as a draft only — click **Publish** separately in **Training**.
- **Privacy and access boundaries:** Conversations and **Practice a call** threads are private to your account, project, and role (even Managers cannot read teammates' chats). IMT strips contact names, emails, phones, teammates' real names, free-text task titles (shown on screen only in **Start my day**), voice-kit internal source notes, deleted comments, cleared notes, closed deal names, and any text containing `private` before sending anything to the AI provider.
- **View as and archived projects:** In **View as**, **Suggested here** and **Start my day** stay read-only for the viewed person (with **`Uses AI`** items hidden), while **Ask IMT** chat, **Confirm** cards, and thumbs feedback are blocked. The entire **Assistant** panel is hidden on archived projects.
- **Quality & feedback:** Rate any **Ask IMT** answer with thumbs up or thumbs down (with a reason). Managers review aggregate metrics in **Settings → Assistant quality** (7 / 30 / 90 days) with zero chat transcripts exposed.

---

## Chat model rule and how a Manager unlocks Ask IMT

This update raises the Assistant test to version 12. A model that passed an earlier version must pass again before the team can use chat.

**Ask IMT** uses the model selected on the **Assistant chat** row in **Settings → Models by task** (or **Workspace default** if no custom model is set for **Assistant chat**). It shares the same workspace AI provider, endpoint, and encrypted key saved under **Settings → AI provider**. See [Models by task](../imt-guide-book.md#models-by-task) for full task model guidance.

On OpenAI, **Assistant chat** needs a model that can call tools with reasoning off. `gpt-6-luna`, `gpt-6-sol`, and `gpt-6.1-terra` work. `gpt-6.1-sol`, `gpt-6.2-sol`, and Astra models cannot use Assistant tools and show **`The selected AI model cannot use Assistant tools. Choose another model for Assistant chat.`**

Chat stays locked until that **exact** provider, endpoint, and **Assistant chat** model passes the server-side Assistant AI test. Clicking **Test** in **Models by task** or **Check connection** in **AI provider** checks connectivity only — it never unlocks chat.

### Steps for a Manager to unlock Ask IMT

1. Open **Settings → AI provider** and save an **OpenAI-compatible** provider and API key (Google Gemini is not supported for Assistant chat).
2. Open **Settings → Models by task**. Either leave **Assistant chat** on **Workspace default** or select a custom model for **Assistant chat**, then click **Save models**.
3. On the server, have an administrator enable `IMT_ASSISTANT_CHAT=1` and run the Assistant evaluation script (`scripts/assistant-eval.ts`) against that exact provider, endpoint, and **Assistant chat** model. The script automatically reads the saved **Assistant chat** override and reports every scenario group.
4. When every scenario group passes, copy the printed `IMT_ASSISTANT_TESTED=<key>` value into the server environment and restart the server.
5. Open **Settings → Assistant**. Confirm **Chat model** displays the tested model and the status reads **`Chat is ready. Turn it on for your team.`** (badge **`Off`**).
6. Switch **Enable assistant chat** on, confirm your **Monthly token limit** (`10,000` to `100,000,000` tokens; default `5,000,000`), and click **Save assistant settings**. Status changes to **`Chat is on.`** (badge **`On`**).

### What keeps chat unlocked vs what re-locks it

- **Keeps chat unlocked:** Changing another task's model in **Models by task** (such as **Sorting and screening**), rotating the API key on the same provider and endpoint, or changing **Workspace default** while **Assistant chat** has its own custom model override.
- **Re-locks chat:** Changing the **Assistant chat** model in **Models by task** (IMT shows a neutral warning — `Assistant chat may stay locked until this model passes the AI test.` — and asks you to confirm **`Change Assistant chat model?`** → **Save model change**), changing **Workspace default** in **AI provider** while **Assistant chat** inherits it (IMT warns `Assistant chat inherits the workspace default model. Changing it may lock Assistant chat until this model passes the AI test.` and prompts **`Change workspace default model?`** → **Save and connect**), switching the workspace AI provider or custom base URL (which warns, prompts **`Change AI provider?`**, and clears saved task overrides), or upgrading to a new Assistant test version. Chat stays locked (`This model has not passed the chat test yet, so chat stays locked.`) until the new model passes the Assistant AI test and `IMT_ASSISTANT_TESTED` is updated. If the chat model changes while a turn is running, IMT refuses the stale answer without saving it.
