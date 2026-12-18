# W4-A2: Calendar sync, Slack app and extension status

Coder: whoever is free first. Worktree and branch are given in the launch note.
Read [rules-for-coders.md](rules-for-coders.md), the "IMT Lightning" standard in [README.md](README.md) (README decision 5:
built behind the customer's own app credentials, hidden without them, fakes in tests), and AGENTS.md (alerts, ICS, extension and
privacy rules). No real Google, Microsoft or Slack call anywhere in tests.

## Files you own
New: `server/calendar-sync.ts`, `server/calendar-sync-schema.ts`, `server/slack.ts`, `server/slack-schema.ts`,
`server/extension-status.ts`, `src/CalendarSettings.tsx`, `src/SlackSettings.tsx` (+ CSS), `tests/c5-*.test.ts`.
Existing: `extension/**` (popup and background only), `src/Settings.tsx` (add two sections), small additive edits to
`server/app.ts`, `server/database.ts`, `server/export-projections.ts`, `AGENTS.md`. Read `server/ics.ts`, `server/alerts.ts`,
`server/reminders.ts`, `server/sales.ts` (booking), `server/extension-usage.ts`; call them, do not rewrite them.

## 1. Calendar sync (one way: IMT → the caller's calendar)
- Manager settings: provider (Google or Microsoft), client id and client secret (stored encrypted like other secrets in the app;
  never returned to the browser after saving, show "saved" only). Without them the feature is hidden everywhere.
- Each person connects their own calendar (OAuth authorisation-code flow with PKCE and `state` bound to the session; tokens stored
  encrypted per account; "Disconnect" deletes them). Scope: create and edit events in the person's calendar only.
- When a Sales call is booked, moved or cancelled, update the caller's event, reusing the ICS UID from `server/ics.ts` so a moved
  call stays one event. Event text: company name, call time, link back to IMT. No contact email, phone or notes.
- A durable outbox table: retries with backoff, gives up after 24 h and shows "Calendar not updated" on the call. Never blocks booking.
- Tests: fake provider (HTTP mock), token refresh, revoked token, moved and cancelled calls, View as cannot connect or disconnect,
  archived project does not sync.

## 2. Slack app
- Manager settings: bot token and signing secret (stored encrypted, never sent back). Hidden without them.
- Alerts: each person may choose "also send my alerts to Slack" in account settings; IMT finds the Slack user by the person's IMT
  email (users.lookupByEmail) and sends a direct message with the alert title and a link only, no contact data. Uses the existing
  alert delivery records so each alert goes once.
- Slash command `/imt <company name>`: verify the Slack signature and timestamp (5 minutes), map the Slack user to an active IMT
  account by email, apply that account's role and project access, and reply only to that person (ephemeral) with stage, owner,
  next step and a link. Unknown user, several matches or no access: a short plain answer with no data.
- Tests with a fake Slack API: bad signature, old timestamp, unknown user, Sales vs BDA access, archived project, one message per alert.

## 3. Extension: IMT status while browsing
- New authenticated endpoint for the extension (existing setup-code token auth): given the current tab's website, return for each
  project the person can access: company name, stage, owner name, days since last activity, next step and a link. No contact data.
- Popup shows it in a compact card ("In IMT: Qualified · Owner Asha · 3 days ago"), and the toolbar badge shows a dot when the site
  is a known company. Rate-limit lookups per token.
- Tests: domain matching (www, subdomain, path), no-access project hidden, revoked token, rate limit.

## Finish
`npm run lint`, your `tests/c5-*.test.ts` plus any existing extension, alerts and ICS tests, `npm run build`, and
`npm run build:extension`. Update AGENTS.md with the new rules (credentials, what goes to Slack and calendars, extension endpoint).
Report to the report file named in your launch note.
