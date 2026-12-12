# Task 3.6: Weekly scorecard by lane, brand and channel

**Phase:** 3 · **Depends on:** 3.1 (lane and channel on a company), 1.2 (stage events), 1.7 (`leads.brand_id`), 1.8 (`sales_handoffs`), 1.9 (`sales_calls`, `deals`) · **Size:** M (2–3 days)
**Implementer:** agy, then Claude reviews every SQL statement against the table below
**Plan:** [plan.md](../plan.md) §5 Phase 3 row 3.6 and the Phase 3 gate (reply rate 4% or more); decision P3-8

## Why
The Monday review needs one table: how many companies we reached, how many replied, how many
said yes, how many calls and offers, how many wins, and how clean our sending was, for this week
and the last five, split by lane, brand or channel. It is also how the Phase 3 gate (reply rate
4%) is measured.

## What exists today
- `GET /api/projects/:projectId/analytics/conversion` (`server/analytics.ts:477-480`) is a
  **cumulative** funnel: no date range (`:157-180`), it reads `leads.status` and
  `outreach_status` (`:210-231`, "interested" is `outreach_status='INTERESTED'` or a call outcome),
  and it drops archived leads (`:178`). Plan §3.1 makes the **stage** the one value people read,
  so the scorecard must not reuse it.
- Weeks and time zones: `tzSchema` (`server/lead-filters.ts:59`), `calendarDayInTimeZone` and
  `dayStartIsoInTimeZone` (`shared/lead-filters.ts:406`, `:422`), used by `resolveRange`
  (`server/team-activity.ts:25-47`). All timestamps in the database are `new Date().toISOString()`
  (`server/database.ts:35`), so ISO strings compare correctly as text.
- Facts and their tables (all verified):
  - A sent email: `email_messages` row with `status='SENT'`, `created_at` (updated in place from
    the pending row, `server/outreach.ts:136-160`). Composer, funnels and sequences all go through
    `outreach.send`, so this is the one record of "sent".
  - A reply: `incoming_messages` with `lead_id`, `received_at`, `reply_category`
    (`server/workspace-schema.ts:6-17`; category column added at `server/mailbox-schema.ts:48`;
    values in `shared/mailbox.ts:15-23`). `OUT_OF_OFFICE` is not a reply
    (`server/analytics.ts:172,226`).
  - A bounce: `email_bounces` (`server/email-schema.ts:27-33`) with `project_id`, `lead_id`,
    `created_at`.
  - A stage move: `lead_status_events` (`server/crm-schema.ts:19-26`) with `to_status`,
    `created_at`. Stage keys: task 1.2, `shared/stages.ts`: NEW, ASSIGNED, QUALIFIED, NOT_A_FIT,
    CONTACTED, REPLIED, AUDIT_SENT, CALL_BOOKED, PROPOSAL, WON, LOST, LATER.
  - A hand-off to Sales ("positive reply"): `sales_handoffs.given_at`, one row per company
    (task 1.8). Rows with `source='BEFORE_V2'` come from the migration.
  - Calls with Sales: `sales_calls` (`created_at`, `status`, `result`, `closed_at`, task 1.9).
  - Deals: `deals` (`outcome`, `monthly_value`, `created_at`, task 1.9).
  - Brand of a company: `leads.brand_id` (task 1.7); lane and channel: `leads.lane`,
    `leads.channel` (task 3.1).
- No scorecard code, no weekly buckets, and no targets setting exist.
- Mock-up: the strip and the 6-week table (`IMT-prototype.html:12345-12439`), data `scorecard`
  (`:5397-5415`: New contacts, Reply rate, Positive replies, Audits sent, Calls booked, Proposals,
  Bounce rate), the Today one-line version (`:10206-10233`), the toggle "Open scorecard" and the
  "Monday review scorecard" panel (`:12320-12409`). Lane and owner filters sit in the header
  (`:12334-12342`).

## What changes

### Data
Indexes only (additive, idempotent, in `server/campaign-schema.ts` or a new
`server/scorecard-schema.ts`). No table, no column, so nothing here touches `call_logs`,
`funnel_enrollments`, `signals` or `signal_queries`.

```sql
CREATE INDEX IF NOT EXISTS email_messages_sent_at
  ON email_messages(project_id, created_at) WHERE status='SENT';
CREATE INDEX IF NOT EXISTS incoming_received
  ON incoming_messages(project_id, received_at) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS status_events_to
  ON lead_status_events(project_id, to_status, created_at);
CREATE INDEX IF NOT EXISTS email_bounces_project_at
  ON email_bounces(project_id, created_at);
CREATE INDEX IF NOT EXISTS sales_calls_created ON sales_calls(project_id, created_at);
CREATE INDEX IF NOT EXISTS sales_calls_closed ON sales_calls(project_id, closed_at) WHERE status='DONE';
CREATE INDEX IF NOT EXISTS handoffs_given ON sales_handoffs(project_id, given_at);
```

Setting `scorecard_targets` in `settings` (JSON, defaults from the mock-up, editable by the
Manager):
`{"contacts":120,"reply_rate":4,"positive":10,"audits":10,"calls_booked":6,"proposals":3,"wins":1,"bounce_rate":2}`.
`reply_rate` defaults to **4** (the Phase 3 gate), not the mock-up's 5. Bounce rate is
"lower is better".

### Server
New file `server/scorecard.ts`, `installScorecard(app, { db, getProject })`, installed after
`installAnalytics` (`server/app.ts:568`).

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/scorecard?week=YYYY-MM-DD&weeks=6&by=lane&tz=Asia/Dubai` | any member of the project | 200; 400 bad date, `weeks` outside 1–8, `by` not one of `none`, `lane`, `brand`, `channel`, bad `tz`; 404 non-member or unknown project |
| `GET /api/settings/scorecard-targets` | any signed-in account | 200 |
| `PUT /api/settings/scorecard-targets` | Manager | 200; 400 value out of range or unknown key; 403 |

Parameters: `week` is any day in the newest week wanted (default today); the week runs from
Monday 00:00 to the next Monday 00:00 **in `tz`** (default `Asia/Dubai`), turned into two ISO
instants with `dayStartIsoInTimeZone`. `weeks` (default 6) is how many weeks back to return,
newest first. `by` default `none`.

Response:
```json
{ "tz": "Asia/Dubai", "by": "lane", "targets": {…},
  "weeks": [ { "start": "2026-12-07", "end": "2026-12-14",
    "total": { "contacts": 142, "emails": 480, "replied": 21, "reply_rate": 4.4,
               "positive": 5, "audits": 7, "calls_booked": 6, "calls_held": 4,
               "proposals": 3, "wins": 1, "bounced": 6, "bounce_rate": 1.3 },
    "rows": [ { "key": "UAE SMEs", "contacts": 90, … }, { "key": "No lane", … } ] } ] }
```
Every number is a whole number except the two rates (one decimal, `null` when the denominator is
0, never `NaN`). `rows` has one entry per distinct dimension value present that week **plus
every configured lane, brand or channel**, plus "No lane" / "No brand yet" / "Not set", so
columns do not jump between weeks. `total` is computed by its own query, not by adding rows.

Dimension expression `DIM` (one string per `by`, chosen by a fixed switch, never built from
input):
- lane: `COALESCE(l.lane, 'No lane')`
- channel: `COALESCE(l.channel, 'Not set')`
- brand: `COALESCE(b.name, 'No brand yet')` with `LEFT JOIN brands b ON b.id = l.brand_id`
- none: `'All'`

**Every line, with its exact source.** `:p` is the project id, `:from` and `:to` the week's ISO
bounds (`>= :from AND < :to`). Each query joins `leads l ON l.id = x.lead_id AND l.project_id = :p`
so a row of another project can never count, and **archived companies are included**: a week's
history must not change when someone archives a company later (unlike `server/analytics.ts:178`).

1. **Contacts reached** (a company's first sent email falls in the week):
```sql
SELECT DIM AS k, COUNT(*) AS n
FROM (SELECT m.lead_id, MIN(m.created_at) AS first_at
        FROM email_messages m WHERE m.project_id=:p AND m.status='SENT' GROUP BY m.lead_id) f
JOIN leads l ON l.id=f.lead_id AND l.project_id=:p
[LEFT JOIN brands b ON b.id=l.brand_id]
WHERE f.first_at >= :from AND f.first_at < :to
GROUP BY k;
```
2. **Emails sent** (the denominator of the bounce rate):
```sql
SELECT DIM AS k, COUNT(*) AS n
FROM email_messages m JOIN leads l ON l.id=m.lead_id AND l.project_id=:p [LEFT JOIN brands b …]
WHERE m.project_id=:p AND m.status='SENT' AND m.created_at >= :from AND m.created_at < :to
GROUP BY k;
```
3. **Companies emailed** (the denominator of the reply rate): as 2 with `COUNT(DISTINCT m.lead_id)`.
4. **Companies that replied** (the numerator of the reply rate): a reply that is not out-of-office
   from a company we had emailed before the reply:
```sql
SELECT DIM AS k, COUNT(DISTINCT i.lead_id) AS n
FROM incoming_messages i JOIN leads l ON l.id=i.lead_id AND l.project_id=:p [LEFT JOIN brands b …]
WHERE i.project_id=:p AND i.received_at >= :from AND i.received_at < :to
  AND i.reply_category <> 'OUT_OF_OFFICE'
  AND EXISTS (SELECT 1 FROM email_messages m WHERE m.project_id=:p AND m.lead_id=i.lead_id
              AND m.status='SENT' AND m.created_at < i.received_at)
GROUP BY k;
```
   **Reply rate** = line 4 ÷ line 3 × 100. (Replies this week over companies emailed this week;
   see Open question 1.)
5. **Positive replies** (given to Sales this week, not counting the migration):
```sql
SELECT DIM AS k, COUNT(*) AS n
FROM sales_handoffs h JOIN leads l ON l.id=h.lead_id AND l.project_id=:p [LEFT JOIN brands b …]
WHERE h.project_id=:p AND h.source <> 'BEFORE_V2'
  AND h.given_at >= :from AND h.given_at < :to
GROUP BY k;
```
6. **Stage lines**: Audits sent (`AUDIT_SENT`), Proposals (`PROPOSAL`), Wins (`WON`), Calls booked
   (`CALL_BOOKED`) share one query with a different `:stage`, counting a company once per week:
```sql
SELECT DIM AS k, COUNT(DISTINCT e.lead_id) AS n
FROM lead_status_events e JOIN leads l ON l.id=e.lead_id AND l.project_id=:p [LEFT JOIN brands b …]
WHERE e.project_id=:p AND e.to_status=:stage
  AND e.created_at >= :from AND e.created_at < :to
  AND e.created_at >= :stages_live_since
GROUP BY k;
```
   `:stages_live_since` is the time of the one-time stage migration (task 1.2's meta row), so the
   migration's own moves never count as work done in a week.
7. **Calls held** (a Sales call finished with someone on the line):
```sql
SELECT DIM AS k, COUNT(*) AS n
FROM sales_calls c JOIN leads l ON l.id=c.lead_id AND l.project_id=:p [LEFT JOIN brands b …]
WHERE c.project_id=:p AND c.status='DONE' AND c.result <> 'NO_ANSWER'
  AND c.closed_at >= :from AND c.closed_at < :to
GROUP BY k;
```
8. **Bounced**: 
```sql
SELECT DIM AS k, COUNT(*) AS n
FROM email_bounces x JOIN leads l ON l.id=x.lead_id AND l.project_id=:p [LEFT JOIN brands b …]
WHERE x.project_id=:p AND x.created_at >= :from AND x.created_at < :to
GROUP BY k;
```
   **Bounce rate** = line 8 ÷ line 2 × 100. A bounce whose lead was deleted (`lead_id` NULL after
   project history is detached) is not counted in a row, and is counted in no total either.

Not in this task: revenue added and lost (task 5.3 reads `deals.monthly_value`), posts and videos
(Phase 4).

Rules:
- The 6-week history runs the same statements once per week (at most 8 weeks, 11 statements, all
  indexed): at most 88 reads. The route is read-only and writes nothing.
- A `tz` outside `tzSchema` is 400; a week crossing a daylight change still gives two correct
  instants (`dayStartIsoInTimeZone`).
- The route returns no personal data: no company names, no emails, only counts.

### UI
Files: `src/Scorecard.tsx`, `src/Scorecard.css`; `src/Pipeline*.tsx` (1.x Pipeline page) gets the
strip and toggle; `src/Today*.tsx` (task 1.10) gets the one-line version; `src/Settings.tsx` gets
a "Weekly targets" panel for the Manager. Mock-up: `:12345-12439`, `:10206-10233`.
- Strip above the Pipeline board: Contacts this week, Positive replies, Calls held, Proposals
  out, each with "Target n". Button "Open scorecard" shows the table.
- "Monday review scorecard": the last 6 weeks as rows with columns New contacts, Reply rate,
  Positive replies, Audits sent, Calls booked, Proposals, Wins, Bounce rate; a value that meets
  its target shows a tick, one under it shows plain, a bounce rate above target shows the warning
  chip. A segmented control "All / By lane / By brand / By channel" switches `by`; with one chosen,
  a row opens to show the split for that week. "No lane", "No brand yet" and "Not set" rows are
  shown last and in muted text.
- A line is never shown as 0% when its denominator is 0: show "–".
- Today: "This week: 142 contacts, 4.4% replies, 5 positive" with a link "Open scorecard".
- Everyone in the project reads it; only the Manager sees "Edit targets".

### Access rules
- Read: every member of the project (Pipeline is visible to Sales, plan §3.2). Per-person
  figures stay in the Manager's Team activity (`/api/admin/team-activity`).
- Write: only the Manager changes targets.
- Invariant to add to `AGENTS.md`: "The weekly scorecard (server/scorecard.ts) counts from
  events, never from the cumulative funnel: first sent emails, non-out-of-office replies,
  hand-offs, stage moves after the stage migration, finished Sales calls and bounces, each for
  one Monday-to-Monday week in a stated time zone, and keeps archived companies. It returns
  counts only."

## Tests (write these first)
`tests/scorecard.test.ts` (`createApp` fixture, `noAi`; fixtures insert rows directly with chosen
timestamps; two projects; lanes, channels and two brands).
1. Indexes exist; installing twice changes nothing; no table or column was added; the schema of
   `call_logs`, `funnel_enrollments`, `signals` and `signal_queries` is byte-identical before and
   after installing.
2. Week bounds: `week=2026-12-09` with `tz=Asia/Dubai` gives start 2026-12-07; an email at
   `2026-12-06T20:30:00Z` (00:30 Dubai Monday) is in that week and one at `2026-12-06T19:59:59Z`
   is in the week before; a `tz` of `America/New_York` shifts the bounds; a bad `tz` and a bad
   `week` give 400; `weeks=0` and `weeks=9` give 400.
3. Contacts: a company emailed twice in the week counts once; one first emailed last week and again
   this week counts in last week only; FAILED, BLOCKED and pending rows never count; a company in
   another project never counts.
4. Emails sent and companies emailed: counts match the fixture; FAILED excluded.
5. Reply rate: out-of-office excluded; a reply from a company never emailed before it is excluded;
   two replies from one company count once; rate = replied ÷ emailed to one decimal; `null` (not
   0 and not NaN) with no emails.
6. Positive replies: a hand-off in the week counts; `BEFORE_V2` never counts; a hand-off in
   another week does not.
7. Stage lines: Audits sent, Calls booked, Proposals and Wins count one company once per week even
   with two events; events before `:stages_live_since` are ignored; a Won then Lost move counts
   the Won in its week and does not remove it.
8. Calls held: `DONE` with result `OFFER` or `WON` counts; `NO_ANSWER`, `SCHEDULED`, `MOVED` and
   `CANCELLED` do not; uses `closed_at`.
9. Bounce rate: bounces ÷ emails sent; a bounce with no lead is in no row and no total.
10. Dimensions: for each of lane, brand and channel, a row per value present plus the configured
    values with zeros, plus the "No …" row; the rows' counts add up to the total for every count
    line (not for the rates); `by=none` gives one row "All"; the dimension string cannot be
    injected (`by=lane;DROP` is 400).
11. Archived companies are counted; archiving one after the week changes no past number.
12. Access: member researcher and sales 200; non-member 404; another project's id 404; no session
    401; the response contains no company name, email or note.
13. Targets: default values; Manager PUT 200; researcher and sales 403; unknown key and a negative
    value 400; the response carries the targets.
14. Isolation: two projects with identical data return their own numbers; deleting a project does
    not change the other's.
15. Performance guard: a fixture of 20,000 emails and 5,000 companies answers `weeks=8&by=lane`
    in under 2 seconds on the test machine and `EXPLAIN QUERY PLAN` for lines 1, 2 and 4 uses the
    new indexes.
16. UI (render test or browser preview): "-" for a null rate, tick on a met target, warning chip
    on a bounce rate above target, segmented control changes the request.

## Acceptance
- [ ] Each line reads the table named above and nothing else.
- [ ] A week is Monday to Monday in the stated time zone.
- [ ] The Phase 3 gate number (reply rate) is visible, with its target of 4%.
- [ ] Past weeks never change when a company is archived.
- [ ] The migration's stage moves do not appear as work.
- [ ] No new table or column; no change to `call_logs`, `funnel_enrollments`, `signals` or
  `signal_queries`.
- [ ] Tests 1 to 16 pass; `npm test` and `npm run build` pass.
- [ ] The `AGENTS.md` invariant above is added.

## Out of scope
Revenue added and lost (task 5.3). Per-person counts (Team activity). Posts and videos (Phase 4).
Mailbox-level bounce rate and the 2% pause (task 2.3). Export to CSV (add with the CSV helper
`shared/csv.ts` if Sageer asks).

## Open questions
1. **Reply-rate definition.** Replies this week over companies emailed this week is simple but
   mixes weeks (a reply to last week's email counts now). The alternative is a cohort: of the
   companies first emailed in the week, how many replied within 14 days. The cohort is fairer
   for the gate but is not final until two weeks later. Which does Sageer want for the 4% gate?
2. **Calls held** here means a finished Sales call that was not "no answer". A BDA's Day 2 call
   (`call_logs`) is not counted. Should it be a separate line "BDA calls"?
3. **`:stages_live_since`** needs one stable timestamp from task 1.2's migration (its meta key).
   If 1.2 stores none, this task adds a meta key `stages_live_at` set by that migration.
4. Lane spelling and the channel list are decisions P3-2 and task 3.1's Open question 1.
5. Companies with no lane, brand or channel will be most of the early data. Should the Manager
   get a bulk "set lane" action on the Companies list before the scorecard is useful? Task 3.1
   adds the per-company edit only.
