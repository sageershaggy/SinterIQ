# Task 6.8 · Manager request history with OpenTelemetry

**Phase 6 backlog · On hold · Size L.** Include in the [Phase 6 guides](task-06-guide-book.md) when shipped.

Managers need to answer which query went to a search provider, what evidence reached the AI, what it returned, why IMT accepted or rejected the response and how many tokens each attempt consumed. Start from a company, project, workspace activity or trace ID.

## Trace coverage

- [ ] Instrument the server with OpenTelemetry. Give each incoming application request, scheduled job and worker run a trace. Propagate context through async tasks and link queued work to its initiating operation. Record each outbound network request, provider call, fallback, timeout and retry separately. Capture successful and failed calls, including those that never create a lead.
- [ ] Cover Tavily, Places, website retrieval and redirects, model listing and tests, OpenRouter including Jev, Gemini, other compatible providers, and other network integrations. Include every AI feature from discovery through training, DNA, research, qualification, drafts, replies, signals and video scripts. Instrument shared clients and check SDK traffic for gaps or double counting.
- [ ] Capture time, duration, feature, project, actor or worker, relevant company or run IDs, provider, model, operation, safe destination, response status, sanitized error and attempt number. Use trace and span IDs to associate the calls. Keep one searchable record per attempt, including successful requests. Report missing telemetry or dropped spans.
- [ ] For searches show the sanitized query, returned domains, usage units and filtering decisions. For AI show ordered system and user messages, relevant tool inputs and results, visible model response, parsing or validation outcome and final decision. Distinguish model output from the application’s saved result. Never request or expose hidden reasoning.
- [ ] Show provider-reported input and output tokens separately, cached or reasoning token counts when available, search credits, cost, currency and pricing source. Label missing values as unknown. Reconcile attempts and totals with [AI cost tracking](../phase-4/task-05-ai-cost.md) and API usage. Avoid counting a parent span, SDK span and HTTP span as three charges. Keep [cost planner](task-07-ai-cost-planner.md) estimates distinct from actual usage.

## Manager experience and data protection

- [ ] Provide a Manager-only request list with filters for time, project, company, actor, feature, provider, model, outcome and trace ID. Expand a row into a timeline with separate request, response and usage panels. Show per-attempt and whole-run totals, including failed or repaired attempts.
- [ ] Enforce stored Manager role and workspace isolation server-side for lists, details, payloads and exports. Scope every child lookup to its project. Deny BDA, Sales and impersonated views. Audit sensitive content access using metadata only.
- [ ] Keep routine spans metadata-only. Provide a Manager-controlled setting for sanitized prompt and response capture with a visible capture state. Store captured payloads separately, encrypted and size-limited, linked by trace and span IDs. Render as inert text and mark truncation and redaction. Keep raw content out of ordinary logs, metrics, URLs, baggage and external exporters.
- [ ] Redact before storage or export, including embedded contact details, tokens, credentials, headers, session data, mailbox contents and sensitive document data. Never retain authentication bodies or full fetched pages. If redaction fails, retain metadata only. Use local storage by default and respect each installation’s export, retention, contact erasure and project deletion rules.
- [ ] Define retention and storage limits before enabling payload capture. Use bounded, asynchronous delivery. Collector failures must leave business requests functional, with an observable warning and no raw payload fallback.

## Sandbox acceptance

- [ ] Trace one discovery search through website reads, AI batches, evidence verification and import. Confirm the Manager can compare the submitted query and sanitized prompt with the actual visible response, model and usage for each call.
- [ ] Test malformed JSON followed by repair, provider fallback, multi-company batches, background jobs, no usage data, throttling, timeouts and collector outage. Match totals to the existing ledgers.
- [ ] Test cross-project IDs, unauthenticated and non-Manager access, capture disabled, secret and personal-data canaries, malicious HTML, erasure and retention. Check the UI, storage and exported spans for leaks. Document the controls and limitations in the role and test guides.
