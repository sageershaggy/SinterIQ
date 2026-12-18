# IMT Assistant Team Guide

> **Full manual:** For complete day-to-day instructions for Managers, BDAs, and Sales, see **Chapter 6 (The assistant)** of the [IMT Team Guide Book](../imt-guide-book.md#6-the-assistant). For step-by-step verification checks, see the [Assistant test guide](test-guide.md).

The **Assistant** button sits in the **bottom-right utility bar** (beside **My tasks**) on every active project page. It is hidden on **Projects**, **Settings**, **Setup checklist**, and archived projects.

Inside the **Assistant** panel are two tools:

- **Start my day** — loads immediately, uses no AI, and spends zero AI credits. It shows your ranked priorities for the current project, your overdue and due-today tasks (`1 task is due` / `<N> tasks are due` with a **Show** link to **My tasks**), and — for Managers — ranked warnings across the project (waiting Sales hand-offs, unanswered replies, overdue inquiries over 4 working hours, paused mailboxes, stalled calls/proposals, reply-rate drops, unassigned companies, and the BDA with the most checks waiting).
- **Ask IMT** — an AI assistant for the current project. It uses the **Assistant chat** model chosen under **Settings → Models by task** (which follows **Workspace default** unless overridden) and unlocks once that exact model passes the Assistant AI test and a Manager switches **Enable assistant chat** on in **Settings → Assistant**.

---

## Summary of what Ask IMT can do

| Capability | Manager | BDA | Sales |
|---|---|---|---|
| Pipeline, scorecard, and revenue numbers | All project data | All project data | Hand-offs, scorecard, revenue |
| Campaign and sequence numbers | Yes | Yes | No |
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

## Key rules and safeguards

- **Nothing changes without your click:** Every record update, draft-rule save, and paid search/research step appears as a **Confirm** card (`Before → After`, valid for 15 minutes, tracked under **Proposed changes**). Paid runs show upfront cost estimates and caps before you click **Confirm search** / **Confirm research**, with **Check status** and **Cancel** controls while running.
- **Drafts never send automatically:** **Email help** drafts open in the email composer via **Confirm and open composer** so you can review, edit, and approve before sending or scheduling.
- **Safe imports and website research:** **Find companies like this** lets you tick candidates (`Confirm import (N)`) without automatically running qualification checks. **Fill missing details** reads public company websites to propose company-field updates (`Confirm updates (N companies, M changes)`) and never modifies personal contact details.
- **Stays within your role and project:** Ask **Ask IMT** to log a call you made and it prepares a call **Confirm** card instead of sending you to the company page. It searches only companies already in this project; when you ask Sales for new companies outside IMT, it says plainly that external search is not available to your role. Ask about campaigns as a BDA and it explains that a Manager manages them under **Campaigns**.
- **Training coach stays on training:** Managers open **Training coach** in **Project → Training** to review saved rules, propose draft rules, or draft rules from an uploaded document. Confirmed changes save as a draft only — click **Publish** separately in **Training**.
- **Privacy and access boundaries:** Conversations and **Practice a call** threads are private to your account, project, and role (even Managers cannot read teammates' chats). IMT strips contact names, emails, phones, teammates' real names, free-text task titles (shown on screen only in **Start my day**), voice-kit internal source notes, deleted comments, cleared notes, closed deal names, and any text containing `private` before sending anything to the AI provider.
- **View as and archived projects:** **Ask IMT** chat, **Confirm** cards, and thumbs feedback are blocked in **View as**; the entire **Assistant** panel is hidden on archived projects.
- **Quality & feedback:** Rate any **Ask IMT** answer with thumbs up or thumbs down (with a reason). Managers review aggregate metrics in **Settings → Assistant quality** (7 / 30 / 90 days) with zero chat transcripts exposed.

---

## Chat model rule and how a Manager unlocks Ask IMT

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
