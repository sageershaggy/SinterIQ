# W1-B: C1 safety, alerts, calendar invite, audit history

Coder: agy. Worktree `SinterIQ-assistant-b`, branch `feat/imt-assistant-b`.
Read [rules-for-coders.md](rules-for-coders.md) first. Report file: given in the start message.

## Files you own
`server/mailbox.ts`, `server/inbox.ts`, `server/outreach.ts` (suppression helpers only), `server/notifications.ts`,
`server/alerts.ts`, `server/alerts-schema.ts`, `server/auth.ts` (failed sign-in logging only), `server/audit-routes.ts`,
`server/audit-schema.ts`, new `server/reminders.ts`, new `server/ics.ts`, `src/AlertSettings.tsx` + CSS, new
`src/AuditLog.tsx` + CSS, the booked-call row in `src/SalesLeads.tsx` (one "Add to calendar" link only),
small additive edits to `server/app.ts`, `src/App.tsx`/Settings navigation. Tests: new `tests/c1-*.test.ts`.

## 1. An unsubscribe reply blocks the address at once
Today `linkedReply` in `server/mailbox.ts` labels a reply `UNSUBSCRIBE` but the address is only suppressed when a person
chooses that outcome in Inbox (`server/inbox.ts`). A sequence with "stop on reply" turned off keeps sending.
- When the heuristic says `UNSUBSCRIBE`, apply the same workspace suppression the Inbox outcome applies (reuse that code;
  move it into a shared function if needed), stop every queued or sending enrollment to that address whatever its
  stop-on-reply setting, set the lead's outreach status as Inbox does, write an outreach event and notify the owner:
  "<Company>: asked not to be emailed again. Further emails are blocked."
- The Inbox still shows the reply. A person can undo a wrong block with the existing remove-from-suppression path.
- Tests: reply with "please unsubscribe" to a sequence with stop_on_reply off → enrollment stopped, address suppressed,
  a later send attempt is refused; a normal reply is unchanged; a historical (older) reply does not re-suppress after a
  person removed the block.

## 2. More alerts
Add these events to the bell and to the project webhook, each with a Manager checkbox in Alert settings (default on
for the bell, off for the webhook): Sales hand-off waiting more than 2 working hours with no owner action;
a deal marked Won; a deal marked Lost; a mailbox paused automatically; a booked call starting in 15 minutes (only to the
call's owner); a BDA callback due now. Use one scheduler tick (existing interval pattern), store "already sent" so each
alert is sent once, respect working hours where the existing code does. Tests for each event and for "sent once".

## 3. Calendar invite for booked calls
`GET /api/projects/:projectId/sales/calls/:callId/invite.ics` (owner, Manager or the project's Sales; not in View as)
returns a valid iCalendar file (UID stable per call, DTSTART/DTEND in UTC, SUMMARY "Call with <Company>", a link back to
the company, no contact email or phone). Add an "Add to calendar" link on each booked call in Sales leads.
Tests: content, access, a moved call keeps the same UID with a higher SEQUENCE.

## 4. Audit and sign-in history (Manager only)
- Record failed sign-ins (username as typed, trimmed to 64 characters, time, IP hashed with the existing pattern if any,
  never the password) and successful sign-ins.
- `GET /api/admin/audit` with filters (person, project, action, from, to), paging, and `format=csv`. Manager only;
  not available in View as.
- New Settings page "Audit history" (`src/AuditLog.tsx`): filters at top, compact table (Time, Person, Project, Action,
  Details), Download CSV. Plain-English action names.
- Tests: access by role, filters, CSV escaping, no password ever stored.

## Done when
All four parts work with tests; lint, your tests, the full `tests/inbox*`, `tests/mailbox*`, `tests/alerts*`, `tests/auth*`
tests and the build pass. Commit on your branch.
