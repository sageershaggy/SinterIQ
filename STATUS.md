# Innovista Marketing Tool (IMT) — Current Status

Last updated: 2026-12-18

## Release readiness

The code is ready pending the last round of fixes now being merged, the final full suite and the Chrome pass. The owner’s go-ahead is still needed for the paid AI test, push and sandbox deployment.

- This update covers changes through `c4d22ec` on `merge/final`, including the guide merge.
- Earlier phase history lives in [docs/plans/imt-v2/STATUS.md](docs/plans/imt-v2/STATUS.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Done today (2026-12-18)

- **Feature streams merged:** All planned parity streams (W1–W5) integrated into `feat/imt-assistant` / `merge/final`, including workspace/CRM refresh, saved views, Kanban, multiple deals & forecast, My tasks, templates/snippets/brand voice kit, Send later & Outbox, Sequences pause/branches, Campaigns payback & email reports, auto-unsubscribe & alerts, calendar `.ics`/sync, Slack `/imt` & DMs, Chrome company status, assignment rules, duplicate merge, inquiries & website forms with UTM, check-outcomes report, and Assistant skills (Confirm cards, Email help, Find/Fill companies, Training coach, Practice calls, Approved answers, feedback/quality, call/why-now briefs).
- **Review and QA fixes merged into `merge/final`:**
  - `fix/integration-review`, `fix/wiring`, `test/access-matrix`, `fix/full10`
  - `fix/final-review1` and `fix/final-review2` (`testVersion` 10, shared send-time gates, privacy and access-matrix hardening, Manager-only campaign membership)
  - `fix/agents-audit` (privacy in research logs and AI inputs, concurrent review guard, Manager-only Not-a-fit reopen, export redaction, `AGENTS.md` sync)
  - `fix/qa-codex`, `fix/small-ui`, `fix/qa-agy-server`, `fix/qa-agy-ui`, `fix/delta-review`, and `fix/final-small` (archived projects read-only, owner-only private saved view delete, Sequences vs Campaigns naming, My tasks Manager teammate filter / reopen / delete, View as write blocking, company ID stability, reopened deal reconciliation, mobile layout & plain wording)
- Every screen now has page help and action tips. Company labels and validation messages use plain language.
- Replies preserve the qualification lock. Archived companies block outreach changes while opt-outs still take effect. Sales call booking checks the stage.
- Privacy screening now covers more URL, accented name, signature and honorific cases. Upgraded databases keep retired company IDs out of use.
- The read-only deployment check is available through `npm run smoke`.

## What remains

1. Finish merging the last fixes.
2. Run the full suite with `npm run check` (lint, tests and build).
3. Complete the Chrome pass across roles and screen sizes.
4. Get the owner’s approval for the paid AI test, push and sandbox deployment.
5. Run the approved AI test, then push and deploy to the sandbox if it passes. Run `npm run smoke` against the deployed site.
