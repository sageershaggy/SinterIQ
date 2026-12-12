# Task 1.8: Step 6, Give to Sales, and the hand-off record

**Phase:** 1 · **Depends on:** 1.1 (Sales role), 1.2 (stages, person moves, migration command), 1.3 (gate), 1.5 (owner) · **Size:** M (2–3 days)
**Implementer:** Claude (it hands a company across roles and writes in the migration); agy for the dialog
**Plan:** [plan.md](../plan.md) §1 step 6, §3.1, §3.2, §3.6 (INTERESTED → Replied with a hand-off "given before IMT v2"), §3.7

## Why
Step 6: when a company says yes, by email or on the phone, the BDA gives it to Sales with a note
on what they want. Sales reads the note before the call. Afterwards there is one hand-off record
per company (who gave it, when, to whom, from which reply or call, and the note), the stage is
Replied, and Sales sees the company waiting (taken in 1.9).

## What exists today
- Replies: `incoming_messages` (`server/workspace-schema.ts:6-18`) with `project_id` and
  `lead_id` once matched or linked; per-lead list `GET …/leads/:leadId/incoming`
  (`server/mailbox.ts:654-670`), open to project members.
- Calls: append-only `call_logs` (`server/database.ts:137-142`, widened in
  `server/crm-schema.ts:51-89`), written by `recordCall` (`server/calls.ts:40-80`). Outcome
  `INTERESTED` exists (`shared/calls.ts:10-19`).
- Interest today is an outreach outcome: `POST …/leads/:leadId/outreach-events`
  (`server/funnels.ts:1541-1552`) → `recordOutcome` (`server/funnels.ts:701-730`), which writes
  `outreach_events`, sets `leads.outreach_status`, and stops the lead's and recipient's queued
  sequences. `recordOutcome` is a closure inside `createFunnels`.
- The manual pipeline status `INTERESTED` (`shared/crm.ts:6-15`), history in
  `lead_status_events` (`server/crm-schema.ts:22-31`), stale-change guard in `server/crm.ts:104-134`.
- Notifications: `notifyLead(db, projectId, leadId, kind, title, accountId?)`
  (`server/workspace.ts:86`), table `notifications` (`server/workspace-schema.ts:37-43`).
- Nothing records a hand-off between people.
- Mock-up: `openGiveToSalesDialog` (`IMT-prototype.html:9269-9311`); opened after an interested
  call (`7458`, `8851`), from an inbox reply (`13427`), from the company's next step (`8428`), and
  from Today's "Interested: give to Sales" group (`9589`). Sales' view `salesLeads` / `salesStep`
  (`9316-9327`).

## What changes

### Data
New file `server/handoff-schema.ts`, installed at boot **before** 1.2's migration can run (1.2's
INTERESTED row needs this table):

```sql
CREATE TABLE IF NOT EXISTS sales_handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 1 AND 4000),
  source TEXT NOT NULL CHECK(source IN ('REPLY','CALL','NOTE','BEFORE_V2')),
  incoming_message_id INTEGER REFERENCES incoming_messages(id) ON DELETE SET NULL,
  call_log_id INTEGER,                              -- no foreign key on purpose: see below
  requested_owner_id INTEGER REFERENCES accounts(id),     -- the person chosen in the dialog, NULL = "Anyone in Sales"; never changes
  owner_id INTEGER REFERENCES accounts(id),         -- who in Sales has it now: = requested_owner_id at hand-off, NULL for anyone; 1.9's Take sets it
  given_by_id INTEGER REFERENCES accounts(id),      -- NULL only for BEFORE_V2
  given_by TEXT NOT NULL,
  given_at TEXT NOT NULL,
  CHECK(source='REPLY' OR incoming_message_id IS NULL),
  CHECK(source='CALL' OR call_log_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_handoff_per_lead ON sales_handoffs(project_id, lead_id);
CREATE INDEX IF NOT EXISTS handoffs_waiting ON sales_handoffs(project_id, owner_id);
```

A REPLY or CALL row requires its id at insert. The route checks that the row belongs to this
project and lead. `incoming_message_id` keeps a foreign key (`ON DELETE SET NULL`).
`call_log_id` is a **plain INTEGER with no foreign key**, like `sales_calls.call_log_id` in 1.9.
Two reasons:
- `widenCallLog` (`server/crm-schema.ts:53-89`) rebuilds `call_logs` with `DROP TABLE` + `RENAME`
  whenever `shared/calls.ts` gains an outcome. `foreign_keys` is ON (`server/database.ts:62`), so
  the drop's implicit delete would fire `ON DELETE SET NULL` on every hand-off (or fail with a
  plain reference).
- `removeLeads` deletes `call_logs` before the lead row (`server/app.ts:2764`, `2794`).

Every read of `call_log_id` joins `call_logs` on `id`, `project_id` and `lead_id`, so an id whose
row has gone simply shows no call link. The hand-off itself goes with the lead
(`ON DELETE CASCADE`).

- One hand-off per company (unique index). A second attempt answers 409.
- Cascades with the lead; project delete finds the table from the schema
  (`server/project-delete.ts:56-73`), so no change there; check its foreign-key test.
- The note is the team's working text, like a comment: it stays out of the audit log.

**Migration step for plan §3.6** (`adoptLegacyHandoffs(db)`, in `server/handoff-schema.ts`, run
by 1.2's migration command right after the stage mapping, in its transaction and its dry-run
counts). 1.2 marks each lead it maps from INTERESTED with a `lead_status_events` row
`cause='migration'`, `reason='Given to Sales before IMT v2'`. Every such row with no hand-off yet
gets one:
```sql
INSERT INTO sales_handoffs (project_id, lead_id, note, source, requested_owner_id, owner_id, given_by_id, given_by, given_at)
SELECT e.project_id, e.lead_id, 'Given before IMT v2', 'BEFORE_V2', NULL, NULL, NULL, 'IMT', e.created_at
FROM lead_status_events e
WHERE e.cause='migration' AND e.reason='Given to Sales before IMT v2'
  AND NOT EXISTS (SELECT 1 FROM sales_handoffs h WHERE h.project_id=e.project_id AND h.lead_id=e.lead_id)
GROUP BY e.project_id, e.lead_id;
```
Leads mapped to Replied for any other reason get no hand-off. Who has each one in Sales is left
NULL; 1.9's "New" tab lists them for anyone in Sales to take.

### Server
New file `server/handoff.ts`, installed from `server/app.ts` next to `installCrm`. Export
`recordOutcome` from `server/funnels.ts` (move it out of the `createFunnels` closure, unchanged)
so the hand-off can use it.

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/leads/:leadId/handoff` | any project member, including Sales (**added to 1.1's `salesGuard` allowlist**, with a test) | 200 the record `{ id, note, source, incoming_message_id, call_log_id, requested: {id,name} \| null, owner: {id,name} \| null, given_by, given_at }` or `null`. Also spread into the lead detail as `handoff`. |
| `POST /api/projects/:projectId/leads/:leadId/handoff` | the BDA who owns the lead; a Manager | Body strict: `{ note: string 1..4000 (trimmed), from_stage, from: { reply: number } \| { call: number } \| null, to: number \| null }`. 201 the record. See rules for 400 / 403 / 404 / 409. |
| `GET /api/projects/:projectId/sales-people` | Manager, BDA | 200 `[{ id, name, open_count }]`: active Sales accounts with project access; `open_count` = their hand-offs in this project whose stage is before Won / Lost. Feeds the dialog's cards. Sales → 403 (not needed). |

**Rules of `POST …/handoff`** (one transaction, freshly read lead):
1. Caller: Sales → 403 (the POST is not on `salesGuard`'s allowlist; the route also checks
   `req.user.role === 'sales'` → "Sales takes companies; it does not give them."). A BDA who does
   not own the lead → 403 "Only the person who has this company, or a Manager, can give it to
   Sales."
2. Stale guard: `currentStage(db, projectId, leadId)` must equal `from_stage`, else 409
   "Someone else changed this company to <Stage>. Refresh first."
3. Stage:
   - `assertStageOpen(db, projectId, leadId)` from `server/gate.ts` (1.3) first: New or Assigned
     → 409 **"Check and qualify this company first."** (`GATE_MESSAGE`); Not a fit → 409
     "This company was marked not a fit.";
   - Qualified, Contacted, Replied, Audit sent → allowed;
   - Call booked, Proposal, Won, Lost, Later → 409 "<company> is already with Sales.";
   - a hand-off exists → 409 "<company> is already with Sales." (also backed by the unique index).
4. Note: trimmed, empty → 400 "Write what they want. Sales reads this before the call."
5. `from.reply`: an `incoming_messages` row with `project_id` = this project **and**
   `lead_id` = this lead, else 404 "That reply was not found on this company." (never found by id
   alone, AGENTS.md project-scope invariant). `from.call`: a `call_logs` row of this project and
   lead, else 404. `null` → source `NOTE`.
6. `to`: `null` = anyone in Sales. A number must be an active Sales account that can reach the
   project, else 400 "<name> is not in Sales on this project." (unknown id → 404 "That team
   member was not found.", as `assertAssignee` does, `server/app.ts:1506-1507`).
7. Effects:
   - insert the hand-off with `requested_owner_id = owner_id = to` (both NULL for anyone in Sales).
     1.9 adds `taken_at`, `later_on` and `updated_at` and reuses `owner_id`;
   - stage → `REPLIED` by a person, through
     `moveStage(db, { projectId, leadId, to: 'REPLIED', from, reason: 'Given to Sales', user })`
     (`server/stages.ts`, exposed by 1.2, `cause='person'`), if it is Qualified or Contacted.
     Replied and Audit sent stay as they are. This runs before `recordOutcome`, so any automatic
     move 1.2 makes on the INTERESTED outcome (`advanceStage`) finds the stage already moved;
   - `recordOutcome(project, leadId, 'INTERESTED', 'Given to Sales.', actor)`: an outreach
     event, `outreach_status`, and the lead's queued sequences stop. The note is **not** passed
     (it would land in `outreach_events.notes` and enrollment reasons);
   - notify: the named person (`notifyLead(…, 'handoff', '<company> was given to you by <name>.', to)`),
     or, for anyone, every active Sales member of the project ("<company> is waiting for someone
     in Sales.");
   - audit `lead.given_to_sales`: "<company> given to Sales (to <name> | anyone in Sales), from a
     reply | from a call | with a note". No note text.
   - lead ownership (`assigned_to`) is unchanged: the BDA still has the company, Sales has the
     call (1.9).

### UI
New `src/GiveToSales.tsx` (dialog and button), wired in the company page header next action
(1.11 places it), the call result (`src/LeadCalls.tsx` after saving an "Interested" call), the
reply view (`src/IncomingReplies.tsx`, a "Give to Sales" button on a matched reply), and the
lead list row action for stage Replied.

As `openGiveToSalesDialog`:
- title **"Give <company> to Sales"**;
- the contact line: name, role, phone · email (from the lead; shown only because the company is
  already Qualified, so 1.3's reveal gate allows it);
- choice cards: **"Anyone in Sales"** with "The first free person takes it", then one card per
  Sales person with "<n> open lead(s)"; default "Anyone in Sales";
- field **"What they want"**, a textarea pre-filled with the reply's text (from a reply) or the
  call note (from a call), and the help "Sales reads this before the call.";
- the line "Sales answers within 2 working hours." (wording from the mock-up; no timer behind it
  in Phase 1);
- buttons **"Not now"** and **"Give to Sales"** (disabled while the note is empty);
- toast "<company> is with <name>" or "<company> is with Sales".
- After a hand-off the company page shows a "With Sales" panel: who gave it, when, to whom
  ("Waiting for someone in Sales to take it" when anyone), the note, and a link to the reply or
  call it came from. Visible to every project member.
- Sales never sees the "Give to Sales" button.

### Access rules
- Only the owning BDA or a Manager gives a company to Sales; Sales cannot.
- Only after Qualified (the gate), at most once per company.
- A reply or call it cites must belong to the same project and lead.
- The named person must be in Sales and able to reach the project; a hand-off never widens access.
- AGENTS.md: add "Give to Sales (server/handoff.ts) writes one sales_handoffs row per company, by
  its owning BDA or a Manager, only from Qualified onwards, with a required note kept out of the
  audit log; a cited reply or call is found through its project and lead; the stage moves to
  Replied and the company's queued sequences stop."

## Tests (write these first)
In `tests/handoff.test.ts` unless noted:
1. Owning BDA, stage Contacted, note, from a matched reply, to anyone → 201; stage Replied;
   `outreach_status='INTERESTED'`; the lead's queued enrollment is STOPPED; every Sales member
   of the project has a notification; audit detail has no note text.
2. Same from an `INTERESTED` call log, to a named Sales person → 201; only that person is
   notified; `requested_owner_id` and `owner_id` are that person.
3. With `from: null` → source `NOTE`.
4. Stage Replied stays Replied; stage Qualified moves to Replied.
5. Stage Assigned → 409 "Check and qualify this company first."; Not a fit → 409 "This company
   was marked not a fit."; Call booked → 409 "<company> is already with Sales.".
6. Second hand-off for the same company → 409; the unique index also refuses a direct insert.
7. Empty or whitespace note → 400; 4001 characters → 400.
8. A reply from another lead, or another project's reply, → 404; same for a call log.
9. `to` = a BDA, a Manager, an inactive Sales account, or a Sales account without project
   access → 400; an unknown id → 404.
10. Sales caller → 403; a BDA who does not own it → 403; a Manager on any lead → 201.
11. Stale `from_stage` → 409 and nothing written (no hand-off, no outreach event, no
    notification).
12. `GET …/handoff` → 200 for a Sales member of the project (it is on 1.1's `salesGuard`
    allowlist); `POST …/handoff` and `GET …/sales-people` → 403 for Sales; all three → 404
    outside the project (`tests/team-access.test.ts`).
13. Deleting the lead deletes its hand-off; project delete passes `foreign_key_check`
    (`tests/project-delete.test.ts`). Rebuilding `call_logs` through `widenCallLog` (simulate an
    old CHECK as `tests/calls-crm.test.ts:630` does) leaves every hand-off's `call_log_id` unchanged.
14. Migration (with 1.2's fixture): the three leads 1.2 marks `cause='migration'`,
    `reason='Given to Sales before IMT v2'` get `BEFORE_V2` hand-offs with note "Given before
    IMT v2", `given_at` = that event's time and no Sales person; a lead Replied for another
    reason gets none; the dry run reports 3; running twice adds nothing.
15. `recordOutcome` moved out of `createFunnels` behaves as before (existing
    `tests/funnels.test.ts` outreach-event tests pass unchanged).

## Acceptance
- [ ] From an interested reply or call, the BDA opens "Give <company> to Sales", picks anyone
      or a person, writes what they want, and gives it.
- [ ] The company is Replied, its sequences stop, and the right Sales people are notified.
- [ ] The hand-off record shows on the company page for everyone on the project.
- [ ] Sales cannot give; nobody can give before Qualified or twice.
- [ ] Companies that were INTERESTED before v2 have a "Given before IMT v2" hand-off.
- [ ] AGENTS.md updated.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Taking a waiting lead, scheduling, call results, deals, lost reasons and later dates (1.9).
- Today's "Interested: give to Sales" group and the Manager's "Given to Sales" column (1.10).
- The age of each reply and "Interested → Give to Sales" in the inbox (2.8).
- Any reply-time target ("within 2 working hours" is wording only).
- Audit sent (4.3).

## Open questions
1. **Can a company go to Sales twice?** One hand-off per company is assumed. If a Lost company
   comes back months later, or a Later one is handed again, the unique index blocks it.
   Options: allow a new hand-off once the stage is Lost, keeping the old row. Needs Sageer.
2. **Hand-off without a reply or call** (`source NOTE`, e.g. a LinkedIn conversation). This task
   allows it. If every hand-off must cite a reply or a saved call, make `from` required.
3. **The migration order.** Plan §3.6 puts the INTERESTED → hand-off mapping in the one Phase 1
   migration (1.2), but the table is created here. Either 1.2 runs after this table exists
   (this task installs it at boot, so that works if 1.8 merges before the migration is run in
   production), or 1.2 creates the table. Agree with 1.2's author.
4. **Who "anyone in Sales" notifies** when the project has no Sales member: the hand-off is still
   saved; should it then answer 409 "Nobody in Sales works on this project yet."? Recommend 409.
