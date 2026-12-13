# Task 2.7: A daily email target per BDA, with progress

**Phase:** 2 · **Depends on:** 2.1 (sender attribution columns), 2.2 (timezone, caps), 1.10 (Today) · **Size:** S (≤1 day)
**Implementer:** agy (counting and two read routes), reviewed by Claude
**Plan:** [plan.md](../plan.md) §5 task 2.7, D8 ("50 to 60 emails a day: per person or for the team? Per person")

## Why
Each BDA aims for 50 to 60 first and follow-up emails a day. After this task the BDA sees `18 of 55`
on Today and whether their mailboxes can reach it, and the Manager sees the same for every BDA.

## What exists today
- **No target and no per-person email count for a day.** The nearest thing is the Manager's activity
  table: `emails_sent` per account over a date range, matched **by display name**
  (`server/team-activity.ts:64-68`, query at `:239-252`: `FROM email_messages m WHERE m.status =
  'SENT' ... GROUP BY m.created_by`). `email_messages` stores `created_by` as a name and
  `email_deliveries` has no account (`server/team-activity.ts:64-67`). Two people with the same name
  would be merged. 2.1 adds `email_messages.sent_by_account_id` and `kind` so this task counts by id.
- **Days are in the viewer's timezone** for the activity table (`tz` query parameter,
  `server/team-activity.ts:26-45`, commit `d8f994e`); 2.2 adds the workspace timezone and
  `dayStartIsoInTimeZone` bounds, which this task uses so a BDA and a Manager see the same "today".
- **Mailbox capacity** is computed in 2.2 (`effective_cap`, `sent_today` per mailbox).
- **Mock-up:** `emailTarget: 55`, `EMAIL_RANGE = '50 to 60 a day'`, a day cell `Emails today 18 of
  55 / Target 50 to 60 a day` with a bar, and the Manager's per-BDA `d.emails of target` bar
  (`docs/design/imt-prototype/IMT-prototype.html` lines 5585, 8314, 9546, 9627).
- **Today** for each role and the Manager's per-person table are task 1.10; this task supplies the
  numbers, not the page.

## What changes

### Data
None beyond 2.1's `email_messages.sent_by_account_id` and `kind`. Two keys join `sending_policy`
(2.2): `email_target` (default `55`) and `email_range` (default `{"min":50,"max":60}`). A row written
before 2.1 has `sent_by_account_id IS NULL` and is simply not counted, so the day 2.1 is deployed
undercounts once; no backfill (a name match could credit the wrong person).

### Server
New file `server/daily-progress.ts`.

**Count.** For one account and the workspace day `[from, to)` (ISO strings from
`dayStartIsoInTimeZone` in the policy timezone):
```sql
SELECT COUNT(*) AS sent FROM email_messages
WHERE sent_by_account_id=:account AND status='SENT' AND kind='outreach'
  AND created_at>=:from AND created_at<:to
```
It covers the composer's emails and funnel messages the person enrolled (the worker sends them as
`job.created_by`, so 2.1 passes `job.account_id` to `outreach.send`). Replies are `kind='reply'` and
not counted. The same query grouped by `sent_by_account_id` feeds the Manager's table in one
statement (no per-person loop, the rule `server/team-activity.ts:57` follows).

**Capacity.** From 2.2's functions, for the person's own mailboxes only (`owner_id = account`,
`active=1`, not paused, no failing DNS state): `capacity = Σ effective_cap`,
`mailboxes_ready = count`, `mailboxes_paused = count paused`. `shortfall = max(0, email_target −
capacity)`. Shared mailboxes are not counted toward anyone's capacity.

**Routes**
| Method and path | Who | Answers |
|---|---|---|
| `GET /api/me/daily-progress` | admin, researcher | 200 `{date, timezone, emails_sent, target, range:{min,max}, state:'behind'\|'on_track'\|'done', capacity, mailboxes_ready, mailboxes_paused, shortfall}`; Sales answers 403 (Sales sends no outreach, plan §3.2) |
| `GET /api/admin/daily-progress` | admin | 200 `{date, timezone, target, range, rows:[{account_id, name, emails_sent, capacity, mailboxes_ready, mailboxes_paused, shortfall}]}` for every active `researcher`; 403 otherwise |
| `GET` and `PUT /api/settings/sending` (2.2) | read: any signed in; write: admin | `email_target` integer 10 to 200, `email_range.min <= email_target <= email_range.max`, else 400; stale `revision` 409; audited |

`state`: `done` at `emails_sent >= range.min`, `on_track` at 60% of the target or more by the
workspace's working-day progress is **not** computed (no clock-based pacing in this task), so the
state is only `done` (at or above the range minimum) or `behind`; the UI adds no urgency beyond the
bar. (The `on_track` value is reserved and never returned; drop it from the type if unused.)

### UI
- Today for a BDA and for a Manager (task 1.10): the day cell **Emails today** `18 of 55`, caption
  `Target 50 to 60 a day`, a bar at `emails_sent / target`; under it, when `shortfall > 0`:
  `Your mailboxes allow 45 today. The target needs one more mailbox.`; when `mailboxes_paused > 0`:
  `1 of your mailboxes is paused.` linking to Settings, Mailboxes.
- The Manager's table "Business development today": a column `Emails` with `d of 55` and the bar,
  one row per BDA, from `GET /api/admin/daily-progress`.
- Settings, Mailboxes, "Sending rules" (2.2): "Daily emails per BDA" (55) and the range (50 to 60).

### Access rules
A BDA reads only their own progress; the all-BDA table is Manager only. The numbers contain no
recipient or lead data. The target is a goal, never a limit: the mailbox caps of 2.2 are the only
limits, and the target does not raise or lower any cap.

## Tests (write these first)
New `tests/daily-target.test.ts`.
1. Counts only `SENT`, `kind='outreach'`, the account's own id, inside the workspace day; a reply, a
   FAILED send, another person's send and yesterday's send are excluded.
2. Day boundary in `Asia/Dubai` at 23:59 and 00:01 with the process in UTC.
3. Two accounts with the same display name are counted separately.
4. A funnel message sent by the worker is credited to the enrolling account, not the Manager who
   started the funnel.
5. Capacity sums only the person's own active, unpaused, non-failing mailboxes at their effective
   caps; a warming mailbox counts its ramp cap; a shared mailbox counts for nobody; `shortfall` is
   right at 2 x 25 = 50 against a target of 55.
6. `GET /me/daily-progress`: researcher 200 (own numbers), Sales 403; `GET /admin/daily-progress`:
   researcher 403, admin 200 with one row per active researcher and none for a removed account.
7. Changing the target to 60 is reflected at once; `email_target: 5` and a range that excludes the
   target answer 400.
8. The all-BDA query is one statement (assert with a statement counter or by reading the SQL).

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] Today (1.10) shows `18 of 55` and the capacity line for a BDA, and the per-BDA table for a Manager.
- [ ] A BDA cannot read another BDA's numbers.
- [ ] Counting is by account id, never by name.

## Out of scope
Calls and interested-company targets (1.10 and Phase 3's scorecard); pacing alerts during the day;
a different target per person; emailing a reminder.

## Open questions
1. **One target or a range as the goal.** The mock-up shows `of 55` and "Target 50 to 60". This task
   treats 55 as the target and 50 as "done". Is the goal 55, or any number from 50 to 60?
2. **A target per person.** One value for all BDAs now. If Shahmin and Asma will have different
   targets, add an optional per-account override in Settings, Team.
3. **Weekends and leave.** The target applies every day. Skip Saturday and Sunday (the funnel
   worker already skips them, `skip_weekends` default on)? A Manager's note per BDA for leave?
