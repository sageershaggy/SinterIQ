# Phase 4 functional QA report

**Local verification on 13 December 2026. Sandbox build 16 access checks passed. Human acceptance is pending.** The [test guide](test-guide.md) contains 26 acceptance cases. Those cases remain open for the deployment reviewer. The table records the evidence available from separate disposable environments.

| Task | What worked | What remains |
|---|---|---|
| 4.1 Company images | 14 local Chrome and API checks passed. The first email refused an image with HTTP 400. After a plain introduction, the follow-up carried the inline image. A scheduled follow-up also used a CID image. The renderer produced all three 1120 by 630 layouts on Windows with escaped text. Dependency audit reported zero vulnerabilities. | Confirm the Docker render and presentation in a recipient mail client. |
| 4.2 Video | 14 Chrome checks passed, including three sign-ins and the browser error check. The Manager saved allowed hosts. BDA edited a quoted template, saw an unlisted host refused and cancelled a one-link message. Sales was blocked before hand-off, then reviewed a fixed reply and sent once to a fake mailbox. The Sent panel fit a 390 px viewport. | Check the deployed UI with the reviewer. Real SMTP delivery and paid model output were excluded. |
| 4.3 Weekly audits | 16 Chrome checks passed, including three sign-ins and the browser error check. Manager changed limits and toggled the stage. Sales and BDA recorded audits after a reply. All roles saw weekly usage. Only Manager could void and the stage stayed unchanged. Ten offline reservation tests passed. | 13 integrated checks passed. With ten slots taken, the eleventh manual record and video both returned 409 before delivery. BDA and Sales saw nine accessible items while Manager saw ten. After one void, a Sales video took the released slot and the stage advanced. Repeat on Sandbox with captured mail only. |
| 4.4 WhatsApp | The switch, qualification, consent and Sales checks blocked ineligible links. A qualified opted-in number produced an encoded click-to-chat link. Opt-out blocked another link and fresh consent. The audit omitted the full number. | Repeat the deletion and reimport case on a disposable copy. External navigation stayed blocked. |
| 4.5 AI cost | Three qualification runs produced three events. Reinstalling the schema preserved usage. Blank prices showed Not priced. Two manual costs totalled USD 3.75. Negative rates and costs were refused. Cross-project and workspace access checks passed. Repeated image creation recorded one zero-cost render. A valid simulated AI video draft produced one priced event. | Live provider billing remains unverified. |

## Local evidence

The [57 recorded observations](checks.csv) include sign-in and browser error checks repeated across four runs. They supplement the 26 acceptance cases. The first image run stopped at the campaign picker. The rerun chose **Continue to the email** and checked for HTTP 400 from the first-email guard. The general stage selector no longer offers **Audit sent**. Use **Record audit sent** so that the weekly count stays accurate.

![Local company image with the first-email restriction and quoted evidence](img/company-preview.png)

## Video regression evidence

On 14 December, all 22 focused video, validation and cost tests passed locally against the build 17 source at `b7f2690`. A deterministic provider returned four valid scenes on the first attempt. The BDA reopened the saved AI draft. Two usage updates for the same call produced one event with 1,000 input and 150 output tokens, valued at USD 0.0029 using test rates. The prompt excluded contact details. Usage and audit records excluded contact details, prompt text and script content. No provider was contacted or billed.

The task branch at `5044be8` passed TypeScript and the production build. All 13 validation tests and the application workflow test passed. The latter exercised project isolation, stale edits, suppressed delivery, accepted delivery and uncertain delivery. The mock model supplied an invented number twice. IMT recorded two calls and used the local template. A suppressed attempt freed the test reservation. An ambiguous SMTP outcome blocked another attempt.

The route inventory initially failed because five new video endpoints were absent from the test allowlist. The corrected check passed. The ordinary Sales email route remains in the denied test set. The first browser fixture also lacked complete training data, which caused unrelated page requests to fail. The completed disposable fixture passed the rerun with no server or browser errors.

## Review boundary

The browser checks used fictional records, normal sign-in and isolated local databases. No actual email, WhatsApp message or paid AI request was sent. Browser check totals include setup and therefore cannot be added up as completed acceptance items. The [team guide](user-guide.md) includes screenshots from Sandbox. Human sign-off is pending.
