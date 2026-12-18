# Innovista Marketing Tool (IMT) — Current Status

Last updated: 2026-12-18

## Branch state

- **Active merge branch:** `merge/final` at `ebf1e03` (`Merge branch 'fix/final-small' into merge/final`), with an in-progress merge of `docs/guide-draft` (`88be2c0`) resolved in the working tree (ready to review and commit).
- **Integration branch:** `feat/imt-assistant` (also at `ebf1e03`).
- **Guides source branch:** `docs/guide-draft` (`88be2c0`).
- **Sandbox remote:** `origin/sandbox` (not pushed yet; awaiting final checks and deploy approval).
- Earlier phase history lives in [docs/plans/imt-v2/STATUS.md](docs/plans/imt-v2/STATUS.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Done today (2026-12-18)

- **Feature streams merged:** All planned parity streams (W1–W5) integrated into `feat/imt-assistant` / `merge/final`, including workspace/CRM refresh, saved views, Kanban, multiple deals & forecast, My tasks, templates/snippets/brand voice kit, Send later & Outbox, Sequences pause/branches, Campaigns payback & email reports, auto-unsubscribe & alerts, calendar `.ics`/sync, Slack `/imt` & DMs, Chrome company status, assignment rules, duplicate merge, inquiries & website forms with UTM, check-outcomes report, and Assistant skills (Confirm cards, Email help, Find/Fill companies, Training coach, Practice calls, Approved answers, feedback/quality, call/why-now briefs).
- **Review and QA fixes merged into `merge/final`:**
  - `fix/integration-review`, `fix/wiring`, `test/access-matrix`, `fix/full10`
  - `fix/final-review1` and `fix/final-review2` (`testVersion` 10, shared send-time gates, privacy and access-matrix hardening, Manager-only campaign membership)
  - `fix/agents-audit` (privacy in research logs and AI inputs, concurrent review guard, Manager-only Not-a-fit reopen, export redaction, `AGENTS.md` sync)
  - `fix/qa-codex`, `fix/small-ui`, `fix/qa-agy-server`, `fix/qa-agy-ui`, `fix/delta-review`, and `fix/final-small` (archived projects read-only, owner-only private saved view delete, Sequences vs Campaigns naming, My tasks Manager teammate filter / reopen / delete, View as write blocking, company ID stability, reopened deal reconciliation, mobile layout & plain wording)
- **Docs merge resolved:** Merged `docs/guide-draft` into `merge/final` across `docs/guides/imt-guide-book.md`, `docs/guides/parity/release-notes.md`, `docs/guides/parity/test-guide.md`, and `docs/guides/parity/user-guide.md`, keeping all sections and aligning every screen, button, and rule with current `src/`, `server/`, and `AGENTS.md` behaviour.

## What remains

1. Finish **Codex final review fixes** currently in progress (and commit the resolved docs merge).
2. Run the **full verification suite** (`npm run lint`, `npm test`, `npm run build`).
3. Complete the **final Chrome pass** across roles and viewports.
4. Get **user go-ahead for the paid AI test** (unlocks Assistant chat once the configured OpenAI-compatible model passes).
5. **Push and deploy to sandbox** once approved.
