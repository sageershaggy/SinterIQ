# Phase 2 and 3 browser QA

**13 December 2026, local build `4cd9d9c`**. The application code matches sandbox build 15 (`df3cda2`). Both local scenarios passed. No product defect was reproduced in the tested paths. The sandbox reviewer walkthroughs remain open.

| Scenario | Passed observations | What the checks establish |
|---|---:|---|
| [Phase 2](phase-2/test-guide.md) | 41 of 41 | Mailbox setup, limits, permissions, empty Inbox and a four-step sequence draft |
| [Phase 3](phase-3/test-guide.md) | 64 of 64 | Campaign lifecycle, public submissions, inbound priority, company tabs, refresh settings and scorecard permissions |

A [supplemental integration run](#scheduled-delivery-replies-and-dna-refresh) covers Day 4 delivery, reply matching and scheduled DNA checks with simulated services.

The [results ledger](phase-2-3-evidence/checks.csv) includes session setup, expected refusals and browser error checks. The counts are individual assertions. They do not indicate completion of the 38 Phase 2 and 42 Phase 3 acceptance items.

## How we tested

Each scenario started the built application with a new disposable SQLite database, loopback HTTP and separate Chrome profiles. The Manager used the setup endpoint. BDA and Sales signed in after the Manager created their accounts. The Manager then assigned project access. Authenticated API requests used the same cookies and CSRF tokens as the browser. A fourth profile submitted the public form without logging in.

The runs used fictional data, mocked SMTP and DNS answers, an empty inbox fixture and disabled scheduled workers. There was no paid AI, real message, external campaign or sandbox write. The checks used a 1,440 by 950 viewport. No uncaught browser exception was observed.

## Phase 2

**In Chrome**, the Manager saved a brand mailbox owned by the BDA. Both the Manager and BDA opened the empty Inbox. The Manager created a sequence of three emails followed by a call task. The editor removed the Add step control after the fourth step, and Save draft persisted the task title and order.

![Fourth step in the local draft](phase-2-3-evidence/call-task.png)

**Through the API**, the mailbox response withheld its password. A daily cap of 30 became 10 during initial warm-up. The DNS fixtures passed SPF, DKIM and DMARC. One simulated test message went to the sender in memory. The Manager added a shared second-brand mailbox, paused and resumed the first, and changed the BDA daily target. A stale policy revision and a cap of 51 were refused. BDA and Sales could neither browse nor test or pause mailboxes.

The server refused activation on local HTTP. Turning off tracking kept the sequence in draft. A stale update failed. BDA could read sequences but could neither create nor activate one. Sales could read neither the sequence list nor Inbox.

**Still to verify** with disposable data and capture-only infrastructure are actual brand-based selection and rotation, DNS failures and bounce pauses, cap enforcement at delivery, first-email content guards, activation over public HTTPS, timed calls, reply matching, handling and owner visibility. The configured sandbox mailbox can deliver externally and must remain inactive for this work.

## Phase 3

**In Chrome**, the Manager created and started a campaign. A visitor submitted the form twice. Both submissions showed the same neutral response without visitor details. The Manager opened Submissions and later paused the campaign. Manager, BDA and Sales each clicked Profile, Outreach, Qualification and Activity on the new company. Each click reached its expected route.

![One created company and one repeat](phase-2-3-evidence/campaign.png)

![Public confirmation page](phase-2-3-evidence/thank-you.png)

**Through the API**, the draft form returned 404. After activation, two submissions referred to one New company with locked contacts and no visitor text copied into notes. The inbound company appeared before an older found company in the New queue. Erasing one submission cleared its email and request and kept consent. Rotating the link invalidated the original. Pausing hid the replacement form.

BDA and Sales could read campaign counts but could neither retrieve nor rotate the private link, start the campaign or read personal submissions. Campaign lists omitted the token. All three roles read the weekly scorecard. Only Manager and Sales received both revenue fields. The Manager changed the contacts target and both teammates saw the new value.

Scheduled DNA refresh was disabled with a 25-company daily limit, two million monthly tokens and a 22:00 to 06:00 window. A negative daily limit was rejected. Zero was accepted as designed and the job stayed disabled. Only the Manager could read refresh settings or edit scorecard targets.

**Still to verify** are production consent approval, spam and rate-limit behavior, the assigned check queue, mobile layouts, a scheduled refresh with material changes, and weekly scorecard totals against a populated history. Keep live campaigns off during the walkthrough.

## Scheduled delivery, replies and DNA refresh

[Run these three checks locally](../../scripts/qa/README.md) with Chrome, Playwright and the built app. On 14 December 2026 the repository runner reproduced the 31, 17 and 25 passing assertions on local sandbox commit `b7f2690`.

**13 December 2026, local integration worktree `bcc4018`**. Three follow-up runs passed all 73 [recorded assertions](phase-2-3-evidence/worker-checks.csv), including repeated setup checks. No new product defect was reproduced. This run used the existing local build with real authenticated sessions, a separate database per scenario and a loopback HTTPS server with a temporary certificate.

| Scenario | Passed | Result |
|---|---:|---|
| Day 4 image and reply | 31/31 | The worker sent the follow-up into memory at its deadline. An incoming reply stopped the remaining step. |
| No verified fact | 17/17 | The worker blocked the follow-up, stored no picture and sent no second message. |
| Scheduled DNA refresh | 25/25 | A material change prompted human review and left qualification untouched. |

### From sequence editor to Inbox

In Chrome, the Manager opened a three-email draft. Only the two follow-ups offered **Attach company image**. Ticking the second message added a single image marker, unticking removed it and saving with it selected preserved a three-day delay.

![Chrome editor showing the second message with its image marker and attachment option](phase-2-3-evidence/day-four.png)

The Manager enrolled one qualified fixture company and activated the sequence through the API. The first captured email carried no inline attachment. The next worker check, one millisecond before the follow-up was due, produced nothing. At the deadline, the second message contained one 1,120 by 630 PNG linked from the HTML by content ID. Neither HTML nor plain text exposed the marker. The message ledger recorded the generated file as inline. Repeating the scenario without qualifying evidence stopped delivery with `No verified fact to show yet. Run the DNA check.`

The incoming mailbox fixture supplied two messages referencing the second email. Only the original recipient's reply matched. The Manager and owning BDA each saw one waiting reply. The other assigned BDA saw none and Sales received HTTP 403. The enrollment became `REPLIED` and the next scheduled tick sent nothing. In Chrome, the owner clicked **Mark as handled**. The Manager's waiting count dropped to zero.

### Scheduled company checks

The worker fetched no pages while disabled or at 14:00 Dubai time. At 23:00 it saved a baseline for a company scoring 85. It skipped day six, found a new sentence on day eight and recorded a material change. On day sixteen the page was unchanged and the model fixture was not called again. An initial test expected the wrong status name. The rerun verified the application's `NO_CHANGE` result.

All four profiles could read the change. Only the Manager and owning BDA saw **Material change detected** and **Requalify**. The score, qualification status, run ID and lead revision stayed unchanged. No qualification job, new qualification run or outreach email was created. Dates in the screenshot reflect the simulated clock.

![Owning BDA sees an optional requalification prompt and unchanged score](phase-2-3-evidence/material-change.png)

**Limits.** The test seeded fictional training, qualification, evidence and ownership directly in disposable tables. It invoked the delivery and refresh workers at chosen times using local website, model, SMTP, IMAP and DNS fixtures. This covers the editor, scheduled worker decisions, captured messages and role-specific screens. It leaves production timer operation, external delivery, live provider behavior and real mail client rendering unverified. No external credentials or live mail were used.
