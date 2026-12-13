# Task 2.2: A daily cap per mailbox, rotation and warm-up

**Phase:** 2 · **Depends on:** 2.1 · **Size:** M (2–3 days)
**Implementer:** Claude (it changes the send path and the funnel worker)
**Plan:** [plan.md](../plan.md) §5 Phase 2 task 2.2, §7 risk "Mailboxes not warm when Phase 2 lands", D8, D9

## Why
Step 5 sends 50 to 60 emails a day per BDA without burning a domain. After this task no mailbox
sends more than its limit in a day, new mailboxes start low and rise weekly, and the work is spread
across the BDA's healthy mailboxes.

## What exists today
- **No limit.** Nothing counts sends per mailbox or per day. The only pacing is one funnel message
  per minute per project: `meta` key `funnel_last_tick:<projectId>` (`server/funnels.ts:1573-1597`,
  `AGENTS.md:44`). The three-email recipient limit is workspace-wide and unrelated
  (`server/outreach.ts:25-37`, `:71-88`).
- **The worker sends one message per tick.** `selected ... ORDER BY e.next_send_at,e.id LIMIT 1`
  (`server/funnels.ts:1599-1606`) and `server.ts:55-78` calls `funnels.tick()` once per 60 s. So the
  real ceiling is **one send a minute for the whole workspace**, not "per project" as `AGENTS.md:44`
  says. 100 contacts a day is about 200 sends (Day 1 plus Day 4), well under the 540 minutes of a
  9-hour day, so the ceiling is enough, but the invariant text should say what is true.
- **The send ledger.** `email_deliveries` has `started_at INTEGER` (epoch ms) and a status of
  `SENDING/SENT/FAILED/UNKNOWN/BLOCKED` (`server/outreach-schema.ts:33-43`). 2.1 adds `mailbox_id`
  to it. A `SENDING` row is reserved in `outreach.send` (`server/outreach.ts:166-206`).
- **No workspace timezone.** The only timezone handling is a per-request `tz` query parameter:
  `tzSchema` (`server/lead-filters.ts:59-72`), used by `server/team-activity.ts:26-45`, with
  `calendarDayInTimeZone` and `dayStartIsoInTimeZone` in `shared/lead-filters.ts:406-433`.
  `parseTimeZone` is `shared/lead-filters.ts:327`. `server/funnels.ts` schedules by the recipient
  country (`scheduleNextSend`, `shared/schedule.ts`), which is a different thing.
- **Workspace settings** live in the `settings` key/value table (`server/database.ts:66`); admin
  routes follow `server/api-usage.ts:214-240` (`adminOnly`, `audit(db, null, ...)`).
- **Mock-up:** `docs/design/imt-prototype/IMT-prototype.html` — mailbox rows carry `warmup:
  'Warming, day 9 of 21'`, `dailyCap`, `sentToday` (seed near line 5538); the cap stepper runs 10 to
  50 in steps of 5 (section `activeSection === 'mailboxes'`); `getHealthyMailboxes()` at line 5808.

## What changes

### Data
Columns on `mailboxes` (added in `installMailboxesSchema`, same helper as 2.1):
```sql
ALTER TABLE mailboxes ADD COLUMN daily_cap INTEGER NOT NULL DEFAULT 25;          -- target cap once warm, 10..50
ALTER TABLE mailboxes ADD COLUMN warmup_started_on TEXT NOT NULL DEFAULT '';     -- 'YYYY-MM-DD' in workspace tz; '' = already warm
```
Existing migrated mailbox #1 gets `daily_cap=25` (the strategy's default,
`docs/strategy/2026-12-12-growth-strategy-gap-plan.md` line 265) and `warmup_started_on=''`.
Nothing is stored for "sent today": it is counted from the ledger, so it cannot drift.

New workspace setting, `settings` key `sending_policy`, JSON, one file `server/sending-policy.ts`:
```json
{ "revision": 1, "timezone": "Asia/Dubai", "warmup_days": 21,
  "warmup_ramp": [ {"week":1,"cap":10}, {"week":2,"cap":15}, {"week":3,"cap":20} ],
  "default_daily_cap": 25 }
```
`readSendingPolicy(db)` returns the stored value merged over these defaults, so a missing key is
safe. 2.3, 2.7 and 2.8 add their own keys to the same object.

### Server
**Counting (the one rule).** `sentToday(db, mailboxId, nowMs, tz)`:
```sql
SELECT COUNT(*) FROM email_deliveries
WHERE mailbox_id=? AND status IN ('SENDING','SENT','UNKNOWN') AND started_at>=? AND started_at<?
```
bounds are `Date.parse(dayStartIsoInTimeZone(y,m,d,tz,0))` and `...(y,m,d,tz,1)` for the workspace
day (`calendarDayInTimeZone(nowMs, tz)` gives y-m-d). `SENDING` and `UNKNOWN` count because an
uncertain delivery may have gone out (`AGENTS.md:44`). `FAILED` and `BLOCKED` do not. Replies count
in the number (a mailbox that answers 30 replies is busy) but are **never refused** by the cap.

**Effective cap.** `effectiveCap(mailbox, policy, nowMs)`:
- `warmup_started_on=''` → `daily_cap`.
- otherwise day `d = (today − warmup_started_on) + 1`; `d > policy.warmup_days` → `daily_cap`;
  else `min(daily_cap, ramp.cap for ceil(d/7))`, using the last ramp entry for later weeks.
- A `warmup_started_on` in the future answers 0 (not started) and is rejected on save (400).
- `warmup.label`: `Ready`, or `Warming, day 9 of 21`.

**Rotation inside `pickMailbox`** (replaces "lowest id" from 2.1, same tiers):
1. Drop candidates with `sent_today >= effective_cap`.
2. Within a tier, order by `sent_today * 1.0 / effective_cap ASC, id ASC` so mailboxes fill evenly.
3. No candidate under its cap → 409 `All <Brand> mailboxes reached today's limit. They reset at midnight (Dubai time).`
   For `kind:'reply'` the cap is skipped.

**Where the cap is enforced (twice, on purpose).**
- `pickMailbox` picks the mailbox. The funnel worker and the composer both use it.
- `outreach.send`'s reservation transaction (`server/outreach.ts:166-182`) re-counts and answers
  409 `This mailbox reached today's limit (25).` for `kind:'outreach'`, because a composer send and
  the worker can interleave. `send()` gets a `kind` option (default `'outreach'`; the reply path in
  `server/compose.ts:332-345` passes `'reply'`).

**Funnel worker** (`server/funnels.ts:1583-1606`). Selecting one job per tick becomes: read up to 200
due candidates `ORDER BY e.next_send_at, e.id`, and for each call `pickMailbox` (using the
enrollment's `account_id`, the lead's `brand_id` or, if empty, the suggestion from 2.4, and
`pinnedMailboxId = e.mailbox_id`). The first candidate that resolves wins; its `mailbox_id` is
written to the enrollment on its first send (`UPDATE funnel_enrollments SET mailbox_id=? WHERE id=?
AND mailbox_id IS NULL`). A due job with no sendable mailbox is **left QUEUED and untouched** (not
BLOCKED): it is simply not due for a send until a mailbox frees up, and the next day's count starts
at zero. The per-project pacing key stays; `AGENTS.md:44` is reworded to say the worker sends one
message a minute across the workspace.

**Routes.**
| Method and path | Who | Answers |
|---|---|---|
| `GET /api/settings/sending` | any signed-in role | 200 the policy (no secrets) |
| `PUT /api/settings/sending` | admin | 200; 400 invalid timezone (must be an IANA name, `parseTimeZone(...)?.kind==='iana'`), ramp not ascending or a cap outside 1..50; 409 stale `revision`; writes `audit(db, null, name, 'settings.sending_updated', ...)` |
| `PUT /api/projects/:projectId/mailboxes/:mailboxId` (2.1) | admin | gains `daily_cap` (integer 10..50, else 400) and `warmup_started_on` (`'YYYY-MM-DD'` not in the future, or `null` for "already warm") |
| `GET /api/projects/:projectId/mailboxes` and `GET /api/mailboxes` (2.1) | admin | each item gains `daily_cap`, `effective_cap`, `sent_today`, `warmup: {state:'warming'|'ready', day, of, label}` |

### UI
- Settings, Mailboxes (`src/Mailboxes` page from 2.1): columns **Warm-up**, **Daily cap**, **Sent
  today**, exactly as the mock-up table: chip `Ready` or `Warming, day 9 of 21`; a cap stepper that
  moves by 5 between 10 and 50; text `sent today 18 of 30` (`of` the **effective** cap). When warming,
  a small note under the stepper: `Target 30. Limited to 15 while warming.`
- Add and Edit mailbox dialog: "Starting daily cap (10 to 50)" and a choice "This mailbox is new,
  warm-up starts today" / "Already warmed outside the app" (the Phase 0.2 case, which sets
  `warmup_started_on` to `null`).
- A Manager-only "Sending rules" card on that page: Workspace timezone, warm-up length in days,
  the weekly ramp. Wording: "Mailboxes that are warming send no more than the weekly limit."
- Composer: when no mailbox has room the Send button is disabled with the 409 text.

### Access rules
- Only Managers change caps, warm-up dates and the sending rules. Everyone signed in can read the
  policy (the UI needs the timezone) but it holds no secret.
- Counting is server-side from the ledger; the browser never sends a count.
- **Reword `AGENTS.md:44`:** "...Pace due messages to one a minute across the workspace (meta key
  `funnel_last_tick:<projectId>` still spaces a project's sends). A mailbox never sends more outreach
  in its workspace day than its effective cap; replies are not refused by the cap."

## Tests (write these first)
`tests/sending-policy.test.ts` (new); the worker cases go in `tests/funnels.test.ts`.
1. `effectiveCap`: warm date today → week-1 cap; day 8 → week-2; day 15 → week-3; day 22 and `''` →
   `daily_cap`; cap never above `daily_cap`; a future date is rejected with 400.
2. Day boundary: with timezone `Asia/Dubai`, a send at 23:30 Dubai counts for that day and one at
   00:30 Dubai for the next, whatever the server's own zone (set `TZ=UTC` in the test).
3. `sentToday` counts SENDING, SENT, UNKNOWN and ignores FAILED and BLOCKED.
4. `pickMailbox` skips a mailbox at its cap and picks the one with the lowest `sent/cap`; ties
   break by id; a reply ignores the cap.
5. All mailboxes at cap → composer send answers 409 with the day-limit text; nothing is written to
   `email_deliveries`.
6. A race: reserve the last slot, then call `outreach.send` again for the same mailbox → 409.
7. Worker: 3 due jobs, mailbox A at its cap and B free → the job runs on B; with both at cap the
   jobs stay `QUEUED` with unchanged `next_send_at`; after advancing the clock past midnight they send.
8. The enrollment's mailbox is pinned at the first send; the second step uses the same mailbox and,
   if it is at cap, waits rather than switching.
9. `PUT /api/settings/sending`: researcher 403, bad timezone `Mars/Base` 400, offset `+240` 400,
   stale revision 409, valid change audited.
10. `daily_cap` 9 and 51 answer 400.

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] No mailbox row in a test day ever exceeds its effective cap for outreach sends.
- [ ] Changing the timezone changes the day boundary without a restart.
- [ ] The Mailboxes page shows cap, warm-up label and `sent today n of cap` as in the mock-up.
- [ ] `AGENTS.md:44` is reworded in the same merge.

## Out of scope
DNS and bounce health (2.3); the BDA's daily target (2.7); automatically raising a cap with good
health (a Manager does it by hand); a "move this sequence to another mailbox" action.

## Open questions
1. **Workspace timezone.** The plan says "workspace timezone" but none exists. Proposed default
   `Asia/Dubai`. Confirm, since Sageer's team calls 9 am to 6 pm UAE time (plan §7).
2. **The warm-up ramp.** Defaults 10 / 15 / 20 by week over 21 days, then the mailbox's own cap
   (25 by default). The strategy says "20 to 30 each" once warm. Confirm the three numbers with
   whoever is warming the domains (Phase 0.2).
3. **A paused or full pinned mailbox.** A running sequence waits for its own mailbox; it is never
   moved to another, so a thread keeps one sender. If a mailbox stays paused for days the sequence
   stalls. Add a Manager action to move the queued sequences to another mailbox of the same brand?
4. **Throughput.** One send a minute workspace-wide is enough for 100 contacts a day. If volume
   doubles, send one message per ready mailbox per tick instead. Not needed for the Phase 2 gate.
