# IMT browser QA and defect report

**13 December 2026.** The exercised journeys passed after the fixes below. Chrome checks used real application sessions and separate role profiles. The release also has checks that need a person or an external service. See [remaining checks](#remaining-checks) before acceptance.

## Sandbox release

[Build 17](https://github.com/sageershaggy/SinterIQ/actions/runs/49141298876) deployed commit `b7f2690` with a connected database. All 69 live Chrome checks passed across Manager, BDA and Sales sessions. They included the guides, role permissions, audit controls and mobile layout.

The 14 December follow-up adds [repeatable local Chrome scenarios](../../scripts/qa/README.md) covering scheduled delivery, missing evidence, replies and DNA refresh. It also checks the [email file](phase-4/mime-qa.md), [migration on synthetic data](phase-1/migration-rehearsal.md) and [AI script generation with a simulated provider](phase-4/qa-report.md).

### Earlier release

[Build 16](https://github.com/sageershaggy/SinterIQ/actions/runs/49139428637) deployed commit `a8d2c82` on 13 December. The local suite passed all 1,048 tests. The GitHub and Jenkins checks passed and the live database was connected. The first deployment attempt had stopped at a connection reset in the concurrent audit test. Keeping the test listener open until all twelve responses arrived fixed it. Three focused runs and the full suite passed.

**62 live checks passed in Chrome.** Separate Manager, BDA and Sales sessions opened the isolated QA project and each loaded the guide index and all ten user and test guides. All three saw the weekly counter and a ten-audit limit. Only the Manager could read video and audit settings. Today fit a 390 px viewport for all three roles. The run detected no browser exceptions or server errors. All three signed out. [Phase 4 screenshots](phase-4/user-guide.md) show the live configuration. No setting was changed during this walkthrough.

## Defects found and retested

| Area | Reproduction and impact | Fix and evidence |
|---|---|---|
| First administrator | On an empty installation a public signup could create an account before a Manager existed, blocking initial setup. A missing or unreadable sender could also strand new accounts. | Signup now checks Manager and sender readiness while preserving the uniform public response. All 55 focused account and access tests passed. |
| Chrome extension | Switch directly from Save as Lead to Save as Signal. The title appeared in the URL field and Chrome blocked submission. | Each capture mode mounts its own form. [15 extension checks](phase-1/extension-qa.md) passed after the fix, including explicit save and duplicate handling. |
| Audit limit | The general stage picker allowed Audit sent without recording a delivery. This could bypass capacity checks and inflate reporting. | The picker excludes that target. The server refuses a direct move. [The recording workflow](phase-4/qa-report.md) enforces the shared cap. |
| Training | A one-company impact estimate used incorrect singular wording. | The [training and revenue run](phase-5/chrome-qa.md) confirmed the corrected copy. |
| Signals on a phone | At 390 px the Manager's add-post form and filters extended 56 px beyond the screen. | The layout now allows controls to shrink and the heading actions to wrap. Overflow fell to zero. |
| BDA overview on a phone | A second copy of Check these companies occupied the page header. The actions extended 9 px beyond the screen. | The queue appears once below the summary. Both header actions fit at 390 px. |

## Layout and navigation

On the local mobile fix build, 19 Manager, 17 BDA and 11 Sales pages passed at 390, 1024 and 1440 pixels. All **141 viewport checks** passed. [The role and page matrix](phase-1/qa-evidence/mobile-and-desktop.csv) lists each route and its API result. The browser checks measured document overflow, verified the expected route, checked for the app error screen and watched API failures. They do not measure every visual detail or certify accessibility.

| Signals before | Signals after | BDA overview before | BDA overview after |
|---|---|---|---|
| ![Signals extends off screen](phase-1/qa-evidence/signals-before.png) | ![Signals fits](phase-1/qa-evidence/signals-after.png) | ![Duplicate check panel](phase-1/qa-evidence/overview-before.png) | ![Single check panel](phase-1/qa-evidence/overview-after.png) |

## Workflow evidence

- [Phase 1 on Sandbox](phase-1/qa-report.md) exercised all seven steps. The 105-item matrix records 34 verified, 56 partly verified and 15 open at that point. [Later local tests](phase-1/local-chrome-qa.md) added the first-email brand lock, simultaneous Sales claims, rescheduling, Won, Later, DNA and role controls.
- [Phases 2 and 3](phase-2-3-qa.md) passed 105 initial observations and 73 additional checks. These covered scheduled captured messages, matched replies, owner-only inbox access, missing evidence and DNA refresh.
- [Phase 4](phase-4/qa-report.md) recorded 57 observations across four runs. Images, restricted video replies, manual audits, the weekly limit and role visibility passed.
- [Phase 5 and the WhatsApp and cost checks](phase-5/chrome-qa.md) covered suggested rule approvals, requalification, outcomes, revenue visibility, click-to-chat consent and cost reporting.

## Test setup issues

A partial synthetic qualification lacked the decision field, causing the Qualification tab to display the app error screen. The rerun used a complete qualification. Rapid navigation also reached a request limit in an earlier run. Spacing the requests resolved it. The original Sales result linkage assertion passed on retest, but its original cause remains uncertain.

## Remaining checks

The guide index maps 224 acceptance items. Browser assertions include repeated setup and cannot be added to claim an acceptance percentage. Human approval, a migration rehearsal on an approved copy of the release database, external mailbox delivery and rendering, independent deliverability checks and a successful paid video script remain outside the verified results. No real email, call or WhatsApp message was sent. The existing Sandbox mailbox can deliver externally and must remain inactive for these checks.
