# IMT Assistant Team Guide

> **Full manual:** For complete day-to-day instructions for Managers, BDAs, and Sales, see **Chapter 6 (The assistant)** of the [IMT Team Guide Book](../imt-guide-book.md#6-the-assistant). For step-by-step verification checks, see the [Assistant test guide](test-guide.md).

The **Assistant** button sits in the **bottom-right utility bar** (beside **My tasks**) on every active project page. It is hidden on **Projects**, **Settings**, **Setup checklist**, and archived projects.

Inside the **Assistant** panel are two tools:

- **Start my day** — loads immediately, uses no AI, and spends zero AI credits. It shows your ranked priorities for the current project, your overdue and due-today tasks (`1 task is due` / `<N> tasks are due` with a **Show** link to **My tasks**), and — for Managers — ranked warnings across the project (waiting Sales hand-offs, unanswered replies, overdue inquiries over 4 working hours, paused mailboxes, stalled calls/proposals, reply-rate drops, unassigned companies, and the BDA with the most checks waiting).
- **Ask IMT** — an AI assistant for the current project that unlocks once a Manager configures, tests, and enables Assistant chat in **Settings → Assistant**.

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
- **Training coach stays on training:** Managers open **Training coach** in **Project → Training** to review saved rules, propose draft rules, or draft rules from an uploaded document. Confirmed changes save as a draft only — click **Publish** separately in **Training**.
- **Privacy and access boundaries:** Conversations and **Practice a call** threads are private to your account, project, and role (even Managers cannot read teammates' chats). IMT strips contact names, emails, phones, teammates' real names, free-text task titles (shown on screen only in **Start my day**), voice-kit internal source notes, deleted comments, cleared notes, closed deal names, and any text containing `private` before sending anything to the AI provider.
- **View as and archived projects:** **Ask IMT** chat, **Confirm** cards, and thumbs feedback are blocked in **View as**; the entire **Assistant** panel is hidden on archived projects.
- **Quality & feedback:** Rate any **Ask IMT** answer with thumbs up or thumbs down (with a reason). Managers review aggregate metrics in **Settings → Assistant quality** (7 / 30 / 90 days) with zero chat transcripts exposed.
