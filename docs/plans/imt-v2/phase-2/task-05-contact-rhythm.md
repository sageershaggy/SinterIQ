# Task 2.5: The contact rhythm, Day 1 email, Day 2 call task, Day 4 second email

**Phase:** 2 · **Depends on:** 2.1, 2.2 (the worker picks a mailbox), 1.3 (gate) · **Size:** L (4–5 days)
**Implementer:** Claude (it changes the funnel worker and what a sequence is)
**Plan:** [plan.md](../plan.md) §5 task 2.5; strategy gap plan row "4-step sequence over 14 days" (line 84) and "A fixed contact rhythm" (line 42)

## Why
Step 5 (Contact) is a rhythm, not a free-form email chain: email on Day 1, a call on Day 2, a second
email on Day 4. After this task a Manager sets that rhythm once, a BDA starts it from the composer,
the second email goes out by itself, and the call shows up as a task with the script on screen.

## What exists today
- **A sequence is only emails, at most three.** `funnelSchema.steps` is `.min(1).max(3)`
  (`server/funnels.ts:173-210`); every step must have a message (`:201-207`); follow-ups are at least
  a day apart (`:213-216`). The AI generator is capped the same way (`:281`, `:301`); the add button
  stops at three (`src/Funnels.tsx:1605`) and the AI step choice is `1 | 2 | 3` (`:1012`, `:1208`).
- **Three is baked into other code:** `blockedReason` refuses more than 3 (`server/funnels.ts:829`);
  the preview route takes `step` 0 to 2 (`:1523`); `progress()` keeps `waiting: [0,0,0]` and clamps
  to index 2 (`:353`, `:363`, `:1256`); `counts()` looks for delivery keys `:0`, `:1`, `:2` only
  (`:395-398`); the composer's follow-up list is `.max(2)` (`server/compose.ts:58`).
- **Timing.** Each step's `delay_days` is the gap after the **previous** step: after a send the next
  due time is `scheduleNextSend(Math.max(time, Date.now()), steps[next].delay_days, send_time,
  {skipWeekends, country})` (`server/funnels.ts:1733-1745`, `shared/schedule.ts:188-216`), which also
  moves a weekend send to Monday and applies the recipient country's clock.
- **The worker** takes one due enrollment per tick and always composes and sends an email
  (`server/funnels.ts:1666-1729`); the delivery key is `funnel:<enrollment>:<step>` (`:1691`).
- **Composer-started campaigns.** The BDA hand-sends message 1 and the campaign continues
  (`planCampaign`, `startCampaign`, `server/funnels.ts:867-969`); `startCampaign` inserts the
  enrollment at `next_step=1` with a `schedule_json` of chosen times. `planCampaign` composes every
  later step as an email (`:888-894`).
- **Calls.** `call_logs` is append-only (`AGENTS.md:40`); a call is recorded by
  `POST /api/projects/:projectId/leads/:leadId/call-status` (`server/calls.ts:227-235`,
  `recordCall`); the Calls page queue is `GET /api/projects/:projectId/calls` (`:131-172`).
  There is no task or reminder table (`grep` finds none).
- **Mock-up:** the contact plan strip "Day 1: Email / Day 2: Phone call / Day 4: Image / Then: Video"
  (`renderPlanSteps`, `docs/design/imt-prototype/IMT-prototype.html` near line 8694); sequence
  seeds with day numbers 1, 4, 8, 14 (near line 5437).

## What changes

### Data
**A step gets a channel.** `steps_json` (a JSON column, no table change) gains, per step:
`channel: 'email' | 'call'` (absent means `'email'`, so every stored funnel keeps working),
`title` (call steps, up to 120 characters) and `note` (call steps, up to 500). A call step stores
only `{delay_days, send_time, channel, title, note}`.

**Tasks.**
```sql
CREATE TABLE IF NOT EXISTS sequence_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  enrollment_id INTEGER NOT NULL,                            -- no foreign key: funnel_enrollments is rebuilt by drop+rename elsewhere
  funnel_id INTEGER NOT NULL REFERENCES funnels(id),
  step INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('CALL')),
  title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  assignee_id INTEGER REFERENCES accounts(id),
  due_at INTEGER NOT NULL,                                   -- epoch ms, when the step came due
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','DONE','SKIPPED')),
  call_log_id INTEGER, created_at TEXT NOT NULL, done_at TEXT,
  UNIQUE(enrollment_id, step)
);
CREATE INDEX IF NOT EXISTS sequence_tasks_open ON sequence_tasks(project_id, status, assignee_id, due_at);
```
`enrollment_id` has no foreign key on purpose (`funnel_enrollments` is rebuilt by drop and rename in other migrations). The row goes with its lead (`ON DELETE CASCADE`): the lead-delete route deletes the lead's enrollments by hand (`server/app.ts:2749`) and then the lead (`:2794`). Every read joins `funnel_enrollments` on `id` and `project_id`, so a task whose enrollment is gone shows nowhere. Project delete finds the table by `project_id` (`server/project-delete.ts:111-117`). `UNIQUE(enrollment_id, step)` makes the worker idempotent.

**The rhythm** is a workspace setting, `settings` key `contact_rhythm`:
```json
{ "revision": 1, "steps": [
  {"channel":"email","delay_days":0}, {"channel":"call","delay_days":1}, {"channel":"email","delay_days":2} ] }
```
That is Day 1, Day 2, Day 4 (a day number is `1 + the sum of delay_days up to that step`).

### Server
**Schema** (`funnelSchema`, `server/funnels.ts:161-216`):
- `steps` becomes `.min(1).max(4)`.
- Each step gets `channel` (default `'email'`), `title`, `note`. For `channel:'email'` every existing
  rule stays. For `channel:'call'`: `title` is required (3 to 120 characters) and `subject`, `body`,
  `html`, `blocks`, `to`, `attachment_ids` and every `_b` field are refused with 400 `A call step
  has no message.` The existing "write the message" refine moves under the email branch.
- Step 1 must be an email (400 `The first step must be an email.`): the composer hand-sends it
  (`planCampaign`), and a worker-run funnel sends it first.
- `storedSteps` (`:555-571`) keeps a call step as the five fields above and sanitises nothing else.

**Everything that loops over steps skips calls.** `assertStepFiles` (`:534`), the enrol loop
(`:1452-1466`), `planCampaign` (`:888-894`), `campaignOptions` (`:851-857`, add `channel` and `title`
to `CampaignOption.steps`), the generator's output stays email-only. The preview route answers 400
`This step is a call task. There is nothing to preview.` for a call step.

**Limits to 4.** `blockedReason` `> 4` (`:829`); preview `step` `.max(3)` (`:1523`); composer
`followups` `.max(3)` (`server/compose.ts:58`); `shared/funnels.ts` `FunnelProgress.waiting`
becomes a 4-tuple and `FunnelStep` gets `channel?`, `title?`, `note?`.

**Counts** (`counts()`, `:395-398`) stop assuming three keys:
```sql
EXISTS (SELECT 1 FROM email_deliveries d WHERE d.status='SENT' AND d.delivery_key LIKE 'funnel:'||e.id||':%') AS sent,
EXISTS (SELECT 1 FROM email_deliveries d WHERE d.status='SENT' AND d.delivery_key LIKE 'funnel:'||e.id||':%'
        AND d.delivery_key<>'funnel:'||e.id||':0') AS followed_up
```
(`'funnel:1:%'` does not match `'funnel:12:0'`, because the colon follows the id.) A call step sends
nothing, so it never counts as a follow-up. `progress()` clamps to index 3 and returns 4 slots.

**Worker** (`tick`, `:1563-1783`):
1. Before the email selection, process **due call steps without using the per-minute slot**:
   ```sql
   SELECT e.* FROM funnel_enrollments e JOIN funnels f ON f.id=e.funnel_id AND f.project_id=e.project_id
   WHERE f.status='ACTIVE' AND e.status='QUEUED' AND e.next_send_at<=:time
     AND json_extract(f.steps_json, '$[' || e.next_step || '].channel')='call'
   ORDER BY e.next_send_at, e.id LIMIT 50
   ```
   For each: run the same `verify()` (qualified, not archived, no reply or opt-out recorded, revision
   unchanged, `AGENTS.md:44`) and the stage gate from 1.3, then in one transaction
   `INSERT OR IGNORE INTO sequence_tasks (...)` with `assignee_id = COALESCE(leads.assigned_to,
   enrollment.account_id)`, `due_at = :time`, and advance the enrollment exactly as an email does
   (`next_step+1`, `COMPLETED` when it was the last step, else `QUEUED` with the next
   `scheduleNextSend`). No mailbox, no `email_deliveries` row, no copy address.
2. A failed check blocks or stops the enrollment with the same reasons an email step gets (the
   gate's "Check and qualify this company first" included), so a call is never created for a
   company that an email could not be sent to.
3. Email steps are unchanged except that the picker from 2.2 is used and a sequence started in the
   composer keeps the mailbox of its hand-sent first message (`pinnedMailboxId`).
4. `scheduleNextSend` with `send_time` defaults to `'09:00'` for call steps created from the rhythm,
   so a call falls inside the team's calling hours (plan §7: 9 am to 6 pm).

**Stopping.** A reply, opt-out, bounce, archive or recorded response already stops the enrollment
(`AGENTS.md:45,48`). Open tasks of a stopped enrollment are hidden, not deleted: the list query only
shows tasks whose enrollment status is `QUEUED`, `SENDING` or `COMPLETED`, so nothing has to update
every place that stops a sequence.

**Closing a task.** `recordCall` (`server/calls.ts`, called at `:233`) ends with
`UPDATE sequence_tasks SET status='DONE', done_at=:now, call_log_id=:id WHERE project_id=? AND
lead_id=? AND status='OPEN'`. The call log itself is untouched and stays append-only.

**Routes**
| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/tasks?assignee=me\|all\|<id>&status=open\|all` | admin; researcher (own only: `assignee` other than `me` answers 403) | 200 `{items}` each with company, step title, due time, `note`, the lead's `call_script` (from `currentQualificationContext`, `server/email-blocks.ts`), contact name and phone; 404 unreachable project; Sales answers 403 |
| `POST /api/projects/:projectId/tasks/:taskId/skip` | the assignee or admin | 200; 404 task not in this project; 403 someone else's; 409 already closed |
| `GET /api/projects/:projectId/leads/:leadId/contact-plan` | anyone who reaches the project | 200 `{enrollment_id, steps:[{index, channel, label, state:'done'\|'next'\|'waiting'\|'skipped'}]}`; labels like `Day 2: Call`; `null` enrollment when none |
| `GET /api/settings/contact-rhythm` | any signed-in role | 200 |
| `PUT /api/settings/contact-rhythm` | admin | 200; 400 more than 4 steps, first step not an email, `delay_days` outside 0 to 30 or a later step under 1; 409 stale `revision`; audited |

A call task never shows the contact's phone or email to a role that could not already see it, and
the 1.3 gate also protects the reveal (a lead before Qualified answers 409).

### UI
- `src/Funnels.tsx`: the add button at `:1605` becomes **Add step** with a choice **Email** or **Call
  task**; a call step card has "What to do" (title), "Script hint" (note) and the delay; below it,
  "The company's call opener from its check also shows on the task." A **Start from the contact
  rhythm** button fills the steps from the setting (emails get the existing starter text,
  `starterSteps`). The progress strip says `Step 1`, `Step 2` with a phone icon on call steps.
- `src/Calls.tsx`: a **Calls due** section above the queue: company, "Day 2: Call", the script, a
  **Log the call** button (opens the existing call-status form) and **Skip**.
- `src/CompanyBrand.tsx` neighbour, `src/ContactPlan.tsx` (new): the plan strip of the mock-up,
  states Done, Next, Waiting, from `contact-plan`.
- Settings, Contact rhythm (Manager): the steps, add and remove, "Day 1", "Day 2" labels.

### Access rules
- Managers define funnels and the rhythm (already `adminOnly`, `server/funnels.ts:1239-1328`); BDAs
  enrol and work their own tasks; Sales sees none of them (403).
- A call task obeys the same gate as an email (plan §3.3) and the same stop rules.
- Extend `AGENTS.md:44`: "A sequence step is an email or a call task; a call task sends nothing,
  creates one `sequence_tasks` row per enrollment and step, and is hidden once the sequence stops."
  Product scope line: "up to four scheduled steps".

## Tests (write these first)
New `tests/contact-rhythm.test.ts`; the count and limit cases extend `tests/funnels.test.ts`
(which has uncommitted edits: rebase first).
1. Schema: 4 steps pass, 5 fail; step 1 as a call fails; a call step with a `subject` fails; an
   email step with no message still fails; an old funnel with no `channel` still validates.
2. Rhythm default: email d0, call d1, email d2 enrolled at Monday 10:00 → due times Day 1, next
   day 09:00, then two days later; a Friday Day 1 moves the call to Monday (skip weekends).
3. Worker: a due call step creates exactly one task, advances the enrollment, writes no
   `email_deliveries` row; running `tick` twice creates one task.
4. A call step does not consume the minute slot: an email due in the same tick still sends.
5. A reply arrives before the call is due → the enrollment stops, no task is created; a task that
   exists when the reply arrives disappears from the list.
6. Qualification changes (lead revision bumped) → no task, enrollment blocked with the standard reason.
7. `recordCall` closes the lead's open tasks and leaves the call log intact.
8. `counts()`: email, call, email: `sent` true after step 0, `followed_up` true only after the third
   step; `'funnel:1:0'` and `'funnel:12:0'` do not mix.
9. `progress()` reports a sequence waiting at step 3 in the fourth slot.
10. Tasks route: researcher sees only their own, `assignee=all` → 403, Sales → 403, foreign project
    → 404, someone else's task skip → 403.
11. Composer campaign: hand-send, `followups` of 3 times accepted, 4 rejected; a call step's
    follow-up time is accepted with the 12-hour spacing rule.
12. Preview of a call step → 400; the generator never returns a call step.
13. Rhythm setting: researcher 403 on PUT; first step a call → 400; stale revision → 409.

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] A Manager sets the rhythm once; a BDA starts it from the composer; the call appears as a task.
- [ ] No code path still assumes "three" (search `max(3)`, `[0, 0, 0]`, `':2'`).
- [ ] Call tasks never exist for a stopped or blocked sequence.
- [ ] `AGENTS.md:44` and the scope line are updated in the same merge.

## Out of scope
The image in the Day 4 email and the Day "Then: video" step (Phase 4, 4.1 to 4.3); WhatsApp steps;
AI writing call scripts (the existing call opener is shown); a reminder email or push for due tasks;
moving a sequence to another mailbox.

## Open questions
1. **Does the call wait for the email?** Day 4 is counted from the previous step (the existing
   `delay_days` rule), not from when the call is logged. If the BDA is late with the call, the Day 4
   email still goes. Proposed and simplest; say if you want the email to wait for the call.
2. **The fourth step.** The default rhythm has three steps, as the plan says. The strategy's 14-day
   sequence has Day 8 and Day 14 emails. Allow a Manager to add them (this task does), but do we ship
   them in the default?
3. **Calling hours.** Call tasks become due at 09:00 recipient time. Calls to the UK or US from the
   UAE team fall at different local hours; is "09:00 the company's time" what the team wants, or
   09:00 UAE time?
4. **Call tasks and Sales.** A task belongs to the BDA who owns the company. After Give to Sales
   (1.8) the sequence stops by the reply rule; confirm no task should carry over to Sales.
