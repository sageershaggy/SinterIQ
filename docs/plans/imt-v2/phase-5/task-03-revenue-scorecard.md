# Task 5.3: Revenue added and lost in the scorecard, from deals

**Phase:** 5 · **Depends on:** 1.9 (deals), 1.2 (stage events), 3.6 (the weekly scorecard) · **Size:** M (2–3 days)
**Implementer:** agy builds it; Claude reviews the SQL and the role rule (money data)
**Plan:** [plan.md](../plan.md) §5 Phase 5, task 5.3

## Why
The Monday review needs one number: how much monthly revenue was added this week and month, and how
much was lost. Afterwards the scorecard shows "Monthly revenue added" and "Monthly revenue lost" by
week, and the Manager can open the deals behind each figure.

## What exists today
- **Deals** (task 1.9, [phase-1/task-09-sales-leads.md](../phase-1/task-09-sales-leads.md)): table
  `deals (project_id, lead_id, outcome 'WON'|'LOST', plan, setup_fee, monthly_value, minimum_term_months,
  currency, lost_reason, created_at, updated_at, UNIQUE(project_id, lead_id))`. A Won deal needs a plan
  and a monthly value; **a Lost deal needs only a reason, so its `monthly_value` may be NULL**.
  Currencies come from the setting `deal_currencies` (USD, AED, EUR, GBP).
- **When a deal closed** is not a column on `deals`; the stage move is: `lead_status_events`
  (`server/crm-schema.ts:22-30`, index `lead_status_events_lead (project_id, lead_id, id DESC)` at `:31`),
  with stage keys in `to_status` after 1.2.
- **The mock-up** sums the monthly value of every Won, non-archived company into one dark cell,
  "Monthly revenue added / Won recurring per month" (`computeMonthlyRevenue`, `IMT-prototype.html:5911`;
  cell at `:12542`). It is a running total, not a per-period figure, and has no "lost".
- **The scorecard** (3.6, `server/scorecard.ts`, `GET /api/projects/:projectId/scorecard`) reads stage
  events by week, never the cumulative funnel (Phase 3 README, "AGENTS.md lines"). The existing
  cumulative funnel is `server/analytics.ts:477` and is not used here.
- **Weeks and zone**: Monday to Sunday, `workspace_time_zone` (4.3) falling back to
  `sales_working_hours.time_zone` (1.9); helpers `calendarDayInTimeZone`, `dayStartIsoInTimeZone`
  (`shared/lead-filters.ts:406-445`).
- **No currency conversion exists anywhere.**

## What changes

### Data
Only an index, additive, in `installCrmSchema` (`server/crm-schema.ts:20`) or the 1.2 installer:
```sql
CREATE INDEX IF NOT EXISTS lead_status_events_to
  ON lead_status_events(project_id, to_status, created_at);
```
No new table. Revenue is always computed from `deals` and `lead_status_events`, never stored, so it
cannot disagree with the deal a Sales person edits.

### Server
New `server/revenue.ts` (imported by `server/scorecard.ts`):
- `revenueBetween(db, projectId, fromIso, toIso)`, one grouped query:
  ```sql
  SELECT d.currency, d.outcome,
         COUNT(*)                                  AS deals,
         COALESCE(SUM(d.monthly_value), 0)         AS monthly_value,
         COALESCE(SUM(d.setup_fee), 0)             AS setup_fee,
         SUM(CASE WHEN d.monthly_value IS NULL THEN 1 ELSE 0 END) AS without_value
  FROM deals d
  JOIN lead_status_events e
    ON e.id = (SELECT MAX(s.id) FROM lead_status_events s
               WHERE s.project_id = d.project_id AND s.lead_id = d.lead_id AND s.to_status = d.outcome)
  WHERE d.project_id = ?
    AND e.created_at >= ? AND e.created_at < ?
    AND (SELECT s2.to_status FROM lead_status_events s2
         WHERE s2.project_id = d.project_id AND s2.lead_id = d.lead_id
         ORDER BY s2.id DESC LIMIT 1) = d.outcome       -- the company is still in that stage
  GROUP BY d.currency, d.outcome;
  ```
  The period is decided by the **latest move into the deal's outcome stage**, not by `deals.created_at`
  (a deal can be edited later). A deal whose company went back to an earlier stage, or from Won to Lost,
  counts only under its current outcome. Archived companies **are** counted (the mock-up leaves them
  out; a closed company is often archived and its revenue is real).
- `recurringNow(db, projectId)`: the sum of `monthly_value` of deals with `outcome='WON'` whose company
  is currently in stage `WON`, per currency (the mock-up's running total).
- Money is **never added across currencies**. Every figure is `{ currency, amount }[]`.
- `dealsBetween(db, projectId, fromIso, toIso, outcome, limit=200)`: the rows behind a figure
  (`lead_id`, company name, plan, `monthly_value`, `currency`, closed time).
- **Scorecard**: 3.6's response gains, per week row and for the month-to-date strip,
  `revenue_added: Money[]`, `revenue_lost: Money[]`, `lost_without_value: number`, and one top-level
  `recurring_now: Money[]`. The weeks and month boundaries use the same range helper as 3.6.
- **Route**: `GET /api/projects/:projectId/revenue/deals?from=YYYY-MM-DD&to=YYYY-MM-DD&outcome=WON|LOST&tz=`
  - Who: Manager and Sales (project members). `researcher` (BDA): **403**, because the deal values are
    compensation-sensitive and BDAs do not work on deals (1.9 gives BDA no deal access either).
  - Answers: 200 `{ from, to, outcome, deals:[...], totals: Money[] }`; 400 bad dates, `from > to`, a range
    over 370 days, or an unknown outcome; 404 for a project the caller cannot reach; 403 for researcher.
  - The scorecard response itself returns the revenue block to Manager and Sales and **omits it** for
    BDA (the cells show "Not shown" in the UI).
- No audit rows (read only). No AI.

### UI
`src/Scorecard.tsx` (3.6): the dark cell "Monthly revenue added" shows this month's added revenue
(primary currency first; others on a second line such as "+ AED 4,000"), with the sub line "Lost this
month: USD 500" and "Recurring now: USD 6,500". The six-week table gains two columns, "Revenue
added" and "Revenue lost". Clicking a figure opens a drawer listing the deals behind it (company,
plan, monthly value, date) from `/revenue/deals`. A lost deal without a value shows "No value
recorded" and the count appears under the figure: "2 lost deals have no value". BDA sees none of this.
Mock-up: scorecard strip (`IMT-prototype.html:12542-12548`). Search for `Monthly revenue added`.

### Access rules
- Manager and Sales see revenue; BDA does not. Server-enforced on both routes.
- Invariant for `AGENTS.md`: "Revenue is computed from deals and the stage history, per currency, never
  stored or converted, and is not visible to the BDA role."

## Tests (write these first)
In `tests/revenue.test.ts` (direct inserts into `deals` and `lead_status_events`, a fixed clock):
1. Two Won deals in one week (USD 1,500 and USD 1,000) and one Lost with USD 700: `revenue_added`
   `[{USD,2500}]`, `revenue_lost` `[{USD,700}]`.
2. A Lost deal with NULL monthly value: `revenue_lost` has no amount from it and `lost_without_value=1`.
3. Currencies stay apart: one USD and one AED deal give two entries, never a sum.
4. Period edge: a Won event at `2026-12-13T20:30Z` falls in the Dubai week starting `2026-12-07` or
   `2026-12-14` according to the zone (the UTC date is still the 13th; Dubai is already the 14th).
5. A company Won in week 1 and moved to Lost in week 2: week 1 shows nothing for it (not in that stage
   now); week 2 shows it under lost.
6. A deal edited on a later day does not move between weeks (the period follows the stage event).
7. A company moved back from WON to PROPOSAL is not in `recurring_now` or in any Won figure.
8. `recurring_now` equals the sum of Won monthly values of companies in stage WON (and the mock-up's
   running total for the same data).
9. Archived Won company is counted.
10. Another project's deals are never included (two projects, same lead ids).
11. Roles: researcher 403 on `/revenue/deals` and the scorecard has no revenue key; sales 200 on its
    project and 404 on one it is not assigned to; admin 200.
12. Validation: `outcome=OTHER`, `from > to`, a 400-day range, `from=2026-02-30` → 400.
13. Query count: the scorecard adds one revenue query per call, not one per week (spy on `db.prepare`).

## Acceptance
- [ ] The scorecard shows revenue added and lost per week and per month, per currency.
- [ ] Every figure opens the deals behind it and the sum matches.
- [ ] A BDA can neither see nor request the figures.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Currency conversion, setup-fee revenue in the headline cell (returned in the drill-down only),
  churn and renewals, commissions, invoicing (plan §8).

## Open questions
1. A Lost deal without a value contributes nothing to "revenue lost". Should the Lost dialog (1.9)
   ask for the expected monthly value so the number means something?
2. Convert to one currency with a fixed rate set by the Manager, or keep per-currency lines?
3. Should the Sales role see revenue for all projects it can reach (this task) or only deals it closed?
4. Include setup fees in "added" as a one-off line, or monthly value only (this task)?
