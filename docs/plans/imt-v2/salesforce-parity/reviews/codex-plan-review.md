# Salesforce-parity programme review

**Recommendation: continue development, but resolve the critical and high-severity findings before merging Wave 1.**

I reviewed the programme, coder rules, all four Wave 1 briefs, approved research, AGENTS.md, relevant implementation files and existing tests. I also inspected the in-progress Wave 1 A and C tests where available.

The review covers integration commit `e8a1956`, including programme commit `f6c96ed`.

| Severity | Findings |
|---|---:|
| Critical | 2 |
| High | 10 |
| Medium | 9 |
| **Total** | **21** |

The most urgent issues are automatic unsubscribe detection, suppression of the wrong recipient, incorrect plain-English filters, Sales permissions, and the assistant evaluation gate.

## 1. Critical findings

### 1. Automatic unsubscribe detection can block legitimate replies

**Critical · W1-B**

**Evidence**

- `w1-b-safety-alerts.md:13–23`
- `server/reply-intelligence.ts:17–18,159–183`
- `server/imap.ts:68–85`
- `server/outreach.ts:341–362`

The heuristic searches the entire subject and message body for the word `unsubscribe`. Every outgoing IMT email includes that word in its footer.

An ordinary reply such as the following can therefore trigger a permanent workspace suppression.

> Yes, please send the proposal.
>
> On Tuesday, Innovista wrote...
>
> Unsubscribe: https://...

IMAP parsing retains quoted text. The current heuristic was suitable as a suggestion for human review. Automatically acting on it substantially increases the consequences of a false positive.

**Fix:** Give W1-B ownership of `server/reply-intelligence.ts`. Detect explicit requests in the newly authored portion of the reply, remove quoted correspondence and known IMT footers, handle negation, and leave ambiguous requests for human review.

**Required tests:** Quoted plain-text and HTML footers, positive replies containing quoted opt-outs, “do not unsubscribe me”, explicit opt-outs, forwarded messages, out-of-office replies and multilingual or ambiguous requests.

### 2. Reusing the Inbox unsubscribe operation can suppress the wrong person and rewrite history

**Critical · W1-B**

**Evidence**

- `server/inbox.ts:300–319`
- `server/funnels.ts:388–439`
- `server/outreach.ts:50–80`
- `tests/contact-campaigns.test.ts:489–500`
- `AGENTS.md:72,89–90`

The Inbox calls `recordOutcome`, which suppresses the lead's primary contact address, then separately suppresses the incoming sender.

If a secondary contact requests removal, this can suppress both addresses. `recordOutcome` also updates every enrollment whose status is not already `UNSUBSCRIBED`, including historical completed or stopped enrollments.

The existing contact campaign test explicitly requires the secondary contact's opt-out to stop the primary contact's sequence while leaving the primary address unsuppressed.

**Fix:** Create one recipient-specific unsubscribe operation shared by Inbox, IMAP and public unsubscribe handling. Suppress the verified sender's address, stop eligible active sequences, preserve completed history and distinguish an individual opt-out from a company-wide response.

Test secondary contacts, custom recipients, cross-project address reuse, concurrent delivery, duplicate ingestion through two mailboxes and previously completed sequences.

## 2. High-severity findings

### 3. The promised suppression undo path does not exist

**High · W1-B**

**Evidence:** `w1-b-safety-alerts.md:20–23`, `server/outreach-schema.ts:27–29`, `server/outreach.ts:50–56`, `server/suppression-import.ts:53`, `src/YourData.tsx:125`.

I found suppression creation, checking and import, but no removal API or UI. The table stores only recipient, reason and creation time. It cannot reliably distinguish an automatic classification from a recipient-confirmed unsubscribe, bounce or imported suppression.

**Fix:** Define an audited Manager-only correction operation for demonstrably incorrect automatic classifications. Preserve independent suppression reasons and record the correction time and source message identity. Never automatically restart stopped sequences.

The historical-reply test in the brief depends on this design being settled first.

### 4. New Sales routes will return 403 unless the allowlist changes

**High · W1-B and W1-D**

**Evidence:** `server/app.ts:509–526`, `server/roles.ts:139–237`, `tests/sales-role.test.ts:866–1154`.

Neither brief owns `server/roles.ts`. Sales access is denied by default. The calendar download, deal-field PATCH, reasons summary, task routes and any permitted contact editing will therefore be inaccessible to Sales unless explicitly registered.

The router-walk test also maintains its own allowlist.

**Fix:** Assign one integration owner for both allowlists. Specify each permitted method and path individually. Test assigned-project success, unassigned-project 404, forbidden-operation 403, View as restrictions and archived-project writes.

Do not relax the general Sales guard.

### 5. W1-C's plain-English filters cannot be implemented correctly with the existing filter object

**High · W1-C, already visible in draft tests**

**Evidence**

- `w1-c-assistant-numbers.md:31–35`
- `shared/lead-filters.ts:238–268`
- `server/lead-filters.ts:198,334–347,392–400`
- `server/lead-query.ts:187–191`
- `SinterIQ-assistant-c/tests/plain-filters.test.ts:8–20`

The draft tests already encode several incorrect interpretations.

| Phrase | Draft interpretation | Actual problem |
|---|---|---|
| No email | `NOT_CONTACTED` | An unsent company can have an email address. |
| My overdue calls | `search=calls:overdue` | Search treats this as literal text. |
| Not a fit this week | Date added this week | Older companies rejected this week disappear. |
| New from LinkedIn | `search=source:LinkedIn` | Search does not inspect the acquisition channel. |
| Won this month | Created this month | Most deals are created before they close. |
| My calls as Sales | Lead assignee equals me | Sales ownership lives on the hand-off and scheduled call. |

**Fix:** Expand the shared filter vocabulary and SQL implementation with explicit email-presence, acquisition-channel, stage-transition-date and overdue-call filters. Define role-specific ownership. Carry them through navigation, filter chips, Companies, saved views and CSV export.

Add end-to-end API tests that verify the returned company IDs. Parser-output tests alone will currently approve incorrect behaviour.

### 6. New assistant tools risk exposing restricted data

**High · W1-C**

**Evidence:** `AGENTS.md:114–119`, `server/assistant/tools.ts:236–259,305–329`, `server/assistant/projections.ts:47–100`, `server/assistant/threads.ts:138–173`, `shared/project-nav.ts:73–115`.

The existing assignment tool checks a typed name before lookup and returns only a count to the provider. The new brief permits names in metric results when typed. These results can subsequently become part of conversation history.

Other risks include raw industry, brand, campaign and lane labels containing personal information, Sales obtaining sequence data through chat, and inconsistent owner aliases between tools in one answer.

The draft W1-C metrics tests already deny Sales sequence results, which is a good start.

**Fix:** Specify a role-by-tool access matrix, fixed safe result schemas, stable per-turn aliases and sanitization of all database-derived labels. Keep owner names out of provider results wherever possible. Update the assistant privacy rules in AGENTS.md deliberately.

Test attempted name enumeration, previous-message names, hostile labels, sensitive content, membership removal mid-turn and role changes between tool calls.

### 7. Adding eight assistant evaluation questions will hit the existing rate limit

**High · W1-C**

**Evidence:** `scripts/assistant-eval.ts:18–21,445–491`, `server/assistant/turn.ts:70–88`, `tests/assistant-eval.test.ts:145–146,269–350`.

The existing evaluation sends 20 questions using one account. The server allows 20 messages per account in 15 minutes. Appending eight questions to that loop causes the 21st request to fail during a normal scripted evaluation.

There is a second problem. The current unlock threshold is `correct >= 18`. Extending the question list without changing that threshold could allow all eight new factual questions to fail while still unlocking chat.

**Fix:** Give the metrics evaluation separate disposable accounts or an appropriately controlled test clock. Preserve production rate limits. Require a separate passing threshold for each evaluation group and mandatory success for privacy, authorization and incorrect-tool cases.

Test exact numeric answers, including currency, zero, missing values and incorrect numbers that contain the expected digits.

### 8. BDA revenue visibility is incomplete and the research overstates the existing restriction

**High · W1-D and W2-A**

**Evidence**

- `server/scorecard.ts:614–624`
- `server/revenue.ts:342`
- `src/Scorecard.tsx:56–57,91–125`
- `server/sales.ts:1100–1109`
- `src/LeadSales.tsx:38,69–74,399–421`
- `tests/revenue.test.ts:617–657,808–813,902–985`

A BDA can already obtain individual deal information through the company Sales detail endpoint. The aggregate revenue API and scorecard are restricted separately.

Removing the server checks alone leaves `src/Scorecard.tsx` hiding revenue. W1-D is explicitly server-only.

**Fix:** Assign the frontend visibility change to a named stream. Preserve Manager-only target editing and existing Sales-only mutation rules. Test the revenue drawer, aggregate values, individual deals, archived companies and multi-currency results for all three roles.

The approved BDA visibility decision supersedes the original restriction in the research. It does not grant additional deal-editing authority.

### 9. The proposed next-step field collides with an existing field

**High · W1-D**

**Evidence:** `w1-d-deal-data.md:13–19`, `shared/types.ts:17–31,286`, `server/lead-query.ts:101–108`, `server/assistant/projections.ts:343`, `shared/field-history.ts:17–25`.

`next_step` already means the qualification-derived outreach recommendation. The serializer computes and overwrites it on every read.

A new database field with the same name could be invisible to clients or silently change qualification behaviour. The existing history helper also recognizes only a fixed set of company fields.

**Fix:** Use a distinct name such as `sales_next_step` and `sales_next_step_at`. Separate commercial change history from research provenance, or explicitly extend the history model with typed commercial fields.

Require optimistic concurrency checks and test that changing commercial data preserves qualification revision, review, score and decision.

### 10. Contact editing conflicts with existing provenance and privacy requirements

**High · W1-D**

**Evidence:** `AGENTS.md:51,75,81,89–90`, `server/intel-schema.ts:60–64`, `server/lead-research.ts:699–725,763–911`.

Manual contact creation and deletion already exist, with manual, extension, imported and website provenance. The research and brief describe this as entirely new functionality.

There is an existing weakness worth correcting during this work. Duplicate manual submissions can fill blank fields on a researched contact while retaining its website evidence and source classification. The update at line 848 is also scoped only by ID.

**Fix:** Extend the existing contact routes. Separate buying role from job title and research role classification. Establish explicit provenance for manually supplied or edited fields. Update AGENTS.md to reconcile the approved manual-contact feature with the website-only rule.

Test locked-field edits, duplicate submissions, email changes during enrollment, contact erasure, WhatsApp consent handling, export redaction and absence of personal details from audit and AI inputs.

### 11. Calendar identity cannot survive rescheduling with the current data model

**High · W1-B and W1-D**

**Evidence:** `w1-b-safety-alerts.md:32–36`, `server/sales-schema.ts:26–45`, `server/sales.ts:1218–1240,1429–1443`, `tests/sales-leads.test.ts:560,682`.

Moving a call marks the old row `MOVED` and creates a new row. A UID derived from the call row ID changes on every move. The schema also has no calendar revision or call duration.

A subsequent call after “No answer” creates another row, but that may represent a genuinely new appointment.

**Fix:** Assign W1-D the scheduling-model changes. Persist a stable appointment identifier, revision and duration. Carry the identifier across moves and explicitly distinguish replacement appointments from later follow-up calls.

Test repeated moves, cancellation, reassignment, stale download links, UTC conversion, escaped company names and calendar content injection.

### 12. Forecast and revenue calculation rules are insufficiently defined

**High · W1-C and W1-D**

**Evidence:** `w1-d-deal-data.md:21–29`, `server/revenue.ts:62–126,155–192`, `server/scorecard.ts:32,376–417,626–632`, `server/sales.ts:387–418`.

The existing revenue calculation uses monthly recurring amounts, current outcome and the latest matching stage transition. Weekly targets are workspace-wide. The new targets are project-specific.

The brief leaves several financially significant decisions open.

- Whether expected value means monthly recurring revenue, total contract value or setup plus recurring revenue.
- Whether Later, archived, reopened and unowned deals contribute.
- How missing confidence or close dates are treated.
- When weighted fractional amounts are rounded.
- Whether moving a close date backwards and forwards counts as another push.
- Whether won/lost reason reports count transitions or current outcomes.

**Fix:** Document one calculation contract shared by API, scorecard, assistant and future Pipeline screens. Use project-, month- and currency-specific target records, validated monetary values and explicit timezone boundaries.

Add fixtures covering mixed currencies, month-end boundaries, legacy deals, reopened deals, repeated edits and concurrent PATCH requests.

## 3. File ownership and integration conflicts

### 13. The shared-file contract names the wrong schema file and misses several real overlaps

**High · All streams**

**Evidence:** Programme `README.md:45–50`, `rules-for-coders.md:12–16`, the four ownership sections, `server/database.ts:237–263`.

`server/schema.ts` does not exist. Schema registration happens in `server/database.ts`.

The following ownership map should be settled before integration.

| File or area | Streams | Conflict and recommended owner |
|---|---|---|
| `server/database.ts` | B, D | Both need schema registration. Integration owner merges registrations. |
| `server/export-projections.ts` | B, D | Both introduce tables. Integration owner reviews combined export coverage. |
| `server/roles.ts` | B, D | Both need Sales permissions. One integration owner. |
| `tests/sales-role.test.ts` | B, D | Both change the route inventory. Same owner as the allowlist. |
| `server/sales.ts`, `sales-schema.ts` | B, D | Calendar identity and deal changes intersect. D owns scheduling writes and schema. |
| `server/auth.ts` | B, D | B adds login history. D may need task handling during access removal. Coordinate explicitly. |
| `src/App.tsx` | A, B, potentially C | A rebuilds the shell while B adds Settings navigation. A owns the final composition. |
| `server/assistant/brief.ts` | C, D | D exports tasks, C must consume them. Add the missing integration requirement. |
| `AGENTS.md` | B, C, D | Suppression, privacy, contacts and revenue rules all change. Integration owner consolidates them. |
| `src/Scorecard.tsx` | D, W2-A | BDA visibility currently has no Wave 1 frontend owner. |
| `tests/assistant-ui.test.ts` | A, C | A may update markup assumptions while C owns the entire assistant test pattern. |
| `shared/lead-filters.ts`, `server/lead-filters.ts` | A, C, W2-A | Required for correct filters and future saved views. Give one stream ownership. |

Additional missing ownership includes `shared/alerts.ts`, `shared/notifications.ts`, `server/reply-intelligence.ts`, `src/LeadInsight.tsx` and `src/LeadStatus.tsx`.

`docs/plans/imt-v2/STATUS.md:15` also confirms that W2-B has started early in a fifth worktree. Include it in the same ownership register, particularly for database registration, intake, contacts, notifications, assignment and deletion.

## 4. Medium-severity findings

### 14. W1-A is directed to the wrong company header implementation

**Medium · W1-A**

**Evidence:** `w1-a-ux-foundation.md:12–17,29–32`, `src/Leads.tsx:2052–2149`, `src/LeadInsight.tsx:267–520`, `src/CompanyProfile.tsx:112–149`.

The actual header is `LeadHeader` in `LeadInsight.tsx`, composed by the **detail** section of `Leads.tsx`, which the brief excludes from ownership. `LeadStatus` and `FlowLine` provide the existing status and guidance controls.

The proposed universal Schedule call, Create email and Run AI buttons would also conflict with role, qualification and ownership restrictions if implemented literally.

**Fix:** Correct the ownership list. Preserve the existing action callbacks, role checks, read-only state, qualification locks and stage-specific forms. Implement Path using the existing permitted-transition logic in `shared/stages.ts:129–150`.

### 15. Pipeline Kanban cannot show accurate columns or days in stage from the current response

**Medium · W1-A**

**Evidence:** `src/Pipeline.tsx:67–103,119–142`, `server/app.ts:1580–1635`, `server/lead-filters.ts:464–466,525–553`, `server/stages.ts:22–37`.

Pipeline currently requests the first 50 matching companies. The list endpoint returns the current stage without its transition timestamp. Facet counts are obtained separately using the project-wide default scope.

Grouping this response into columns can leave entire stages empty, show incorrect owner-filtered counts and make days-in-stage unavailable.

**Fix:** Supply a server-side stage-entry timestamp and owner-filtered counts, with per-column pagination or a dedicated board query. Avoid fetching every company's CRM history separately.

Test over 100 companies, repeated stage entry, unrelated edits, migration history, hidden Audit stage and filtered totals.

### 16. UI acceptance tests cannot verify the required interactions

**Medium · W1-A**

**Evidence:** `w1-a-ux-foundation.md:39–43`, `rules-for-coders.md:25`, `src/ui.tsx:78–102,179–222`.

`renderToStaticMarkup` does not execute event handlers, keyboard interactions, focus restoration or responsive CSS. The draft `-a/tests/ui-foundation.test.ts` sensibly tests keyboard helpers separately, but that still leaves component integration unverified.

There is also an existing `src/ui.tsx`. Adding `src/ui/index.ts` creates two possible import targets, with duplicate names including Modal, Spinner and Badge. Toast is in the programme standard but missing from W1-A's component list.

**Fix:** Establish an explicit import and compatibility strategy. Require the integration reviewer to perform actual keyboard, menu, modal, mobile layout and role checks before accepting the UX stream. Use the existing warmed browser profiles required by the workspace instructions.

### 17. Alerts lack precise recipients, timing and delivery semantics

**Medium · W1-B**

**Evidence:** `server/workspace.ts:87–112`, `server/notifications.ts:22–35`, `server/alerts.ts:172–209`, `server/calls.ts:208`, `server/sales.ts:605–608`, `server/auth.ts:220–228`.

Project notifications broadcast to all eligible members. Lead notifications also broadcast unless an account ID is supplied. The brief requires owner-only reminders while simultaneously requesting project webhooks for every event.

BDA callbacks currently store a calendar date, so “due now” has no defined time. Sales calls can be booked only five minutes ahead, which bypasses a literal 15-minute reminder trigger.

**Fix:** Document recipients and webhook payloads per event, working-hours policy, callback time, catch-up handling and deduplication keys. Use durable event records with separate delivery states for bell and webhook.

Test restart, duplicate ticks, failed webhook delivery, ownership changes, late bookings, moved calls, revoked membership and archived projects.

### 18. Audit history needs a more precise security and data model

**Medium · W1-B**

**Evidence:** `server/database.ts:159–162`, `server/audit-schema.ts:3–18`, `server/auth.ts:433–450,532–552`, `shared/csv.ts:1–7`.

The existing audit schema file concerns video audits. The general `audit_events` table stores a text actor rather than a stable account ID. A filter by person becomes ambiguous after renames or duplicate names.

The brief grants auth-file ownership for failed sign-ins only while also requiring successful sign-ins. View as normally permits GET requests, so both audit downloads and calendar downloads require explicit additional checks.

**Fix:** Add dedicated authentication events with stable actor IDs where known, bounded identifiers and a defined IP-handling policy. Preserve identical login failure responses. Use `csvCell` for every exported cell and explicitly exclude credentials and sensitive raw details.

Test formula injection, duplicate names, renamed accounts, failed and successful login coverage, View as GET denial, pagination stability and cross-project filters.

### 19. Tasks have no complete lifecycle or integration contract

**Medium · W1-C and W1-D**

**Evidence:** `w1-d-deal-data.md:37–41`, `server/assistant/brief.ts:185–215`, `server/assistant/queues.ts:121–161`, `server/auth.ts:196–237`.

W1-D exports `listDueTasks`, but W1-C has no requirement to call it. A static import also creates a build-order dependency because the streams work independently.

The brief doesn't define who may create a task for somebody else, what happens when an owner leaves, whether colleagues can read company tasks or how undated tasks appear.

**Fix:** Specify the API and permission matrix, due-date timezone, deletion and reassignment policy, and treatment of undated tasks. Integrate both branches through an explicit follow-up commit if necessary.

Test Manager viewing another person's day, task ownership after membership removal, completed and reopened tasks, deleted companies and ensuring task titles never enter AI context unintentionally.

### 20. Assistant metrics have insufficient attribution rules

**Medium · W1-C**

**Evidence:** `server/scorecard.ts:192–229,316–317`, `server/funnels.ts:514–532`, `server/campaign-schema.ts:58–60`, `AGENTS.md:111`.

The existing scorecard calculates reply rate from distinct companies emailed. Positive replies are counted using qualifying hand-offs. Funnel results count enrollments, and campaigns currently use a single company campaign ID.

The draft metrics test at `-c/tests/assistant-metrics.test.ts:137–155` uses 20 messages to one company to trigger the low-reply warning. That is a sample of one company under the existing reply-rate denominator.

**Fix:** Specify each metric's counting unit, date basis, attribution window, handling of out-of-office replies, A/B attribution and treatment of companies participating in multiple sequences or campaigns.

Use shared calculations and reconciliation tests against the existing scorecard and sequence screens. Include zero denominators, exactly 30% decline, duplicate replies, multiple contacts and archived records.

### 21. Migration, export and deletion testing is too narrowly specified

**Medium · W1-B and W1-D**

**Evidence:** `rules-for-coders.md:15–16`, `server/export-projections.ts:8–99,124–148`, `server/workspace-export.ts:22–30`, `server/project-delete.ts:13–31`, `tests/workspace-export.test.ts:43–154`.

Export coverage detects previously unknown tables. It does not automatically include newly added columns in existing export projections.

A migration can therefore pass basic coverage while silently omitting new deal values, reasons, contact roles or appointment identifiers.

**Fix:** Require fresh-install, existing-database upgrade and second-open idempotency tests. Verify exported values for new columns, deliberate omission of sensitive login information, project deletion with populated new tables, foreign-key integrity and preservation of workspace-wide suppression.

---

## 5. Approved research missing or insufficiently assigned to waves

I compared the approved phase table in `docs/research/salesforce-2026-12/README.md:36–61` against the programme wave table at `docs/plans/imt-v2/salesforce-parity/README.md:52–65`.

Every named phase has a destination. Several individual deliverables are missing from the wave descriptions or have no explicit implementation owner.

| Approved deliverable | Gap | Recommended assignment |
|---|---|---|
| **C1 — Shareable list views** | W2-A mentions saved views. Sharing, ownership and permissions need explicit acceptance criteria. | W2-A |
| **C1 — 7/14/30-day inactivity** | W2-A mentions inactivity without specifying the periods or activity definition. | W2-A |
| **C1 — Won/lost reasons and competitor UI** | W1-D is server-only. W2-A does not explicitly name the outcome dialogs or reasons report. | W2-A |
| **C2 — Manual contacts and buying-role UI** | W1-D defers screens. W2-A's scope omits contact editing. | W2-A |
| **C2 — Monthly revenue target editing** | API planned, settings and forecast presentation unspecified. | W2-A |
| **C2 — Next step on every company** | W2-A mentions deal fields, which may exclude companies before hand-off. | W2-A |
| **C3 — Notify owner when a company writes again** | Missing from the W2-B summary. Existing campaign notifications are campaign-level and rate-limited. | W2-B |
| **C4 — Template snippets and draft/approved/retired lifecycle** | Template library is named, lifecycle and snippets are omitted. | W3-A |
| **C4 — Approved proof for every AI draft** | Brand voice kit is named without the approved-proof requirement or enforcement across existing drafting paths. | W3-A and W3-B |
| **C4 — Campaign start and end dates** | Cost, payback and multi-campaign membership are listed. Dates are omitted. | W3-A |
| **A3 — Eight specific Confirm operations** | W3-B says “New Confirm cards” without enumerating the approved actions. | W3-B |
| **A4 — Post-call follow-up drafts** | General email drafting is mentioned. The three approved draft types and explicit Send boundary need listing. | W3-B |
| **A5 — Cost preview and old/new/proof comparison** | “Find and fill companies” does not establish either acceptance requirement. | W4-B |
| **A6 — Practice call with likely objections** | Coach, training and approved answers are named. Practice calls are missing. | W4-B |
| **A7 — Thumbs up/down collection** | A quality screen is named, but collecting feedback and displaying test, usage and cost data are unspecified. | W4-B |
| **Per-phase team guides** | Research requires a team guide and test guide for each phase. Programme completion specifies a final guide book and per-phase test guides. | Every wave |

The repeat-inquiry gap is particularly important because W2-B is already running. `server/campaign-form.ts:525–550,949–962` currently sends a throttled campaign notification to the configured assignee or Managers. That does not guarantee notification of the existing company's current owner.

## 6. Programme-level design risks

Three additional decisions should be recorded before later waves begin.

- **Monday summary email.** `AGENTS.md:36` limits the system sender to account links and test messages. Define an authorized internal reporting sender, recipient eligibility, timezone and opt-out policy before implementing W2-A.
- **Multiple deals per customer.** W1-D places forecast information on a single hand-off while W4-A introduces multiple deals. Define the future migration now so close-date history, reasons and forecasts can attach to individual opportunities.
- **Assistant privacy during later waves.** A2–A6 introduce call preparation, email drafting, reply triage and training operations. `AGENTS.md:115–119` currently forbids several underlying text sources from entering chat. Define safe projections and confirmation boundaries before those features are built.

## Recommended merge gates

| Stream | Required before acceptance |
|---|---|
| **W1-A** | Correct header ownership, actual filtered board data, existing action permissions preserved, interactive keyboard and responsive checks. |
| **W1-B** | Quoted-footer protection, recipient-specific suppression, audited correction design, calendar identity, Sales authorization and durable reminders. |
| **W1-C** | Real SQL-backed filters, privacy matrix, metric reconciliation, independent evaluation threshold and rate-limit-safe scripted evaluation. |
| **W1-D** | Distinct next-step field, contact provenance, forecast contract, task lifecycle, migration coverage and explicit revenue UI integration. |
| **Integration** | Combined route allowlist, schema registration, export projections, AGENTS.md updates, cross-stream tests and full suite. |

**Verification scope:** This was a read-only source and plan review. I made no changes, ran no builds or tests, launched no browsers, accessed no credentials or application data, and made no paid API calls. The draft-test observations reflect work in progress and should be rechecked against the completed stream diffs.