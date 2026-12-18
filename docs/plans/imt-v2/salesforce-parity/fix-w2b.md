# W2-B second pass: required changes from the plan review

You already did a first pass on this branch. Keep what is right and change it to meet every point below.
Same rules as before. Schemas are registered in `server/database.ts`. Write your report to the report file in the start message.

1. **A company that writes again:** when a form or website-form submission matches an existing company in the project, notify
   that company's current owner (assigned BDA, or the Sales owner if handed over) directly, not only the campaign-level throttled
   notice in `server/campaign-form.ts`. Add a "Contacted us again" marker visible on the company. Test owner, unowned (goes to
   Managers), handed-over company, archived company.
2. **Inbound escalation:** inquiries in "They came to us" with no owner action after 4 working hours notify the Managers once
   (durable "already sent" record), and the inbox of inquiries shows groups New, Waiting for a check, Overdue, Contacted us again.
3. **Sales routes:** if any of your routes must be reachable by Sales, add them one by one to `server/roles.ts` and
   `tests/sales-role.test.ts`; otherwise confirm Sales gets 403 on all of them with a test.
4. **Migrations and export:** fresh database, upgraded database, opening twice; export coverage with real values for new columns
   or a reasoned omission; project deletion with rows in every new table.
5. Merge must also move tasks and deal fields if those tables exist on your branch (check with the schema at run time so it works
   before and after the deal-data stream lands) and must keep workspace-wide suppression rows untouched.
