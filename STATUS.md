# Innovista Marketing Tool (IMT) — Current Status

Last updated: 2026-12-22

## Handoff — 22 Dec 2026 (Claude weekly limit ~97%)

- **API-as-tools released.** `feat/imt-api-tools` at `30e365a` pushed to `production` and `sandbox`. Full suite 0 failures; Codex engine eval v11 passed 20/20 (try 2, `/root/imt-eval-v11/` on the VPS). Jenkins credential `imt-production-env` now holds `IMT_ASSISTANT_TESTED=codex-chat:gpt-6-sol:11` (backup `credentials.xml.bak-imt-20261222`). To verify: `docker inspect imt-production-app` shows `production-30e365abb98a` healthy, then open Ask IMT on production and confirm chat answers on Codex.
- **Ask anything + next best action.** Design v2 and first-slice plan on branch `docs/imt-nl-everything` (worktree `D:/Furquan/Projects/SinterIQ-nl-design`): `docs/superpowers/specs/2026-12-22-imt-ask-anything-design.md`, `docs/superpowers/plans/2026-12-22-imt-ask-anything-slice-1.md`. Owner decisions D1–D6 are recorded in the design §8. Waiting on the owner to approve the plan; then run tracks A/B/C in parallel worktrees (Claude + Codex), merge (M1), bump test version to 12, eval, deploy.
- **Cleanup after production is verified:** remove the `SinterIQ-tools-*` worktrees (unlink node_modules junctions first), VPS `/tmp/evalsrc`, `/tmp/eval-retry.sh`, `/tmp/jk-idle.sh` and optionally the `imt-eval` image.
- **Deferred:** paid gpt-6-sol eval (OpenAI credits exhausted); admission-failure audit.

## Handoff — batch 2 (evening of 2026-12-18)

- Sandbox runs build #44 (`9e2d9ae`, `feat/imt-assistant` = `release/batch2`): guide book switch, Assistant retry in metering, guide refresh fixes, Assistant prompt fixes, eval scoring with golden corpus, sandbox compose passes the chat locks. Full suite 1957/1957 on `685c7a4`; later commits covered by their focused tests.
- Assistant chat unlocked on the sandbox with the key from the passing `gpt-6-sol` run (owner approved using it; same provider, endpoint, model and `testVersion` 10). Owner still sets Settings → AI provider (OpenAI + key), Models by task → Assistant chat `gpt-6-sol`, and turns on Enable assistant chat.
- Paid eval spend on 18 Dec: about $3.60 across six runs ($0.59–0.63 each). Later runs miss 1–2 different, safe answers per run; the scorer now replays recorded runs offline.
- GitHub Actions still often cannot reach Jenkins; trigger from the VPS with a one-shot `init.groovy.d` script and a Jenkins restart (a restart aborts a running build).
- Next: regenerate the guide book PDF; keep improving Assistant answers during sandbox use; production untouched.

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
