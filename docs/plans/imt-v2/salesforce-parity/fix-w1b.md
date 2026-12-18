# W1-B second pass: required changes from the plan review

You already did a first pass on this branch. Keep what is right and change it to meet every point below.
Same rules as before (docs/plans/imt-v2/salesforce-parity/rules-for-coders.md). Note: schemas are registered in
`server/database.ts` (there is no `server/schema.ts`). Write your report to the report file named in the start message.

1. **Unsubscribe must not fire on quoted text.** Every IMT email footer contains "unsubscribe", and replies quote it.
   You now own `server/reply-intelligence.ts`. Detect an explicit request only in the newly written part of the reply:
   strip quoted lines (`>`), "On ... wrote:" blocks, forwarded blocks, HTML quotes, and IMT's own footers; handle negation
   ("don't unsubscribe me", "no need to remove me"). Only a clear request acts automatically; anything unclear stays a
   suggestion for a person in Inbox. Tests: quoted plain and HTML footers, a positive reply that quotes our footer,
   negation, explicit opt-outs in English plus any other languages you support, forwarded messages, out-of-office replies.
2. **One recipient-specific unsubscribe operation** shared by Inbox, the mailbox (IMAP) path and the public unsubscribe link:
   suppress the verified sender's address only (not the company's primary contact when a different contact asked), stop that
   address's active (queued or sending) enrollments, and the company's other enrollments only where the existing
   "stop on reply" rule says so; never rewrite completed or stopped history. The existing test in
   `tests/contact-campaigns.test.ts` (secondary contact opts out, primary not suppressed) must still pass. Test duplicate
   ingestion of the same message through two mailboxes, cross-project address reuse and a custom recipient.
3. **Correcting a wrong automatic block:** a Manager-only, audited "Remove this block" for suppressions created by the
   automatic classifier only (store source = `auto_reply` and the incoming message id on the suppression row; other sources:
   person, bounce, import, link). It never restarts stopped sequences. A later re-scan of an old message does not re-block
   after a correction.
4. **Sales routes:** add your Sales-visible routes (calendar file) to `server/roles.ts` and to the route list in
   `tests/sales-role.test.ts`, one method and path at a time. Do not loosen the general Sales guard. Test assigned project
   success, unassigned project 404, View as 403 (calendar download and audit download are blocked in View as even though they
   are GET), archived project behaviour.
5. **Calendar identity:** a moved call must keep the same UID. If the schema has no link from the new call row to the one it
   replaced, add a nullable `replaces_call_id` (or an appointment id) in a migration in a schema file you create, set it in the
   move path, follow the chain for the UID, raise SEQUENCE on each move, default duration 30 minutes, escape all text fields.
   A new call after "No answer" is a new appointment (new UID).
6. **Alerts semantics:** owner-only events (call in 15 minutes, callback due) go to the owner's bell only, never the webhook.
   Project events (hand-off waiting, won, lost, mailbox paused) go to the bell for Managers (and Sales for hand-offs) and to the
   webhook if ticked; webhook payloads carry no contact data. Callback dates have no time: alert at 09:00 in working hours on
   that date. A call booked less than 15 minutes ahead alerts at booking. Use a durable `alert_deliveries` record keyed by
   (event, object, recipient) with separate bell and webhook states, so restarts, double ticks and failed webhooks neither lose
   nor repeat alerts. Skip archived projects and removed members.
7. **Audit history:** a dedicated `auth_events` table (event, account id when known, username as typed trimmed to 64, time,
   IP stored only as the existing hashed form or not at all), success and failure; identical failure responses for the user.
   Filter by stable account id. Every CSV cell goes through `csvCell` (formula injection). Never store passwords or raw request
   bodies. Tests for renamed accounts, duplicate names, paging stability.
8. **Migrations and export:** tests for a fresh database, an upgraded database and opening twice; export coverage for every new
   column or a reasoned omission (auth events are omitted from workspace export); project deletion with rows in your new tables.
9. Update the suppression lines in AGENTS.md for the new automatic rule and the correction path (small, exact edits).
