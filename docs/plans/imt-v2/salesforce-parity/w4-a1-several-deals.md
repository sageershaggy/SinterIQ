# W4-A1: Several deals per customer

Coder: given in the launch note. Starts after W2-A (CRM screens) is merged.
Read [rules-for-coders.md](rules-for-coders.md), README decision 8, AGENTS.md (revenue, forecast contract, stage rules) and
`server/deal-fields.ts`, `server/deal-fields-schema.ts`, `server/sales.ts`, `server/revenue.ts`, `server/pipeline-board.ts`,
`server/pipeline-summary.ts`, `src/DealFields.tsx`, `src/Forecast.tsx`, `src/Pipeline.tsx`.

## Files you own
`server/deal-fields.ts`, `server/deal-fields-schema.ts`, new `server/opportunities.ts` and `server/opportunities-schema.ts`,
`server/revenue.ts`, `server/pipeline-board.ts`, `server/pipeline-summary.ts`, `src/DealFields.tsx`, `src/Forecast.tsx`,
`src/Pipeline.tsx`, new `src/Opportunities.tsx` (+ CSS), `tests/c6-*.test.ts` and existing tests that assert the old shape.
Small additive edits: `server/app.ts`, `server/database.ts`, `server/export-projections.ts`, `server/duplicates.ts` (merge moves
deal rows), `AGENTS.md`.

## Build
1. **Data:** a per-deal table (`opportunities`): project, company, name (e.g. "Website retainer"), stage of the deal
   (Open, Won, Lost), expected value and currency, expected close date, confidence, close-date pushes, next step, won/lost reason,
   competitor, owner (Sales person), created/updated. Deal field history gets an optional `deal_id`.
2. **Migration (idempotent, safe to run twice):** for every company with forecast fields on `sales_handoffs` or a `deals` row,
   create one opportunity and copy the values; keep old columns readable but stop writing them. A dry-run count is logged.
3. **APIs:** list, create, edit, close (won/lost with reason) deals on a company. Same role rules as today (BDAs see values;
   Sales edits their own; Managers all). View as read-only; archived read-only. The first-deal behaviour of today's screens is
   unchanged for a company with one deal.
4. **Forecast and revenue:** sum per deal using the written forecast contract (monthly recurring value, weights 0.7 / 0.4 / 0.1).
   Revenue counts won deals by won date. Pipeline Kanban shows one card per open deal (company name + deal name), and the
   company record has a "Deals" related list (IMT Lightning `RelatedList`) with "New deal".
5. **Duplicates merge:** moving a company's deals to the kept company.

## Tests
Migration (empty, one deal, hand-off only, run twice), forecast maths with two deals in different currencies, roles, merge,
Kanban counts, old single-deal screens still work.

## Finish
`npm run lint`, your tests plus every existing test you touched, `npm run build`. Update AGENTS.md. Report to the launch note's file.
