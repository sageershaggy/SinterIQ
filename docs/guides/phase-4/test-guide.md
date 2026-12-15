# Phase 4 Sandbox test guide

## Build 33 guide for creative tools and evidence

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

Use Outreach to review Company video. Draft video script requires evidence of a website weakness and a recommended service. A high qualification score alone cannot establish that fact. An existing approved video can be linked in a real campaign.

The rehearsal produced a refusal for missing evidence. Record the actual response if website facts change. Leave media generation, WhatsApp, video delivery and paid audit tests to approved fixtures.

### Recorded exercise

**11 · 01:39 · BDA · Test the evidence guard**

Select Draft video script once. Read the message. Do not fabricate evidence, paste a video link or send anything. If the live evidence now permits a draft, record the change and leave it unsent.

Expected result — In this run IMT refused the script with HTTP 409. The missing evidence explains why. This is a useful guard to test.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

**Extended reviewer checks.** The cases below are for reviewer sign-off on the deployed build. Local checks are recorded separately in the repository’s Phase 4 QA report. Read the [team guide](user-guide.md) for the on-screen steps.

## Setup and reset

1. Visit [Sandbox](https://imt.sb.zengineeringapp.com). Record the build number and commit from the sidebar or /api/health. Confirm the Phase 4 controls are present. Mark unavailable controls **Blocked**.
2. Use separate browser profiles for Manager `sb-manager`, BDA `sb-bda` and Sales `sb-sales`. Use credentials supplied separately.
3. As Manager create a new QA project for each round. Assign BDA and Sales in **Settings → Research team**. Keep a second fictional project unassigned to both.
4. Import [test-companies.csv](test-companies.csv) as a new named list. It contains twelve fictional companies. The example domains do not provide real website evidence. Use a prepared fictional fixture with a current check, quoted site weakness, service recommendation, score 85, assigned brand and qualified stage for successful video and image cases.
5. Only use a capture-only mailbox that cannot deliver externally. The configured Sandbox sender delivers real mail and must remain inactive for this test. If capture is unavailable, stop before sending and use the offline test suite for delivery checks. Block external WhatsApp navigation and use fake AI for metering and retries.
6. Run tests that alter workspace settings, consume the weekly cap or delete fixtures in a disposable installation. Keep the shared Sandbox settings and real records untouched. Record **Pass**, **Fail** or **Blocked** with build and evidence in the notes.
7. For release checks run `npm run lint`, `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/*.test.ts` and `npm run build` from the project root. Use the same commit as the reviewed build.

## Acceptance checklist

### 4.1 Company images

| ID | Role | Steps | Expected result | Pass/fail | Notes |
|---|---|---|---|---|---|
| 4.1-A1 | Manager + QA | Render conversation, grid and timeline using the same quoted fact on Windows and in Docker. | Each PNG opens at 1120 × 630. The text, source and correct brand appear. | Pending | 4.1, acceptance 1. Record both builds. |
| 4.1-A2 | BDA | Try an image in email 1. Send a plain introduction to the capture mailbox. Insert the image in email 2. Repeat as a scheduled follow-up. | Email 1 refuses the image. Accepted later mail contains the inline PNG. | Pending | 4.1, acceptance 2. Check the actual captured MIME. |
| 4.1-A3 | QA | Run the existing upload size and signature tests with a normal upload and one byte over its limit. | Normal upload works. Oversize and invalid files are refused. | Pending | 4.1, acceptance 3. Compare limits before and after. |
| 4.1-A4 | QA | Use quotes, ampersands, angle brackets and an external URL as fixture text. Block network access while rendering. | Only escaped text renders. No outside request is made. | Pending | 4.1, acceptance 4. Inspect the generated SVG in the test. |
| 4.1-A5 | QA | Run the release checks and npm audit. | Tests and build pass with no new high-severity finding. | Pending | 4.1, acceptance 5. Compare to the baseline. |

### 4.2 Video

| ID | Role | Steps | Expected result | Pass/fail | Notes |
|---|---|---|---|---|---|
| 4.2-A1 | BDA | Open a qualified score-85 company with an accepted introduction. Draft, edit and save a script. Save an allowed link and send through the capture mailbox. | The accepted message contains the saved link. The video shows Sent. | Pending | 4.2, acceptance 1. Record the message ID. |
| 4.2-A2 | QA | Use a fake AI provider with a named contact, phone and company email. Inspect the serialized prompt on both attempts. | Only quoted weaknesses, offer and brand are supplied as company facts. All contact details stay private. | Pending | 4.2, acceptance 2. Use fictional contact details. |
| 4.2-A3 | QA | Block outbound HTTP during link save, prefill and mocked send. | A valid link works without a fetch. | Pending | 4.2, acceptance 3. Inspect the request log. |
| 4.2-A4 | Manager + QA | Remove the link, suppress the recipient, simulate an SMTP disconnect and test an accepted send on separate records. | Only acceptance with the exact link marks Sent. Definite refusal leaves Ready. Uncertain delivery blocks retry. | Pending | 4.2, acceptance 4. Check the ledger and audit reservation. |
| 4.2-A5 | QA | Run the release checks including both video test files. | Tests and build pass. | Pending | 4.2, acceptance 5. Include Sales route checks. |

### 4.3 Weekly audits

| ID | Role | Steps | Expected result | Pass/fail | Notes |
|---|---|---|---|---|---|
| 4.3-A1 | Manager + Sales | In an isolated week, record ten different audits across two projects. Try an eleventh manually and by video at Replied. | Both attempts are refused. The count resets Monday in the workspace zone. | Pending | 4.3, acceptance 1. No external delivery. |
| 4.3-A2 | QA | Simulate a definite rejection before delivery. Recheck usage and try a different eligible company. | A definite failure releases the slot. The new audit can proceed. | Pending | 4.3, acceptance 2. An ambiguous outcome is a separate case. |
| 4.3-A3 | All roles | Record an audit. Look for Void audit as BDA and Sales, then use it as Manager. | Only Manager can void. One slot returns. The stage stays put. | Pending | 4.3, acceptance 3. Record the stage before and after. |
| 4.3-A4 | BDA + Sales | Open Today and inspect GET /api/audits/week with a second project outside the assignment. | Overall usage counts the whole team. The other project’s companies are absent. | Pending | 4.3, acceptance 4. Repeat with each role. |
| 4.3-A5 | QA | Run the release checks including weekly reservation and route tests. | Tests and build pass. | Pending | 4.3, acceptance 5. Include simultaneous reservations. |

### 4.4 WhatsApp

| ID | Role | Steps | Expected result | Pass/fail | Notes |
|---|---|---|---|---|---|
| 4.4-A1 | BDA + QA | Generate a link with reserved punctuation in the message. Intercept the navigation and inspect the routes. | Only a correctly encoded https://wa.me/ link is generated. IMT sends nothing. | Pending | 4.4, acceptance 1. Block external navigation. |
| 4.4-A2 | Manager + BDA | Test a disabled switch, a locked company and a qualified number without consent. Then satisfy all three conditions. | A link is available only with an enabled switch, qualification and current consent. | Pending | 4.4, acceptance 2. Use separate fictional numbers. |
| 4.4-A3 | BDA | Record an opt-out. Delete only that disposable fixture and reimport the same phone. Try another link. | The opt-out still blocks the link across the workspace. | Pending | 4.4, acceptance 3. Use a disposable database. |
| 4.4-A4 | Manager + QA | Compare the locked company response and audit detail with the complete test number. | Before qualification the phone is masked. Audit text exposes at most the last four digits. | Pending | 4.4, acceptance 4. Check a second contact too. |
| 4.4-A5 | QA | Run the release checks including WhatsApp tests. | Tests and build pass. | Pending | 4.4, acceptance 5. Use offline fixtures. |

### 4.5 AI cost

| ID | Role | Steps | Expected result | Pass/fail | Notes |
|---|---|---|---|---|---|
| 4.5-A1 | QA | Install the usage schema twice in a fresh database and twice on a disposable existing copy. | ai_usage_events exists and earlier rows remain. | Pending | 4.5, acceptance 1. Check both startup paths. |
| 4.5-A2 | QA | Render one image and draft a script with one successful fake model call. Count events for that project and lead. | One image event and one script event appear. Each retry counts separately. | Pending | 4.5, acceptance 2. A local template uses no model tokens. |
| 4.5-A3 | QA | Send unique fictional phrases to the fake AI. Inspect usage columns and rows. | No prompt or output text appears in usage storage. | Pending | 4.5, acceptance 3. Never use customer data. |
| 4.5-A4 | Manager + QA | Compare project usage before and after installing metering on the same fixture. | The days, run count, input tokens and output tokens remain unchanged. | Pending | 4.5, acceptance 4. Check that runs are counted once. |
| 4.5-A5 | Manager | Leave the test model price blank and inspect Settings → AI cost. | Not priced appears for the unknown rate. It does not display $0.00. | Pending | 4.5, acceptance 5. Distinguish known zero prices. |
| 4.5-A6 | QA | Run the release checks including AI cost tests. | Tests and build pass. | Pending | 4.5, acceptance 6. Check unit and token totals. |

## Refusals to check

| Action | Expected response |
|---|---|
| Try a video on a New company as BDA | 409 “Check and qualify this company first.” |
| Try a score-70 company before a reply at default settings | 409 “A video is made for companies scoring 80 or more, or that replied.” |
| Try Sales video drafting before the hand-off | 403 “Sales can reply with a video after the company is given to Sales.” |
| Send ordinary mail as Sales without a video ID | 403 “Sales cannot do this.” |
| Alter the Sales video reply body | 403 “Sales can only send the prepared video reply.” |
| Save an old script after another editor saved | 409 “This script changed. Refresh and try again.” |
| Save a plain HTTP link or an unlisted host | 400 “Video link must use https://.” or “Video link host is not on the allowed list.” |
| Remove the video link in the BDA composer | 400 “The message must contain the video link.” |
| Try a video before an introduction | 409 “Send an introduction to this address before sending a video.” |
| Record before Replied | 409 “Record the audit after the company replies.” |
| Attempt an eleventh audit at the default weekly cap | 409 “10 of 10 audits sent this week.” |
| Open WhatsApp with its switch off | 409 “WhatsApp is not switched on for this workspace.” |
| Open WhatsApp without consent or after opt-out | 409 “Record a WhatsApp opt-in for this number first.” or “This number asked not to be contacted on WhatsApp.” |
| Try Sales WhatsApp before Replied | 403 “Sales can open WhatsApp only once a company has replied.” |
| Edit video settings as BDA or Sales | 403 “Administrator access required.” |
| Request another project's company through the assigned project | 404. No company details appear. |

## One company from start to finish

1. **Manager** assigns the prepared company and verifies a capture-only sender, a test video host and an available audit slot.
2. **BDA** reviews the current check and qualifies the company. Send a plain introduction to the capture mailbox, then a follow-up containing the reviewed company image. Confirm two accepted messages.
3. **BDA** records a fictional reply and gives the company to Sales. Save the video script and link. If the fixture includes consent, generate a WhatsApp link with navigation blocked.
4. **Sales** opens the hand-off at Replied, checks the recipient and confirms the fixed video reply. Verify one accepted video, three total messages and one audit. Do not record it again by hand.
5. **Manager** checks weekly usage, stage and costs. A video from a local template has no model charge. Close the test round by recording the build and results.

## Known limits

Test domains alone cannot supply a verified site quote. Recording and hosting a video, sending inside WhatsApp and carrier delivery are outside this phase. The team guide includes Sandbox screenshots. A reviewer run remains pending.

## How to report a bug

Record the build, page, role, test ID, fictional company, exact steps, expected result and actual outcome. Attach a cropped screenshot with only test data. Leave out credentials, personal contact details and private video links.
