# W1-D second pass: required changes from the plan review

You already did a first pass on this branch. Keep what is right and change it to meet every point below.
Same rules as before. Schemas are registered in `server/database.ts` (there is no `server/schema.ts`).
Write your report to the report file named in the start message.

1. **Name clash:** `next_step` already exists and is computed from qualification on every read. Use `sales_next_step` and
   `sales_next_step_at` (stored on the lead), with their own change history entries (commercial fields, separate from research
   provenance). Changing them must not change the qualification revision, review, score or decision (test it).
   Use optimistic concurrency: the PATCH sends the `updated_at` it read and gets 409 if the record changed.
2. **Forecast contract** (write it as a short comment block in `server/deal-fields.ts` and follow it everywhere):
   - Expected value is a monthly recurring amount in one currency, the same unit as `deals.monthly_value`.
   - Counted: open hand-offs not Won, Lost, Later, archived or deleted. Reopened deals count again.
   - Weighted: likely 0.7, possible 0.4, long shot 0.1. No confidence: counted in the unweighted total and shown as
     "no confidence", not in the weighted total. No close date: shown as "no date", not in any month.
   - Weighting is summed with full precision and rounded to whole units per currency at the end.
   - A "push" is each change of the close date to a later date than the value before it.
   - Months use the workspace time zone. Targets are per project, month and currency.
   - Won/lost reason reports count current outcomes by their outcome date.
   Tests: mixed currencies, month-end boundaries, old deals without the new fields, reopened deals, repeated edits, two PATCHes
   at once.
3. **Contacts:** manual add and delete already exist (`server/lead-research.ts`, `server/intel-schema.ts`). Extend those routes,
   do not add new ones. Add `buying_role` separate from job title and research role. Record provenance per field (manual,
   extension, import, website). Fix the existing weakness: a duplicate manual submission must not fill blank fields of a
   researched contact while keeping its website source, and every update must be scoped by project and lead, not only by id.
   Update the contact lines in AGENTS.md to describe manual contacts. Tests: locked fields, duplicate submissions, changing an
   email while a sequence runs, erasing a contact, WhatsApp consent unchanged, export redaction, no contact data in audit details
   or AI inputs.
4. **Tasks:** a person creates tasks for themselves; a Manager may create one for anyone in the project; everyone in the
   project can see a company's tasks; only owner or Manager edits, completes or deletes. Due date-time is stored in UTC and shown
   in the workspace time zone; undated tasks list as "No date". When a member is removed, their open tasks stay and show to the
   Manager as "Owner removed". Task titles never go to AI. Export `listDueTasks(db, projectId, accountId, now)` (Claude connects
   it to Start my day later).
5. **Revenue for everyone, front end too:** you may also edit `src/Scorecard.tsx` and `src/LeadSales.tsx` to stop hiding revenue
   from BDAs. Keep Manager-only target editing and the existing Sales-only deal changes. Tests for all three roles on the revenue
   drawer, totals, single deals, archived companies, several currencies.
6. **Sales routes:** add each Sales-allowed route of yours to `server/roles.ts` and the route list in `tests/sales-role.test.ts`,
   one method and path at a time. Never loosen the general Sales guard. Test assigned project, unassigned project 404, View as 403,
   archived project.
7. **Migrations and export:** fresh database, upgraded database, opening twice; export includes every new column with real values
   (check values in the test, not just table names); project deletion with rows in every new table; foreign keys hold.
8. Design for several deals per customer later (Wave 4): keep forecast fields in one place so they can move to a per-deal row;
   note the planned migration in the comment block.
