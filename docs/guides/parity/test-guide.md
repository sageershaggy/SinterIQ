# IMT sandbox test guide — workspace, CRM, outreach, Assistant, and integrations

Use this checklist to test every merged feature from the parity updates in a sandbox workspace before rollout.

## Before you start

1. **Accounts:** sign in with three separate browser profiles:
   - **Manager** (for example, `Maya Patel`)
   - **BDA** (for example, `Samir Khan`)
   - **Sales** (for example, `Nadia Omar`)
2. **Sandbox projects:**
   - **Project Alpha** (active): assign both BDA and Sales. Add made-up companies such as **Pinecrest Machinery**, **Harbor Valley Dental**, **Redwood Tooling**, and **Cedar Ridge Optics** using `.example` company domains (such as `pinecrest.example` and `harbor.example`). Include:
     - One `New` company (`Cedar Ridge Optics`)
     - One `Qualified` company assigned to the BDA (`Harbor Valley Dental`)
     - One handed-over company with a booked Sales call (`Pinecrest Machinery`)
     - One handed-over company marked **Won** with a monthly value (`Redwood Tooling`)
   - **Project Beta** (active): do **not** assign BDA or Sales (used to test project isolation).
   - **Project Gamma** (archived): assign BDA and Sales, then archive it (used to test read-only archived rules).
3. **Assistant chat checks:** Sections 10, 11, 12, 13, and 20 stay locked until `IMT_ASSISTANT_CHAT=1` is set, an OpenAI-compatible AI provider and key are saved in **Settings → AI provider**, the **Assistant chat** model set under **Settings → Models by task** (or **Workspace default** if not overridden) passes the Assistant AI test (`IMT_ASSISTANT_TESTED`), and a Manager turns on **Enable assistant chat** in **Settings → Assistant**.
4. **Optional API guardrail checks:** When a step verifies a direct HTTP `403` / `404` / `409` server check, send the request with your signed-in browser session cookie; for every `POST`, `PUT`, `PATCH`, or `DELETE` request, include `X-Requested-With: Innovista` and your session `X-CSRF-Token` header.
5. **No real outreach:** never send emails, Slack messages, or calendar invites to real customers.

---

## Quick checks after deployment

1. **Smoke check.** With an active sandbox project, follow the **Read-only smoke check** instructions in `README.md` and run `npm run smoke` against the deployed sandbox. Expect the page and headers, sign-in, settings and project reads to pass and the command to exit with 0. Assistant lock reasons and mailbox counts are informational. The check leaves business data unchanged and sends no mail.
2. **Page help.** As each role, open **Companies** and a company tab. Confirm **How this page works** starts collapsed. Expand it and check that the guidance matches the screen and any role note matches the signed-in role.
3. **Action tips.** On **Companies**, hover over an info icon, reach it with Tab, then tap it on a touch screen. Each method should show the tip without running the action.
4. **Outreach.** Match a test reply to an unchecked company. Confirm contact details stay locked and outreach stays blocked. On an archived company, verify outreach edits are blocked and a test unsubscribe still takes effect.
5. **Sales calls.** As the Sales owner, try booking during working hours at **Replied**, then try on a company at **Proposal**. The first booking should succeed and the second should be blocked.

## 1. Workspace layout, saved views, and Kanban board

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 1.1 | Manager | Open **Projects**, **Today**, **Calls**, **Inbox**, **Signals**, **Training**, **Mailbox**, and **Research log** on desktop and narrow viewport. | All screens use the unified page header, searchable/compact responsive tables with mobile field labels, count badges, and consistent row action menus. **Projects** displays a searchable table instead of a card grid. | |
| 1.2 | Manager | Open **Project Alpha → Companies**. Click **Collapse navigation** and **Expand navigation** in the left rail. | The sidebar folds to icons and expands cleanly. **Project** includes **My tasks**; **More** includes **Inquiries**, **Duplicates**, **Assignment rules**, **Website forms**, **Do our checks find good customers?**, and **Approved answers**. | |
| 1.3 | BDA | Open **Project Alpha → Companies**, open **Filters → No activity for 14 days**, then open **View actions → Save as new view** (`Stale mine`). Pin it via **View actions → Pin**, customize **Columns**, then test **Share with project** / **Stop sharing**. | Default view opens on **Mine**. Saved view persists, pinned view stays at top, column toggles update the table, and only the view owner can **Share with project**, **Rename**, or **Delete** a private view. | |
| 1.4 | Manager | Try to **Share with project**, **Rename**, or **Delete** a private saved view created by BDA `Samir Khan`. | Another person's private view is hidden even from Managers, and direct `PATCH`/`DELETE` returns HTTP `404` — only the owner can **Share with project**, **Rename**, or **Delete** a private view (Managers may only **Stop sharing** or **Delete** shared views). | |
| 1.5 | Manager | Open **Project Alpha → Pipeline → Kanban**. Inspect cards, filter by owner and **No activity for 7 days**, then drag a qualified card (or open its card menu and click **Move to…** / **Move company…** to open **Move \<company\> to…**) to an allowed later stage, and back to an earlier stage. | Cards show expected monthly value, close date (past-due highlighted), and **Stalled** badge alongside owner initials, days in stage, and fit score. Moving forward updates immediately; moving backward or to **Not a fit** opens **Move to \<Stage\>** requiring a reason for **Not a fit**. | |
| 1.6 | Sales | On **Pipeline → Kanban**, try moving a `New` or `Qualified` card, then move a handed-over `Replied` card to **Proposal**. | Moving companies before `Replied` is blocked; moving a handed-over `Replied` company to **Proposal** succeeds. | |
| 1.7 | Manager | Check the bottom-right utility bar on **Companies**, **Pipeline**, **Projects**, **Settings**, and **Project Gamma** (archived). | Utility bar shows both **My tasks** and **Assistant** on active project pages and is hidden on **Projects**, **Settings**, **Setup checklist**, and archived projects. | |

---

## 2. Unsubscribe handling and alerts

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 2.1 | Manager | Sync or inject a matched reply whose new text says `"Please remove me from your list"` for an active sequence recipient (`buyer@pinecrest.example`). | The sender's address is blocked immediately across the workspace (`auto_reply`), active sequences for that address stop, and the company owner gets a bell alert (`asked not to be emailed again`). | |
| 2.2 | Manager | Sync or inject a matched reply whose new text says `"Thanks, let's talk Tuesday"` above a quoted footer that contains `"Unsubscribe"`, and another saying `"Don't unsubscribe me, I still want updates"`. | Quoted text, IMT footers, and negated phrases are ignored. Neither address is blocked. | |
| 2.3 | Manager | Sync or inject a matched reply saying `"Should I unsubscribe from this list?"`, then open **Project Alpha → Inbox**. | The address is **not** blocked automatically. **Inbox** shows `Possible unsubscribe mention — review in Inbox before blocking.` | |
| 2.4 | BDA | Open **Project Alpha → Inbox** and view the auto-blocked reply from step 2.1. | **Remove this block** is **not** shown to a BDA. Direct `POST .../remove-block` returns HTTP `403`. | |
| 2.5 | Manager | Open **Project Alpha → Inbox** on the auto-blocked reply from step 2.1 and click **Remove this block**. On a separate reply, click **Unsubscribe** manually. | Auto-block is removed, audited, stopped sequences do not restart, and re-syncing does not re-block it. Manual **Unsubscribe** block does **not** offer **Remove this block**. | |
| 2.6 | Manager | Open **Settings → Real-time alert webhooks** for **Project Alpha**, toggle a webhook switch, and click **Save alert settings**. | All 6 events appear in the responsive table (default Bell ON, Webhook OFF). **Booked call starting in 15 minutes** and **BDA callback due now** show **Bell only**. Settings persist after reload. | |
| 2.7 | BDA & Sales | Open **Settings** as BDA and Sales, and check `GET`/`PUT /api/projects/:id/alerts`. | **Real-time alert webhooks** is hidden; direct API calls return HTTP `403`. | |
| 2.8 | Sales | Have a Sales hand-off wait over 2 working hours and a booked call within 15 minutes, then check **Notifications** bell. | Bell alerts appear once per event without duplicating on repeat sweeps. | |

---

## 3. Calendar invite files and one-way calendar sync

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 3.1 | Sales | Click **Add to calendar** on **Pinecrest Machinery** from **Sales leads → Call booked**, from **Calls**, and from the company's **Profile → Sales** panel. | All three locations show **Add to calendar** and download `call-<id>.ics` (`text/calendar`) with `SUMMARY:Call with Pinecrest Machinery`, 30-minute UTC slot, Phone/Video channel, IMT link, and **no** contact email or phone. | |
| 3.2 | Sales | Click **Move call** on **Pinecrest Machinery**, pick a new working-hours slot, then click **Add to calendar** again. | The new `.ics` keeps the same `UID` and raises `SEQUENCE` by 1. | |
| 3.3 | BDA | Open **Calls** and the **Profile → Sales** panel for a company you own with a booked call vs a company owned by another BDA. | **Add to calendar** appears for your own company and downloads `call-<id>.ics`; it is hidden for another BDA's company (direct GET returns HTTP `403`). | |
| 3.4 | Manager | Open **Settings → Calendar → Workspace calendar app**, verify `<origin>/calendar/return`, save test Google/Microsoft OAuth credentials, then check **Connect my Google calendar** / **Connect my Microsoft calendar** and **Disconnect**. | Manager can save, replace, or remove the workspace app (replacing/removing clears connections and pending updates). Each user can connect and disconnect their own calendar; sync is one-way from IMT with company name, time, and IMT link only (no contact email/phone). | |
| 3.5 | BDA & Sales | Open **Settings → Calendar** once the workspace app is saved. | **Workspace calendar app** setup is hidden (direct `PUT`/`DELETE /api/settings/calendar` returns HTTP `403`); users see only their own **Connect** / **Disconnect** controls. | |
| 3.6 | Manager | Turn on **View as** (as Sales) and open **Sales leads**, **Calls**, **Profile → Sales**, and **Settings**. Also check **Project Gamma** (archived). | **Add to calendar** and **Settings → Calendar** are hidden in **View as**; direct `invite.ics` GET returns HTTP `403`. **Add to calendar** is also hidden on archived projects. | |

---

## 4. Audit and sign-in history

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 4.1 | Signed out | Try signing in once with a wrong password for `samir` and once with an unknown username `nobody_test`. | Both attempts show the exact same generic sign-in error message. | |
| 4.2 | Manager | Open **Settings → Audit history**, filter by **Action** (sign-in events), **Person**, **Project**, and dates, then click **Download CSV** and **Reset**. | Successful and failed sign-ins appear with timestamps and no passwords. `audit-history.csv` downloads formula-safe cells; **Reset** clears all filters. | |
| 4.3 | Manager | Turn on **View as** (as BDA or Sales), open **Settings**, and request `GET /api/admin/audit`. | **Audit history** is hidden and direct GET returns HTTP `403`. | |
| 4.4 | BDA & Sales | Open **Settings** and request `GET /api/admin/audit`. | Section is hidden and direct GET returns HTTP `403`. | |

---

## 5. Deals, multiple opportunities, forecast, and monthly revenue targets

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 5.1 | Sales | Open **Pinecrest Machinery → Profile → Deal** panel. Edit **Expected value per month** (`2500`), **Currency** (`USD`), **Close date**, **Confidence** (`Likely`), and **Next step**, then save. | All fields save inline and display immediately. Qualification score, decision, and stage do not change. Submitting a stale `updated_at` returns HTTP `409` (`Someone else changed this. Refresh first.`). | |
| 5.2 | Sales | On **Pinecrest Machinery → Profile → Deals**, click **New deal**, create a second open deal (`Phase 2 rollout`, `$1,800/mo`, `Possible`), then open it and click **Mark lost**, selecting **Reason** = `Chose a competitor` and **Competitor (optional)** = `Northwind Systems`, then click **Confirm lost**. | Both deals appear in **Deals** (and **View all** → **Deals (2)**). Closed deal displays `Lost`, `Chose a competitor`, and `Competitor · Northwind Systems`. Legacy Sales dialogs refuse to overwrite a closed opportunity (`This opportunity has already closed.`), and when multiple deals exist they tell you `Choose the deal to close in the company Deals list.` | |
| 5.3 | Manager | Reassign **Pinecrest Machinery**'s Sales hand-off to another Sales person. | Open deals owned by the previous Sales person automatically move to the new Sales owner. | |
| 5.4 | BDA | Open **Pinecrest Machinery** (owned by this BDA) vs a company owned by another BDA. Try editing **Next step**, open deal fields, and **Deals**. | BDA can read **Deals** and edit **Next step** on their own company, but cannot edit open deal fields, add deals, or edit another BDA's **Next step** (HTTP `403`). | |
| 5.5 | Manager | Open **Settings → Project · Targets**, pick **Project Alpha** and current month, set **Monthly revenue targets** (`15000` USD), and click **Save targets**. Then open **Project Alpha → Pipeline** and expand **Forecast · Monthly revenue for this month and next**. | Targets save (`Targets saved`). **Pipeline** shows **What moved since Monday** (**New offers**, **Close dates pushed**, **Deals won**, **Deals lost**) and the **Forecast** table with **Target**, **Won**, **Expected**, **Weighted** (`Likely` 70%, `Possible` 40%, `Long shot` 10%), **No confidence**, and `No date · N deals outside the forecast` across all open deals. | |
| 5.6 | BDA & Sales | Open **Settings → Account** and toggle **Monday summary email**. Check **Project · Targets** and test `PUT /api/projects/:id/scorecard/revenue-targets`. | Every user can toggle their own **Monday summary email** (naming each active project in Monday 08:00 emails). Only Managers see editable **Monthly revenue targets** (`PUT` returns HTTP `403` for BDA/Sales). | |

---

## 6. Contacts with buying roles and record activity timeline

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 6.1 | BDA | Open `Cedar Ridge Optics` (`New` stage) and check **Contacts**. | Email and phone display `Locked` until a person qualifies the company. | |
| 6.2 | BDA | Open `Harbor Valley Dental` (`Qualified`), scroll to **Contacts** on **Profile**, click **New** (opening **New contact**; `Maya Patel`, `maya@harbor.example`, **Buying role** = `Decision maker`), then click **Edit** and change **Buying role** to `Champion`. | Contact saves with badge `Added by <BDA>` and updated buying role. Adding a blank field on an existing website contact preserves website data; changing a contact's email stops queued sequences. | |
| 6.3 | BDA | On `Harbor Valley Dental`, review the right-column **Activity** timeline and add a **Note** and a **Task** from the **Activity** tabs. | Timeline lists Tasks, Stage moves, Calls, Emails, and Sales hand-off; new note and task appear immediately. | |
| 6.4 | Sales | Open **Pinecrest Machinery → Profile → Contacts** and the right-column **Activity** timeline. Try direct `POST`/`PATCH`/`DELETE /api/projects/:id/leads/:leadId/contacts`. | Contacts are visible read-only with buying roles; **New** / **Edit** are hidden and direct write APIs return HTTP `403`. Sales can log **Task**, **Note**, and **Call** in **Activity**. | |

---

## 7. My tasks

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 7.1 | Sales | Open **Project Alpha → My tasks** (and also test the bottom-right **My tasks** dock). Click **Add a task**, create `"Send updated quote"` linked to **Pinecrest Machinery** due today, check filters (**Open**, **Overdue**, **Today**, **Upcoming**, **No date**, **Completed**), complete it, untick to reopen it, then click **Delete** → **Confirm**. | Task creates, appears in **My tasks**, the bottom-right dock, **Pinecrest Machinery → Tasks**, and **Start my day** (when open and due today) with a **Show** link. Checking it off moves it to **Completed**, unticking reopens it, and **Delete** → **Confirm** removes it. | |
| 7.2 | BDA | Create a personal task, then attempt to edit, complete, reopen, or delete Sales's task via API (`PATCH` / `POST .../complete` / `POST .../reopen` / `DELETE`) or list Sales's tasks via `?owner_id=`. | BDA manages only their own tasks; modifying another person's task returns HTTP `403`. | |
| 7.3 | Manager | Open **My tasks**, use **Filter by teammate** (`My tasks`, each active teammate, `Owner removed`), click **Add a task** with **Assigned to** set to BDA `Samir Khan`, and reopen or delete a teammate's task. Also inspect an open task belonging to a removed member. | Manager can filter by teammate, assign tasks to active project members (never non-members or removed users), complete/reopen/delete teammates' tasks, and see `Owner removed` badge on departed accounts' open tasks. | |

---

## 8. Email templates, snippets, Brand voice kit, Send later, and Outbox

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 8.1 | BDA | Open **Project Alpha → Sequences → Templates & snippets**. Click **New template** to create a **Draft** template (`Whole project`) and a personal (`Only me`) template, plus a `/intro` snippet. Try to click **Approve** or call `POST .../approve`. | Draft and personal templates save; **Approve** / **Retire** are hidden for BDA (server returns HTTP `403`). `Only me` templates remain private to their owner across both the library and legacy template routes, and only Managers can approve project templates. | |
| 8.2 | Manager | In **Templates & snippets**, open **Preview** against `Harbor Valley Dental`, click **Approve** on BDA's draft template, edit it to create `v2`, check **Revisions**, and test **Retire**. | Approved template appears under **Approved templates** in the email composer, **First-email check** flags links/images/length violations, editing creates a new revision in **Revisions**, and retired templates leave the composer picker. | |
| 8.3 | Manager | Open **Settings → Brands**, expand **Voice and proof kit** on a brand, add a **Tone rule**, an **Approved proof point** with a required internal source note, and a **Banned phrase**, and save. Draft an AI email on a company using that brand. | Voice kit saves. Internal source notes never leave IMT to the AI provider. Banned phrases are automatically removed (`Removed banned phrases — …`) and unverified numbers are flagged (`Verify these numbers before sending — …`) across AI email, sequence, and reply drafts. | |
| 8.4 | BDA | Open the email composer on `Harbor Valley Dental`. Click **Snippet (/)** and type `/intro` in the editor to insert a snippet. Generate an AI draft, check the approval banner, click **Approve AI draft**, then click **Send later** for tomorrow at 09:30 in the recipient's estimated time zone. Also test editing an approved AI draft. | Snippets insert cleanly. Scheduling an unapproved AI draft is refused (`Save and approve this exact AI draft before scheduling it.`) until **Approve AI draft** is recorded on the server. Editing an approved AI draft clears approval until you approve it again. Scheduled email appears in **Sequences → Outbox → Scheduled** with `Estimated <time zone>`. | |
| 8.5 | BDA | Open **Sequences → Outbox** (**Scheduled**, **Sending / unconfirmed**, **Blocked**, **Sent**, **Cancelled**), click **Edit / Reschedule** on the queued email, then click **Cancel to draft**. Also test an AI-origin scheduled email, and verify what happens if the company is moved back behind the qualification gate or suppressed before send time. | Reschedule updates the send time atomically without double-sending. For AI-origin emails, **Edit / Reschedule** changes only the time and notes `To edit approved AI copy, cancel to draft and approve the revised message.` **Cancel to draft** moves the email to **Cancelled** without overwriting a newer draft (and **Restore draft** appears on **Blocked** / **Cancelled** rows when eligible). Send-time rechecks move ineligible sends to **Blocked** with a reason; locked companies hide the recipient email and show `Contact locked` in **Outbox**. | |
| 8.6 | Sales | Check the left rail and call `POST /api/projects/:id/templates`, `GET /api/projects/:id/outbox`, and `POST .../email/schedule`. | **Sequences** is hidden from Sales; Sales can read approved templates/snippets (`GET /templates`, `GET /snippets`), while all template writes, **Outbox**, and **Send later** return HTTP `403`. | |

---

## 9. Sequence pause and branches, campaign payback, and email reports

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 9.1 | Manager | Open **Project Alpha → Sequences**, create a sequence with Step 2 `If no reply → Create a task` and Step 3 `If no reply → Stop sequence`. Enroll two qualified companies, then click **Pause** on one company with a **Resume on date** and reason, and later click **Resume early**. | Only the paused company shows **Paused** (`Paused until ...`) while the other company continues normally; **Resume early** restarts it; an unsubscribe, bounce, or reply stops it immediately, and `If no reply` steps never run after a reply arrives. | |
| 9.2 | Manager | Open **Project Alpha → Campaigns**, edit a campaign to set **Actual cost** (`4000` `USD`), open the campaign detail, add companies under **Campaign members**, update a **Member status**, and review **Payback**. | **Payback** displays **Cost**, **Companies**, **Qualified**, **Replies**, **Wins**, **Revenue won — First-touch**, and **Revenue won — Even-split**. | |
| 9.3 | BDA & Sales | Open **Campaigns** (**More → Campaigns** for Sales) and click the campaign from step 9.2. Try to create/edit a campaign, change **Actual cost**, or add/update/remove **Campaign members**. | Both BDA and Sales read **Campaign members** and **Payback** cleanly; create/edit/add/update/remove controls are hidden and direct writes return HTTP `403` (Manager only). | |
| 9.4 | Manager & BDA | Open **Project Alpha → Sequences → Email reports** and inspect **Results by template revision**, **Results by sequence step**, and **Best send times (recipient time zone)**. | All three panels render with single-credited outcomes, estimated recipient local time zones by country, `too few` labels for slots below minimum sample, and an approximate-opens note. Direct GET returns HTTP `403` for Sales. | |

---

## 10. Assistant numbers, Start my day, Confirm cards, Email help, and Ctrl+K filters

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 10.1 | Manager | Open **Project Alpha**, click **Assistant** in the bottom-right utility bar, and read **Start my day** (works with AI off). | Shows ranked Manager warnings plus due/overdue tasks (`N tasks are due` with **Show** link to **My tasks**). Task titles appear in the panel only and are never sent to the AI provider. | |
| 10.2 | Manager | In **Ask IMT**, ask numbers questions (stage by brand, scorecard, campaigns, sequences, revenue), then ask `"Assign Cedar Ridge Optics to Samir Khan"` and `"Pause campaign <name>"`. Check **Proposed changes**. | Numbers match IMT screens with teammate names masked (`you`, `Person 1`). Action proposals appear as **Confirm** cards (`Before → After`, 15-minute expiry), listed under **Proposed changes**, and change nothing until **Confirm** is clicked. | |
| 10.3 | BDA | Open `Harbor Valley Dental`, open **Assistant → Ask IMT → Email help**, and click **Draft a first email** and **Triage the latest reply**. | **Draft a first email** returns a Confirm card with **Confirm and open composer**. **Triage the latest reply** strips quotes, sign-offs/signatures, mobile footers, and contact details before AI, classifies the reply, and proposes the matching Confirm card while preserving `reply_to_message_id` in the composer. | |
| 10.4 | Sales | Open **Pinecrest Machinery** (`Call booked`), open **Ask IMT → Email help**, check available buttons, and test `"How did our campaigns perform?"`. | Sales sees only **Draft a reply** (with note `Sales can only use a prepared video reply.`) and **Triage the latest reply**. Campaign/sequence tools and BDA/Manager Confirm cards are blocked. | |
| 10.5 | BDA & Sales | Press `Ctrl+K` (`⌘+K` on Mac). As BDA type `qualified uae no email xyzzy`; as Sales type `mine overdue calls`. | Preview shows exact chips plus `Not understood: xyzzy` (ignored). Pressing `Enter` opens **Companies** with those filters applied (`mine` maps to Sales owner for Sales). | |

---

## 11. Find companies like this and Fill missing details

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 11.1 | BDA | In **Ask IMT**, ask `"Find 5 companies like Harbor Valley Dental"`. Inspect the **Find companies** card, click **Confirm search** (checking **Check status** and **Cancel** while processing), inspect duplicate badges (`Already in this project`, `Also in another project you can access`), tick candidates, and click **Confirm import (N)**. | Upfront card shows provider (**Tavily** or **Google Places**), estimated API credits/requests and USD cost, remaining monthly API cap, **Maximum estimated AI cost**, and assistant tokens left this month. While running, the card shows `Processing… Checking for results.` with **Check status** and **Cancel**. Candidate review shows no first-check option; duplicate rows are disabled; saving already-paid results succeeds even if remaining monthly tokens hit zero. | |
| 11.2 | Manager | Open a company with blank website fields (or pick several companies) and ask **Ask IMT** to fill missing details. Click **Confirm research**, review each `Field · Empty → Value → Source link`, tick specific companies and fields, and click **Confirm updates (N companies, M changes)**. | Upfront card shows **Maximum estimated AI cost** (and **Recorded AI cost** after research) plus per-card spending limit enforcement (if stopped partway, remaining company IDs appear with an estimate for a separate run). While processing, **Check status** and **Cancel** are available. Per-company and per-field checkboxes work; personal contact details stay unchanged; failed paid cards cannot double-charge on retry. | |
| 11.3 | Sales | In **Ask IMT**, ask to find companies like **Pinecrest Machinery** or fill missing details. | Refused (`Sales cannot do this.` / HTTP `403`). | |

---

## 12. Training coach, Practice calls, and Approved answers

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 12.1 | Manager | Open **Project Alpha → Training**, expand **Training coach**, click **Review saved rules**, enter a description and click **Propose draft rules**, and click **Draft rules from this document with AI** on an uploaded document. Confirm a draft-rule card. Also ask **Ask IMT** a normal company/email question to verify the coach does not hijack it. | Coach responds only to explicit training requests (email/company questions route normally). Draft rules save to the rubric (with optional **Must have** display badge that does not change scoring). Draft is **not** published until **Publish** is clicked separately in **Training**. | |
| 12.2 | BDA & Sales | Check **Training** (BDA) and **Ask IMT** for **Training coach**, then open a company page and click **Practice a call** in **Ask IMT**. Verify another account cannot read the practice thread. | **Training coach** is hidden/blocked (`403`) for BDA and Sales. **Practice a call** runs a private role-play using only that company's website quotes and never edits the company or shares transcripts across accounts. | |
| 12.3 | Manager | Open **More → Approved answers**, click **New answer**, create one **Approved** answer and one **Draft** answer for an active brand. Ask **Ask IMT** `"Find an approved answer about…"` for each. | **Ask IMT** quotes the **Approved** answer with `[Answer #id]` citation (and rejects any forged citation) and never quotes `Draft`, `Retired`, archived-brand (`Brand archived · not quoted in chat`), or other-project answers. | |
| 12.4 | BDA & Sales | Open **More → Approved answers**, search and filter answers, and try `POST`/`PUT /api/projects/:id/approved-answers`. | Both BDA and Sales can read/search approved answers and query them in **Ask IMT**; **New answer** / **Edit** are hidden and direct writes return HTTP `403`. | |

---

## 13. Assistant feedback and quality screen

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 13.1 | BDA | Under an **Ask IMT** answer, click thumbs up, then switch to thumbs down and select **Wrong facts**. | Rating saves and updates cleanly; all five reasons (**Wrong facts**, **Not useful**, **Too long**, **Unsafe or private**, **Other**) are selectable. | |
| 13.2 | Manager | Open **Settings → Assistant quality** (or click the **Assistant quality** jump button). Switch between **7**, **30**, and **90** days and click **Refresh**. | Shows **Questions asked**, **People using it**, **Thumbs up rate**, **AI cost this month**, **By skill** (with failures attributed to the actual selected skill), **Usage by person**, and **Latest evaluation** (`Passed` / `Failed` / `Not run`). Zero private chat text is shown. | |
| 13.3 | BDA & Sales | Open **Settings** and request `GET /api/settings/assistant/quality`. | **Assistant quality** is hidden and direct GET returns HTTP `403`. | |

---

## 14. Slack integration and Chrome extension company status

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 14.1 | Manager | Open **Settings → Slack → Workspace Slack app**, check `<origin>/slack/command` and required scopes, save bot token & signing secret, and tick **Also send my alerts to Slack**. | Settings save cleanly. Eligible alerts deliver as Slack DMs containing only the alert title and link (never contact email/phone); archived projects and removed members are skipped. | |
| 14.2 | BDA & Sales | Open **Settings → Slack**, toggle **Also send my alerts to Slack**, and test `/imt Pinecrest Machinery` in Slack (plus a company from unassigned **Project Beta**). | **Workspace Slack app** is hidden (`PUT`/`DELETE /api/settings/slack` returns HTTP `403`). `/imt` returns an ephemeral reply visible only to the caller for accessible projects and `No single company available.` for unassigned projects. | |
| 14.3 | Manager, BDA, Sales | With the IMT Chrome extension installed, open **Settings → Company status in Chrome**, click **Connect Chrome**, and open the extension popup on a company's website. Sign out of IMT and reopen the popup. | Popup displays `In IMT: <Stage> · Owner <Owner> · <Age>`, next step, and link for matching accessible projects (never unassigned projects). After sign-out, access ends and popup shows `Connect in Settings to see company status`. | |

---

## 15. Assignment rules with preview

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 15.1 | Manager | Open **More → Assignment rules**, create an enabled rule matching Country `Germany` → `Samir Khan`, test it with the built-in test form, and add a new unassigned company with Country `Germany`. | Test form matches the rule; adding the company automatically assigns it to `Samir Khan`, moves stage to `Assigned`, and sends a bell notification. | |
| 15.2 | Manager | In **More → Assignment rules**, click **Apply rules to unassigned** to preview matches against existing unassigned companies, inspect matches, and click **Confirm (N)**. | Only matching unassigned companies are assigned; already-owned companies are untouched; Sales and removed accounts are never assigned. | |
| 15.3 | BDA & Sales | Check **More** in the left rail and call `GET`/`POST /api/projects/:id/assignment-rules`. | **Assignment rules** is hidden from the sidebar and direct API calls return HTTP `403`. | |

---

## 16. Duplicate review and merge

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 16.1 | Manager | Add two similar companies in **Project Alpha** (including two `New` companies sharing a phone number), then open **More → Duplicates**. Also preview an import CSV and Chrome capture containing a domain from **Project Beta**. | Pairs list cleanly with match reasons; locked pre-qualification pairs show `Same phone number` instead of raw digits; import preview and Chrome capture show `Also in <Project>` for accessible projects only. | |
| 16.2 | BDA | Open **More → Duplicates**, mark a pair as **Decide later** or **Different companies**, and verify merge actions. | Decisions save cleanly; merge preview and merge controls are hidden (`GET .../merge-preview` and `POST .../merge` return HTTP `403`). | |
| 16.3 | Manager | Click **Same company — merge** on a true duplicate pair, choose surviving record and field values, and confirm merge. | Surviving company keeps all contacts (preserving `Website` vs manual field origins), fixed brand lock (marked `(fixed)` and locked when set on either record), current surviving video (other video moves to history), emails, replies, calls, comments, DNA, qualification history, stage history, hand-off, deals, tasks, audits, and suppressions; merge is audited. | |
| 16.4 | Sales | Check **More** in the left rail and call `GET /api/projects/:id/duplicates`. | **Duplicates** is hidden and direct API calls return HTTP `403`. | |

---

## 17. Inquiries inbox, inbound escalation, and repeat contact

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 17.1 | Manager | Open **More → Inquiries** and create a new inquiry (`North Demo Co`) left untouched past 4 working hours (or run escalation on an overdue test inquiry). | Inquiry appears in **More → Inquiries** (**New**, **Waiting for a check**, **Overdue**, **Contacted us again**). Active Managers receive one bell alert (`Inquiry waiting over 4 working hours without action`) and see it in **Start my day** (never duplicated). | |
| 17.2 | Public / BDA / Sales | Submit a hosted campaign form (`/c/:token`) again using an existing company's domain (**Pinecrest Machinery**). Check **Companies**, the company header, and the owner's **Notifications** bell. | Existing company details are **not** overwritten. **Contacted us again** badge appears on **Companies** and the company header, and the current owner gets one bell alert (`Contacted us again via <Campaign>.`). | |
| 17.3 | BDA & Sales | Check **More → Inquiries** and test `POST /api/projects/:id/inquiries/escalate`. | BDA opens **More → Inquiries** (`200`) but gets `403` on manual escalation; Sales has no sidebar link and gets `403` on both. | |

---

## 18. Website forms with UTM

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 18.1 | Manager | Open **More → Website forms**, create a form, copy its HTML snippet, and post a valid submission with consent and `utm_source=linkedin`, `utm_medium=paid`, `utm_campaign=q2_test`. Open the created company's **Where it came from** panel. | Neutral success response returns, a `New` company marked **They came to us** is created, assignment rules run, and **Where it came from** displays **UTM tags** (`Source: linkedin`, `Medium: paid`, `Campaign: q2_test`). | |
| 18.2 | Public | Submit the website form once with the hidden `homepage` spam trap filled in, and once without consent checked. | Honeypot submission is silently dropped with the same neutral response; missing consent is rejected cleanly. | |
| 18.3 | Manager | In **More → Website forms**, use the row overflow menu to **Rotate link**, then post to the old `/f/:oldToken`. | Old token returns `404`; new token works. | |
| 18.4 | BDA & Sales | Check **More** in the left rail and call `GET`/`POST /api/projects/:id/website-forms`. | **Website forms** is hidden and direct API calls return HTTP `403`. Both BDA and Sales can still read **UTM tags** in **Where it came from** on company pages. | |

---

## 19. "Do our checks find good customers?" report

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 19.1 | Manager | Open **More → Do our checks find good customers?** on **Project Alpha**. | Tables render by **Score band** (`0–49`, `50–59`, `60–79`, `80–100`), **Training version**, **Service**, **Source**, and **Month** with raw `(count/checked)` figures, **Too new** (<30 days) separated, and **Too few to tell** (<10 mature companies) flagged. | |
| 19.2 | BDA & Sales | Check **More** in the left rail and call `GET /api/projects/:id/reports/check-outcomes`. | Menu item is hidden and direct GET returns HTTP `403`. | |

---

## 20. Prepare for this call and Why contact this company now? briefs

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 20.1 | Sales | Open **Pinecrest Machinery**'s company page, **Sales leads**, and **Calls**, and click **Prepare for this call** from the company header. | **Prepare for this call** is visible directly in the company header for Sales. **Ask IMT** opens a cited card including *Deal* (open deal forecast values, close date, confidence, next step, plus closed terms), *Three questions to ask*, and *Possible objections and answers*; **Copy brief** switches to **Copied**. | |
| 20.2 | BDA | On `Harbor Valley Dental` (`Qualified`), click **Why contact this company now?** from **Companies** row menu or the company header. Try running it on a `Contacted` or `Replied` company. | Succeeds on `New`/`Assigned`/`Qualified` with cited sections and **Copy brief**; refused with HTTP `409` past `Qualified`. | |
| 20.3 | Sales | On `Harbor Valley Dental` (`Qualified`), open **Ask IMT** and type `Why contact this company now?`. | Refused with HTTP `403` (`Only a BDA or Manager can ask why to contact a company.`). | |
| 20.4 | Manager | Add a hand-off note or deal note containing `private`, delete a comment, and clear a note on a test company, then run **Prepare for this call**. | No contact name, email, phone, teammate name, full email body, closed deal name, `private` text (across notes, call notes, or deal fields), deleted comment, or cleared note appears in the brief or reaches the AI provider. | |

---

## 21. Safety, View as, role limits, and archived projects

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 21.1 | Manager | Turn on **View as** (choose BDA or Sales). Try every new write and restricted action: saving a view, moving a **Kanban** card, editing deal fields/opportunities, adding a contact, creating a task, saving **Monthly revenue targets** or **Monday summary email**, approving/editing templates or voice kit, scheduling **Send later** / editing **Outbox**, pausing a sequence, sending an **Ask IMT** message or confirming a card, submitting thumbs feedback, connecting Calendar/Slack/Chrome, downloading `.ics`, or opening **Audit history**. | Every write action, **Ask IMT** message/Confirm card, feedback submission, integration pairing, `.ics` download, and **Audit history** request is hidden or blocked with HTTP `403`. Switching **View as** off restores Manager access cleanly. | |
| 21.2 | BDA & Sales | Try opening **Project Beta** (unassigned) by URL or API across all new routes (`/my-tasks`, `/leads/:id/deal-fields`, `/pipeline-summary`, `/saved-views`, `/templates`, `/outbox`, `/reports/email-performance`, `/inquiries`, `/duplicates`, `/approved-answers`, `/assistant/brief`). | For BDA, every project-scoped route answers HTTP `404` (`Project not found.`). For Sales, allowlisted routes (`/my-tasks`, `/leads/:id/deal-fields`, `/pipeline-summary`, `/saved-views`, `/templates`, `/approved-answers`, `/assistant/brief`) answer HTTP `404`, while non-allowlisted routes (`/outbox`, `/reports/email-performance`, `/inquiries`, `/duplicates`) answer HTTP `403` because `salesGuard` runs before project lookup — in both cases unassigned projects cannot be probed by ID. | |
| 21.3 | Sales | Check the left rail on **Project Alpha** and verify every non-allowlisted project route returns `403` (`/inbox`, `/funnels`, `/outbox`, `/reports/email-performance`, `/training`, `/leads/:id/contacts` write, `/duplicates`, `/inquiries`, `/assignment-rules`, `/website-forms`, `/reports/check-outcomes`, plus Find companies, Fill missing details, and Training coach prompts via `POST /assistant/messages`). | Sidebar shows only **Today**, **Projects**, **Settings**, **Sales leads**, **Calls**, **Companies**, **Pipeline**, **My tasks**, **Overview**, **Campaigns** (read-only), and **Approved answers** (read-only). Every non-allowlisted route answers HTTP `403` (`Sales cannot do this.`), and blocked Assistant skills are refused. | |
| 21.4 | Manager, BDA, Sales | Open **Project Gamma** (archived). Verify read access, then try every new write action (saved views, Kanban move, deals, contacts, tasks, templates, Outbox, sequence pause, campaign members, approved answers, thumbs feedback, calendar `.ics`, DNA question changes on **Project Gamma**, and checking for the bottom-right utility bar). Also verify Manager inviting a user or updating project membership for **Project Gamma**. | Existing records remain readable. Every non-GET project route (except Manager restore/delete) and DNA question changes on an archived project return HTTP `409`. Managers may still invite users or update membership for an archived project in workspace administration. The bottom-right utility bar (**My tasks** and **Assistant**) and **Add to calendar** are hidden, and no alerts, Slack DMs, calendar syncs, or scheduled emails fire for archived projects. | |

---

## 22. Page help ("How this page works") and action info icons

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 22.1 | Manager, BDA, Sales | Open **Companies**, **Pipeline** (**Kanban** and **Table**), **Sales leads** (Manager/Sales), a company record and its four tabs (**Profile**, **Outreach**, **Qualification**, **Activity**), and **Settings**. Expand **How this page works**, then switch to another page or tab. Also press `Escape` while focused on **How this page works**. | **How this page works** starts collapsed on every page, sub-tab, and Settings section, with a short one-line preview beside it. Expanding shows **What it does**, **How to use it**, a role note matching only the signed-in role (**Manager note:**, **BDA note:**, or **Sales note:**), and — on the sandbox — a **Team Guide Book** link (`Team Guide Book: <section>`, opening in a new tab; hidden where guides are not served). Switching pages or tabs collapses it automatically, and `Escape` closes it. | |
| 22.2 | Manager | Turn on **View as** (first as BDA, then as Sales) and open **Companies** and **Pipeline**. Expand **How this page works**. | **How this page works** still expands in **View as** and displays the viewed role's note (**BDA note:** or **Sales note:**), never **Manager note:**. | |
| 22.3 | Manager, BDA, Sales | Hover over and `Tab`-focus sidebar navigation items, sub-page tabs, and **Settings** jump buttons (**Open setup guide**, **Audit history**, **Assistant quality** for Manager). Press `Escape` while a hint is open. | A one-line description appears on hover and keyboard focus and closes cleanly on pointer leave, blur, or `Escape`. | |
| 22.4 | Manager, BDA, Sales | On **Companies**, a company page, and **Settings**, test `i` info icons next to active buttons, dropdown menu items, and disabled buttons (such as **Save models** before making a change or read-only actions in **View as**): hover with mouse, reach with `Tab`, and click/tap on touch. | Each method shows the plain-English tip without running the action. Tapping/clicking pins the tip open until you tap it again, tap outside, or press `Escape`. | |

---

## 23. Models by task

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 23.1 | Manager | Open **Workspace → Settings → Models by task** (below **AI provider**). | Panel shows badge **All default** (or **`N custom`**), **Workspace default** model and provider, **Model prices** button, and all five task groups with descriptions: **Sorting and screening**, **Research and qualification**, **Writing and replies**, **Company DNA and training**, and **Assistant chat**. Each row starts on **Workspace default** (`Using workspace default: <model>`) and shows **Estimated cost** (or **`Not priced`** when unpriced) and **Spent this month**. | |
| 23.2 | BDA & Sales | Open **Settings** as BDA and as Sales, and request `GET /api/settings/ai-tasks`, `GET /api/settings/ai-tasks/estimates`, and `PUT /api/settings/ai-tasks`. Also check as Manager in **View as** (as BDA or Sales). | **Models by task** is hidden for BDA, Sales, and **View as** (viewing as BDA/Sales). Every direct API call returns HTTP `403` for BDA/Sales, and `PUT /api/settings/ai-tasks` returns HTTP `403` in **View as**. | |
| 23.3 | Manager | In **Models by task**, change **Sorting and screening** to **Enter model ID…** and leave it empty first; next enter an API-key-like value (such as `sk-or-test`), spaces, or a value over 120 characters and check **Test** and **Save models**; finally pick a valid model from the dropdown (or type a valid model ID up to 120 characters), check **Estimated cost**, click **Test**, then click **Save models** and reload the page. | Empty manual entry shows **`Enter a model ID or choose Workspace default.`**, disables **Test**, and hides the cost row. Invalid names, URLs, Decisions models, values over 120 characters, and API-key-like strings disable **Test** and are refused before any network request or save. For a valid unsaved model, **Estimated cost** shows **`Save to estimate`**; clicking **Test** checks connectivity (`Responded · <model>` or `Test failed: …`) without unlocking Assistant chat. **Save models** shows toast **`Models by task saved.`**, updates badge to **`1 custom`**, and persists after reload. | |
| 23.4 | Manager | Click **Use defaults for all**, then click **Save models** and reload the page. | Every task returns to **Workspace default** (`Using workspace default: <model>`), badge returns to **All default**, and the reset persists after reload. | |
| 23.5 | Manager | Open **Settings → Models by task** in two browser tabs (Tab 1 and Tab 2). In Tab 1, change **Writing and replies** and click **Save models** (and also test changing the AI provider in Tab 1 instead). In Tab 2 (without reloading), change **Company DNA and training** and click **Save models**. Then click **Reload**. | In both cases (another Manager saving or the provider changing), Tab 2 receives HTTP `409`, displays the alert **`Settings changed, reload`** with a **Reload** button, and leaves Tab 1's save intact. Clicking **Reload** fetches the latest saved models cleanly. | |
| 23.6 | Manager | With Assistant chat tested and ready (or tested and off) in **Settings → Assistant**, first change **Sorting and screening** in **Models by task** and verify no chat lock warning appears. Next, change the **Assistant chat** row to a different untested model, click **Save models**, test **Cancel** in the modal, then click **Save models** → **Save model change**. Expand **How to test** on the **Assistant chat** row. | Changing a non-Assistant task does not warn or lock chat. Changing **Assistant chat** shows row status **`May need AI test after saving`** and an inline warning banner (`Assistant chat may stay locked until this model passes the AI test.`); **Save models** opens **`Change Assistant chat model?`** (**Cancel** / **Save model change**). Clicking **Cancel** saves nothing; clicking **Save model change** updates **Chat model** under **Settings → Assistant**, locks chat (`This model has not passed the chat test yet, so chat stays locked.`), and **How to test** shows the `IMT_ASSISTANT_TESTED` instructions. | |
| 23.7 | Manager | First, leave **Assistant chat** on **Workspace default** (with chat tested and ready or tested and off), change the workspace default model in **Settings → AI provider**, and check the warning and modal. Next, save a custom task override in **Models by task** (including for **Assistant chat**), change only the workspace default model on the **same** provider, and confirm no chat warning appears and your saved task override stays intact. Finally, select a **different** AI provider (or change the custom base URL under **Other**), check the warnings and modal, and save with a sandbox test key. | Changing the workspace default model while **Assistant chat** inherits it displays `Assistant chat inherits the workspace default model. Changing it may lock Assistant chat until this model passes the AI test.` and prompts **`Change workspace default model?`** (**Cancel** / **Save and connect**). Changing the workspace default model on the same provider while **Assistant chat** has a custom override shows no chat warning and keeps saved task overrides. Switching to a different provider (or custom base URL) displays `Switching the AI provider clears your saved Models by task overrides so every task returns to the workspace default.` and `Switching the AI provider affects Assistant chat. Assistant chat may stay locked until this model passes the AI test.` (prompting **`Change AI provider?`** when chat is affected), automatically resets every task in **Models by task** to **Workspace default** (badge **All default**), and logs the update in **Audit history**. | |
| 23.8 | Manager | Record AI usage on a model before setting its price, then click **Model prices** in **Models by task** to jump to **AI cost**, save input and output prices for that model, and scroll back to **Models by task**. Also check **Spent this month** after a failed AI call that reported tokens (and after a failed call with no tokens). | **Estimated cost** updates from **`Not priced`** to a USD estimate for 100 typical units, and **Spent this month** prices earlier unpriced usage from the newly saved prices (preserving already-recorded charges). Failed AI calls that were charged (reported tokens) count in **Spent this month**, while failed calls without tokens never blank out the month's spend. | |

---

## 24. Bulk AI qualification guard rails and clearer SMTP errors

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 24.1 | Manager & BDA | With model prices saved for the active qualification model in **Settings → AI → AI cost**, trigger each bulk AI qualification entry point (without needing to run every check to completion): **Companies** (select 2 companies → **Run AI qualification**), **Upload a database** (import test rows → **Qualify imported leads**), **Discover companies** (select candidates → **Import & qualify (`<N>`)**), **Signals** (select posts → **Accept & qualify selected**), and Manager-only **Training → Requalify leads**. | Every entry point opens the confirmation dialog before any check starts, displaying `Check <N> companies with AI.`, `About <tokens> tokens, about $<cost> on <model>.`, and `Monthly qualification budget remaining — No limit` (or the remaining USD figure). The primary confirm button stays disabled until the estimate loads, and clicking it starts a server-side job visible in **Analysis running** where it can be followed or stopped after the current company. | |
| 24.2 | Manager & BDA | Remove or leave blank the saved prices for the active qualification model in **Settings → AI → AI cost**, then open **Companies → Run AI qualification** for 2 selected companies. Next, click **Model prices (Manager)** (or open **Settings → AI → AI cost** as Manager), enter **Input ($ / 1M)** and **Output ($ / 1M)** for that model, save, and reopen **Run AI qualification**. | When prices are not set, the dialog displays `About <tokens> tokens on <model>. Price not set.` (never `$0.00`) alongside the **Model prices (Manager)** link to `#settings?section=ai-cost`, and unpriced usage counts tokens only without triggering a monthly USD limit. After saving prices, reopening the dialog shows the dollar estimate (`about $<cost> on <model>.`) and removes the `Price not set.` notice. | |
| 24.3 | BDA | Leave **Companies per BDA batch** at its default (`10`) in **Settings → Sales process → Qualification → AI qualification limits**. As BDA on **Project Alpha → Companies**, select **11** unarchived companies and click **Run AI qualification** (also test `POST /api/projects/:id/qualification-jobs` with `scope: "ids"` and 11 IDs). | The confirmation dialog shows `Choose up to 10 companies per run. Ask a Manager to run a larger batch.` with **Start checks** disabled. Direct API calls with 11 IDs return HTTP `403` (`BDAs can check up to 10 companies per run. Ask a Manager to run a larger batch.`). Reducing selection to 10 (or fewer) enables **Start checks**. | |
| 24.4 | Manager & BDA | On **Project Alpha → Companies**, sign in as **Manager**, select **11** unarchived companies, and click **Run AI qualification**. Also open **Project Alpha → Training** as Manager vs BDA when leads need requalification. | Manager sees no BDA batch-limit warning on 11 companies (explicit selections allow up to `500`), can confirm **Start checks**, and can start project-wide **Requalify leads** (**Leads needing requalification**, **Also leads never analysed**, or **Every lead in the project**). BDA sees `Ask an administrator to requalify them.` in **Training** and receives HTTP `403` on project-wide requalification scopes. | |
| 24.5 | Manager & BDA | Open **Settings → Sales process → Qualification → AI qualification limits** as Manager and verify the default **Company checks per BDA per rolling hour** is `30`. Temporarily set it to `2`, click **Save limits**, then as BDA start 2 company checks (single checks and/or a batch across assigned projects) and attempt a 3rd check within the same 60 minutes. Repeat a check as Manager, then restore the cap to `30`. | The BDA's first 2 checks run; the 3rd check within the rolling 60-minute window is refused with HTTP `429` (`BDA limit of 2 company checks per rolling hour reached.`), and any running BDA batch stops cleanly once the cap is hit. Manager checks remain allowed without hitting the BDA hourly cap. | |
| 24.6 | Manager & BDA | With model prices saved in **Settings → AI → AI cost**, open **Settings → Sales process → Qualification → AI qualification limits** as Manager and set **Monthly qualification limit (USD)** to a small amount (for example `$0.01`, or just above current monthly qualification spend) and click **Save limits**. Run priced qualification checks until spend reaches the limit (or verify a batch whose estimate exceeds remaining budget). Check the **Notifications** bell as Manager and BDA, delete a checked test company and recheck the confirmation dialog, then clear **Monthly qualification limit (USD)** back to blank (`No limit`). | While remaining budget is positive but below the batch estimate, the dialog warns `The estimate exceeds the remaining budget. Checks stop when the budget runs out.` Once reached, any check already in progress finishes and a running batch stops before the next company; confirmation dialogs show `Monthly qualification budget remaining — $0.00` and alert `Monthly qualification limit reached.` with start disabled; new single or bulk checks return HTTP `409`; active Managers receive a bell notification (`Monthly qualification limit of $<limit> reached for <YYYY-MM> (UTC).`) linking to **Settings → AI → AI cost** (BDAs and Sales do not); and deleting the checked company does not erase recorded monthly spend. | |
| 24.7 | Manager, BDA & Sales | Open **Settings → Sales process → Qualification** as BDA, Sales, and Manager in **View as** (also check `GET`/`PUT /api/settings/qualification-limits`), and try confirming a bulk qualification run as Sales or in **View as**. | **Qualification** / **AI qualification limits** is hidden for BDA, Sales, and **View as**; direct `GET`/`PUT /api/settings/qualification-limits` returns HTTP `403` for BDA and Sales, and `PUT` returns `403` in **View as**. **Sales** cannot run qualification (`403` `Sales cannot run qualification.`), and bulk confirmation dialogs do not render for **Sales** or in **View as**. | |
| 24.8 | Manager | Open **Settings → Email and outreach → System email** (or a disposable sandbox **Mailbox**) and test failed SMTP connections against safe test endpoints or simulated errors: (a) a shared-hosting certificate mismatch such as `mail.<domain>` (`ERR_TLS_CERT_ALTNAME_INVALID`), (b) an untrusted/self-signed certificate, (c) wrong username or password (`EAUTH` / `535`), (d) nonexistent host (`ENOTFOUND`), and (e) blocked/wrong port (`ETIMEDOUT` / `ECONNREFUSED`). Then update **SMTP host** to the host's own secure mail server name (for example `premium140-3.web-hosting.com`) and retest with **Send test email**. | Each failure displays a clear plain-English reason (in the alert and `Last send failed:` banner) instead of a generic rejection — never exposing raw server text, passwords, or message contents: certificate mismatch tells you to use the server name your email host gives for secure mail (for example `server123.web-hosting.com`, such as `premium140-3.web-hosting.com` on shared hosting); untrusted certificate advises asking your host for the secure SMTP server name; auth failure states the username or password was refused; bad host states the SMTP host could not be found; and connection/timeout errors advise checking host and port (`465` for TLS, `587` for STARTTLS). Switching from `mail.<domain>` to the host's secure server name clears the certificate mismatch error. | |
