# Chrome checks for Phase 5, WhatsApp and AI cost

On 13 December 2026, three separate Chrome sessions used the production frontend build and a local Express server from Sandbox build 15 plus the sign-up fix. The second training run included the wording fix in `2ede0d3`. Each run used a fresh disposable database. Manager, BDA and Sales signed in normally. Checks combined clicks with same-origin API calls in those sessions. Website and AI responses came from test fixtures. External browser requests were blocked. No message, call or paid AI request left the machine.

**Result.** The exercised workflows passed. One wording defect was fixed and retested. These checks supplement the [Phase 5 test guide](test-guide.md). Sandbox reviewer sign-off is still pending.

| Guide cases | Observed result |
|---|---|
| 5.1-A1 to A3 | Before seeding, Training showed insufficient outcomes. Seeding the first 20 companies from the guide CSV with eight Won and twelve Lost outcomes produced six suggestions after Manager refresh. The project revision stayed unchanged. BDA opened Show companies and had no refresh or selection controls. |
| 5.2-A1 and A2 | Manager selected five checkboxes and approved once. The revision rose by one and version 1 remained published. The version 2 dialog showed three outdated results, one company past Qualified and an estimate of 12,000 input and 2,400 output tokens. The Manager published once and confirmed Requalify now for all three stale results. |
| 5.2-A3 | BDA saved a draft, published version 3 and started an explicit one-company job. BDA and Sales received 403 on batch approval, suggestion changes, impact and all four project-wide job scopes. Sales also received 403 on training and publication. Unassigned BDA received 404 on suggestions. |
| 5.2-A4 | The fake provider changed three decisions from Qualified to Not a target. Stages stayed Contacted, Qualified and New. Only the first two were flagged. Review result opened Qualification → Reasoning. A review submitted by API cleared the flag while retaining Contacted. |
| 5.3-A1 and A2 | Four seeded deal rows showed USD 1,500 and AED 4,000 separately, USD 700 lost and one loss without a value. On Companies and Pipeline, both Manager and Sales opened the monthly and weekly Won and Lost drawers. All 16 drawers showed matching totals and two deals each, with profile links, setup fee or missing-value text as applicable. |
| 5.3-A3 | Neither BDA page showed revenue. Scorecard data omitted revenue added and the deals route returned 403. Unassigned Sales received 404 on both scorecard and deals. |
| 4.4 | A locked number exposed only its last four digits. A disabled switch, missing consent, locked stage and Sales access before Replied all prevented link generation. BDA received a correctly encoded click-to-chat URL for a qualified, opted-in test number. No external link was followed. Opt-out blocked another link and a new opt-in. Outreach displayed Asked us to stop. The audit details omitted the full number. |
| 4.5 | Three qualification checks recorded exactly three events. Settings showed Not priced. Existing usage fields remained available after rerunning the schema installer. Negative prices and video costs were refused. Two manual costs summed to USD 3.75. Cross-project lead costs returned 404. BDA and Sales could neither inspect workspace costs nor set prices. |

## Defect and remaining checks

With one company past Qualified, the publish dialog displayed “1 of these company is already past Qualified”. The corrected build displayed “1 company is already past Qualified” on the same fixture.

The training and revenue checks ran in separate disposable sessions after a combined run timed out opening a drawer. Repeated runs showed no uncaught browser errors. The independent checks cover the displayed behavior, without exercising live provider delivery, creation of deals through Sales forms, extension capture, customer data, or future image and video generation. The three engineering sign-off cases 5.1-A4, 5.2-A5 and 5.3-A4 require the complete integrated lint, test and build run.
