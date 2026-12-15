# Phase 6 sandbox test guide

## Build 33 guide for workspace administration and cost

15 December 2026 · Sandbox `e5422ba` · [Open IMT](https://imt.sb.zengineeringapp.com)

The Manager can model workload under Settings → AI cost planner. Your data describes export limits. Request history supports investigation of operation traces. Hosting controls are specific to the installation.

Use Reset defaults after comparison. Read the export notice without requesting a ZIP. Separate tenant administration, trace privacy, retention and restore cases require an isolated installation. Never place a workspace export in the team handoff.

### Recorded exercise

**23 · 03:32 · Manager · Estimate the workload**

Expand AI cost planner in Settings. Enter 10 for Leads / day. Keep 22 workdays and five candidates per lead. Compare the six estimates and the displayed workload.

Expected result — Expect 220 leads and 1,100 candidates per month. The estimates depend on pricing. Changing the preview makes no paid calls.

**24 · 03:41 · Manager · Protect workspace data**

Reset defaults in the planner and collapse it. Open Your data. Read the availability and request limits, then close the panel. Leave previous exports untouched.

Expected result — The Manager can see the export controls. A download is available for 24 hours. This exercise creates no export.

**26 · 04:02 · Manager · Leave a clean workspace**

Open Projects. On your own QC Dealer Applications card choose More actions and Delete project. Verify the name and counts. Type the exact name. Confirm Delete project. Refresh the library.

Expected result — The rehearsal ended with zero projects, zero deliveries and all four accounts preserved. Never remove a colleague’s project to match that count.

The QC kit includes the two-company CSV, training text and narrated exercise. The phase CSV below is a separate fictional fixture. Use the detailed reference for further tests. Earlier build numbers identify historical evidence. The recording covers the exercise above. Other cases require separate sign-off.

## Detailed reference

Use the sandbox test accounts in three isolated browser profiles. Create a fresh practice project per round. Keep every mailbox disconnected. Avoid active customer installations. Never use production data, live addresses or active customer credentials. The host scenarios require separate disposable installations on an isolated sandbox host.

Start with the [team guide](user-guide.md) and [test CSV](test-companies.csv). Preview all five rows. Check the comma, non-ASCII characters, duplicate domain, missing website and invalid website warning. The practice CSV has no live qualification evidence. For the full workflow use a separately approved public company that publishes wholesale application instructions. Do not treat a practice record as a real prospect.

## End-to-end walkthrough

1. Manager opens Settings, checks the workspace and opens the setup guide. Create a project, capture the company site and attach a service note. Review and publish the rules. Confirm a duplicate publish is refused.
2. Manager adds both team roles to the project and assigns a company to the BDA. Check that an already-open browser can follow the project link. Record any refresh needed.
3. BDA reviews sources, runs DNA and checks qualification. Confirm the result alone leaves the stage Assigned. Save a new source. Expect a stale warning. Recheck and confirm an appropriate fit manually.
4. BDA chooses Give to Sales with a simulation note. Leave the recipient unassigned. Do not start a sequence. Sales takes the lead and moves a practice booking. The old booking must reject a result.
5. Sales records a simulated offer and a zero-value practice win. The Manager checks the original score, one simulated call, one deal and no deliveries. Reopen the activity history. Compare project and company filters with the unfiltered error list.
6. Record the build and steps below. For another round create a new project. Never delete an existing team project to reset a test.

## Acceptance cases

The references count checklist items in task-file order. A blank result means pending. Use Pass, Fail or Blocked with a dated evidence reference. Check the release checklist separately for each build.

| ID | Role | Action | Expected result | Result | Notes |
|---|---|---|---|---|---|
| 6.1, acceptance 1 | Manager | Save a synthetic profile, logo, stage label and cap. Reload and compare each field. | A Manager changes the company name, address, logo, a stage name and the audit cap without code. | | |
| 6.1, acceptance 2 | Manager | Use two isolated preview fixtures with and without the postal address. Compare footer occurrences without sending. | Emails carry the address when the signature lacks one, and never twice. | | |
| 6.1, acceptance 3 | Manager | Attempt a setting outside the registry and compare stored values before and after. | The registry cannot be used to write secrets. | | |
| 6.1, acceptance 4 | Tester | Run the release checks against the candidate on the sandbox runner. | `npm test` and `npm run build` pass. | | |
| 6.2, acceptance 1 | Manager | Start on a fresh test install, follow all five steps and test an isolated mailbox emulator. | A new Manager gets from setup link to a published first project and a tested mailbox using only the wizard. | | |
| 6.2, acceptance 2 | Manager | Remove the qualifying fixture and refresh the checklist. Restore it and refresh again. | Nothing is stored about step completion; the checklist is always correct. | | |
| 6.2, acceptance 3 | Manager | Open an existing workspace in a fresh browser and verify direct navigation still works. | Existing installs see no wizard. | | |
| 6.2, acceptance 4 | Tester | Check the build and test report for setup regressions. | `npm test` and `npm run build` pass. | | |
| 6.3, acceptance 1 | Operator | Create two disposable installations on a scratch sandbox host. Compare key fingerprints, ports, networks and volumes. | A scratch host runs two customer installs and Innovista's, each with its own key, volume, network, port and vhost, and each answers `/api/health`. | | |
| 6.3, acceptance 2 | Manager | Reach each plan cap and try one extra item. Inspect the plan and unchanged counters. | A customer admin cannot raise any limit from the app. | | |
| 6.3, acceptance 3 | Operator | Compare one managed and one customer-key run including a retry. Reconcile the usage ledger. | The allowance counts every AI call made with our key, and none made with theirs. | | |
| 6.3, acceptance 4 | Operator | Simulate a failed health check and inspect remaining bindings and files. | A failed `create` leaves nothing running or bound. | | |
| 6.3, acceptance 5 | Tester | Review the release build and test status for the customer branch. | `npm test` and `npm run build` pass. | | |
| 6.4, acceptance 1 | Operator | On a dedicated disposable host create, suspend, check status, resume and check status again. | On a scratch host, `create`, `suspend`, `resume` and `status` work for a test customer; while suspended, no mail leaves (container stopped) and the vhost shows the 503 page. | | |
| 6.4, acceptance 2 | Operator | List both fixtures. Compare usage and health and inspect output for business records. | `list` shows health, usage and state for every customer without exposing any lead data. | | |
| 6.4, acceptance 3 | Operator | Review one audit record per state change, operator identity, reason and timestamp. | Every state change is one line in `audit.log` with who, what and why. | | |
| 6.4, acceptance 4 | Tester | Review the release build and test status for platform tools. | `npm test` and `npm run build` pass. | | |
| 6.5, acceptance 1 | Manager | Request an export, wait for Ready and inspect the ZIP using disposable canary data. | A Manager downloads one zip of everything they own, with no credential in it. | | |
| 6.5, acceptance 2 | Operator | Suspend a throwaway install. Test missing consent, wrong confirmation and authorized removal. Check resources and archive expiry. | A test customer is deleted by script; the verification finds no container, volume, network, vhost, env file or backup directory, and a final encrypted archive exists for the retention period. | | |
| 6.5, acceptance 3 | Manager | Use two isolated workspaces and one dummy unsubscribe address. Check both recipient gates without delivery. | One customer's suppression list never affects another's and starts empty. | | |
| 6.5, acceptance 4 | Tester | Review dependency audit, build and automation results on the candidate revision. | `npm test` and `npm run build` pass; `npm audit` clean for `fflate`. | | |
| 6.6, acceptance 1 | Tester | Walk through each role section and compare visible controls. | `docs/guides/phase-6/user-guide.md` covers Manager, BDA and Sales for this phase. | | |
| 6.6, acceptance 2 | Tester | Compare this table with every task checklist. Exercise negative paths and handoff. | `docs/guides/phase-6/test-guide.md` covers every acceptance item, the negative tests and one end-to-end scenario. | | |
| 6.6, acceptance 3 | Tester | Review each image for origin, visible text and masking. | Screenshots come from the sandbox and contain only test data. | | |
| 6.6, acceptance 4 | Tester | Inspect both documents for private or live business information. | No password, key or real company in either guide. | | |
| 6.6, acceptance 5 | Testing lead | Follow the guide without developer assistance and record deviations. | The user (or their testing lead) has walked through the test guide once on the sandbox. | | |
| 6.7, acceptance 1 | Manager | Reset the planner, change leads, days and candidate ratio one at a time. | Start with 25 team leads per day, 22 workdays per month and five candidates per lead. Allow changes to all three. | | |
| 6.7, acceptance 2 | Manager | Compare all six routes with the approved price sheet. Include the minimum card fee. | Compare Gemini 3.1 Flash-Lite, GPT-4.1 mini and Claude Haiku 4.5 directly and through OpenRouter. Verify available models, pricing and fees at implementation time. | | |
| 6.7, acceptance 3 | Manager | Uncheck each feature. Compare totals and download the CSV. Clear all and restore. | Show costs by feature, with every feature checked initially. Unchecking a row removes its amount from the display, totals, charts and export immediately. Provide select all, clear all and reset. | | |
| 6.7, acceptance 4 | Manager | Scroll through the feature list at 1440 and 390 pixels while changing the workload. | Keep workload controls and live estimates visible while scrolling. Use a compact comparison on small screens. | | |
| 6.7, acceptance 5 | Manager | Edit a measured row and an unpriced item. Reconcile monthly cost with one account-level fee. | Allow edits to usage frequency, token counts and rates. Distinguish measured usage, assumptions, proposed features and unpriced services. Avoid counting research twice or charging a card fee per feature. | | |
| 6.7, acceptance 6 | Manager | Print to preview and download CSV. Compare usage ledger and settings before and after. | Support CSV export and printing. Simulations make no paid calls and never change provider settings or actual spend records. | | |
| 6.7, acceptance 7 | Manager | Reset and inspect both volumes. Clear all and check every total. | Verify 550 leads and 2,750 candidates at defaults, zero total with all features off, and live updates while scrolling on desktop and mobile. Include in task 6.6 guides if shipped. | | |
| 6.8, acceptance 1 | Manager | Start a qualification job and follow parent and child IDs after a worker restart. | Instrument the server with OpenTelemetry. Give each incoming application request, scheduled job and worker run a trace. Propagate context through async tasks and link queued work to its initiating operation. Record each outbound network request, provider call, fallback, timeout and retry separately. Capture successful and failed calls, including those that never create a lead. | | |
| 6.8, acceptance 2 | Tester | Use sandbox provider fixtures for web, maps, decision, SDK and chat adapters. Count retries. | Cover Tavily, Places, website retrieval and redirects, model listing and tests, OpenRouter including Jev, Gemini, other compatible providers, and other network integrations. Include every AI feature from discovery through training, DNA, research, qualification, drafts, replies, signals and video scripts. Instrument shared clients and check SDK traffic for gaps or double counting. | | |
| 6.8, acceptance 3 | Manager | Filter by account and project. Compare success, failure and timeout operations against the fixture. | Capture time, duration, feature, project, actor or worker, relevant company or run IDs, provider, model, operation, safe destination, response status, sanitized error and attempt number. Use trace and span IDs to associate the calls. Keep one searchable record per attempt, including successful requests. Report missing telemetry or dropped spans. | | |
| 6.8, acceptance 4 | Manager | Open a discovery trace and compare sanitized instructions, response fields, evidence and saved result. | For searches show the sanitized query, returned domains, usage units and filtering decisions. For AI show ordered system and user messages, relevant tool inputs and results, visible model response, parsing or validation outcome and final decision. Distinguish model output from the application’s saved result. Never request or expose hidden reasoning. | | |
| 6.8, acceptance 5 | Manager | Reconcile usage for a normal call, repair, cached input, missing usage and a failed call. | Show provider-reported input and output tokens separately, cached or reasoning token counts when available, search credits, cost, currency and pricing source. Label missing values as unknown. Reconcile attempts and totals with AI cost tracking and API usage. Avoid counting a parent span, SDK span and HTTP span as three charges. Keep cost planner estimates distinct from actual usage. | | |
| 6.8, acceptance 6 | Manager | Apply each filter alone and together, inspect a row, then clear filters. | Provide a Manager-only request list with filters for time, project, company, actor, feature, provider, model, outcome and trace ID. Expand a row into a timeline with separate request, response and usage panels. Show per-attempt and whole-run totals, including failed or repaired attempts. | | |
| 6.8, acceptance 7 | BDA and Sales | Repeat history, detail and export reads as each restricted role and in View as. | Enforce stored Manager role and workspace isolation server-side for lists, details, payloads and exports. Scope every child lookup to its project. Deny BDA, Sales and impersonated views. Audit sensitive content access using metadata only. | | |
| 6.8, acceptance 8 | Manager | Enable approved synthetic capture, inspect one record, disable it and verify removal. | Keep routine spans metadata-only. Provide a Manager-controlled setting for sanitized prompt and response capture with a visible capture state. Store captured payloads separately, encrypted and size-limited, linked by trace and span IDs. Render as inert text and mark truncation and redaction. Keep raw content out of ordinary logs, metrics, URLs, baggage and external exporters. | | |
| 6.8, acceptance 9 | Tester | Use synthetic personal-data and credential markers in the fixture. Inspect storage and rendered output. | Redact before storage or export, including embedded contact details, tokens, credentials, headers, session data, mailbox contents and sensitive document data. Never retain authentication bodies or full fetched pages. If redaction fails, retain metadata only. Use local storage by default and respect each installation’s export, retention, contact erasure and project deletion rules. | | |
| 6.8, acceptance 10 | Tester | Use a controlled clock and a failed collector fixture to exercise expiry, limits and dropped counts. | Define retention and storage limits before enabling payload capture. Use bounded, asynchronous delivery. Collector failures must leave business requests functional, with an observable warning and no raw payload fallback. | | |
| 6.8, acceptance 11 | Manager | Follow a search preview, domain reads, screening and import with a single trace family. | Trace one discovery search through website reads, AI batches, evidence verification and import. Confirm the Manager can compare the submitted query and sanitized prompt with the actual visible response, model and usage for each call. | | |
| 6.8, acceptance 12 | Tester | Exercise malformed output, recovery, fallback, batch, timeout and offline collector fixtures. | Test malformed JSON followed by repair, provider fallback, multi-company batches, background jobs, no usage data, throttling, timeouts and collector outage. Match totals to the existing ledgers. | | |
| 6.8, acceptance 13 | Tester | Compare two installations, role access, disabled capture, inert HTML, redaction and deletion using synthetic canaries. | Test cross-project IDs, unauthenticated and non-Manager access, capture disabled, secret and personal-data canaries, malicious HTML, erasure and retention. Check the UI, storage and exported spans for leaks. Document the controls and limitations in the role and test guides. | | |

## Negative paths

| Role | Action | Expected response |
|---|---|---|
| BDA | Qualify before a current check | Check the company first. |
| BDA | Choose Not a fit with no reason | Choose why this company is not a fit. |
| BDA | Choose Other and leave the reason empty | Say why this company is not a fit. |
| BDA | Give to Sales with a blank note | Write what they want. Sales reads this before the call. |
| BDA | Reopen a rejected company | Only a Manager can reopen a company. |
| Sales | Book a call less than five minutes ahead | Choose a time at least 5 minutes from now. |
| Sales | Book a call over 60 days ahead | Choose a time within the next 60 days. |
| Sales | Save a result on a moved call | There is no booked call to record. |
| Sales | Overwrite a more recent deal | Someone else updated this deal. Refresh first. |
| Manager | Request another ZIP in the same hour | An export is running or was requested in the last hour. |
| Manager | Download a file after expiry | This export has expired. |
| Manager | Attempt a blocked sender domain | Use your own domain. |
| BDA and Sales | Read a workspace export or request history | 403 with no private data |
| Any member | Read a record outside an assigned project | 404 with no company details |

## Known issues and reporting

Build 29 needed refresh after membership changes. Some failed checks lost the project association in request history. A complete answer is required before a qualification is saved. Training quality, page availability and provider output can change scores. Customer lifecycle, telemetry and export acceptance remain separate from this practice journey. This exercise excludes live delivery, real calls and customer removal.

Record the build, date and time zone, role, page, project and record number. List the exact actions, expected state, observed state after refresh, HTTP status and safe trace reference. Add a cropped screenshot with all contact details masked. Do not include credentials, session data or full prompt contents.
