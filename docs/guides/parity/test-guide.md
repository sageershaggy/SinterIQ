# IMT sandbox test guide — new workspace, safety, deal data, and lead flow

Use this checklist to test every merged feature from the Salesforce-parity updates in a sandbox workspace before rollout.

## Before you start

1. **Accounts:** sign in with three separate browser profiles:
   - **Manager** (for example, `Maya Patel`)
   - **BDA** (for example, `Samir Khan`)
   - **Sales** (for example, `Nadia Omar`)
2. **Sandbox projects:**
   - **Project Alpha** (active): assign both BDA and Sales. Add made-up companies such as **Pinecrest Machinery**, **Harbor Valley Dental**, **Redwood Tooling**, and **Cedar Ridge Optics** using `@example.com` addresses. Include:
     - One `New` company (`Cedar Ridge Optics`)
     - One `Qualified` company assigned to the BDA (`Harbor Valley Dental`)
     - One handed-over company with a booked Sales call (`Pinecrest Machinery`)
     - One handed-over company marked **Won** with a monthly value (`Redwood Tooling`)
   - **Project Beta** (active): do **not** assign BDA or Sales (used to test project isolation).
   - **Project Gamma** (archived): assign BDA and Sales, then archive it (used to test read-only archived rules).
3. **Assistant chat checks:** Sections 9 and 15 need `IMT_ASSISTANT_CHAT=1`, a saved and tested AI provider in **Settings**, and **Enable assistant chat** turned on.
4. **Server-only checks:** Steps marked `[Server API]` test endpoints whose screens are not yet wired into the sidebar or forms. Send them with your signed-in browser session cookie; for every `POST`, `PUT`, `PATCH`, or `DELETE` request, include `X-Requested-With: Innovista` and your session `X-CSRF-Token` header.
5. **No real outreach:** never send emails or calendar invites to real addresses.

---

## 1. The new look

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 1.1 | Manager | Open **Project Alpha → Companies**. Click **Collapse navigation** and then **Expand navigation** in the left rail. | The sidebar folds to icons and expands cleanly without breaking the top bar or table layout. | |
| 1.2 | BDA | Open **Project Alpha → Companies** and check the **Company view** dropdown next to the heading. | It defaults to **Mine** and lets you switch to **All companies** or **Unassigned**. | |
| 1.3 | Manager | On **Companies**, open **Summary**, inspect the scorecard and stage totals, then close **Summary**. | The scorecard strip, lead counts, and stage totals appear when open and fold neatly when closed. | |
| 1.4 | Manager | Open **Pinecrest Machinery**. Check the top header, horizontal **Path**, **Stage history** clock icon, and **Guidance** box. | The header shows **Stage**, **Owner**, **Brand**, **Fit score**, **Lane**, and **Service**. **Stage history** opens the history modal. **Guidance** expands and collapses cleanly. | |
| 1.5 | Manager | On a qualified company (`Harbor Valley Dental`), click a later allowed stage on **Path** and click **Mark as current stage**. Then click an earlier stage and submit **Move stage back** with a reason. | Moving forward updates the stage. Moving back opens **Move stage back**, saves the optional reason, and adds a row to **Stage history**. | |
| 1.6 | Manager | Open **Project Alpha → Pipeline**. Switch between **Kanban** and **Table**, use **Filter by owner**, and click **View \<Stage\> in table** on a column. | **Kanban** shows stage columns with counts, owner initials, days in stage, and fit scores (no drag-to-move). **View \<Stage\> in table** switches to **Table** filtered to that stage. | |
| 1.7 | Manager | Check the bottom-right corner on **Companies**, **Pipeline**, and **Settings**. | The bottom-right utility bar shows **Assistant** on active project pages and is hidden on **Projects**, **Settings**, and **Setup checklist**. | |

---

## 2. Unsubscribe handling and alerts

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 2.1 | Manager | Sync or inject a matched reply whose new text says `"Please remove me from your list"` for an active sequence recipient (`buyer@example.com`). | The sender's address is blocked immediately across the workspace (`auto_reply`), active sequences for that address stop, and the company owner gets a bell alert (`asked not to be emailed again`). | |
| 2.2 | Manager | Sync or inject a matched reply whose new text says `"Thanks, let's talk Tuesday"` above a quoted footer that contains the word `"Unsubscribe"`. | Quoted text and IMT footers are ignored. The address is **not** blocked and the message is recorded as a normal reply. | |
| 2.3 | Manager | Sync or inject a matched reply saying `"Don't unsubscribe me, I still want updates"`. | Negated phrasing is ignored. The address is **not** blocked. | |
| 2.4 | Manager | Sync or inject a matched reply saying `"Should I unsubscribe from this list?"`, then open **Project Alpha → Inbox**. | The address is **not** blocked automatically. **Inbox** shows `Possible unsubscribe mention — review in Inbox before blocking.` | |
| 2.5 | BDA | Open **Project Alpha → Inbox** and view the auto-blocked reply from step 2.1. | **Remove this block** is **not** shown to a BDA. A direct POST to `/remove-block` returns HTTP `403`. | |
| 2.6 | Manager | Open **Project Alpha → Inbox** on the auto-blocked reply from step 2.1 and click **Remove this block**. | The block is removed, an Audit history entry is logged, stopped sequences do **not** restart automatically, and re-running inbox sync does **not** re-block that address from the old reply. | |
| 2.7 | Manager | On a separate reply in **Inbox**, click **Unsubscribe** manually to confirm a block. | The block is saved as a person-confirmed block; **Remove this block** is **not** offered for it. | |
| 2.8 | Manager | Open **Settings → Real-time alert webhooks** for **Project Alpha**. Check the **Event / Bell / Webhook** table, toggle a webhook switch, and click **Save alert settings**. | All 6 events appear (default Bell ON, Webhook OFF). **Booked call starting in 15 minutes** and **BDA callback due now** show **Bell only** with no webhook switch. Settings persist after reload. | |
| 2.9 | BDA & Sales | Open **Settings** as BDA and as Sales. | **Real-time alert webhooks** is hidden. Direct GET/PUT to `/api/projects/:id/alerts` returns HTTP `403`. | |
| 2.10 | Sales | Have a Sales hand-off wait over the project's working-hours threshold (default 2 hours), and have a booked call within 15 minutes. Check **Notifications** bell. | Bell alerts appear once for the waiting hand-off and once for the call starting within 15 minutes (never duplicated on repeat sweeps). | |

---

## 3. Calendar invite files

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 3.1 | Sales | Open **Project Alpha → Sales leads → Call booked** and click **Add to calendar** on **Pinecrest Machinery**. | Browser downloads `call-<id>.ics` (`text/calendar`). File contains `BEGIN:VCALENDAR`, `SUMMARY:Call with Pinecrest Machinery`, UTC `DTSTART`/`DTEND` (30 minutes), Phone or Video note, IMT link, and **no** contact email or phone number. | |
| 3.2 | Sales | Click **Move call** on **Pinecrest Machinery**, pick a new valid time inside working hours, then click **Add to calendar** again. | The new `.ics` file keeps the exact same `UID` and raises `SEQUENCE` by 1 (`SEQUENCE:1`). | |
| 3.3 | Sales | Record **Call result → No answer**, then book a new call for **Pinecrest Machinery** and click **Add to calendar**. | The new `.ics` file has a brand-new `UID` and `SEQUENCE:0`. Requesting the old call's `invite.ics` returns HTTP `409`. | |
| 3.4 | Manager | Turn on **View as** (viewing as Sales), open **Sales leads → Call booked**, and also request `GET /api/projects/:id/sales/calls/:callId/invite.ics`. | **Add to calendar** is hidden in the UI, and the direct GET returns HTTP `403` (`Calendar invites are not available while viewing as someone else.`). | |
| 3.5 | BDA | Request `GET /api/projects/:id/sales/calls/:callId/invite.ics` for a call on a company owned by another BDA. | Returns HTTP `403` (`Only the owner, Sales or a Manager can download this invite.`). (For a company owned by this BDA, the server returns `200`, though no UI button appears for BDAs.) | |

---

## 4. Manager audit and sign-in history

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 4.1 | Signed out | Try signing in once with a wrong password for a known username (`samir`) and once with a made-up username (`nobody_test`). | Both attempts show the exact same sign-in error message on screen. | |
| 4.2 | Manager | Sign in and open **Settings → Audit history**. Filter **Action** to sign-in events and click **Filter**. | Both successful sign-ins (`Signed in`) and failed sign-ins (`Failed sign-in for "samir"`, `"nobody_test"`) appear with timestamps, no passwords, and no raw IP exposed in plain text. | |
| 4.3 | Manager | Filter by **Person**, **Project** (`Workspace only` and **Project Alpha**), and **From** / **To** dates, then click **Download CSV** and **Reset**. | Table updates to match filters, `audit-history.csv` downloads cleanly with formula-safe cells, and **Reset** clears all filters. | |
| 4.4 | Manager | Turn on **View as** (as BDA or Sales), open **Settings**, and also request `GET /api/admin/audit`. | The **Audit history** button and section are hidden, and `GET /api/admin/audit` returns HTTP `403` (`Audit history is not available while viewing as someone else.`). | |
| 4.5 | BDA & Sales | Open **Settings** and request `GET /api/admin/audit`. | Section is hidden and `GET /api/admin/audit` returns HTTP `403`. | |

---

## 5. Deal value, close date, confidence, next step, won/lost reasons, and competitor

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 5.1 | BDA | Open **Project Alpha → Companies → Summary**, **Pipeline**, and the **Overview → Sales** panel of **Redwood Tooling**. | BDA sees **Monthly revenue added**, **Lost this month**, **Recurring now**, weekly **Revenue added** / **Revenue lost**, clickable deals drawer, and deal amounts on the **Sales** panel. **Edit targets** and deal action buttons stay hidden. | |
| 5.2 | Sales | `[Server API]` Send `PATCH /api/projects/:id/leads/:leadId/deal-fields` on **Pinecrest Machinery** with `expected_value: 2500`, `expected_currency: "USD"`, `expected_close_date: "2026-06-30"`, `confidence: "likely"`, `sales_next_step: "Send revised proposal"`. Reload the company page. | Returns `200`. Company's **Overview → Sales** panel displays `Expected: $2,500/mo` and `Close: 30 Jun`. Lead qualification score and revision do **not** change. | |
| 5.3 | Sales | `[Server API]` Send a second `PATCH .../deal-fields` with an outdated `updated_at` value. | Returns HTTP `409` (`Someone else changed this. Refresh first.`). | |
| 5.4 | BDA | `[Server API]` Send `PATCH .../deal-fields` on **Pinecrest Machinery**. Then send `PATCH .../sales-next-step` on a company you own vs one owned by another BDA. | `PATCH .../deal-fields` returns HTTP `403` (`Only Sales or a Manager can edit open deal fields.`). `PATCH .../sales-next-step` returns `200` on your own company and `403` on someone else's. | |
| 5.5 | Sales | `[Server API]` Save a Lost deal via `PUT /api/projects/:id/leads/:leadId/sales/deal` with `outcome: "LOST"`, `reason_code: "Chose a competitor"`, `competitor_name: "Northwind Systems"`, then open the company page and call `GET /api/projects/:id/sales/reasons-summary`. | Company's **Sales** panel shows `Lost · Chose a competitor (Northwind Systems)`. `reasons-summary` returns grouped Won/Lost counts and competitor totals (readable by Manager, BDA, and Sales). | |

---

## 6. Contacts with buying roles

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 6.1 | BDA | Open `Cedar Ridge Optics` (`New` stage) and check its contact area. | Email and phone stay locked/hidden until a person qualifies the company. | |
| 6.2 | BDA | `[Server API]` On `Harbor Valley Dental` (`Qualified`), send `POST /api/projects/:id/leads/:leadId/contacts` with `name: "Maya Patel"`, `email: "maya@example.com"`, `buying_role: "Decision maker"`, then `PATCH .../contacts/:contactId` to change `buying_role: "Champion"`. | Contact is saved with source `Added by <BDA>` and updated buying role. Changing a contact's email stops any queued sequences for that lead (`CONTACT_CHANGED`). | |
| 6.3 | BDA | `[Server API]` Send a duplicate `POST .../contacts` matching an existing website-sourced contact email with blank `role` / `phone`. | Existing website-sourced values are preserved (never wiped by blank fields). | |
| 6.4 | Sales | `[Server API]` Send `GET`, then `POST`, `PATCH`, and `DELETE` to `/api/projects/:id/leads/:leadId/contacts` on `Pinecrest Machinery`. | `GET` returns `200` (unlocked contacts on qualified company). `POST`, `PATCH`, and `DELETE` return HTTP `403` (`Sales cannot do this.`). | |

---

## 7. Tasks

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 7.1 | Sales | `[Server API]` Send `POST /api/projects/:id/my-tasks` with `title: "Send updated quote"`, `lead_id` of **Pinecrest Machinery**, and a due date. List with `GET .../my-tasks?filter=open` and `GET .../leads/:leadId/tasks`. | Task is created (`201`) and appears in both your open tasks list and the company's tasks list. | |
| 7.2 | Sales | `[Server API]` Call `POST .../my-tasks/:taskId/complete`, then `POST .../my-tasks/:taskId/reopen`, then `DELETE .../my-tasks/:taskId`. | Status switches cleanly between open and done, then deletes cleanly. | |
| 7.3 | BDA | `[Server API]` Create a task as BDA, then try to `PATCH`, `complete`, or `DELETE` a task owned by Sales (and pass Sales's `owner_id` on `GET .../my-tasks`). | Reading the company's tasks (`GET .../leads/:leadId/tasks`) returns `200`, but editing/completing/deleting Sales's task returns `403` and listing another owner's tasks is restricted to your own. | |
| 7.4 | Manager | `[Server API]` Create a task assigned to BDA, list all project tasks with `GET .../my-tasks`, and verify tasks of a removed member show `Owner removed`. | Manager can assign tasks to active project members, inspect everyone's tasks, and see open tasks for removed accounts labelled `Owner removed`. | |

---

## 8. Monthly revenue target

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 8.1 | Manager | Open **Settings → Weekly targets** for **Project Alpha**, adjust a weekly target, and save. | Weekly targets save and update the scorecard strip on **Companies → Summary** and **Pipeline**. | |
| 8.2 | Manager | `[Server API]` Send `PUT /api/projects/:id/scorecard/revenue-targets` for the current month (`YYYY-MM`, `currency: "USD"`, `target_amount: 15000`), then call `GET /api/projects/:id/scorecard`. | `PUT` returns `200`. Scorecard payload includes `revenue_targets` (`15000 USD`), `month.expected_weighted` (`likely` 0.7 / `possible` 0.4 / `long_shot` 0.1), and `month.expected_unweighted`. | |
| 8.3 | BDA & Sales | `[Server API]` Call `GET`, then `PUT /api/projects/:id/scorecard/revenue-targets`. | `GET` returns `200`. `PUT` returns HTTP `403` (Manager only). | |

---

## 9. Assistant numbers questions, Manager warnings, and Ctrl+K filters

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 9.1 | Manager | Open **Project Alpha**, click **Assistant** in the bottom-right corner, and read **Start my day** (works even with AI off). | Shows applicable Manager warnings in priority order (waiting for Sales, replies, 4-hour overdue inquiries, paused mailboxes, 7-day stalled offers, reply-rate drop, unassigned companies, slowest BDA) with working links. | |
| 9.2 | Manager | Switch to **Ask IMT** and ask: `"How many companies are in each stage by brand?"`, `"Show this week's scorecard"`, `"How did our campaigns perform in the last 30 days?"`, `"Compare our sequences"`, and `"What revenue did we win this month?"`. | Each answer returns accurate numbers matching **Pipeline**, **Companies**, and **Scorecard**, without leaking real teammate names to the AI provider (`you`, `nobody`, `Person 1`). | |
| 9.3 | BDA | Open **Ask IMT** and ask a revenue question (`"What revenue did we win this month?"`) and a campaign question. | Both succeed and return accurate project numbers. | |
| 9.4 | Sales | Open **Ask IMT** and ask `"How many hand-offs are in each stage?"`, `"What revenue did we win this month?"`, and then `"How did our campaigns perform?"` / `"Compare our sequences"`. | Pipeline (hand-offs only) and revenue succeed. Campaign and sequence tools are blocked for Sales. | |
| 9.5 | BDA | Press `Ctrl+K` (`⌘+K` on Mac) and type `qualified uae no email xyzzy`. | Top entry shows **Show filtered companies** with chips `Stage: Qualified`, `Country: United Arab Emirates`, `Email: none`, and below it `Not understood: xyzzy`. Pressing `Enter` opens **Companies** with those filters applied. | |
| 9.6 | Sales | Press `Ctrl+K` (`⌘+K` on Mac) and type `mine overdue calls`, then press `Enter`. | Chips show `Sales owner: me` and `Calls: overdue`. **Companies** filters to Sales's own hand-offs with overdue booked Sales calls. | |

---

## 10. Assignment rules with preview

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 10.1 | Manager | `[Server API]` Create an enabled rule via `POST /api/projects/:id/assignment-rules` matching `country: "Germany"` to assign to BDA `Samir Khan`. | Returns `201` with the rule saved in priority order. | |
| 10.2 | Manager | Add a new company in **Project Alpha → Companies → Add companies → Add one company** with Country `Germany` and no manual assignee selected. | The new company is automatically assigned to `Samir Khan`, stage moves to `Assigned`, and `Samir Khan` gets a bell alert. | |
| 10.3 | Manager | `[Server API]` Call `POST .../assignment-rules/test`, `GET .../assignment-rules/preview`, and `POST .../assignment-rules/apply` first without `confirm: true` (or with a stale fingerprint), then with `confirm: true` and the matching fingerprint. | Test shows the matching rule; preview lists unassigned matches without changing them; apply refuses stale/unconfirmed requests and assigns only matching unassigned companies when confirmed. | |
| 10.4 | BDA & Sales | `[Server API]` Call `GET` and `POST /api/projects/:id/assignment-rules`. | Returns HTTP `403` for both BDA and Sales. | |

---

## 11. Duplicate review and merge

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 11.1 | Manager | `[Server API]` Add two similar companies in **Project Alpha** (for example, `Pinecrest Machinery` and `Pinecrest Machinery Ltd` in the same country) and call `GET /api/projects/:id/duplicates`. | The pair is listed with the match reason and any `other_projects` domain matches (restricted to projects the caller can reach). | |
| 11.2 | BDA | `[Server API]` Call `POST /api/projects/:id/duplicates/decision` with `decision: "LATER"`, then attempt `GET .../duplicates/merge-preview` and `POST .../duplicates/merge`. | Decision succeeds (`200`) and hides the pair until `?include_later=1`. Merge preview and merge both return HTTP `403` for BDA. | |
| 11.3 | Manager | `[Server API]` Call `GET .../duplicates/merge-preview`, then `POST .../duplicates/merge` with `confirm: true` and chosen field values. | One surviving company keeps all contacts, emails, replies, calls, comments, qualification runs, stage history, hand-off, deal, tasks, and suppressions; the dropped duplicate is removed and an audit entry is written. | |
| 11.4 | Sales | `[Server API]` Call `GET /api/projects/:id/duplicates` and `GET /api/projects/:id/duplicates/cross-project?domain=example.com`. | Returns HTTP `403` (`Sales cannot do this.`). | |

---

## 12. Inbound escalation and repeat contact

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 12.1 | Manager | Create an inquiry (`Add companies → Add an inquiry`) for `North Demo Co` and leave it untouched past 4 working hours (or trigger `[Server API]` `POST /api/projects/:id/inquiries/escalate` on an overdue test inquiry). | Active Managers receive one bell alert (`Inquiry waiting over 4 working hours without action`). Running escalation again does **not** duplicate the alert. Overdue inquiry appears in Manager **Start my day**. | |
| 12.2 | Public / BDA / Sales | Submit a hosted campaign form (`/c/:token`) again using an existing company's domain (`Pinecrest Machinery`). Check the owner's **Notifications** bell and the company record. | The existing company's fields are **not** overwritten. The current owner (Sales owner if handed over, otherwise assigned BDA/Manager, otherwise Managers) receives a bell alert (`Contacted us again via <Campaign>.`). | |
| 12.3 | BDA & Sales | `[Server API]` Call `GET /api/projects/:id/inquiries` and `POST /api/projects/:id/inquiries/escalate`. | BDA gets `200` on `GET /inquiries` and `403` on `POST /inquiries/escalate`. Sales gets `403` on both. | |

---

## 13. Website form with UTM

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 13.1 | Public / Manager | Open an active hosted campaign form URL `/c/:token?utm_source=linkedin&utm_medium=paid&utm_campaign=q2_test`, submit a new company (`Summit Valley Labs`) with consent checked. | Company is created at stage `New`, marked **They came to us**, and its database/export record stores `utm_source=linkedin`, `utm_medium=paid`, `utm_campaign=q2_test`. | |
| 13.2 | Manager | `[Server API]` Create a website form (`POST /api/projects/:id/website-forms`), fetch its snippet (`GET .../snippet`), and post a valid submission with consent and UTM fields to `POST /f/:signedToken`. | Returns the neutral success response, creates the `New` company marked **They came to us** with UTM tags, and triggers assignment rules if any match. | |
| 13.3 | Public | Submit `POST /f/:signedToken` with the hidden `homepage` spam trap filled in, and once without consent checked. | Honeypot submission is silently dropped with the same neutral response (no lead created). Missing consent is rejected cleanly. | |
| 13.4 | Manager | `[Server API]` Rotate the form token (`POST .../website-forms/:formId/rotate`) and post to the old `/f/:oldToken`. | Old token fails with `404`; new token works. | |
| 13.5 | BDA & Sales | `[Server API]` Call `GET` and `POST /api/projects/:id/website-forms`. | Returns HTTP `403` for both BDA and Sales. | |

---

## 14. "Do our checks find good customers?" report

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 14.1 | Manager | `[Server API]` Call `GET /api/projects/:id/reports/check-outcomes` on **Project Alpha**. | Returns `200` with breakdowns by Score band (`0–49`, `50–59`, `60–79`, `80–100`), Training version, Service, Source, and Month. Companies checked less than 30 days ago appear under `too_new`, and groups with fewer than 10 mature companies are flagged as too few to tell. | |
| 14.2 | BDA & Sales | `[Server API]` Call `GET /api/projects/:id/reports/check-outcomes` on **Project Alpha**. | Returns HTTP `403` for both BDA and Sales. | |

---

## 15. Prepare for this call and Why contact this company now? briefs

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 15.1 | Sales | Open **Project Alpha → Sales leads** (or **Calls**) and click **Prepare for this call** on **Pinecrest Machinery**. | **Ask IMT** opens in a fresh conversation and shows a cited card (*Who they are*, *Qualification*, *What happened so far*, *Hand-off*, *Deal*, *Open questions*, *Three questions to ask*, *Possible objections and answers*). Every bullet has a `[Source]` tag and **Copy brief** switches to **Copied**. | |
| 15.2 | Sales | Open **Pinecrest Machinery**'s company page, then open **Assistant** and type `Prepare for this call`. | The brief generates cleanly via **Ask IMT**. (Note: the button itself is not shown on the company page for Sales today because **More company actions** is hidden for Sales.) | |
| 15.3 | BDA | On **Project Alpha → Companies**, open the row **Actions** menu on `Harbor Valley Dental` (`Qualified`) and click **Why contact this company now?**. | **Ask IMT** returns a cited card (*Why it fits*, *Why now*, *What is missing*, *Next step*, *Question to investigate*) with **Copy brief**. | |
| 15.4 | BDA | Try running **Why contact this company now?** on a company at `Contacted` or `Replied` (via API or **Ask IMT**). | Refused with HTTP `409` (`Choose a New, Assigned or Qualified company.`). | |
| 15.5 | Sales | Open **Assistant** on `Harbor Valley Dental` (`Qualified`) and type `Why contact this company now?`. | Refused with HTTP `403` (`Only a BDA or Manager can ask why to contact a company.`). | |
| 15.6 | Manager | Add a hand-off note containing the word `private` on a test company, then run **Prepare for this call** and inspect the output. | No contact email, phone number, contact name, teammate name, full email body, or note containing `private` appears in the brief or is sent to the AI provider. | |

---

## 16. Safety and role limits

| # | Role to sign in as | Step | Expected result | Pass / Fail |
|---|---|---|---|---|
| 16.1 | Manager | Turn on **View as** (choose BDA or Sales). Try moving a stage, editing a company, saving alert settings, creating a task via API, sending an **Ask IMT** message, downloading an `.ics` invite, or opening **Audit history**. | Every write action, **Ask IMT** message, `.ics` download, and **Audit history** request is blocked with HTTP `403`. Switching **View as** off restores normal Manager actions. | |
| 16.2 | BDA & Sales | Try opening **Project Beta** (unassigned) by URL or API (`GET /api/projects/<betaId>/leads`, `/scorecard`, `/pipeline`). | Every route answers HTTP `404` (`Project not found.`) so unassigned projects cannot be probed by ID. | |
| 16.3 | Sales | Check the left rail and try calling BDA/Manager routes on **Project Alpha** (`GET /inbox`, `GET /funnels`, `GET /training`, `POST /leads/:id/contacts`, `GET /duplicates`, `GET /inquiries`, `GET /website-forms`, `GET /reports/check-outcomes`). | Sidebar shows only **Today**, **Projects**, **Settings**, **Sales leads**, **Calls**, **Companies**, **Pipeline**, **Overview**, and **Campaigns**. Every non-allowlisted project route returns HTTP `403` (`Sales cannot do this.`). | |
| 16.4 | Manager, BDA, Sales | Open **Project Gamma** (archived). Try adding a company, moving a stage, creating a task via API, or looking for the bottom-right **Assistant** button. | Existing records stay readable. Every non-GET route (except Manager restore/delete) returns HTTP `409`. The bottom-right **Assistant** button is hidden. | |
