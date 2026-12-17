# IMT v2: implementation plan for sign-off

**Status:** draft for review · 13 December 2026
**Owner:** Furqan · **Approver:** Sageer
**Inputs:** the process (`docs/design/imt-prototype/IMT-process.pdf`), the v2 mock-up
(`docs/design/imt-prototype/IMT-prototype.html`), the growth strategy, and the gap analysis
(`docs/strategy/2026-12-12-growth-strategy-gap-plan.md`).

This plan turns the seven-step process into working software, phase by phase. Each phase has a
folder of task files (`phase-N/task-NN-*.md`). A task is the unit we build, review and merge.
**Nothing is built until this page is signed off** (§9).

**Build progress and handoff:** [STATUS.md](STATUS.md). **Brand DNA add-on (Pomelli-style), for review:** [dna-brand-plan.md](dna-brand-plan.md).

### What changed after the task files read the code (13 December)

- **A person qualifies a company, not the AI.** The AI's result shows the score and enables "Mark as qualified". The stage moves to Qualified only when a BDA or Manager marks it (§3.1, task 1.6).
- **Won, Lost and Call booked are set only from Sales leads**, so a deal value, a lost reason or a booked call always exists. Proposal can still be set by hand (§3.1, task 1.9).
- **The real status names** are `NOT_A_TARGET` (the AI's verdict) and `DISQUALIFIED` (a person's). `NOT_QUALIFIED` is only a list filter (§3.6, task 1.2).
- **The AI already qualifies from 50**, not 60 (`shared/types.ts:20`, `server/ai.ts:856`). D3 now asks whether the person's threshold should differ from the AI's.
- **Widening the role needs a foreign-keys-off rebuild** of `accounts`, which 16 tables reference. The `widenCallLog` pattern is not safe here. Task 1.1 also stops the last Manager being changed to Sales (§3.2).
- **"Reveal" is a redaction.** There is no reveal route; email and phone are blanked in every lead payload for a company that is not qualified (§3.3, task 1.3).
- **No foreign keys to rebuilt tables.** `call_logs`, `funnel_enrollments`, `signals` and `signal_queries` are rebuilt by drop and rename, so a foreign key to them would be cleared. Store the plain id instead (§4).
- **People are counted by account, not name.** Team activity matches emails and calls by display name today. Phase 1 and 2 add account ids so the per-person numbers are exact (tasks 1.10 and 2.1).
- **Deals need `AGENTS.md:11` ("No deals") changed first** (task 0.3).
- **Phase 2 is larger than first shown.** The 3-step limit is hard-coded in about 12 places, replies are read per project and must move to each mailbox, and the first-email rules clash with the booking link the draft adds today. The estimate moves from 3 to 4 weeks.
- **The public form lives outside `/api`**, at `/c/<token>`, like unsubscribe. It cannot be embedded in other sites (task 3.2).

---

## 1. The goal in one line

A company moves from **found** to **won, lost or later** through seven steps and three roles,
and no email or call goes out before it is checked and qualified. Target: 2 to 3 interested
companies a day.

| Step | Who | Saved as |
|---|---|---|
| 1 Find (database, online campaign, inquiry) | Anyone | New |
| 2 Assign (one person or share evenly) | Manager | Assigned |
| 3 Check (DNA check, score, qualified or not a fit) | BDA | Qualified / Not a fit |
| 4 Choose brand (two brands, one suggested) | BDA | Brand on the company |
| 5 Contact (email, call, image, video) | BDA | Contacted |
| 6 Give to Sales (with a note on what they want) | BDA | Replied |
| 7 Call and offer | Sales | Call booked → Proposal → Won / Lost / Later |

---

## 2. Decisions needed before Phase 1 starts

Each has a proposed answer. Sageer ticks it or writes a different answer. **Bold** ones block
Phase 1. The rest block a later phase.

| # | Decision | Proposed answer | Blocks |
|---|---|---|---|
| **D1** | **Who works in business development, and who in Sales?** | Shahmin and Asma: BDA. Omar and Hana: Sales. Sageer and Furqan: Manager. | Phase 1 |
| **D2** | **Is "View as" only for the Manager, and read-only?** | Yes. Manager only, read-only, logged. BDA and Sales never see it. | Phase 1 |
| **D3** | **The score that qualifies** | 60 out of 100, a workspace setting, for the person's decision. The AI's own verdict stays at 50 for now, so 50 to 59 shows as "Score to review". | Phase 1 |
| **D4** | **The second brand's name and services** | Name to be given. Services: Partner Desk, IMT Lead Engine (as in the mock-up). Phase 1 can start with a placeholder name. | Phase 1 (name only by end of Phase 1) |
| **D5** | **Can a BDA mark "not a fit" alone, or does a Manager confirm?** | The BDA decides. The Manager sees every "not a fit" in a weekly list and can reopen one. | Phase 1 |
| **D6** | **Is "Later" owned by the same Sales person?** | Yes. On the date, it comes back to them in "Call to schedule". If they have left, it goes to "New" for anyone in Sales. | Phase 1 |
| **D7** | **Which brand do companies already contacted keep?** | The brand of the mailbox that sent their first email. Otherwise Innovista Digital. | Phase 1 (migration) |
| D8 | 50 to 60 emails a day: per person or for the team? | Per person. That needs 2 to 3 warmed mailboxes per BDA. | Phase 2 |
| D9 | Which mailboxes send for each brand? | About 3 per BDA per brand in use. Domains bought and warm-up started this week. | Phase 2 |
| D10 | Which databases do we upload, and may we email them? | List each database with its licence. Email only those whose licence allows it (PDPL, UK and EU). | First upload in Phase 1 (decision only) |
| D11 | Who sends the audit? | Decided 13 Dec. After hand-off at Replied or later Sales may send only a video reply and may log an audit manually. The optional stage stays. A video sent at Replied uses one of 10 workspace slots each Monday to Sunday in Asia/Dubai. Eligible at score 80+ or after a reply. Use 90 seconds and Loom, YouTube, Vimeo, Wistia or Google Drive. | Phase 4 |
| D15 | Day 4 company image | Decided 13 Dec. Only our branding plus the company's name and verified facts. No prospect branding or assets. The separate Brand DNA proposal remains on hold. | Phase 4 |
| **D14** | **May a BDA save a person's LinkedIn profile to the DNA, or company pages only?** | Company pages only for now (a person's profile is personal data under PDPL, UK and EU rules). | Phase 1 |
| D13 | Who may publish training rules? | Decided 13 Dec. Managers and BDAs with project access can edit drafts and publish. Sales cannot do either. | Phase 5 |
| D12 | Who can create online campaigns? | Manager only. Anyone can see them and their leads. | Phase 3 |

---

## 3. Design calls in this plan (please read)

These are the choices that shape every task. Each one says what exists today and what changes.

### 3.1 One stage per company

Today a lead has **three** status fields:
- `leads.status`: qualification (UNREVIEWED, QUALIFIED, NEEDS_REVIEW, NOT_QUALIFIED)
- `leads.outreach_status`: set by the funnels (NOT_CONTACTED, CONTACTED, REPLIED, INTERESTED…)
- the manual pipeline status in `lead_status_events` (`shared/crm.ts`)

**Change:** the pipeline status becomes **the stage**, the one value people see and filter
on. The stages are New, Assigned, Qualified, Not a fit, Contacted, Replied, Audit sent,
Call booked, Proposal, Won, Lost and Later.

- The other two fields stay as **inputs**. Outreach events (a sent email, a logged call, a
  reply) move the stage forward automatically, with the system as the actor in
  `lead_status_events`. That table is rebuilt once so that `created_by_id` can be empty for
  the system (task 1.2).
- **Qualified and Not a fit are always a person's decision.** An AI result only shows the score.
- **Won, Lost and Call booked are set only from Sales leads**, never by the general status
  route, so each one has its deal, its reason or its booked call. Later is set only there too.
- The stage only moves forward automatically. Going back is a person's choice, and it is
  logged.
- Existing data is mapped once (§3.6).

### 3.2 Roles

- `accounts.role` is a CHECK of `('admin','researcher')`. It is widened to
  `('admin','researcher','sales')` with a one-time table rebuild:
  - foreign keys are off during the rebuild, as in `server/signals-schema.ts:54-95`, because
    16 tables reference `accounts`
  - a snapshot is taken first, and the foreign keys are checked afterwards
- The last Manager can never be changed to BDA or Sales (`server/auth.ts:734` covers only
  BDA today).
- In the UI: `admin` = Manager, `researcher` = BDA, `sales` = Sales.
- **Sales can:** see Companies and Pipeline of its projects; see Sales leads and Calls;
  take, schedule, call, record results and deals; add a company.
- **Sales cannot:** send outreach emails, run checks, assign or qualify.
- Every route checks the **stored role of the signed-in account**, never anything the browser
  sends.

### 3.3 The qualified gate is on the server

- A send or a call log for a company at New, Assigned or Not a fit answers **409** with "Check
  and qualify this company first". The check sits inside the send reservation in
  `server/outreach.ts`, so every sending path passes it.
- There is no "reveal" route. Email and phone are **blanked** in every payload that carries
  them (lead, list, contacts, export, Calls queue), with `contact_locked: true`.
- This covers the composer, funnels (the step is skipped and logged) and the bulk send.
- The UI lock in the mock-up is only the visible half of this rule.

### 3.4 Brands

- New table `brands` (workspace level): name, services, colour, and an order.
- `leads.brand_id` is set at the first send, or earlier by a person, and **fixed after the
  first email**.
- The suggestion is a match score per brand. In Phase 1 it is a simple rule (service fit
  against the brand's services). In Phase 2 it becomes a scored suggestion with its reason.

### 3.5 Mailboxes

- `project_mailboxes` is one row per project today (the primary key is `project_id`).
- Phase 2 adds `mailboxes` (many per project, each with a `brand_id`), plus a daily cap,
  warm-up, health and bounce rate.
- The existing row is migrated as mailbox #1 of the project, with the default brand.
- The invariant in `AGENTS.md` changes from "exactly one per project" to "belongs to one project
  and one brand".

### 3.6 Mapping existing data (one migration, Phase 1)

| Today | Stage after migration |
|---|---|
| No pipeline status, not assigned | New |
| No pipeline status, assigned | Assigned |
| Qualified, nothing sent yet | Qualified |
| Qualification `NOT_A_TARGET` (AI) or `DISQUALIFIED` (person), not yet contacted | Not a fit |
| CONTACTED (pipeline or outreach) | Contacted |
| INTERESTED | Replied, with a Sales hand-off record "given before IMT v2" |
| MEETING_BOOKED | Call booked |
| PROPOSAL_SENT | Proposal |
| WON / LOST | Won / Lost |
| NOT_INTERESTED | Lost, reason "Not interested" |

- The migration is **dry-run first**: it prints counts per row, then applies in one
  transaction.
- A database snapshot is taken before it runs, the same way as before a project delete.

### 3.8 Company DNA (decided 13 December)

- **Every source is stored.** The check reads the company's website (up to 12 pages) and saves
  each page's raw HTML and clean text with its date. The same goes for everything else we hold:
  list data, web search, signals, call notes, replies and comments.
- **LinkedIn and other profile sites enter through the extension, not the server.** The server
  never fetches them: there is a sign-in wall, scraping is against the sites' terms, and our
  accounts and server could be banned. A BDA opens the company's LinkedIn page and clicks "Save
  to company DNA" in the IMT extension. This works for any company, however it was added. If
  nothing is captured, the DNA still runs from the website and our own data, and the company
  page says "LinkedIn not added yet" with a link to open it.
- **AI answers the DNA questions** from the stored sources only. Every answer quotes its source,
  and a quote that is not in the source is dropped ("Not found in what we have").
- **The questions:** five built in (who they are, how they sell, what is weak, what changed,
  what to offer). A Manager rewords them and adds up to 10 more in Settings → DNA questions,
  for all projects or one.
- Qualification reuses the stored pages, and the weekly or monthly refresh (3.5) re-runs the
  same collect-and-answer step.
- Tasks 1.13 (sources and analysis) and 1.14 (the DNA view) build this in Phase 1.

### 3.7 What we reuse rather than rebuild

| Existing | Becomes |
|---|---|
| Research, qualification and evidence | The DNA check (step 3) |
| Lead import with screening (`server/lead-import.ts`) | Step 1 upload |
| Lead ownership (`leads.assigned_to`, `PUT …/assignment`) | Step 2 |
| The composer, funnels and IMAP replies | Step 5 |
| Call logs (`call_logs`) | Calls in steps 5 and 7 |
| Team activity (`/api/admin/team-activity`) | The Manager's drill-down |

---

## 4. How we build

- **One branch per phase** (`feat/imt-v2-phase-N`), merged to `main` when the phase gate
  passes. A phase never merges half-built.
- **Task by task.** agy implements each task from its task file, and Claude reviews the diff
  against the task's acceptance list, the same way as team-access.
  - Security tasks are written by Claude: roles, the gate, the public form, migrations.
- **Tests first** for every server rule:
  - each role's access, as 403 or 404
  - the gate, as 409
  - migration counts
  - stage moves
- `npm test` and the production build must pass before each task is marked done.
- **Additive migrations only.** New columns and tables; no drops. A failed boot migration stops
  the boot rather than half-applying.
- **No foreign keys to tables the code rebuilds** (`call_logs`, `funnel_enrollments`,
  `signals`, `signal_queries`). Store the plain id and match on id, project and lead.
- **Count people by account id, never by display name.**
- **Configurable, not hard-coded.** Stages, the threshold, targets, brands and the cadence are
  settings, so a second company can use IMT unchanged.
- **Plain wording** in the UI, as in the mock-up.
- **Every phase ends with guide books** (its last task): a user guide per role for the team and a
  test guide for the testing team, run on the sandbox. A phase is finished only when its guide
  books are done and walked through once on the sandbox.

---

## 5. Phases

Weeks are calendar weeks from sign-off, with one developer plus agy. Each phase lists its task
files. The details are in the files.

### Phase 0: ready to build (this week, mostly not code)

**Goal:** the decisions in §2 are made, sending can start safely, and the code base is ready
for v2.

| Task | What |
|---|---|
| 0.1 | Record the decisions D1 to D12 in this file |
| 0.2 | Mailbox domains bought and warm-up started for both brands (outside the app) |
| 0.3 | `AGENTS.md` scope and invariants updated for v2 (roles, gate, brands, deals, public form) |
| 0.4 | Rename to IMT and archive Sintertechnik (from the gap plan) |
| 0.5 | Placeholder guard and footer address check |

**Gate:**
- D1 to D7 are answered.
- Warm-up has started.
- `AGENTS.md` is approved.

### Phase 1: the seven steps work end to end, thin (weeks 1 to 4)

**Goal:** one real company can go from New to Won, Lost or Later, handled by three different
people, using today's single mailbox.

| Task | What |
|---|---|
| 1.1 | The Sales role and role labels (Manager, BDA, Sales) |
| 1.2 | Stages, automatic moves and the one-time migration |
| 1.3 | The qualified gate on the server |
| 1.4 | Step 1: add companies (upload with duplicates and missing fields, inquiry, assign on upload) |
| 1.5 | Step 2: the "No person yet" list, Assign, Assign all, Share evenly |
| 1.6 | Step 3: Check the company, then Qualified or Not a fit (threshold setting) |
| 1.7 | Step 4: brands in Settings, and the brand on the company (fixed after the first email) |
| 1.8 | Step 6: Give to Sales (a required note) and the hand-off record |
| 1.9 | Step 7: Sales leads (take, schedule, call result, deal, lost reason, later date) |
| 1.10 | Today for each role, and the Manager's per-person table |
| 1.11 | The company page header: "Step n of 7" and one next action |
| 1.12 | "View as" for the Manager (read-only, logged) |
| 1.13 | Company DNA: store every source (site HTML, our own data, extension captures), answer the DNA questions with AI, Manager-editable questions |
| 1.14 | The DNA view on the company page, with "LinkedIn not added yet" |
| 1.16 | App shell and navigation from the v2 mock-up: Today as home, a sidebar per role, older pages under "More", IMT branding (task file `phase-1/task-16-app-shell-navigation.md`) |
| 1.17 | The v2 mock-up's visual style: tokens, fonts (self-hosted), components, light and dark (task file `phase-1/task-17-visual-style.md`) |
| 1.15 | **Guide books** (after 1.16 and 1.17, so screenshots show the final look): a user guide per role for the team and a test guide for the testing team on the sandbox (task file `phase-1/task-15-guide-book.md`) |

**Gate:**
- Three people run five real companies through all seven steps in production.
- The Manager can see where each one is.
- Every access test passes.

### Phase 2: contact at volume, by brand (weeks 3 to 7)

| Task | What |
|---|---|
| 2.1 | Several mailboxes per project, each with a brand (migration from `project_mailboxes`) |
| 2.2 | A daily cap per mailbox, rotation and warm-up state |
| 2.3 | Sending health: SPF, DKIM and DMARC check on save; bounce rate; pause above 2% |
| 2.4 | The brand suggestion: a score per brand, with the reason |
| 2.5 | The contact rhythm: Day 1 email, Day 2 call task, Day 4 second email |
| 2.6 | First-email guards: plain text, no links, under 80 words, no unfilled placeholders |
| 2.7 | A daily target per BDA, with progress on Today |
| 2.8 | Inbox for owners, with "Interested → Give to Sales" and the age of each reply |
| 2.9 | **Guide books:** a user guide per role for the team and a test guide for the testing team on the sandbox (task file `phase-2/task-09-guide-book.md`) |

**Gate:**
- About 100 new contacts a day are reachable.
- The bounce rate stays under 2%.

### Phase 3: more ways in, and the company DNA (weeks 6 to 9)

| Task | What |
|---|---|
| 3.1 | Campaigns (name, channel, brand, service, lane) |
| 3.2 | The public campaign form, with rate limits, spam check and consent |
| 3.3 | "They came to us" priority in the queues |
| 3.4 | The company page tabs: Outreach, Qualification, Activity, around the DNA tab from 1.14 |
| 3.5 | Scheduled DNA refresh and "What changed". Owner decision, 13 Dec 2026. Scheduled refresh starts disabled. The initial limits are 25 refreshes per day and 2,000,000 tokens per month, from 22:00 to 06:00 Dubai time. For a material change, suggest requalification to the owner. Only an explicit click by an authorised person may start a new check. Never queue or run automatic requalification. |
| 3.6 | The weekly scorecard, by lane, brand and channel |
| 3.7 | **Guide books:** a user guide per role for the team and a test guide for the testing team on the sandbox (task file `phase-3/task-07-guide-book.md`) |

**Gate:** an email reply rate of 4% or more (strategy, week 6).

### Phase 4: image, video and WhatsApp (weeks 8 to 12)

| Task | What |
|---|---|
| 4.1 | The company image from a template filled with DNA facts, for the Day 4 email |
| 4.2 | The video: script from the DNA, link on the company, "Send the video" |
| 4.3 | Audit sent: the stage, the video link and the 10-a-week cap |
| 4.4 | WhatsApp opt-in record and click-to-chat |
| 4.5 | AI cost per image, video and script |
| 4.6 | **Guide books:** a user guide per role for the team and a test guide for the testing team on the sandbox (task file `phase-4/task-06-guide-book.md`) |

**Gate:** the advisor's check on WhatsApp and calling rules (QC flag 3) before any scale-up.

### Phase 5: rules that learn (weeks 10 to 13)

| Task | What |
|---|---|
| 5.1 | Suggested rules from qualified, won, lost and not-a-fit companies |
| 5.2 | Approve rules in batches, and requalify older results |
| 5.3 | Revenue added and lost in the scorecard |
| 5.4 | **Guide books:** a user guide per role for the team and a test guide for the testing team on the sandbox (task file `phase-5/task-04-guide-book.md`) |

### Phase 6: IMT for other companies (weeks 12 to 18)

| Task | What |
|---|---|
| 6.1 | The workspace profile (name, brands, stages, targets, footer) |
| 6.2 | The onboarding wizard |
| 6.3 | One install per customer: a deploy script and per-install keys and limits |
| 6.4 | Platform administration (create, suspend, export) |
| 6.5 | Data export and delete, suppression per customer |
| 6.7 | [AI cost planner](phase-6/task-07-ai-cost-planner.md) (optional). Compare projected monthly costs by model and feature with a pinned live summary. |
| 6.8 | [Manager request history with OpenTelemetry](phase-6/task-08-opentelemetry.md). Trace online requests and AI calls, inspect sanitized prompts and responses, and reconcile input and output tokens and cost. |
| 6.6 | **Guide books:** a user guide per role for the team and a test guide for the testing team on the sandbox (task file `phase-6/task-06-guide-book.md`) |

**Gate:** Innovista reaches 2 to 3 interested companies a day with IMT.

---

### After Phase 6: IMT Assistant (awaiting approval)
One assistant on every project page. See the [roadmap](assistant-roadmap.md) for its releases, design and detailed plan.

## 6. Timeline

| Week | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13+ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Phase 1 | ■ | ■ | ■ | ■ | | | | | | | | | |
| Phase 2 | | | | ■ | ■ | ■ | ■ | ■ | | | | | |
| Phase 3 | | | | | | ■ | ■ | ■ | ■ | | | | |
| Phase 4 | | | | | | | | ■ | ■ | ■ | ■ | ■ | |
| Phase 5 | | | | | | | | | | ■ | ■ | ■ | ■ |
| Phase 6 | | | | | | | | | | | | ■ | ■ → 18 |
| Mailbox warm-up (outside the app) | ■ | ■ | ■ | | | | | | | | | | |

---

## 7. Risks

| Risk | What we do |
|---|---|
| Email alone gives about 0.7 interested companies a day with two BDAs | Calls, campaign forms and inquiries carry the rest. Phase 3 brings forms early. The team grows if the Phase 3 gate shows it is needed. |
| Mailboxes not warm when Phase 2 lands | Warm-up starts in Phase 0. Caps start low and rise weekly. |
| The migration puts companies in the wrong stage | Dry-run counts reviewed by Sageer, a snapshot first, and the old fields kept. |
| A public form brings spam and abuse | Rate limits, a hidden-field check, size limits, no data returned to the visitor, and Manager review of new campaigns. |
| Sales sees contact data it should not | Sales reaches only its projects. The gate and role are tested on every route. |
| UAE calling and data rules | Calls 9 am to 6 pm only; databases emailed only where the licence allows (D10); the advisor's check before Phase 4 scale-up. |

---

## 8. Not in this plan

- Automatic WhatsApp Business API sending.
- Payment and billing.
- Shared multi-company workspaces. Phase 6 uses one install per customer.
- LinkedIn automation. LinkedIn activity is logged by hand only.

---

## 9. Sign-off

| | Name | Date | Notes |
|---|---|---|---|
| Decisions D1 to D7 answered | | | |
| Phase 1 tasks reviewed | | | |
| Plan approved, Phase 1 may start | | | |
