# Phase 4 functional QA report

**Local verification on 13 December 2026. Sandbox review pending.** The [test guide](test-guide.md) contains 26 acceptance cases. Those cases remain open for the deployment reviewer. The table records the evidence available from separate disposable environments.

| Task | What worked | What remains |
|---|---|---|
| 4.1 Company images | The guide maps all five acceptance items to tests. | Verify three templates on Windows and Docker, escaped content, no external fetches, upload limits, first-message refusal, inline follow-ups and dependency findings. |
| 4.2 Video | 14 Chrome checks passed, including three sign-ins and the browser error check. The Manager saved allowed hosts. BDA edited a quoted template, saw an unlisted host refused and cancelled a one-link message. Sales was blocked before hand-off, then reviewed a fixed reply and sent once to a fake mailbox. The Sent panel fit a 390 px viewport. | Check the deployed UI with the reviewer. Real SMTP delivery and paid model output were excluded. |
| 4.3 Weekly audits | 15 Chrome checks passed, including three sign-ins and the browser error check. Manager changed limits and toggled the stage. Sales and BDA recorded audits after a reply. All roles saw weekly usage. Only Manager could void and the stage stayed unchanged. Ten offline reservation tests passed. | Test the integrated video path at the weekly boundary. Verify the eleventh audit is blocked on both paths and other projects’ names stay private. |
| 4.4 WhatsApp | The switch, qualification, consent and Sales checks blocked ineligible links. A qualified opted-in number produced an encoded click-to-chat link. Opt-out blocked another link and fresh consent. The audit omitted the full number. | Repeat the deletion and reimport case on a disposable copy. External navigation stayed blocked. |
| 4.5 AI cost | Three qualification runs produced three events. Reinstalling the schema preserved usage. Blank prices showed Not priced. Two manual costs totalled USD 3.75. Negative rates and costs were refused. Cross-project and workspace access checks passed. | Check one image render and one successful script call on the integrated build. |

## Video regression evidence

The task branch at `5044be8` passed TypeScript and the production build. All 13 validation tests and the application workflow test passed. The latter exercised project isolation, stale edits, suppressed delivery, accepted delivery and uncertain delivery. The mock model supplied an invented number twice. IMT recorded two calls and used the local template. A suppressed attempt freed the test reservation. An ambiguous SMTP outcome blocked another attempt.

The route inventory initially failed because five new video endpoints were absent from the test allowlist. The corrected check passed. The ordinary Sales email route remains in the denied test set. The first browser fixture also lacked complete training data, which caused unrelated page requests to fail. The completed disposable fixture passed the rerun with no server or browser errors.

## Review boundary

The browser checks used fictional records, normal sign-in and isolated local databases. No actual email, WhatsApp message or paid AI request was sent. Browser check totals include setup and therefore cannot be added up as completed acceptance items. Capture Sandbox screenshots with fictional data and obtain reviewer sign-off after deployment.
