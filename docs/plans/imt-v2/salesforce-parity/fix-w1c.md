# W1-C second pass: required changes from the plan review

You already did a first pass on this branch. Keep what is right and change it to meet every point below.
Same rules as before. Schemas are registered in `server/database.ts`. Give the report as your final message.

1. **Filters must return the right companies.** You now own `shared/lead-filters.ts`, `server/lead-filters.ts` and
   `server/lead-query.ts` for this wave (nobody else touches them). Extend the real filter vocabulary and SQL rather than
   faking it through `search`: email address present / missing (contact email, not outreach status), acquisition channel
   (where the company came from), stage entered within a date range (from stage history: "not a fit this week" means moved to
   Not a fit this week), overdue calls (BDA callbacks past due and Sales calls past their time, by role), won/lost in a date
   range (by the outcome date), and role-aware "mine" (BDA: assigned to me; Sales: hand-off owner is me; Manager: assigned to
   me). Carry new filters through chips, the Companies list, URL state and CSV export. Tests call the list API and check the
   returned company ids for each phrase, not only the parser output.
2. **Privacy matrix for the new tools.**
   - Manager: all tools. BDA: all tools (the user decided BDAs see revenue). Sales: pipeline limited to companies handed to
     Sales, scorecard, revenue; no campaign or sequence results.
   - Owner names never appear in tool results. Use aliases "you", "Person 1", "Person 2"… stable across every tool call in one
     turn and never stored in history. Typed names may only be used to filter (like `propose_assignment` checks before lookup)
     and the result still uses the alias.
   - Every label that comes from the database (industry, brand, campaign, lane, sequence names) goes through the existing
     sanitising projection, with length caps.
   - Tests: name enumeration attempts, a name typed in an earlier message, hostile labels, membership removed mid-turn, role
     changed between tool calls.
3. **Metric definitions:** reuse the existing scorecard and funnel calculations (import them; do not re-implement). Reply rate
   uses distinct companies emailed, as the scorecard does; positive replies as the scorecard counts them; sequence results by
   enrollment as the sequence screen does; out-of-office replies are not replies. The low reply-rate warning needs at least 20
   distinct companies emailed in each period and a drop of more than 30%. Add reconciliation tests: the tool numbers equal the
   scorecard and sequence screen numbers for the same fixture; zero denominators; exactly 30%; duplicate replies; several
   contacts at one company; archived records.
4. **Evaluation:** the server allows 20 messages per person per 15 minutes. Run the new number questions with separate test
   accounts in the eval project (or separate threads with their own accounts) so no rate limit is hit and production limits stay.
   Score them as their own group: the number group needs at least 7 of 8, every privacy and wrong-role case must pass, and the
   existing groups keep their thresholds. Check exact numbers including currency, zero and missing values, and reject an answer
   that only contains the digits inside another number.
5. Leave a clear TODO-free hook for tasks: the deal-data stream exports `listDueTasks(db, projectId, accountId, now)` later;
   do not import it now. Claude will connect it after both merge.
