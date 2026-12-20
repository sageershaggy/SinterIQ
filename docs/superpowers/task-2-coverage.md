# Task 2 verification

The call-site review covers all 250 rows. Of these, 235 are done and 15 are outside Task 2. The [checklist](#call-site-checklist) gives the reason for each exclusion. The [operations table](#operations) maps each path to its explicit operation.

## Verification results

`npm run check` passed TypeScript and the full test suite. The command exited 1 during the default Vite build when the junction blocked writing the temporary config. The relevant output follows.

```text
# tests 2182
# suites 0
# pass 2182
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 924951.3134
```

```text
Error: EPERM: operation not permitted, open '...\node_modules\.vite-temp\vite.config.ts.timestamp-...mjs'
```

`npx vite build --configLoader runner` exited 0 offline. Vite transformed 2,034 modules and built in 1.06 seconds. It warned that the runner loader is deprecated and the main chunk exceeds 500 kB.

The first test run found a workspace estimate regression. The corrected preview can quote a workspace model before a key is configured. Client estimates stay scoped to the selected project. The targeted regression test and the full rerun passed.

The tests used fakes for provider calls. No live evaluation was run. There are no open questions.

## Routing decisions

- An in-house project uses the workspace Assistant and search credentials, including when it selects its own key for generation. A client project needs its own credentials and must have Assistant enabled and its connection tested.
- Workspace Assistant budget entries have no project ID. Client entries belong to their project. Search records keep their original project attribution and use separate counters by payer.
- The existing onboarding response includes `training_ai_ready`. The DNA refresh summary reports readiness if any active project is ready. Each refresh checks its own project.
- The agy route is typed but remains disabled in P1. AI usage funding and money gates belong to Task 3, broader job cancellation to Task 4, and settings routes and browser changes to Task 5.

## Files changed

- **server/** `ai-cost.ts`, `ai-dispatch.ts`, `ai-settings.ts`, `ai-task-config.ts`, `ai.ts`, `api-usage.ts`, `app.ts`, `assistant-quality.ts`, `assistant/budget.ts`, `assistant/company-actions.ts`, `assistant/converse.ts`, `assistant/fill-details.ts`, `assistant/find-companies.ts`, `assistant/metering.ts`, `assistant/routes.ts`, `assistant/schema.ts`, `assistant/settings.ts`, `assistant/turn.ts`, `check-decision.ts`, `compose.ts`, `decisions.ts`, `discovery-plan.ts`, `discovery-screen.ts`, `discovery.ts`, `dna-refresh.ts`, `dna-sources.ts`, `dna.ts`, `enrich.ts`, `funnels.ts`, `google-places.ts`, `import-screen.ts`, `jev.ts`, `lead-import.ts`, `lead-library-jobs.ts`, `lead-research.ts`, `limits.ts`, `mailbox.ts`, `onboarding.ts`, `operations.ts`, `project-search.ts`, `qualification-job-schema.ts`, `qualification-jobs.ts`, `qualification-limits.ts`, `quick-decision.ts`, `reply-intelligence.ts`, `research-settings.ts`, `rule-suggestions.ts`, `signal-pulls.ts`, `signal-sources/types.ts`, `signal-sources/web.ts`, `signals.ts`, `tavily.ts`, `video.ts`, `web-search.ts`
- **scripts/** `assistant-eval.ts`
- **tests/** `ai-cost.test.ts`, `ai-task-routing.test.ts`, `assistant-metering.test.ts`, `dispatch-guard.test.ts`, `limits.test.ts`, `project-ai-routing.test.ts`, `qualified-gate.test.ts`, `request-telemetry.test.ts`, `sales-role.test.ts`, `workflow.test.ts`

## Test cases

### `tests/dispatch-guard.test.ts`

| Case | Test name |
|---|---|
| Revocation during retry or queue wait, Places pagination, suspension, deadline, ID reuse and usage metadata | retry and queued attempts recheck grant, identity, suspension and job deadline |

### `tests/project-ai-routing.test.ts`

| Case | Test name |
|---|---|
| Same model with distinct keys, every operation, keyless resolution and null attribution | same model, two projects, distinct bound keys across all operations and no null attribution |
| Keyless status and preview reads, Assistant, Jev and manual signals | keyless client previews, impact, onboarding and Assistant return status and make zero provider calls |
| Project search keys, full workspace caps, OpenRouter isolation and API usage | client discovery and research ignore full workspace caps, never use OpenRouter and isolate usage |
| Assistant chat, find_companies, tested list, independent budgets and project deletion | Assistant find_companies uses client chat and search keys, tested list and independent budgets |
| Route fingerprint change during queued single-company work | single-company job stops before dispatch on project settings revision change |
| Strict evaluation with a UID, missing key refusal and environment restoration | strict eval selects only the bound UID, refuses missing keys and restores funding mode |
| Automatic web signals, import and Jev fallback | client signal web pulls and Jev import fallback stay scoped to the project |
| No provider sends from keyless project write requests | keyless client cannot dispatch research, DNA, checks, replies, training or drafting through the API |

### `tests/ai-task-routing.test.ts`

| Case | Test name |
|---|---|
| Workspace research, judgement and repair | manual research, country correction, judgement and repair use one model. Paid failures count separately |
| Workspace website discovery, DNA and training | DNA website lookup uses research, while company answers and training use DNA |
| Workspace import, signals, replies and drafting | import and repair, manual signal, classification, suggested reply, draft, improvement and batch |
| Late workspace usage | late research records only the tokens reported after the qualification commit |


## Call-site checklist

The first column refers to the original line in `task-2-callsite-map.md`. File references use the original line numbers from the map. **Done** includes existing behavior verified and retained.

### 1. Shared configuration, generation and transport infrastructure

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 22 | `server/ai.ts:66–90` | `readAiSettings` | Done | Kept workspace settings, provider binding and Manager metadata scoped to the workspace. |
| 23 | `server/ai.ts:92–95` | `aiProviderIdentity` | Done | Kept workspace settings, provider binding and Manager metadata scoped to the workspace. |
| 24 | `server/ai.ts:97–114` | `getAiConfig` | Done | Kept workspace settings, provider binding and Manager metadata scoped to the workspace. |
| 25 | `server/ai.ts:116–128` | `publicSettings` | Done | Kept workspace settings, provider binding and Manager metadata scoped to the workspace. |
| 26 | `server/ai-task-config.ts:24–49` | `providerBinding`, `readTaskModels` | Done | Kept workspace settings, provider binding and Manager metadata scoped to the workspace. |
| 27 | `server/ai-task-config.ts:51–56` | `aiConfigForTask` | Done | Added project resolution, route identity and required operations. |
| 28 | `server/ai.ts:132–161` | `GenerateOptions`, `Generate` | Done | Added project resolution, route identity and required operations. |
| 29 | `server/ai.ts:161–176` | `generate`, Gemini branch | Done | Gemini checks the route once per attempt, disables SDK retries and reports actual model and token details. |
| 30 | `server/ai.ts:186–192` | `generate`, Gemini usage | Done | Gemini checks the route once per attempt, disables SDK retries and reports actual model and token details. |
| 31 | `server/ai.ts:194–228` | `generate`, OpenAI-compatible branch | Done | OpenAI-compatible POSTs check the bound connection on every attempt and report the returned model. |
| 32 | `server/ai.ts:229–239` | `generate`, compatibility retry | Done | OpenAI-compatible POSTs check the bound connection on every attempt and report the returned model. |
| 33 | `server/ai.ts:251–266` | `generate`, result/error handling | Done | OpenAI-compatible POSTs check the bound connection on every attempt and report the returned model. |
| 34 | `server/ai-cost.ts:56–63,309–342` | `MeteredGenerateContext`, `meteredGenerate` | Done | Both metering paths retain the dispatch identity and report usage independently of the domain payload. |
| 35 | `server/ai-cost.ts:349–400` | `qualificationUsage` | Done | Both metering paths retain the dispatch identity and report usage independently of the domain payload. |
| 36 | `server/limits.ts:117–119,155–168` | `assertWithinAiAllowance`, `guardAiCall` | Done | Recheck after allowance admission and preserve token callbacks. |
| 37 | `server/limits.ts:173–186` | `guardGeneration` | Done | Recheck after allowance admission and preserve token callbacks. |
| 38 | `server/operations.ts:56–62,126–160` | `extraTokens`, `traceGeneration` | Done | Transport wrappers forward bound configs or dispatch parameters. Assistant tracing remains payload-free. |
| 39 | `server/operations.ts:165–182` | `traceAssistant` | Done | Transport wrappers forward bound configs or dispatch parameters. Assistant tracing remains payload-free. |
| 40 | `server/operations.ts:201–218,239–258,317–345` | `traceSearch`, `tracePlaces`, `traceWebSearch`, `traceDecisions` | Done | Transport wrappers forward bound configs or dispatch parameters. Assistant tracing remains payload-free. |
| 41 | `server/operations.ts:259–268` ★ | `traceModels` | Done | Transport wrappers forward bound configs or dispatch parameters. Assistant tracing remains payload-free. |
| 42 | `server/app.ts:445–448` | `createApp` | Done | Transport wrappers forward bound configs or dispatch parameters. Assistant tracing remains payload-free. |
| 48 | `server/ai-model.ts:15–50` ★ | `matchesKey`, `assertSafeModel`, `assertTaskModel`, `assertDecisionModel` | Done | Retained model validation and checked returned provider identifiers before persistence. |
| 49 | `server/ai-cost.ts:67–84` | `assertUsageModel`, `installAiCostSchema` | Done | Retained model validation and checked returned provider identifiers before persistence. |

### 2. Qualification, jobs and estimates

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 55 | `server/app.ts:2608–2634` | `qualifyLead` | Done | Judgement, research and repairs use the pinned qualification connection. Actual model is saved. |
| 56 | `server/app.ts:2641–2643,2687–2701` | `runCheck`, pre-qualification research | Done | Judgement, research and repairs use the pinned qualification connection. Actual model is saved. |
| 57 | `server/app.ts:2872–2881` | `runCheck` | Done | Judgement, research and repairs use the pinned qualification connection. Actual model is saved. |
| 58 | `server/app.ts:2929–2946` | Qualification result persistence | Done | Judgement, research and repairs use the pinned qualification connection. Actual model is saved. |
| 59 | `server/ai.ts:413–418,456–475` | `qualify`, inner `evaluate` | Done | Judgement, research and repairs use the pinned qualification connection. Actual model is saved. |
| 60 | `server/ai.ts:480–529` | `qualify`, repair evaluation | Done | Judgement, research and repairs use the pinned qualification connection. Actual model is saved. |
| 61 | `server/app.ts:3078–3091` | POST `/leads/:leadId/qualify` | Done | Both endpoints pin a fingerprint covering the DNA and qualification task models. |
| 62 | `server/check-decision.ts:127–149` | POST `/leads/:leadId/check` | Done | Both endpoints pin a fingerprint covering the DNA and qualification task models. |
| 63 | `server/app.ts:3095–3104` | `createQualificationJobs` dependency wiring | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 64 | `server/qualification-jobs.ts:217–218` | Dependency interface | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 65 | `server/qualification-jobs.ts:333–359` | `confirm` | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 66 | `server/qualification-jobs.ts:377–399` | `start` | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 67 | `server/qualification-jobs.ts:535–568` | `haltReason` | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 68 | `server/qualification-jobs.ts:644–726` | `processItem` | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 69 | `server/qualification-jobs.ts:859–864` | `resume` | Done | Every job stores its fingerprint. Running and resumed work checks identity and job state before dispatch. |
| 70 | `server/qualification-jobs.ts:972–991` | GET `/qualification-jobs/estimate` | Done | Both previews use the project model. Signed pricing includes the fingerprint and retries repeat admission. |
| 71 | `server/qualification-jobs.ts:994–1000` | POST `/qualification-jobs/estimate` | Done | Both previews use the project model. Signed pricing includes the fingerprint and retries repeat admission. |
| 72 | `server/qualification-jobs.ts:1008–1019` | POST `/qualification-jobs/code` | Done | Both previews use the project model. Signed pricing includes the fingerprint and retries repeat admission. |
| 73 | `server/qualification-limits.ts:104–108` | `qualificationPricing` | Done | Both previews use the project model. Signed pricing includes the fingerprint and retries repeat admission. |
| 74 | `server/qualification-limits.ts:152–185` | `qualificationEstimate` | Done | Both previews use the project model. Signed pricing includes the fingerprint and retries repeat admission. |
| 75 | `server/qualification-limits.ts:218–281` | `budgetedQualification` | Done | Both previews use the project model. Signed pricing includes the fingerprint and retries repeat admission. |
| 76 | `server/app.ts:734` | Rule-suggestion `getAiModel` dependency | Done | Impact and library estimates use project readiness without throwing on a missing key. |
| 77 | `server/rule-suggestions.ts:617–618,648–651,677–679` | `computeTrainingImpact`, GET `/training/impact` | Done | Impact and library estimates use project readiness without throwing on a missing key. |
| 78 | `server/lead-library-jobs.ts:72–84` | `estimate` | Done | Impact and library estimates use project readiness without throwing on a missing key. |
| 79 | `server/lead-library-jobs.ts:102–111,170` ★ | `result` | Done | Impact and library estimates use project readiness without throwing on a missing key. |
| 80 | `server/app.ts:1123–1189` | `pool`, `single` | Done | The guard checks the active pool deadline. Full cancellation handling belongs to Task 4. |

### 3. Lead research, website discovery, DNA and refresh

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 88 | `server/app.ts:922–928` | `createLeadResearch` wiring | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 89 | `server/app.ts:2579–2599` | POST `/leads/:leadId/research` | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 90 | `server/lead-research.ts:156–187` | `run` | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 91 | `server/lead-research.ts:542–550,582–589` | `beforeQualification` | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 92 | `server/enrich.ts:705–728` | `researchMissing` | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 93 | `server/enrich.ts:817–837` | `runSearch` | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 94 | `server/enrich.ts:957,985,1007` | Search attempts and fallback searches | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 95 | `server/enrich.ts:1028` | Website discovery | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 96 | `server/enrich.ts:1237` | Website extraction | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 97 | `server/enrich.ts:1349–1371` | Extraction repair | Done | Research, domain discovery, extraction and correction use the research operation. Search uses project credentials. |
| 98 | `server/app.ts:3007–3025` | DNA `findWebsite` dependency | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 99 | `server/dna-sources.ts:689–712` | `collectSources` | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 100 | `server/dna.ts:898–918` | `runLeadDna` | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 101 | `server/dna.ts:923–940` | `runLeadDna` | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 102 | `server/dna.ts:508,655–669` | `runDna` | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 103 | `server/dna.ts:771–772` | DNA run persistence | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 104 | `server/dna.ts:1160` | Manual DNA endpoint | Done | Website lookup inherits the DNA identity. Answers use the DNA operation and save the actual model. |
| 105 | `server/app.ts:3031–3060` | `createDnaRefresh` wiring | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 106 | `server/dna-refresh.ts:609–612,729` | `CreateDnaRefreshDeps`, `hasAiProvider` | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 107 | `server/dna-refresh.ts:748–794` | `listDueLeads` | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 108 | `server/dna-refresh.ts:951–958,1323–1326` | `executeReservedRun` | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 109 | `server/dna-refresh.ts:1358–1377` | `executeReservedRun` | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 110 | `server/dna-refresh.ts:1522–1534` | `runDue` initial readiness | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 111 | `server/dna-refresh.ts:1538–1556` | `runDue` per-lead readiness | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 112 | `server/dna-refresh.ts:1753–1764,1897,1902` ★ | `getSettingsStatus` | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |
| 113 | `server/dna-refresh.ts:1827–1856` ★ | Manual DNA refresh endpoint | Done | Refresh checks individual project readiness, pins the connection before crawling and checks the reserved run. Aggregate readiness means any active project is ready. |

### 4. Training, discovery planning, screening and import

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 119 | `server/app.ts:1601–1625` | POST `/training/analyze` | Done | Training uses the DNA task with the training operation and records the returned model. |
| 120 | `server/ai.ts:299–312` ★ | `analyzeTraining` | Done | Training uses the DNA task with the training operation and records the returned model. |
| 121 | `server/app.ts:1693–1710` | Post-publication template generation | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 122 | `server/app.ts:3133–3145` | `installDiscovery` wiring | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 123 | `server/discovery.ts:291–302` | Discovery dependencies | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 124 | `server/discovery.ts:307–329` | GET `/leads/discover/status` | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 125 | `server/discovery.ts:413–442` | `preview`, planning and AI-screen readiness | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 126 | `server/discovery-plan.ts:64–73` ★ | `ensureTemplates` | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 127 | `server/discovery-plan.ts:76–91,107–129` | `loadTemplates` | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 128 | `server/discovery-plan.ts:177–195` | `proposeSearches` | Done | Publish and planning use discovery on the screening model. Pending template work includes route identity. |
| 129 | `server/discovery.ts:623–639` | `preview`, buyer screening | Done | Screening and verification guard all batches with the same bound configuration. The agy transport remains disabled. |
| 130 | `server/discovery-screen.ts:71–82,123–158` | `screenDiscovery`, `batch` | Done | Screening and verification guard all batches with the same bound configuration. The agy transport remains disabled. |
| 131 | `server/discovery-screen.ts:199` | Parallel screening batches | Done | Screening and verification guard all batches with the same bound configuration. The agy transport remains disabled. |
| 132 | `server/discovery-screen.ts:206–241` | Independent buyer verification | Done | Screening and verification guard all batches with the same bound configuration. The agy transport remains disabled. |
| 133 | `server/app.ts:1928–1934` | `installLeadImport` wiring | Done | Preview checks project readiness. Client imports bypass Jev and use the project screening model, including repair. |
| 134 | `server/lead-import.ts:1023–1027` | Import dependency interface | Done | Preview checks project readiness. Client imports bypass Jev and use the project screening model, including repair. |
| 135 | `server/lead-import.ts:1157–1168` | Import preview | Done | Preview checks project readiness. Client imports bypass Jev and use the project screening model, including repair. |
| 136 | `server/lead-import.ts:1234–1254` | POST `/leads/import/screen` | Done | Preview checks project readiness. Client imports bypass Jev and use the project screening model, including repair. |
| 137 | `server/import-screen.ts:174–190` | `screenRows` | Done | Preview checks project readiness. Client imports bypass Jev and use the project screening model, including repair. |
| 138 | `server/import-screen.ts:194–219` | `screenRows` repair | Done | Preview checks project readiness. Client imports bypass Jev and use the project screening model, including repair. |
| 139 | `server/limits.ts:108–115` | `claimScreening` | Done | Screening receives payer identity. Task 3 owns the allowance change. |

### 5. Manual and automated signals

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 145 | `server/app.ts:762–781` | POST `/projects/:projectId/signals` | Done | Manual extraction and proposals use the selected project and explicit screening or writing operations. |
| 146 | `server/signals.ts:277–305` | `handleCreateSignal` | Done | Manual extraction and proposals use the selected project and explicit screening or writing operations. |
| 147 | `server/signals.ts:128–148` | `extractSignal` | Done | Manual extraction and proposals use the selected project and explicit screening or writing operations. |
| 148 | `server/app.ts:1027–1045` | Signal proposal endpoint | Done | Manual extraction and proposals use the selected project and explicit screening or writing operations. |
| 149 | `server/signals.ts:514–539` | `generateSignalProposal` | Done | Manual extraction and proposals use the selected project and explicit screening or writing operations. |
| 150 | `server/app.ts:861–865` | `createSignalPulls` wiring | Done | Scheduled and manual queries share per-project generation and accounting. A refusal ends the affected query. |
| 151 | `server/signal-pulls.ts:242–250` | `createSignalPulls` dependencies | Done | Scheduled and manual queries share per-project generation and accounting. A refusal ends the affected query. |
| 152 | `server/signal-pulls.ts:445–456` ★ | Manual source-query run | Done | Scheduled and manual queries share per-project generation and accounting. A refusal ends the affected query. |
| 153 | `server/signal-pulls.ts:535–549` | `runQuery` | Done | Scheduled and manual queries share per-project generation and accounting. A refusal ends the affected query. |
| 154 | `server/signal-pulls.ts:550–598` | `runQuery`, per-post extraction | Done | Scheduled and manual queries share per-project generation and accounting. A refusal ends the affected query. |
| 155 | `server/signal-pulls.ts:668–688` | `runDuePulls` | Done | Scheduled and manual queries share per-project generation and accounting. A refusal ends the affected query. |
| 156 | `server/signal-sources/types.ts:14–16,41–48` | `SourceQuery`, `Connector` | Done | The web connector supplies project identity. Only eligible workspace searches can use OpenRouter. |
| 157 | `server/signal-sources/web.ts:38–41` | `web` connector | Done | The web connector supplies project identity. Only eligible workspace searches can use OpenRouter. |
| 158 | `server/app.ts:871–880` | Signal `webSearch` Tavily branch | Done | The web connector supplies project identity. Only eligible workspace searches can use OpenRouter. |
| 159 | `server/app.ts:882–891` | Signal `webSearch` OpenRouter branch | Done | The web connector supplies project identity. Only eligible workspace searches can use OpenRouter. |

### 6. Jev, Quick Decisions and OpenRouter

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 167 | `server/jev.ts:22–34` | `getJevKey` | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 168 | `server/app.ts:1052–1059` | `installQuickDecisions` wiring | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 169 | `server/quick-decision.ts:225–230` | `jev` | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 170 | `server/quick-decision.ts:262–276` | `decideLead` | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 171 | `server/quick-decision.ts:310–317` | Single Quick Decision endpoint | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 172 | `server/quick-decision.ts:321–348` | Bulk Quick Decisions endpoint | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 173 | `server/quick-decision.ts:357–361` | `screenWithJev` | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 174 | `server/quick-decision.ts:367–406` | Jev import workers | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 175 | `server/decisions.ts:60–85` | `createDecision` | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |
| 176 | `server/web-search.ts:34,72–97,110` | `WebSearch`, `createWebSearch`, `webSearch` | Done | Check eligibility before reading Jev credentials. Guard each request and cancel sibling work on a route refusal. |

### 7. Tavily, Google Places and research search

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 182 | `server/tavily.ts:27–42` | `TavilySearchFn`, `getTavilyConfig` | Done | Tavily and Places take dispatch context. Places checks every page. |
| 183 | `server/tavily.ts:80–116` | `searchTavily` | Done | Tavily and Places take dispatch context. Places checks every page. |
| 184 | `server/google-places.ts:49–65` | `GooglePlacesSearchFn`, `getGooglePlacesConfig` | Done | Tavily and Places take dispatch context. Places checks every page. |
| 185 | `server/google-places.ts:103–135` | `searchGooglePlaces` | Done | Tavily and Places take dispatch context. Places checks every page. |
| 186 | `server/app.ts:846,859–860,3110–3111` | Search transport assembly | Done | Tavily and Places take dispatch context. Places checks every page. |
| 187 | `server/research-settings.ts:18–30` | `researchSearchSettings` | Done | Research reads only the permitted search credentials and applies workspace caps only to workspace usage. |
| 188 | `server/research-settings.ts:45–67` | `researchSearch` | Done | Research reads only the permitted search credentials and applies workspace caps only to workspace usage. |
| 189 | `server/research-settings.ts:72–82` | Tavily research branch | Done | Research reads only the permitted search credentials and applies workspace caps only to workspace usage. |
| 190 | `server/research-settings.ts:84–94` | OpenRouter research branch | Done | Research reads only the permitted search credentials and applies workspace caps only to workspace usage. |
| 191 | `server/discovery.ts:338–357` | `preview`, provider selection | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 192 | `server/discovery.ts:427–428,455–461` | `preview`, Tavily preflight | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 193 | `server/discovery.ts:476–489` | `preview`, Tavily query loop | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 194 | `server/discovery.ts:660–669` | Tavily preview usage | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 195 | `server/discovery.ts:677–682` | Places preflight | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 196 | `server/discovery.ts:686–702` | Places search loop | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 197 | `server/discovery.ts:811–819` | Places preview usage | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |
| 198 | `server/discovery.ts:930–931` | Returned `provider()` | Done | Discovery status, provider selection, reservations and remaining usage use the correct project and payer. |

### 8. Reply classification, writing, batch drafts and video

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 204 | `server/app.ts:465–479,935` | Funnels, mailbox and composer wiring | Done | Reply classification and suggestions use the reply operation with screening and writing respectively. |
| 205 | `server/mailbox.ts:87–99` ★ | `createMailbox` | Done | Reply classification and suggestions use the reply operation with screening and writing respectively. |
| 206 | `server/mailbox.ts:880–911` | Incoming message `/analyze` | Done | Reply classification and suggestions use the reply operation with screening and writing respectively. |
| 207 | `server/reply-intelligence.ts:621–644` ★ | `classifyReplyWithAi` | Done | Reply classification and suggestions use the reply operation with screening and writing respectively. |
| 208 | `server/mailbox.ts:936–975` | Incoming message `/suggest-reply` | Done | Reply classification and suggestions use the reply operation with screening and writing respectively. |
| 209 | `server/reply-intelligence.ts:672–706` ★ | `suggestReplyWithAi` | Done | Reply classification and suggestions use the reply operation with screening and writing respectively. |
| 210 | `server/compose.ts:902–925` | `/improve` | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 211 | `server/compose.ts:978–998` | `/draft-ai` | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 212 | `server/compose.ts:1039–1043` | `/email/draft-ai/batch` setup | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 213 | `server/compose.ts:1164–1172` ★ | Per-lead batch generation | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 214 | `server/compose.ts:1292–1306` | Batch error handler | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 215 | `server/funnels.ts:1432–1434,1481–1489` | Funnel `/generate` | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 216 | `server/compose.ts:308` | `installVideo` wiring | Done | Writing covers improvement, draft, batch and funnel. Each batch keeps one bound config. |
| 217 | `server/video.ts:133–156` | `draft` | Done | Video uses the project writing model for both attempts and preserves guard errors. |
| 218 | `server/video.ts:166–181,368–397` | Draft fallback and script persistence | Done | Video uses the project writing model for both attempts and preserves guard errors. |

### 9. Assistant chat and standalone operations

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 224 | `server/app.ts:942–952` | `installAssistant` wiring | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 225 | `server/assistant/routes.ts:21–26` | `AssistantDeps` | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 226 | `server/assistant/settings.ts:32–36` | `configKey` | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 227 | `server/assistant/settings.ts:38–51` | `assistantReady` | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 228 | `server/assistant/routes.ts:88–91` | GET `/assistant/status` | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 229 | `server/assistant/routes.ts:129–139` | Assistant action confirmation | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 230 | `server/assistant/routes.ts:164–174` | POST `/assistant/messages` | Done | Project Assistant status checks switches, the connection hash list and the project connection. Workspace settings remain separate. |
| 231 | `server/assistant/turn.ts:60–68` | `createTurns.run` | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 232 | `server/assistant/turn.ts:111–129` | `checkLiveConfig`, `meteredConverse` | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 233 | `server/assistant/turn.ts:135–149` | `isolated` | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 234 | `server/assistant/turn.ts:160–181` ★ | Coach/practice branch | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 235 | `server/assistant/turn.ts:193–204` | Email preparation branch | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 236 | `server/assistant/turn.ts:218–226` ★ | Company brief branch | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 237 | `server/assistant/turn.ts:229–238` ★ | Main chat/tool loop | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 238 | `server/assistant/turn.ts:271` | Company-tool context assembly | Done | Chat, isolated answers and company tools carry the selected connection. Turns recheck it after admission. |
| 239 | `server/assistant/metering.ts:25–45` | `meteredConverse` | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 240 | `server/assistant/metering.ts:49–83` | `attempt` admission | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 241 | `server/assistant/metering.ts:83–120` | `attempt` execution and settlement | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 242 | `server/assistant/metering.ts:131–145` | `boundedConverse` | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 243 | `server/assistant/converse.ts:24,171–198` | `Converse`, `createConverse` | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 244 | `server/assistant/converse.ts:224–254` | `post` | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 245 | `server/assistant-quality.ts:183–198` ★ | `observeAssistantConverse` | Done | Both attempts use the selected token budget, recheck dispatch, and preserve refusal errors without charging unsent calls. |
| 251 | `server/assistant/company-actions.ts:100–114` | `companyTool.execute` | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 252 | `server/assistant/company-actions.ts:140–159` ★ | `left`, `companyCard` | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 253 | `server/assistant/company-actions.ts:165–214` | `confirmCompany`, `check` | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 254 | `server/assistant/company-actions.ts:233–240` ★ | Confirmation preflight | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 255 | `server/assistant/company-actions.ts:251–253` | Confirmed company search | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 256 | `server/assistant/company-actions.ts:256–267` | Confirmed company research | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 257 | `server/assistant/company-actions.ts:294–316` | Confirmation failure handler | Done | Proposal, confirmation, search and fill recheck the project, route fingerprint, price and token budget. |
| 258 | `server/assistant/find-companies.ts:52–59` | `estimate` | Done | Search estimates, cost checks and remaining usage use the project and payer. |
| 259 | `server/assistant/find-companies.ts:61–68` | `apiCost` | Done | Search estimates, cost checks and remaining usage use the project and payer. |
| 260 | `server/assistant/find-companies.ts:70–117` | `planSearch` | Done | Search estimates, cost checks and remaining usage use the project and payer. |
| 261 | `server/assistant/find-companies.ts:146–169` | `discover`, `checkPrice` | Done | Search estimates, cost checks and remaining usage use the project and payer. |
| 262 | `server/assistant/find-companies.ts:205–215` | `searchCard` | Done | Search estimates, cost checks and remaining usage use the project and payer. |
| 263 | `server/assistant/fill-details.ts:126–178` | `research` | Done | Fill keeps the Assistant connection through the research adapter. A guard refusal bypasses partial review. |
| 264 | `server/assistant/fill-details.ts:178–201` | Custom generation adapter | Done | Fill keeps the Assistant connection through the research adapter. A guard refusal bypasses partial review. |
| 265 | `server/assistant/fill-details.ts:221–257,333–337` ★ | Research price checks and remaining estimate | Done | Fill keeps the Assistant connection through the research adapter. A guard refusal bypasses partial review. |
| 266 | `server/assistant/fill-details.ts:289–299,325–338` ★ | Partial research recovery | Done | Fill keeps the Assistant connection through the research adapter. A guard refusal bypasses partial review. |

### 10. Search and Assistant accounting dependencies

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 274 | `server/api-usage.ts:51–72` | API usage schema | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 275 | `server/api-usage.ts:97–122` | `getMonthlyUsage`, `remainingMonthlyBudget` | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 276 | `server/api-usage.ts:125–140` | `assertWithinMonthlyCap`, `canSpendWithinCap` | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 277 | `server/api-usage.ts:142–169` | `ApiEvent`, `recordApiUsage` | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 278 | `server/api-usage.ts:174–199` | `withApiReservation` | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 279 | `server/api-usage.ts:202–236` ★ | `apiUsageSummary` | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 280 | `server/limits.ts:75–77,98` | `used`, `searchRemaining` | Done | The additive API ledger migration defaults old rows to workspace. Client rows use project-scoped counters outside workspace caps. |
| 281 | `server/assistant/schema.ts:29–36` | Assistant schema | Done | The Assistant ledger separates payers. Settlement and restart recovery update original reservations. Quality reads workspace usage. |
| 282 | `server/assistant/budget.ts:9–17` | `usedThisMonth` | Done | The Assistant ledger separates payers. Settlement and restart recovery update original reservations. Quality reads workspace usage. |
| 283 | `server/assistant/budget.ts:19–40` | `reserve` | Done | The Assistant ledger separates payers. Settlement and restart recovery update original reservations. Quality reads workspace usage. |
| 284 | `server/assistant/budget.ts:43–48` | `settle` | Done | The Assistant ledger separates payers. Settlement and restart recovery update original reservations. Quality reads workspace usage. |
| 285 | `server/assistant/company-actions.ts:38–80` ★ | `recoverCompanyActions` | Done | The Assistant ledger separates payers. Settlement and restart recovery update original reservations. Quality reads workspace usage. |
| 286 | `server/assistant-quality.ts:560–561` ★ | `readAssistantQuality` | Done | The Assistant ledger separates payers. Settlement and restart recovery update original reservations. Quality reads workspace usage. |
| 287 | `server/project-delete.ts:110–120,275–286` | `projectColumns` and owned-row deletion | Done | Deletion removes client Assistant reservations, keeps workspace reservations, and preserves funding on anonymized API usage. |
| 288 | `server/project-delete.ts:252–253` ★ | API usage anonymization | Done | Deletion removes client Assistant reservations, keeps workspace reservations, and preserves funding on anonymized API usage. |
| 289 | `src/LeadDiscovery.tsx:68–118,172–179,349,375,788–789` | `LeadDiscovery` | Not applicable | Task 5 owns the browser display. The API returns project usage without a workspace cap. |

### 11. Workspace settings, provider detection and connection tests

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 297 | `server/app.ts:3735–3737` ★ | GET `/settings/llm` | Done | Workspace settings and diagnostics retain key binding, previews and task overrides. Changes invalidate the route. |
| 298 | `server/app.ts:3739–3804` ★ | PUT `/settings/llm` | Done | Workspace settings and diagnostics retain key binding, previews and task overrides. Changes invalidate the route. |
| 299 | `server/ai-task-settings.ts:203–218,227–234` ★ | `installAiTaskSettings`, `read`, save handler | Done | Workspace settings and diagnostics retain key binding, previews and task overrides. Changes invalidate the route. |
| 300 | `server/ai-settings.ts:157–169` ★ | `fingerprint`, `readStatus` | Done | Workspace settings and diagnostics retain key binding, previews and task overrides. Changes invalidate the route. |
| 301 | `server/app.ts:1001–1005` ★ | `installAiSettings` wiring | Done | Every model-listing candidate has a guarded workspace diagnostic context. |
| 302 | `server/ai-settings.ts:205–223` ★ | POST `/settings/llm/detect` | Done | Every model-listing candidate has a guarded workspace diagnostic context. |
| 303 | `server/ai-settings.ts:122–149` ★ | `detectProvider` | Done | Every model-listing candidate has a guarded workspace diagnostic context. |
| 304 | `server/ai-settings.ts:45–54` ★ | `listModels` | Done | Every model-listing candidate has a guarded workspace diagnostic context. |
| 305 | `server/app.ts:3806–3838` ★ | POST `/settings/llm/test` | Done | Connection checks use guarded workspace-only Decisions or generation diagnostics. |
| 306 | `server/app.ts:3839–3845` ★ | Decisions mode connection test | Done | Connection checks use guarded workspace-only Decisions or generation diagnostics. |
| 307 | `server/app.ts:3858–3884` ★ | Chat mode connection test | Done | Connection checks use guarded workspace-only Decisions or generation diagnostics. |
| 308 | `server/jev.ts:39–66,89–119` ★ | `readStatus`, `jevSettings`, settings routes | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 309 | `server/jev.ts:123–140` ★ | POST `/settings/jev/test` | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 310 | `server/tavily.ts:48–76,181–205` ★ | `readStatus`, `tavilySettings`, settings routes | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 311 | `server/tavily.ts:210–229` ★ | POST `/settings/tavily/test` | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 312 | `server/google-places.ts:71–99,192–216` ★ | `readStatus`, `googlePlacesSettings`, settings routes | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 313 | `server/google-places.ts:221–241` ★ | POST `/settings/google-places/test` | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 314 | `server/research-settings.ts:101–120` ★ | GET/PUT `/settings/research` | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |
| 315 | `server/assistant/routes.ts:177–188` ★ | GET/PUT `/settings/assistant` | Done | Manager settings retain workspace metadata. Diagnostic attempts and search reservations use workspace funding. |

### 12. Onboarding and browser-side readiness consumers

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 323 | `src/Onboarding.tsx:207–232,276–299` ★ | `ProjectStep` | Not applicable | Task 5 owns the browser change. |
| 324 | `server/onboarding.ts:48–94,137–155` ★ | `progress`, `installOnboarding` | Done | The existing onboarding status read exposes project training readiness. |
| 325 | `src/AiProviderSettings.tsx:202–208,230–266,274,307–324,346–365,409–429,519,593,625` ★ | `AiProviderSettings` | Not applicable | These are workspace settings components. Task 2 changes their backend diagnostics only. |
| 326 | `src/AiTaskModels.tsx:395–417` ★ | `testAiTaskModel`, `fetchSavedProviderModels` | Not applicable | These are workspace settings components. Task 2 changes their backend diagnostics only. |
| 327 | `src/JevSettings.tsx:51,104–106,138,166,186` ★ | Jev settings component | Not applicable | These are workspace settings components. Task 2 changes their backend diagnostics only. |
| 328 | `src/GooglePlacesSettings.tsx:50,114–116,148,173,196` ★ | Google Places settings component | Not applicable | These are workspace settings components. Task 2 changes their backend diagnostics only. |
| 329 | `src/HybridDiscoverySettings.tsx:95–99,191,224` ★ | Tavily settings component | Not applicable | These are workspace settings components. Task 2 changes their backend diagnostics only. |
| 330 | `src/WebSearchSetting.tsx:81` ★ | Research search settings component | Not applicable | These are workspace settings components. Task 2 changes their backend diagnostics only. |

### 13. Scripts and evaluation harness

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 338 | `scripts/assistant-eval.ts:518–520` | `resolveAssistantOverride` | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 339 | `scripts/assistant-eval.ts:522–535` | `localConfig` | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 340 | `scripts/assistant-eval.ts:538–552` | `options` | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 341 | `scripts/assistant-eval.ts:571–583` | `paidOptions` | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 342 | `scripts/assistant-eval.ts:589–614` | `guardedConverse` | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 343 | `scripts/assistant-eval.ts:1527–1546` | `evaluate`, transport wrapper | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 344 | `scripts/assistant-eval.ts:1548–1563` | `evaluate`, temporary DB harness | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 345 | `scripts/assistant-eval.ts:1867–1873` | Evaluation cleanup | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 346 | `scripts/assistant-eval.ts:1881–1893,1916` | CLI entry point | Done | The evaluation CLI validates the UID and bound key, rechecks before sending, and restores the funding mode after the isolated run. |
| 347 | `scripts/qa/workspace.mjs:46–90` ★ | QA server setup | Not applicable | QA provides parsed fixtures and makes no real provider calls. Its injected interface is unchanged. |
| 348 | `scripts/qa/discovery.mjs:30` ★ | Discovery QA setup | Not applicable | QA provides parsed fixtures and makes no real provider calls. Its injected interface is unchanged. |

### 14. Other outbound search connectors outside the named funding model

| Map line | Original site | Function | Status | Verification |
|---:|---|---|---|---|
| 358 | `server/signal-sources/hn.ts:21–39,65–85` ★ | `pullThread`, `hn` | Not applicable | Public source retrieval and Upwork OAuth have no D7 key. Subsequent signal extraction is project-scoped. |
| 359 | `server/signal-sources/upwork.ts:207–212` ★ | `upwork` connector | Not applicable | Public source retrieval and Upwork OAuth have no D7 key. Subsequent signal extraction is project-scoped. |
| 360 | `server/app.ts:805–810,893–897` ★ | Signal context and Upwork dependency | Not applicable | Public source retrieval and Upwork OAuth have no D7 key. Subsequent signal extraction is project-scoped. |
| 361 | `server/upwork.ts:83–88,148–178,211–244,435–439` ★ | `defaultUpworkGraphql`, credential readers and connection test | Not applicable | Public source retrieval and Upwork OAuth have no D7 key. Subsequent signal extraction is project-scoped. |
| 362 | `server/signal-sources/job-boards.ts:30,55,81` ★ | Greenhouse, Lever and Ashby connectors | Not applicable | Public source retrieval and Upwork OAuth have no D7 key. Subsequent signal extraction is project-scoped. |

## Operations

| Call path | Task model | Explicit operation |
|---|---|---|
| Qualification judgement and repair | `qualification` | `qualification` |
| Manual research, qualification research, website discovery and extraction repair | `qualification` | `research` |
| DNA answers and refresh notes | `dna` | `dna` |
| Training analysis | `dna` | `training` |
| Published search templates and discovery planning | `screening` | `discovery` |
| Discovery buyer screening and verification | `screening` | `discovery` |
| Import batched screening and repair | `screening` | `screening` |
| Manual and automated signal extraction | `screening` | `screening` |
| Signal proposal | `writing` | `writing` |
| Reply classification | `screening` | `reply` |
| Suggested reply | `writing` | `reply` |
| Email improvement, drafting, batch drafts and funnel generation | `writing` | `writing` |
| Video script and correction | `writing` | `video` |
| Assistant chat and standalone generation | `assistant` | `assistant` |
| Jev Decisions, search and connection diagnostics | Separate transports | `decisions`, `search` and `diagnostic` respectively |

