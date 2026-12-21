# IMT "Ask anything, do anything" — design (v2, 22 Dec 2026)

Status: v2 after the owner's decisions (§8) and a Codex design review (§10). Nothing here is built. It extends the API-as-tools design
(`2026-12-21-imt-api-tools-design.md`, test version 11), which gives the Assistant read areas,
confirm cards, Undo, Manager switches, a daily limit and an activity log.

## 1. Goal

Almost everything a person does in IMT can be done by saying it in plain English, from any page.
Every page and every record also shows the **next action that matters now**, worked out from that
record's real situation, with one click to do it.

Two products, one engine:

- **Ask anything (natural-language actions).** "Set up outreach for the 20 qualified pump makers in
  Germany", "Pause everything for Acme until January", "Make a 3-step sequence for distributors",
  "Who on my team is overloaded?". IMT reads, plans and prepares; the person confirms.
- **Next best action (NBA).** On every page and record a short ranked list: one **Next** action plus up
  to 3 alternatives, each with a reason that names this record's facts, and a **Do it** button that
  opens the matching card or pre-filled form.

## 2. Where we are (inventory, 22 Dec 2026)

The tool catalogue (`server/assistant/catalogue.ts`) lists **499 routes**; **315 change something**.
Today Ask IMT can prepare about 20 kinds of change (stage, Later, hand-off, next step, reopen, assign,
call log, sequence add/pause/resume, campaign pause/resume, task create/done, company details, find
companies, fill details) and read 7 areas (tasks, calls, campaigns, sequences, inbox counts, team,
activity). Everything else is `disabled` (could be offered) or `forbidden` (never offered).

"Suggested here" today: fixed rules per page and per company stage (`server/assistant/suggestions.ts`),
up to 5 items, unranked, no AI.

## 3. Principles (unchanged safety model, extended)

1. **IMT prepares, a person confirms.** Every change is a card showing exactly what will change. Nothing
   changes from chat alone. Paid or quota-using steps show their cost or quota on the card.
2. **Rules decide what is allowed; AI decides what is best.** Role, ownership, stage, project, View as,
   archive and switches are checked in code before and at Confirm (as today). The AI only chooses among
   allowed actions and fills in arguments; it never invents an action.
3. **Builders make drafts.** Anything that creates something that will later act on its own (campaign,
   sequence, website form, template, assignment rule, signal query, schedule) is created as a **draft**
   and opened in its normal editor, pre-filled. A Manager publishes it there.
4. **Sending from a confirmed card (owner decision D3).** A send card shows the full final email
   (subject, body, attachments), recipient, mailbox, brand and send time. Confirm queues it with a
   10-minute Undo window before it leaves. Opt-outs, suppressions, bounces, consent (WhatsApp), daily
   mailbox limits and working hours are re-checked at Confirm and again at send time. Bulk sends show
   every recipient, are capped at 50 per card and need one Confirm per batch. AI-written text is never
   sent without being shown in the card.
5. **Forever forbidden by chat:** credentials and keys (AI, mailbox, Slack, calendar, Tavily, Places,
   Upwork, JEV), login/password/set-password/signup, user invite/password/delete, View as, deleting a
   project, rotating secret links, workspace export, request-history capture. Chat may explain where to
   do these.
6. **Privacy (owner decision D2):** mailbox text (emails and replies) may go to **agy and Codex only**
   (in-house subscription engines), for inbox summaries, reply drafting and NBA reasons. It never goes
   to a paid key, a client's key, or another project's ranking. Private notes, task titles, individual
   deal values and contact details stay out of engine inputs and saved explanations; contact values a
   person types are collected in card fields on the page and never dispatched to an engine.
7. **Undo where reversible**, 10 minutes, same as today. Irreversible actions say so on the card.
8. **Every new tool family ships with eval questions** and a test-version bump; chat stays locked for an
   engine until it passes, as today.

## 4. Next best action (NBA) engine

### 4.1 Inputs ("the situation")

For a **page**: the page, filters in use, the person's role and queue. For a **record**: its type,
state and the signals around it:

| Record | Signals used |
|---|---|
| Company | stage, owner, check age and result, missing fields, contact found/qualified, outreach status, sequence/campaign membership, last touch, replies waiting, overdue tasks, call due, Later date, duplicates, conflicts, signals linked, DNA freshness |
| Deal / Sales lead | deal stage, value, next step and its date, days since last activity, booked call, proposal sent, Later |
| Campaign | status, members, sent/opened/replied/positive by day, bounces, form submissions, payback |
| Sequence | status, enrolled/queued/paused, step performance, variant A/B results, bounce or opt-out spikes |
| Reply (Inbox) | waiting time, classification, linked company stage, owner |
| Task / Call | due, overdue, owner, linked company stage |
| Person (Manager view) | open companies, checks, calls, emails, hand-offs vs targets, overdue work |
| Project / Today | queue sizes, targets vs actuals, stuck items, quota and budget |

### 4.2 Candidates (rules)

A rule table turns the situation into **allowed candidate actions**, each mapped to a tool or form,
with an urgency hint (due, overdue, blocked, opportunity). This replaces today's fixed list and is the
safety boundary. It also works with no AI at all (fallback).

### 4.3 Ranking and reasons (agy, Codex fallback)

agy (Codex if agy is out of quota or signed out) receives the candidate list plus the situation as
IDs, counts, dates and aliases, and returns: the **Next** action, up to 3 alternatives, a one-line
reason each, and pre-filled arguments. Output is validated against the candidate list; anything else is
dropped.

### 4.4 When it runs (protecting quota)

- **On change, not on view.** A record is re-ranked when something about it changes (stage, owner,
  reply, check, task, call, enrollment, deal). Results are saved with a version.
- **Batching.** Changes are queued and ranked in batches (e.g. every 2 minutes, up to N records),
  highest-value records first (owned by active people, replied, call booked).
- **Daily NBA budget** per project (Manager setting) so the shared subscription quota is not used up.
- **Fallback:** if no saved ranking or the engine is unavailable, the rule order is shown, marked
  "Suggested (rules)".
- Client projects use the client's own key (BYOLLM) or rules only (D5).

### 4.5 What people see

Top of each record and page: **Next: <action>** — reason — **Do it**. Below: "Also" with up to 3.
Each has **Not now** (hides it for this person and record for 7 days) and an info icon ("Why this?"). Do it opens
the confirm card or the pre-filled form.

### 4.6 Examples across pages (illustrative, not exhaustive)

| Where | Situation | Next action shown |
|---|---|---|
| Company, New | unassigned, website fits ICP | Assign to Priya (least loaded BDA in this industry) |
| Company, Assigned | check 40 days old, website changed | Re-run the check |
| Company, Qualified | contact verified, not contacted, not in a sequence | Add to "Germany pumps" sequence (best reply rate for this industry) |
| Company, Qualified | no decision-maker | Find a decision-maker (paid search, shows cost) |
| Company, Contacted | follow-up due today, no reply | Log a follow-up call (call card) |
| Company, Replied | positive reply 2 days ago, no hand-off | Give to Sales with the reply summary |
| Company, Call booked | call tomorrow | Prepare for the call |
| Deal, Proposal | 14 days since last touch | Set next step "Follow up on proposal", due Friday |
| Deal, Won | no win reason | Record why we won |
| Campaign | reply rate fell 50% this week | Pause the campaign / review the subject line |
| Sequence | variant B beats A by 2× after 100 sends | Make B the main variant |
| Sequence | bounce rate 8% | Pause and clean the list |
| Inbox | 6 replies waiting > 24h | Open the oldest waiting reply |
| Tasks | 3 overdue | Reschedule or complete the oldest |
| Today (BDA) | 12 companies need checks | Run checks for my 12 (quota shown) |
| Team (Manager) | one BDA has 3× the queue | Rebalance 30 companies |
| Signals | 10 new matches | Accept the 4 strongest |
| Training | 5 rule suggestions pending | Review suggestions |
| Settings (Manager) | sending limit hit daily | Raise the daily limit or add a mailbox |

## 5. Ask anything — use cases by feature area

Legend: **Card** = confirm card; **Draft** = opens the editor pre-filled as a draft; **Paid** = uses
AI/search quota or money, shown on the card; **Read** = answer only. Roles: M Manager, B BDA, S Sales.

### 5.1 Companies and research
- "Add Acme Pumps, acme-pumps.de, Germany, 120 staff" — Card (create company). M B
- "Import this CSV and skip companies we already have" — Draft (import preview) then Card. M B
- "Find 30 more pump makers like Acme in Bavaria" — Card, Paid (exists).
- "Fill missing details for my qualified companies" — Card, Paid (exists, up to 50).
- "Check these 12 companies" / "Re-check everything older than 30 days in my list" — Card, Paid (qualification job, shows estimate). M B
- "Quick decision on companies 4, 9 and 12" — Card, Paid.
- "Archive everything below score 50" — Card (bulk archive, counts, Undo). M B
- "Merge the two Acme records" / "These are duplicates, keep the newer" — Card (merge preview). M
- "Restore Acme" — Card. M B
- "Add a comment: spoke to the CEO, wants pricing in Q1" — Card. M B S
- "Add contact Jane Roe, Head of Purchasing" — Card; contact values typed by the person go straight into the card and are never sent to the engine. M B (qualified-contact rule)
- "Refresh the DNA for Acme" — Card, Paid. M B
- "Set Acme's brand to Innovista Labs" — Card. M B
- "Mark this company as came-to-us from the trade fair" — Card. M B

### 5.2 Signals
- "Run the 'tenders Germany' query now" — Card, Paid. M
- "Accept the 4 strongest signals and link them to their companies" — Card. M B
- "Dismiss signals older than 30 days" — Card. M B
- "Create a signal query for pump tenders over EUR 100k in DACH" — Draft. M
- "Write a proposal for this signal" — Card, Paid. M B

### 5.3 Pipeline and stages
- "Qualify companies 3, 8 and 11" / "Mark these as Not a fit: outside our region" — Card (bulk decision with reason). M B
- "Move all Replied companies with no answer in 30 days to Later, 1 March" — Card (bulk Later, up to 50). M S
- "Hand off Acme to Sales with the reply summary" — Card (exists).
- "Save this filter as 'Hot Germany' and pin it" — Card (saved view). M B S
- "Show me qualified companies in Germany with no contact" — Read: opens the list with filters applied.

### 5.4 Assignment and team
- "Give all unassigned Germany companies to Priya" — Card (exists, ≤50).
- "Split the 80 new companies evenly between the BDAs" — Card (batched, row-level skips).
- "Every new company in Food goes to Omar" — Draft (assignment rule), then "apply rules to the queue" Card. M
- "Who is overloaded?" / "Compare the team this week" — Read (exists, Manager).
- "Take this Sales lead" — Card (Sales; deferred finding 8). S

### 5.5 Tasks and calls
- "Remind me to call Acme Friday 10:00" — Card (exists).
- "Move my overdue tasks to next Monday" — Card (bulk edit). M B S
- "Delete the duplicate task" / "Reopen task 27" — Card. M B S
- "Skip this sequence task" — Card. M B
- "Log a connected call, they want a demo next week" — Card (exists).
- "Book a call with Acme Tuesday 3pm" / "Reschedule to Thursday" / "The call went well, send proposal" — Card (Sales call cards, deferred finding 8). S M
- "Set call status to No answer" — Card. M B S

### 5.6 Email, WhatsApp and Inbox (see D2, D3)
- "Draft a first email to Acme about our seal kits" — Draft in composer, Paid (AI draft). M B
- "Draft first emails for my 10 qualified companies" — Draft batch into Drafts, Paid. M B
- "Make this email shorter and friendlier" — Draft, Paid.
- "Schedule it for Tuesday 9:00 their time" — Card (schedule; final send rule per D3).
- "Cancel the scheduled emails to Acme" / "Restore the cancelled one" — Card (outbox). M B
- "Draft a WhatsApp follow-up" — Draft. M B S
- "Mark these replies handled" — Card. M B
- "Escalate this inquiry to the Manager" — Card. M
- "What did Acme reply?" / "Suggest a reply" — exception route (existing reply help, D2).

### 5.7 Campaigns, website forms and sequences (builders)
- "Create a campaign 'Spring seals Germany' for qualified food companies, lane Database, brand Innovista" — Draft. M
- "Add these 25 companies to the campaign" / "Remove Acme from it" — Card. M
- "Pause the campaign" — Card (exists).
- "Make a website form for the seal-kit page asking name, company, volume" — Draft. M
- "Make a 3-step sequence: intro, case study after 4 days, call after 7" — Draft (uses the existing sequence generator), Paid. M
- "Change step 2 wait to 5 days" / "Rename the sequence" — Card (edit, versioned). M
- "Make variant B the main one" — Card. M
- "Preview who would be enrolled" — Read.

### 5.8 Revenue and deals
- "Set Acme's deal to EUR 12,000 monthly, proposal sent" — Card. M S
- "Our Q1 revenue target is EUR 50k per month" — Card (targets). M
- "How much did we win this month?" — Read (exists, totals only).

### 5.9 Training and knowledge
- "Add a rule: must sell to OEMs" — Card (rubric edit as draft), then "Publish training" Card. M B
- "Add our website / this PDF as a training source" — Card. M B
- "Approve the 3 rule suggestions about valves, dismiss the rest" — Card. M
- "Remove duplicate rules" — Card. M B
- "This check was wrong: they do sell to OEMs" — Card (feedback). M B
- "Add an approved answer: warranty is 1 year" — Card. M
- "Create a template / snippet for pricing questions" — Draft. M B
- "Add DNA question: what volumes do they buy?" — Card. M

### 5.10 Library (lead database)
- "Find 200 food manufacturers in NRW from the library and add the best 50" — Card (library job preview then add). M B

### 5.11 Settings and admin (Manager)
- "Our working hours are 9–18 CET, Mon–Fri" — Card. M
- "Follow up every 4 days, max 3 times" — Card (contact rhythm). M
- "Daily sending limit 80 per mailbox" — Card. M
- "Scorecard target: 120 contacts per week" — Card. M
- "Create a project 'Seals UK'" / "Archive the old project" — Card. M
- "Add brand 'Innovista Labs' with this voice: short, technical" — Card. M
- "Pause mailbox 2" — Card. M
- "Mark all notifications read" — Card. M B S
- Credentials, users, logins, View as: chat explains where to go (forbidden, principle 5).

### 5.12 Multi-step plans ("do the whole thing")
- "Set up outreach for the 20 qualified pump makers in Germany" → a **plan card**: assign (row skips),
  find missing contacts (Paid), add to sequence, create follow-up tasks. Each step listed with counts;
  the person confirms the plan, then each step runs in order with its own checks; Undo per step.
- "Clean up my pipeline": Later the stale Replied, archive below 50, re-check stale ones.
- "Prepare my week": overdue tasks, calls to book, replies to answer, as a plan.
(See D4.)

### 5.13 Questions and reports (Read, no change)
"Why is reply rate down?", "Which industry converts best?", "What changed on Acme since Monday?",
"Show my funnel this month vs last" — answered from read tools with links to the exact page.

## 6. Architecture changes

1. **Tool families, not per-route tools.** Group writes as area actions (like the read areas): e.g.
   `companies_change {action: create|comment|archive|restore|merge|...}`, `builder_draft {kind:
   campaign|sequence|form|template|rule|query, spec}`. Keeps the tool list small for the model.
2. **Plan card** (if D4): one proposal holding ordered steps; each step re-validated at its own
   Confirm time; partial success reported per step.
3. **Draft hand-off:** builder results saved as drafts and opened at the editor URL with a draft id.
4. **NBA store:** `nba_rankings(project_id, record_type, record_id, version, items_json, engine,
   created_at)` plus a change queue and a per-project daily budget; rule table in code.
5. **Intent checks** extend `intent.ts`: each new family declares its required verbs and target naming,
   as the five new cards do now.
6. **Eval:** new question sets per family; the engine trace (added 22 Dec) scores engine runs fully.

## 7. Phasing (each phase: build, cross-review, eval, guide book)

| Phase | Scope | Rough effort |
|---|---|---|
| 0 | Finish and deploy API-as-tools (in progress) | today |
| 1 | NBA engine: situation builder, rule table for all pages/records, agy/Codex ranking on change, store, UI on every page/record | 2–3 days |
| 2 | Companies, pipeline, team, tasks, calls writes (5.1, 5.3–5.5) incl. Sales call cards | 2–3 days |
| 3 | Builders: campaigns, forms, sequences, templates, rules, queries, training, knowledge (5.7, 5.9, 5.2) | 3–4 days |
| 4 | Email/WhatsApp/Inbox per D2/D3 (5.6) | 1–2 days |
| 5 | Revenue, library, settings/admin (5.8, 5.10, 5.11) | 1–2 days |
| 6 | Multi-step plan cards (5.12) | 2 days |

Phases 2–5 can run in parallel worktrees (Claude + Codex), as in API-as-tools.

## 8. Owner decisions (answered 22 Dec 2026)

- **D1 NBA engine: on change.** agy with Codex fallback re-ranks a record when it changes, saves the
  result, under a daily per-project budget; rules when the engine is unavailable.
- **D2 Mailbox text: allowed on agy/Codex only** (see principle 6).
- **D3 Sending: a confirmed card may send or schedule** (see principle 4 for the safeguards).
- **D4 Plan cards: allowed.** One card lists all steps; Confirm once; each step is re-checked at its own
  run time and undone separately where reversible.
- **D5 Client projects: the client's own key** when they turned Assistant on; otherwise rules only.
  Never the shared agy/Codex subscription.
- **D6 Order: both in parallel**, in separate worktrees, starting with a thin working slice (§11).

## 9. Risks

- Quota: NBA on many records can exhaust the shared agy/Codex quota → change-driven batching, budget,
  rules fallback.
- Wrong suggestion: AI can only pick allowed actions; Not now; activity log; eval per family.
- Prompt injection from websites/replies: unchanged defences (intent checks, typed targets win,
  planted-instruction tests) extended to every new family.
- Scope creep: each phase ships separately behind its own test version.

## 10. Changes from the Codex design review (22 Dec)

### 10.1 Coverage added
- **Companies:** record an inbound inquiry; resolve conflicting research; capture DNA evidence; compare
  research changes; screen imports; match Apollo records; mark "not duplicates"; stop a running
  qualification job. Sales can create companies (role fix).
- **Signals / pipeline / team / tasks:** update signal workflow and proposals; take or release BDA
  ownership; test and reorder assignment rules; shared saved views; assign a task to someone else;
  review warm leads and overdue callbacks; record audits; prepare video scripts.
- **Outreach:** record WhatsApp consent and opt-outs; review blocked deliveries; update campaign member
  status; edit campaign spend and dates; compare campaign payback; pause a **whole** sequence (not just
  one enrollment).
- **Revenue / training / library:** several deals per company, open and close them; win/loss reasons;
  forecast by currency and confidence; analyse training sources; preview the effect of retraining;
  compare published training versions; approve or retire templates; monitor or cancel library jobs.
- **Admin / reports:** restore projects; usage and cost review; explain a check outcome; conversion by
  source; personal notification preferences.
- A **coverage table** (to be produced in the plan) maps every UI workflow to Read, Card, Editor or
  Forbidden. `pageContext.ts` is extended with record types, selections and filters for every page,
  including Projects and Settings.

### 10.2 Safety fixes
- **Filtered bulk actions:** filters ("unassigned Germany companies") are resolved on the server into an
  exact frozen list of ids and revisions shown on the card; never silently widened; 50 per card.
  The whole-queue intent check must also honour every filter the person typed.
- **Typed sensitive values** (contacts, phone, email) are collected in card fields, not sent in the chat
  message to the engine.
- Qualification keeps its verification code and estimate in the existing confirmation UI. Quick
  decisions never qualify a company.
- Catalogue routes now `forbidden` for drafts, improve, schedule and Outbox move to Card only under the
  D3 safeguards; each is re-reviewed before it is switched on.
- **Website forms** are created inactive (today's route creates an active form; add a draft state).
- **Archive is not undoable** (it stops sequences; restoring does not restart them). The card says so.
- **Enrolled sequences** are not edited in place: "change step 2" duplicates into a new draft version.
- Inquiry escalation acts only on the inquiries named, not all overdue ones.
- Grouped write tools pass the same intent, scope and proposal checks as `propose_` tools (both code
  paths tested).

### 10.3 NBA engine refinements
- Rankings and Not-now are stored **per viewer**, project and record, keyed by the permissions used.
  Access is re-checked before showing a saved ranking and again on Do it.
- **Time-based rules run on view** (overdue, due today, Later reached), so passing time is never missed.
  Invalidate on ownership, permission, training, settings and related-record changes; discard late
  results (version check).
- The engine returns **candidate ids in order and the fact keys it relied on**; the server builds the
  reason text and the arguments from verified facts. Deadlines and consent limits always outrank AI order.
- Budgets reserved atomically per project and workspace, with capacity kept for live chat; repeated
  changes coalesced; retries limited; fair queue so no project starves. Client projects never fall back
  to shared engines.

### 10.4 Effort and order
The 11–16 days in §7 were too low. Realistic: **4–6 weeks** across phases, re-estimated after the first
slice. Paid searches inside a plan card that change later steps require a fresh Confirm of the
remaining steps.

## 11. First slice (week 1, in parallel)

- **Track A – NBA slice:** rules (reusing `suggestions.ts`) on Today, Companies and Sales leads; per-viewer
  store; on-view time rules; agy/Codex ranking on change for company records; Next/Also UI; measure how
  often Do it is used.
- **Track B – Ask-anything slice:** filtered bulk actions done safely (frozen lists), company create /
  comment / archive (no Undo) / restore, Sales call cards (take lead, book, reschedule, result), task
  edit/reopen/delete.
- **Track C – Builders slice:** sequence and campaign drafts from plain English (sequence generator,
  campaign editor pre-filled), plus the send card under the D3 safeguards behind a Manager switch.
- Each track: Codex and Claude cross-review, eval questions, test-version bump, guide pages.
