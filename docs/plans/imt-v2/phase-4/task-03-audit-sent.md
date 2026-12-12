# Task 4.3: Audit sent: the stage, the video link and the 10-a-week cap

**Phase:** 4 · **Depends on:** 4.2 (video and send path), 1.2 (stages and `moveStage`), 1.1 (roles) · **Size:** M (2–3 days)
**Implementer:** Claude (stage move, cap race, role rule)
**Plan:** [plan.md](../plan.md) §5 Phase 4, task 4.3; decision D11 (line 51)

## Why
Between Replied and Call booked, someone sends the free AI Lead Audit (a short video teardown).
The team needs to see which companies got one, and the workspace must never send more than 10 a
week (strategy). Afterwards, a company moves to Audit sent when its audit goes out, and the weekly
counter shows "7 of 10".

## What exists today
- **Stage in the mock-up.** `STAGES` and `STEPPER_STAGES` list "Audit sent" between Replied and Call
  booked (`IMT-prototype.html:3920-3921`); the next action after it is "Book a call" (`:4023` area);
  the pipeline board has a column (`:12429`); sample data has audits (`:4382`). Search the file for
  `Audit sent`; line numbers move as the mock-up is edited.
- **Stages in code** do not exist yet: today the manual status is `pipelineStatuses` without
  Replied or Audit sent (`shared/crm.ts:6-15`), stored in `lead_status_events`
  (`server/crm-schema.ts:22-30`), current value by `pipelineStatusSql` (`server/crm.ts:23-26`). Task
  1.2 replaces this with the stage list and `moveStage`; this task only adds one key and one move.
- **Weekly count helpers.** `parseTimeZone`, `calendarDayInTimeZone(nowMs, tz, offsetDays)` and
  `dayStartIsoInTimeZone(y, m, d, tz, offsetDays)` (`shared/lead-filters.ts:312-445`); team activity
  uses them with a `tz` query value (`server/team-activity.ts:34-60`).
- **Settings** are single-install key/value rows (`server/database.ts:66`); API caps follow the
  pattern `getMonthlyCap` / `setMonthlyCap` (`server/api-usage.ts:73-87`) with an `adminOnly` route
  and an audit row (`server/api-usage.ts:222-243`).
- **Sending** is `POST /api/projects/:projectId/leads/:leadId/email` (`server/compose.ts:318`).
  4.2 adds `video_id` to it.
- **Role mismatch to resolve.** D11 (`plan.md:51`) says Sales sends the audit. Plan §3.2
  (`plan.md:82-84`) says Sales cannot send outreach emails. See Open question 1.

## What changes

### Data
```sql
CREATE TABLE IF NOT EXISTS lead_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  channel TEXT NOT NULL CHECK(channel IN ('VIDEO_EMAIL','MANUAL')),
  status TEXT NOT NULL CHECK(status IN ('RESERVED','SENT')),
  video_id INTEGER REFERENCES lead_videos(id),
  message_id INTEGER REFERENCES email_messages(id),
  note TEXT NOT NULL DEFAULT '',
  sent_by_id INTEGER NOT NULL REFERENCES accounts(id),
  sent_by TEXT NOT NULL,
  created_at TEXT NOT NULL,            -- when the slot was taken
  sent_at TEXT,                        -- when the audit went out; NULL while RESERVED
  week_start TEXT NOT NULL,            -- 'YYYY-MM-DD', the Monday in workspace_time_zone
  voided_at TEXT,
  voided_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_audit_per_lead
  ON lead_audits(project_id, lead_id) WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS lead_audits_week ON lead_audits(week_start) WHERE voided_at IS NULL;
```
- New `server/audit-schema.ts` with `installAuditSchema(db)` after the video installer. Additive; no
  existing row changes.
- Settings keys, read through one function `getAuditSettings(db)`:
  `audit_weekly_cap` (integer 0 to 100, default 10; `0` switches audits off),
  `workspace_time_zone` (default `Asia/Dubai`; created here only if no earlier task made it),
  `stage_audit_sent_enabled` (default `1`; if `0` the stage and the action are hidden, the cap and
  records still work). Phase 6 (6.1) moves these behind the workspace profile.
- Stage list (1.2): add `AUDIT_SENT` between `REPLIED` and `CALL_BOOKED` if 1.2 did not.

### Server
- New `server/audits.ts`:
  - `weekStart(nowMs, tz)`: Monday of the current week in the workspace zone, as `YYYY-MM-DD`
    (use `calendarDayInTimeZone` and the weekday of that date; weeks run Monday to Sunday).
  - `auditUsage(db, weekStart, nowMs)`:
    ```sql
    SELECT COUNT(*) AS used FROM lead_audits
    WHERE week_start = ? AND voided_at IS NULL
      AND (status = 'SENT' OR (status = 'RESERVED' AND created_at > ?))  -- ? = now minus 15 minutes
    ```
    Counted over **all projects** (the strategy's 10 is for the company, and the install has one
    settings table). A reservation older than 15 minutes (a crashed send) stops counting.
  - `reserveAudit(db, input)`: one `db.transaction`: refuse with 409 if usage >= cap
    ("<used> of <cap> audits sent this week. The next one can go out on Monday, or the Manager can
    raise the limit in Settings."), refuse if a live row exists for the lead (409 "An audit was
    already recorded for this company."), insert `RESERVED`. `better-sqlite3` transactions are
    synchronous, so two requests cannot interleave between the count and the insert.
  - `finishAudit(db, id, { messageId })`: set `SENT`, `sent_at`, `message_id`, and call
    `moveStage(..., to:'AUDIT_SENT', onlyForward:true)`. A company already at `CALL_BOOKED` or later
    is recorded but **not moved back** (plan §3.1: automatic moves only go forward).
  - `releaseAudit(db, id)`: delete a `RESERVED` row after a refused or failed send.
- **Video send path (4.2) integration.** In `POST .../email` when `video_id` is present **and the
  company's stage is `REPLIED`**: call `reserveAudit` before `outreach.send`; on success `finishAudit`;
  on any throw `releaseAudit`. A video sent to a company that has not replied (a score 80+ company
  in sequence) is **not** an audit: no reservation, no stage move, no cap.
- Routes:

| Method and path | Who | Answers |
|---|---|---|
| `POST /api/projects/:projectId/leads/:leadId/audit` | Manager, BDA (project member), Sales (project member). The manual "Record audit sent" for an audit delivered another way (call, shared screen, PDF). Body `{ note?: string (max 500) }` | 201 `{ audit, usage }`; 200 when a live audit already exists (idempotent); 404 project not reachable or lead not in the project; 409 stage is before `REPLIED` ("Record the audit after the company replies."), lead archived, or cap reached; 400 note too long |
| `GET /api/projects/:projectId/leads/:leadId/audit` | any role that can open the company | 200 `{ audit \| null, usage: { week_start, cap, used, remaining } }`; 404 |
| `POST /api/projects/:projectId/leads/:leadId/audit/void` | `adminOnly` | 200; 404; 409 if none live. Sets `voided_at`, frees the slot. **Does not move the stage back**; a person does that, and it is logged. Audited as `audit.voided` |
| `GET /api/audits/week?week=YYYY-MM-DD` | any signed-in role | 200 `{ week_start, cap, used, remaining, items: [...] }`; `used` and `cap` are workspace-wide numbers, `items` lists **only companies in projects the caller can reach** (`canReach`, `server/app.ts:201`); 400 if `week` is not a Monday |
| `GET/PUT /api/settings/audits` | `adminOnly` | body `{ weekly_cap: 0..100, stage_enabled: boolean }`; 400 outside the range; audited as `settings.audit_cap_updated` |

- **Scorecard hook (3.6).** Export `auditsInRange(db, projectId | null, fromIso, toIso)` counting
  `SENT` non-voided rows by `sent_at`; 3.6's scorecard reads it for its Audits cell and 5.3 does not.
- **Lead delete** (`server/app.ts:2768`): delete `lead_audits` for the lead **before**
  `email_messages`.
- Never log the video URL in the audit trail; the note stays out of `audit_events`
  (the same rule as comments, `AGENTS.md` line 42).

### UI
- Pipeline board (`src/Pipeline.tsx`, from 1.x): the "Audit sent" column, hidden when
  `stage_audit_sent_enabled=0`.
- Company page header (1.11): at stage Replied the next action is "Send the video" when a ready
  video exists, else "Record audit sent". Wording on a refused cap: "10 of 10 audits sent this week.
  The next one can go out on Monday."
- Today (1.10): Sales and Manager see "Audits this week: 7 of 10" with the week's start; BDA sees the
  same line read-only.
- Settings (Manager): "Audits per week" number input and a switch "Use the Audit sent stage".
- Mock-up: the stepper and board (`STEPPER_STAGES`, `IMT-prototype.html:3921`).

### Access rules
- Anyone who can reach the project may record an audit (D11: Sales sends it); only the Manager can
  void or change the cap. The email path follows 4.2's rule.
- Invariant for `AGENTS.md`: "Audits are limited per week across the workspace by a Manager-set cap
  (default 10), taken in one transaction before the message is sent and released if it is refused. An
  audit never moves a company backwards."

## Tests (write these first)
In `tests/audits.test.ts`:
1. `weekStart`: for `2026-12-13` (a Sunday) in `Asia/Dubai` the week starts `2026-12-07`; for
   `2026-12-14 00:30` Dubai time (still the 13th in UTC) it starts `2026-12-14`.
2. Cap of 2: two audits succeed, the third answers 409 with the words "2 of 2"; a Monday later the
   counter is 0.
3. Concurrency: 12 simultaneous `POST .../audit` calls for 12 different leads with cap 10 yield exactly
   10 `201` and 2 `409`.
4. A video email at stage `REPLIED` with cap reached answers 409 and sends nothing (the fake mailbox
   sees no call, `email_messages` unchanged).
5. A refused send (suppressed recipient) releases the reservation: usage returns to its earlier value.
6. A video email to a company at `QUALIFIED` (score 85) makes no audit row and does not change the stage.
7. Stage: a `REPLIED` company becomes `AUDIT_SENT` with the system as actor in the status history; a
   `CALL_BOOKED` company stays `CALL_BOOKED` and still gets a row.
8. Manual record: 409 at stage `QUALIFIED`; 201 at `REPLIED`; the second call is 200 and adds no row.
9. Roles: `sales` on its project 201; `sales` on a project it is not assigned to 404; `researcher` not
   assigned 404; void and settings `PUT` answer 403 for researcher and sales, 200 for admin.
10. A voided audit frees a slot and a new audit for the same lead is allowed (partial unique index).
11. `GET /api/audits/week`: `used` counts all projects, `items` omits a project the researcher cannot
    reach; `week=2026-12-09` (a Wednesday) answers 400.
12. A reservation older than 15 minutes is not counted.
13. Deleting the lead removes its audit row; project deletion leaves `foreign_key_check` clean.
14. `PUT /api/settings/audits` with `weekly_cap: 101` answers 400; `0` makes `POST .../audit` answer 409
    "Audits are switched off."

## Acceptance
- [ ] The 11th audit of a week cannot be sent, by email or by hand.
- [ ] A failed send never uses a slot.
- [ ] Voiding is Manager-only and never moves a stage.
- [ ] `GET /api/audits/week` shows no company from a project the caller cannot reach.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Making the video: 4.2. The scorecard cell itself: 3.6 (this task supplies `auditsInRange`).
- Per-person caps; changing the cap by brand.

## Open questions
1. **D11 against plan §3.2.** Sales "sends the audit" but "cannot send outreach". This task lets Sales
   record an audit by hand and send only the video reply (4.2). Confirm, or give Sales no email
   rights and let the BDA send.
2. Is the 10 a week for the whole company (this task) or per person? Strategy says 10 a week without
   saying; one install has one team, so company-wide is the default.
3. Weeks run Monday to Sunday in `Asia/Dubai`. Confirm the week and the zone.
4. Is the audit the same thing as the video (this task: a video sent at stage Replied is the audit),
   or a separate document (a PDF teardown)? If separate, the manual record covers it and nothing
   else changes.
