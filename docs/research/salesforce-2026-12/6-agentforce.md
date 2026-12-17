# Salesforce comparison — Agentforce platform and AI assistant

**Research date:** 18 December 2026  
**IMT version reviewed:** `feat/imt-assistant-d` at `242672f`  
**Scope:** Agentforce, Atlas Reasoning Engine, Einstein AI, sales agents, assistant capabilities, controls, testing, monitoring and pricing.

## Executive summary

IMT already has a good foundation for a small-team sales assistant. Its strongest features are evidence-backed qualification, project isolation, controlled access to company information, spending limits and explicit confirmation before assigning companies.

Salesforce is considerably further ahead in five areas.

| Area | IMT today | Biggest opportunity |
|---|---|---|
| Assistant capabilities | Three built-in skills and four tools | Let the assistant help throughout the sales process |
| Sales intelligence | Qualification, signals, replies and scorecards | Identify stalled deals, missing actions and sales risks |
| Customer context | Company records and verified qualification evidence | Prepare meeting briefs and explain recent interactions |
| AI administration | Provider settings, budgets and fixed skills | Configurable instructions, reusable skills and testing |
| AI improvement | Technical tests and cost tracking | Answer feedback, failed-request analysis and quality monitoring |

**My recommendation is to keep IMT's current confirmation model and extend it to more useful work.** An assistant that prepares a follow-up, explains why a deal is stuck and lets a person approve the next step would deliver more immediate value than building a general-purpose autonomous agent platform.

---

# 1. Feature comparison

## How to read the tables

- **Yes** — IMT already provides the main capability.
- **Partly** — IMT covers some of it, sometimes outside the assistant.
- **No** — I found no equivalent implementation in the reviewed code.
- **S** — Small change using existing components.
- **M** — Several related changes, potentially including database and API work.
- **L** — A substantial new capability, integration or infrastructure.

Sizes estimate the work needed to deliver a useful IMT equivalent.

### Salesforce edition shorthand

Salesforce licensing differs by feature and contract. These abbreviations keep the tables readable.

| Code | Edition or entitlement |
|---|---|
| **Core** | Standard Sales Cloud CRM capabilities. Exact availability varies by edition. |
| **AF** | Agentforce platform in Enterprise, Performance, Unlimited and Developer editions, with the applicable entitlement. |
| **AF-F** | Enterprise, Performance, Unlimited or Developer with Foundations, or applicable Agentforce 1 or Einstein 1 editions. |
| **AF-S** | Enterprise, Performance, Unlimited or Developer with Agentforce for Sales or an applicable Industry add-on, or included Agentforce 1 Sales/Industry entitlement. |
| **E-S** | Einstein for Sales. The relevant sales agent documentation generally lists Enterprise, Performance and Unlimited with the add-on. |
| **PB** | Prompt Builder with Einstein for Platform, Einstein or Agentforce for Sales/Service, or Agentforce Foundations. |
| **D360** | Data 360, formerly Data Cloud. Data processing and retrieval may incur additional charges. |
| **SE** | Sales Engagement, included in specified higher editions and available as a paid add-on in others. |
| **ECI** | Einstein Conversation Insights, with the applicable edition and permissions. |

The licensing references are [Agentforce considerations](https://help.salesforce.com/s/articleView?id=ai.copilot_considerations.htm&language=en_US&type=5), [Sales Management](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sales_mgmt_parent.htm&language=en_US&type=5), [Prompt Builder](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_ground_template.htm&language=en_US&type=5) and [Sales Engagement](https://help.salesforce.com/s/articleView?id=sales.high_velocity_sales.htm&language=en_US&type=5).

### IMT evidence

In the tables, `A/` means `server/assistant/` and `UI/` means `src/assistant/`. Other paths are relative to the repository root.

The review includes the six phase guides, the assistant guide, the implementation plans, server and client code, evaluation scripts and tests. Planned releases are recorded as missing until implemented.

## 1.1 Product names and changes

| Previous name | Current or successor name | Important distinction | Source |
|---|---|---|---|
| Sales Cloud | Agentforce Sales | Salesforce's current sales product branding. | [Sales basics](https://help.salesforce.com/s/articleView?id=sf.sales_core.htm&language=en_US) |
| Einstein Copilot for Salesforce | Agentforce Assistant / Agentforce (Default) | Assistant is the public-facing name. Default is the older agent type in Setup. | [Agentforce Assistant](https://www.salesforce.com/agentforce/einstein-copilot/) |
| Agentforce (Default) | Agentforce Employee Agent | Salesforce provides migration to the newer internal assistant type. | [Migration guide](https://help.salesforce.com/s/articleView?id=release-notes.rn_einstein_migrate_agentforce_default_aea.htm&language=en_US&release=256&type=5) |
| Agent topics | Subagents | Renamed from April 2026. Older material still uses topics. | [Multi-agent orchestration](https://help.salesforce.com/s/articleView?id=ai.agent_multi_orch.htm&language=en_US&type=5) |
| Agentforce SDR | Agentforce Lead Nurturing | Earlier name change for automated sales outreach. | [Winter ’26 release](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents_sdr.htm&release=258&type=5) |
| Agentforce Lead Nurturing | Agentforce Engagement | Current name for prospect engagement and nurturing. | [Winter ’27 release](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents.htm&language=en_US&release=264&type=5) |
| High Velocity Sales | Sales Engagement | Cadences and sales work queues. | [Rename](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_se.htm&language=en_US&release=240&type=5) |
| Data Cloud | Data 360 | Data integration, indexing, retrieval and AI monitoring. | [Data retrieval](https://help.salesforce.com/s/articleView?id=data.c360_a_ai_retriever_about.htm&language=en_US&type=5) |
| Agentforce Command Center | Agentforce Observability | Current monitoring and improvement tools. | [Salesforce explanation](https://www.salesforce.com/blog/command-center/) |
| Copilot Analytics / legacy Agentforce Analytics | Agent Analytics and Agent Optimization | New reporting and individual session analysis. | [Transition plan](https://help.salesforce.com/s/articleView?id=005135173&language=en_US&type=1) |

Agentforce Coworker is an additional search and assistant experience. Its reusable skills and record actions deserve separate consideration from the original Einstein Copilot.

---

## 1.2 Atlas Reasoning Engine

Atlas decides how an agent should respond to a request, which information it needs and which available actions can help.

A simplified version of the documented process is:

```text
Person asks a question
        ↓
Understand the request and conversation
        ↓
Select the relevant topic or subagent
        ↓
Read instructions and available actions
        ↓
Decide what information is missing
        ↓
Ask for clarification or run an allowed action
        ↓
Evaluate the result
        ↓
Continue, revise the plan, or answer
        ↓
Request confirmation where configured
```

Sources include [Atlas workflow](https://help.salesforce.com/s/articleView?id=005134880&language=en_US&type=1), [Atlas training](https://trailhead.salesforce.com/content/learn/modules/reasoning-in-artificial-intelligence/discover-the-atlas-reasoning-engine) and [How Agentforce works](https://www.salesforce.com/eu/agentforce/how-it-works/).

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Understand user intent | Atlas, AF | Determines what the person wants to accomplish. | Agentforce | **Partly.** AI interprets questions within a preselected skill. `A/skills.ts`, `A/turn.ts` | High — fewer navigation decisions | M | [Atlas](https://help.salesforce.com/s/articleView?id=005134880&language=en_US&type=1) |
| Automatic topic selection | Atlas, subagents, AF | Selects a specialist based on the request. | Agentforce | **Partly.** IMT selects by page and company context, before reading the request. `A/skills.ts` | High — ask any supported question from any page | M | [How it works](https://www.salesforce.com/eu/agentforce/how-it-works/) |
| Topic scope | Agent Builder, AF | Defines the work a specialist is allowed to do. | Agentforce | **Yes.** Each skill has instructions and an allowed tool list. `A/skills.ts`, `A/skills/` | High — preserves boundaries | S | [Building blocks](https://help.salesforce.com/s/articleView?id=ai.copilot_building_blocks.htm&language=en_US&type=5) |
| Multi-step planning | Atlas, AF | Breaks a request into smaller tasks. | Agentforce | **Partly.** Several tool calls are possible, without a separate persistent plan. `A/turn.ts` | High — supports more complex requests | M | [Planning](https://www.salesforce.com/eu/agentforce/how-it-works/) |
| Action selection | Atlas, standard and custom actions | Chooses an available action for the current task. | Agentforce | **Yes.** The model chooses from allowed tool definitions. `A/tools.ts`, `A/converse.ts` | High — already useful | S | [Actions](https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-ref-actions.html) |
| Clarifying questions | Atlas, AF | Asks for missing details or resolves ambiguity. | Agentforce | **Partly.** Company search explicitly asks which match the person means. `A/skills/find-companies.md` | High — avoids wrong-record changes | S | [Reasoning loop](https://trailhead.salesforce.com/content/learn/modules/reasoning-in-artificial-intelligence/discover-the-atlas-reasoning-engine) |
| Action observation | Atlas, AF | Reads the result before deciding what to do next. | Agentforce | **Yes.** Tool results return to the model. `A/turn.ts` | High — enables follow-up lookups | S | [Workflow](https://help.salesforce.com/s/articleView?id=005134880&language=en_US&type=1) |
| Reflection and replanning | Atlas, AF | Evaluates progress and changes the plan if necessary. | Agentforce | **Partly.** The model can react to results, but there is no dedicated answer-quality check. `A/turn.ts` | High — fewer incomplete answers | M | [Reasoning](https://www.salesforce.com/eu/agentforce/how-it-works/) |
| Deterministic execution | Agent Script, AF | Runs specified actions and conditions in an exact order. | Agentforce | **Partly.** Fixed server checks and confirmation logic exist. No configurable agent workflow. `A/actions.ts`, `A/tools.ts` | High — predictable sensitive work | M | [Agent Script](https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-flow.html) |
| Switch specialists during a conversation | Agent Script, AF | Moves work between subagents when the request changes. | Agentforce | **No.** A skill cannot change during a turn. `A/skills.ts`, `A/turn.ts` | Medium — useful after adding more skills | M | [Transitions](https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-flow.html) |
| Conversation context | Atlas, AF | Uses previous messages to interpret follow-up requests. | Agentforce | **Yes.** Private conversation history is available. `A/threads.ts`, `A/turn.ts` | High — natural follow-up questions | S | [Building blocks](https://help.salesforce.com/s/articleView?id=ai.copilot_building_blocks.htm&language=en_US&type=5) |
| Persistent user memory | Agent Memory, AF | Remembers preferences across conversations, with user controls. | Agentforce | **No.** IMT stores threads and panel preferences, without reusable user memories. `A/threads.ts`, `UI/AssistantPanel.tsx` | Medium — saves repeated instructions | M | [Agent Memory](https://help.salesforce.com/s/articleView?id=ai.agent_memory.htm&language=en_US&type=5) |

### What IMT should learn from Atlas

IMT already implements the key tool execution loop. It does not need a new reasoning engine to become substantially more useful.

Its immediate limitation is that a page determines the skill. For example, the company explanation skill cannot search for other companies by name because it lacks the search tool.

A better design would let the assistant choose among permitted skills from the question, while the server continues to enforce every permission and action.

---

## 1.3 Agentforce Assistant and employee capabilities

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Assistant panel | Employee Agent, AF | Opens an assistant alongside the current work. | Agentforce | **Yes.** Available throughout active project pages. `UI/AssistantPanel.tsx` | High — convenient access | S | [Assistant](https://www.salesforce.com/agentforce/einstein-copilot/) |
| Page awareness | Employee Agent, AF | Uses the current record, list or home page as context. | Agentforce | **Yes.** Sends the view, project and company ID for validation. `UI/pageContext.ts` | High — less typing | S | [Page context](https://help.salesforce.com/s/articleView?id=ai.customize_welcome_reco_for_aea.htm&language=en_US&type=5) |
| Suggested questions | Employee Agent, AF | Offers relevant prompts for the current page. | Agentforce | **Yes.** Fixed suggestions for companies, lists and daily work. `UI/Chat.tsx` | High — helps new users | S | [Recommendations](https://help.salesforce.com/s/articleView?id=ai.customize_welcome_reco_for_aea.htm&language=en_US&type=5) |
| Identify a record by name | General CRM actions, AF-F | Finds the intended record from a name. | Agentforce | **Partly.** Company search exists in selected skills. `A/tools.ts` | High — basic assistant need | S | [Standard actions](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref.htm&language=en_US&type=5) |
| Get Record Details | General CRM, AF-F | Retrieves information about one selected record. | Agentforce | **Yes.** Safe company fields, stage and check results. `A/projections.ts` | High — existing foundation | S | [Record details](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_get_record_details.htm&language=en_US&type=5) |
| Summarize Record | Records and sales summaries, AF-F | Produces a short record summary using fields and related information. | Agentforce | **Partly.** Explains company details and qualification. Cannot summarize correspondence or calls. `A/skills/explain-company.md` | High — prepares people for conversations | M | [Summarize Record](https://help.salesforce.com/s/articleView?id=sf.copilot_actions_ref_summarize_record.htm&language=en_US&type=5) |
| Query Records | General CRM, AF-F | Finds records using natural-language criteria. | Agentforce | **Partly.** Supports words, stage, ownership and calls due, up to 20 listed results. `A/tools.ts` | High — eliminates manual filtering | M | [Query Records](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_query_records.htm&language=en_US&type=5) |
| Query Records with Aggregate | General CRM, AF-F | Counts, totals, averages and groups records. | Agentforce | **Partly.** Supports totals and daily counts, without general grouping or sums. `A/tools.ts`, `server/scorecard.ts` | High — answers Manager questions | M | [Aggregate queries](https://help.salesforce.com/s/articleView?id=sf.copilot_actions_ref_query_records_with_aggregate.htm&type=5) |
| Draft or Revise Email | Email, AF-F with sales email permissions | Creates or revises an email for review. | Agentforce | **Partly.** Available through the composer and reply tools, outside chat. `server/compose.ts`, `src/EmailComposer.tsx` | High — saves daily writing time | M | [Draft or revise](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_draft_or_revise_email.htm&language=en_US&type=5) |
| Extract fields and values | General CRM, AF-F | Converts the person's instructions into proposed field changes. | Agentforce | **Partly.** Assignment proposals use structured arguments. General company edits are unsupported. `A/tools.ts` | High — supports safe updates | M | [Update Record](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_update_record.htm&language=en_US&type=5) |
| Update Record | General CRM, AF-F | Updates permitted fields on an existing record. | Agentforce | **Partly.** Manager assignment is the only supported chat change. `A/actions.ts` | High — less form entry | M | [Update Record](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_update_record.htm&language=en_US&type=5) |
| Create records through conversation | Coworker Agent Actions | Proposes new or updated CRM records for confirmation. | Agentforce | **No.** Companies can be created manually or imported, outside chat. `A/tools.ts`, `server/app.ts` | High — quicker lead intake | M | [Coworker actions](https://developer.salesforce.com/docs/data/agentforce-coworker/guide/agentforce-coworker-allow-coworker-update-records.html) |
| Answer questions from knowledge | Agentforce Data Library, AF and D360 | Searches approved material for answers. | Agentforce | **Partly.** Training sources exist. Chat cannot search those documents. `server/training-library.ts`, `A/tools.ts` | High — consistent team guidance | L | [Data libraries](https://help.salesforce.com/s/articleView?id=ai.data_library_concept.htm&language=en_US&type=5) |
| Search and Ask | Agentforce Coworker | Combines CRM search, connected data search and conversational answers. | Agentforce | **Partly.** Project company search and chat are available, with limited data sources. `A/tools.ts` | Medium — one place to find information | L | [Coworker](https://developer.salesforce.com/docs/data/agentforce-coworker/guide/agentforce-coworker-navigate-the-experience.html) |
| Reusable personal skills | Coworker, E-S | Saves a recurring task as a named skill. | Agentforce | **No.** Skills are maintained in application files. `A/skills.ts` | High — repeat common Manager requests | M | [Reusable skills](https://developer.salesforce.com/docs/data/agentforce-coworker/guide/agentforce-coworker-skills.html) |
| Slack and mobile access | Employee Agent | Lets employees work with the assistant from additional channels. | Agentforce | **Partly.** Responsive mobile interface and Slack alert webhooks. No Slack chat assistant. `UI/AssistantPanel.tsx`, `src/AlertSettings.tsx` | Medium — useful for distributed teams | L | [Execution channels](https://help.salesforce.com/s/articleView?id=ai.agent_execution_data.htm&language=en_US&type=5) |

---

## 1.4 Agent Builder and custom actions

Salesforce's newer Agentforce Builder is part of Agentforce Studio. Current Sales Management documentation states that creation of new agents moved to the new builder during the week of 13 July 2026. Existing agents can still be managed through the legacy builder.

[Sales Management setup](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sales_mgmt_parent.htm&language=en_US&type=5)

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Visual agent builder | Agentforce Studio, AF | Configures agents without writing the entire application. | Agentforce | **No.** Assistant configuration covers activation and budgets. `src/AssistantSettings.tsx` | Medium — simpler administration | L | [Builder](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-script.html) |
| Agent role and instructions | Agent Builder, AF | Defines purpose, behavior and boundaries. | Agentforce | **Yes.** System instructions and skill files define these. `A/skills.ts` | High — consistent behavior | S | [Building blocks](https://help.salesforce.com/s/articleView?id=ai.copilot_building_blocks.htm&language=en_US&type=5) |
| Configurable subagents | Agent Builder, AF | Adds or changes specialist capabilities. | Agentforce | **Partly.** Three developer-defined skills exist. Managers cannot add them. `A/skills.ts` | High — customize per team | M | [Subagents](https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-blocks.html) |
| Agent Script | Agentforce Studio, AF | Combines plain instructions with conditions and explicit execution rules. | Agentforce | **Partly.** Markdown instructions plus TypeScript checks. `A/skills/`, `A/tools.ts` | Medium — controlled customization | L | [Agent Script](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-script.html) |
| Variables and conditions | Agent Builder, AF | Stores information and chooses actions according to conditions. | Agentforce | **Partly.** Server context includes page, person, project and role. No configurable variables. `A/turn.ts` | Medium — guided workflows | M | [Control flow](https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-flow.html) |
| Action inputs and outputs | Agent actions, AF | Defines what an action accepts and returns. | Agentforce | **Yes.** Typed tool arguments and restricted results. `A/tools.ts`, `A/projections.ts` | High — protects data quality | S | [Action definitions](https://developer.salesforce.com/docs/ai/agentforce/guide/ascript-ref-actions.html) |
| Flow actions | Salesforce Flow, AF | Calls an existing visual business process. | Agentforce | **Partly.** Shared business functions exist, without a visual workflow builder. `A/actions.ts`, `server/assign.ts` | Medium — reuse business logic | L | [Custom actions](https://help.salesforce.com/s/articleView?id=ai.agent_actions_custom.htm&language=en_US&type=5) |
| Apex actions | Apex, AF | Calls developer-written server logic. | Agentforce | **Yes.** TypeScript tools serve the same purpose. `A/tools.ts`, `A/actions.ts` | High — extend safely | S | [Custom code actions](https://developer.salesforce.com/blogs/2024/03/build-custom-copilot-actions-using-apex) |
| Prompt-template actions | Prompt Builder, PB | Runs a saved AI prompt as part of an action. | Agentforce | **Partly.** Fixed AI prompts exist outside chat. `server/ai.ts`, `server/compose.ts` | High — reuse existing AI features | M | [Custom actions](https://help.salesforce.com/s/articleView?id=ai.agent_actions_custom.htm&language=en_US&type=5) |
| External API actions | External Services, AF | Connects controlled third-party API operations. | Agentforce | **No.** Existing research integrations are unavailable as assistant actions. `A/tools.ts`, `server/web-search.ts` | Medium — future integrations | L | [External services](https://help.salesforce.com/s/articleView?id=platform.external_services_custom_agent_actions.htm&language=en_US&type=5) |
| Agent versions | Agent Builder, AF | Creates a new version before changing the active agent. | Agentforce | **Partly.** Test version and configuration fingerprint protect chat activation. `A/settings.ts` | High — safer releases | M | [Agent versions](https://help.salesforce.com/s/articleView?id=ai.agent_versions_draft.htm&language=en_US&type=5) |
| Activation and deactivation | Agent Builder, AF | Controls when an agent is available. | Agentforce | **Yes.** Deployment lock plus Manager switch. `A/settings.ts`, `src/AssistantSettings.tsx` | High — already strong | S | [Activation](https://help.salesforce.com/s/articleView?id=ai.copilot_setup_activate_deactivate.htm&language=en_US&type=5) |
| Simulated conversation preview | Builder, AF | Tests proposed behavior without writing business data. | Agentforce | **Partly.** Automated fixtures and local evaluation exist. No interactive preview. `scripts/assistant-eval.ts` | High — safer skill changes | M | [Builder testing](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |

**Recommended adaptation:** Give Managers a simple screen to add instructions, examples and approved company terminology to existing skills. Keep tool definitions, permissions and execution rules under developer control.

---

## 1.5 Prompt Builder, grounding and retrieval

Grounding means giving the AI relevant information from a trusted source before asking it to answer. Retrieval-augmented generation, or RAG, searches a knowledge collection and supplies relevant passages to the model.

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Prompt Builder | Prompt templates, PB | Creates reusable AI instructions through a workspace. | Einstein | **Partly.** Prompts exist in code. No general prompt editor. `server/ai.ts`, `server/compose.ts` | High — consistent results | M | [Prompt Builder](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_about.htm&language=en_US&type=5) |
| Sales email templates | Sales Email, PB | Produces personalized email drafts. | Einstein | **Yes.** Evidence-based generation and email templates. `server/compose.ts`, `server/email-templates.ts` | High — existing capability | S | [Template types](https://help.salesforce.com/s/articleView?id=sf.prompt_builder_standard_template_types.htm&language=en_US&type=5) |
| Field generation | Record fields, PB | Generates text for an individual record field. | Einstein | **Partly.** Research fills specific validated company fields. `server/enrich.ts` | High — removes repetitive work | M | [Field generation](https://help.salesforce.com/s/articleView?id=sf.prompt_builder_standard_template_types.htm&language=en_US&type=5) |
| Record summary templates | CRM records, PB | Defines how a particular record should be summarized. | Einstein | **Partly.** Qualification and DNA summaries exist with fixed formats. `server/company-dna.ts`, `server/ai.ts` | High — consistent briefs | M | [Record summaries](https://help.salesforce.com/s/articleView?id=sf.copilot_actions_ref_summarize_record.htm&language=en_US&type=5) |
| Flexible templates | Flex prompts, PB | Uses several types of input records in a single prompt. | Einstein | **Partly.** The composer combines company, qualification, project and sender data. `server/compose.ts` | Medium — reusable tasks | M | [Flex templates](https://help.salesforce.com/s/articleView?id=sf.prompt_builder_standard_template_types.htm&language=en_US&type=5) |
| Merge fields | CRM fields, PB | Inserts current record values into prompts. | Einstein | **Yes.** Structured prompt inputs and email merge values. `server/compose.ts`, `server/email-templates.ts` | High — relevant drafts | S | [Grounding](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_ground_template.htm&language=en_US&type=5) |
| Related-list grounding | Related records, PB | Includes related activities or records in the prompt. | Einstein | **Partly.** Qualification and research data are linked. Chat intentionally excludes private activities. `A/projections.ts` | High — richer preparation | M | [Related lists](https://help.salesforce.com/s/articleView?id=sf.prompt_builder_ground_related_list.htm&language=en_US&type=5) |
| Flow and Apex grounding | PB | Retrieves calculated or selected information before generation. | Einstein | **Yes.** Server functions prepare controlled inputs. `A/tools.ts`, `server/compose.ts` | High — reliable answers | S | [Grounding resources](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_ground_template.htm&language=en_US&type=5) |
| Data Library | Agentforce and D360 | Connects approved knowledge and documents to agents. | Agentforce | **Partly.** Project source libraries support qualification training. Chat cannot search them. `server/training-library.ts`, `A/tools.ts` | High — team knowledge | L | [Data Library](https://help.salesforce.com/s/articleView?id=ai.data_library_concept.htm&language=en_US&type=5) |
| Indexed knowledge retrieval | Data 360 retrievers | Finds relevant passages from indexed information. | Einstein | **No.** No general semantic or vector search implementation found. `server/documents.ts`, `server/training-library.ts` | High — useful for large libraries | L | [Retrievers](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_ground_rag_about.htm&language=en_US&type=5) |
| Web retrieval | Data Library web retriever | Searches public information for relevant context. | Agentforce | **Partly.** Company research uses controlled web search. Ask IMT cannot browse. `server/web-search.ts`, `server/enrich.ts` | Medium — richer account briefs | M | [Web retrieval](https://help.salesforce.com/s/articleView?id=ai.data_library_setup.htm&language=en_US&type=5) |
| Preview resolved prompt | Prompt Builder, PB | Shows the actual prompt after data has been inserted. | Einstein | **Partly.** Manager Request history supports selected sanitized inspections. Assistant text stays private. `server/operations.ts`, `src/RequestHistory.tsx` | High — easier troubleshooting | M | [Prompt preview](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_preview_resolved_prompt.htm&language=en_US&type=5) |
| Template activation | Prompt Builder, PB | Controls which template version can run. | Einstein | **Partly.** Training publication and chat testing locks exist, without general template lifecycle management. `src/Training.tsx`, `A/settings.ts` | Medium — predictable changes | M | [Activation](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_activate_deactivate_templates.htm&language=en_US&type=5) |

IMT has a particularly useful advantage here. Company qualification requires verifiable evidence, and research checks whether a quoted passage supports the proposed value. That discipline should carry over to assistant answers.

---

## 1.6 Einstein Trust Layer, permissions and confirmation

Two important limitations emerged from the research.

**Salesforce does not automatically mask all information sent by agents.** Its documentation explicitly states that pattern-based and field-based masking are disabled for agents, including prompt templates invoked through agent actions. Directly used prompt templates can use configured masking.

[Data masking limitations](https://help.salesforce.com/s/articleView?id=ai.agent_trust_data_masking.htm&language=en_US&type=5)

**Salesforce agents do not all run as the signed-in person.** Employee Agents normally do. Engagement agents use a dedicated agent identity. Service agent behavior depends on deployment and verification settings.

[Execution context](https://help.salesforce.com/s/articleView?id=ai.agent_execution_data.htm&language=en_US&type=5)

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Secure data retrieval | Einstein Trust Layer | Retrieves information subject to applicable access controls. | Einstein | **Yes.** Server validates role, session and membership throughout the turn. `A/access.ts` | High — essential protection | S | [Trust Layer](https://help.salesforce.com/s/articleView?id=sf.generative_ai_trust_layer.htm&language=en_US&type=5) |
| Employee execution context | Employee Agent, AF | Applies the logged-in person's permissions and sharing rules. | Agentforce | **Yes.** Stored identity and current permissions control tools. `A/access.ts`, `A/tools.ts` | High — already strong | S | [Execution context](https://help.salesforce.com/s/articleView?id=ai.agent_execution_data.htm&language=en_US&type=5) |
| Dedicated agent identity | Service and Engagement agents | Gives an autonomous agent its own restricted account. | Agentforce | **No.** Assistant activity requires an authenticated person. `A/access.ts` | Low — avoid autonomous changes | L | [Agent users](https://help.salesforce.com/s/articleView?id=ai.agent_user.htm) |
| Field-level information restrictions | CRM permissions and agent actions | Limits which data can be read or updated. | Agentforce | **Yes.** Fixed assistant projections hide sensitive fields. `A/projections.ts` | High — essential | S | [Access rules](https://help.salesforce.com/s/articleView?id=ai.agent_execution_data.htm&language=en_US&type=5) |
| Data masking | Einstein Trust Layer | Masks supported sensitive data in applicable prompt workflows. | Einstein | **Yes for selected chat data.** Masks email addresses, phones, links and person-named records. `A/projections.ts` | High — preserve and test | S | [Masking limitations](https://help.salesforce.com/s/articleView?id=ai.agent_trust_data_masking.htm&language=en_US&type=5) |
| Zero retention by external models | Einstein Trust Layer | Applies provider agreements preventing retention and training on covered requests. | Einstein | **No verified equivalent.** IMT controls transmitted fields, but provider contracts are outside the code. `A/converse.ts` | High — establish provider requirements | M | [Zero retention](https://help.salesforce.com/s/articleView?id=sf.generative_ai_trust_layer.htm&language=en_US&type=5) |
| Prompt injection protection | Trust Layer and Agentforce | Detects and resists malicious instructions in prompts and external material. | Einstein | **Partly.** Tool results are treated as untrusted data, with restricted actions. No independent detection layer found. `A/skills.ts`, `A/tools.ts` | High — protect against hostile content | M | [Prompt defense](https://help.salesforce.com/s/articleView?id=ai.generative_ai_trust_prompt_injection_detection.htm&language=en_US&type=5) |
| Toxicity scoring | Einstein Trust Layer | Scores potentially harmful content and records the result. | Einstein | **No.** No toxicity classifier or score found. `A/converse.ts`, `A/turn.ts` | Medium — protect customer-facing drafts | M | [Toxicity](https://help.salesforce.com/s/articleView?id=sf.generative_ai_trust_layer.htm&language=en_US&type=5) |
| AI audit trail | Einstein Audit and Feedback, D360 | Records AI requests, results and trust evaluations. | Einstein | **Partly.** Usage, business actions and operational traces exist. Private chat text stays outside Request history. `A/metering.ts`, `server/operations.ts` | High — diagnose errors safely | M | [Audit data](https://help.salesforce.com/s/articleView?id=ai.generative_ai_feedback.htm&language=en_US&type=5) |
| Thumbs-up and thumbs-down | Einstein Feedback | Captures answer ratings and explanations. | Einstein | **No for chat.** Qualification feedback exists separately. `UI/Answer.tsx`, `server/rule-suggestions.ts` | High — learn where answers fail | S | [Feedback](https://help.salesforce.com/s/articleView?id=generative_ai_feedback_about.htm&language=en_US&type=5) |
| Confirmation before an action | Agent Builder, AF | Requires confirmation for configured actions that change data. | Agentforce | **Yes.** Mandatory for chat assignments, using a separate server route. `A/actions.ts`, `UI/ActionCard.tsx` | High — retain for every new change | S | [Action confirmation](https://help.salesforce.com/s/articleView?id=ai.agent_actions_custom.htm&language=en_US&type=5) |
| Review proposed changes | Coworker Agent Actions | Shows proposed changes for approval before saving. | Agentforce | **Yes for assignments.** Card shows companies and assignees, with Confirm and Cancel. `UI/ActionCard.tsx` | High — extend existing design | M | [Coworker approval](https://developer.salesforce.com/docs/data/agentforce-coworker/guide/agentforce-coworker-allow-coworker-update-records.html) |
| Guardrail monitoring | Agentforce Observability | Measures instruction adherence and task completion. | Agentforce | **No.** Security and evaluation tests exist, without live adherence monitoring. `tests/assistant-privacy.test.ts` | High — identify recurring failures | M | [Guardrails](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |
| Mask sensitive session logs | Observability, Winter ’27 beta | Hides selected personal information when session logs are queried. | Agentforce | **Partly.** Assistant text and tool results are excluded from operational traces. `server/operations.ts` | Medium — maintain privacy | S | [Log masking beta](https://help.salesforce.com/s/articleView?id=release-notes.rn_agentforce_observability_log_mask_beta.htm&language=en_US&type=5) |

### Controls IMT should preserve

IMT's implementation already provides several strong safeguards.

- The model cannot invoke the confirmation endpoint.
- Only a Manager can confirm an assignment.
- One proposal covers 1–50 unassigned companies.
- Proposals expire after 15 minutes.
- The server rechecks access, ownership, availability and company state.
- Confirmation applies the change once in a database transaction.
- Chat stops if the person's access changes during the answer.
- Conversation history is private to the person, project and role.

Evidence comes from `A/actions.ts`, `A/access.ts`, `A/routes.ts`, `A/threads.ts` and `tests/assistant-actions.test.ts`.

Salesforce supports configurable confirmation and autonomous workflows. IMT should keep mandatory human confirmation for every AI-proposed business change.

---

## 1.7 Testing Center and batch testing

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Testing Center | Agentforce Studio, AF | Runs many agent scenarios before release. | Agentforce | **Partly.** Command-line evaluation and automated tests exist. `scripts/assistant-eval.ts` | High — safer releases | M | [Testing Center](https://help.salesforce.com/s/articleView?id=ai.agent_testing_center.htm) |
| Generate tests from actions | Testing Center | Creates test questions from configured subagents and actions. | Agentforce | **No.** Existing test questions are predefined. `tests/fixtures/assistant-questions.json` | Medium — increase coverage | M | [Generated tests](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_topics_actions.htm&language=en_US&type=5) |
| Generate tests from knowledge | Testing Center and Data Library | Produces questions based on approved documents. | Agentforce | **No.** No automatic knowledge test creation found. `scripts/assistant-eval.ts` | Medium — validate training answers | M | [Knowledge tests](https://help.salesforce.com/s/articleView?id=ai.agent_testing_center_knowledge_sources.htm&language=en_US&type=5) |
| Upload custom test cases | Testing Center | Imports expected questions, actions and outcomes. | Agentforce | **Partly.** Test fixtures are stored as JSON, without an upload screen. `tests/fixtures/assistant-questions.json` | High — use real team examples | S | [Upload tests](https://help.salesforce.com/s/articleView?id=ai.agent_testing_center_upload.htm&language=en_US&type=5) |
| Multi-turn testing | New Testing Center, beta | Tests an entire conversation through to completion. | Agentforce | **Partly.** Turn, thread and confirmation tests exist. Limited general conversation evaluation. `tests/assistant-turn.test.ts`, `tests/assistant-threads.test.ts` | High — test follow-ups | M | [Test suites](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_create_suite.htm&language=en_US&type=5) |
| Expected subagent and action | Testing Center | Checks whether the correct specialist and actions were selected. | Agentforce | **Partly.** Skill, permission and assignment tests cover known cases. `tests/assistant-tools.test.ts` | High — prevent wrong tools | S | [Scorers](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_evaluations.htm&language=en_US&type=5) |
| Response accuracy | Testing Center | Checks whether answers contain the expected information. | Agentforce | **Yes.** Evaluation checks required facts and assignment results. `scripts/assistant-eval.ts` | High — continue expanding | S | [Accuracy](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_evaluations.htm&language=en_US&type=5) |
| Quality scoring | Testing Center | Assesses completeness, clarity, brevity and response time. | Agentforce | **Partly.** Prompt guidance and factual checks exist, without the full score set. `A/skills.ts`, `scripts/assistant-eval.ts` | Medium — improve usability | M | [Quality metrics](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_evaluations.htm&language=en_US&type=5) |
| Test version comparison | Testing Center | Keeps previous runs and tests selected agent versions. | Agentforce | **Partly.** A configuration fingerprint prevents untested chat activation. No comparison dashboard. `A/settings.ts` | High — compare models safely | M | [Version testing](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_create_suite.htm&language=en_US&type=5) |
| Automated testing API | Agentforce DX and Testing API | Runs batches through development tools and deployment workflows. | Agentforce | **Partly.** Automated tests and evaluation scripts exist locally. `tests/assistant-eval.test.ts` | Medium — catch regressions | S | [Testing API](https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api.html) |

Salesforce documents up to **200 generated cases at a time** and **1,000 uploaded tests per file** in the respective testing workflows. It warns that tests can change CRM data and recommends sandbox testing.

[Generation limits](https://help.salesforce.com/s/articleView?id=ai.agent_studio_testing_center_topics_actions.htm&language=en_US&type=5) · [Upload limits](https://help.salesforce.com/s/articleView?id=ai.agent_testing_center_upload.htm&language=en_US&type=5) · [Testing precautions](https://help.salesforce.com/s/articleView?id=005228642&language=en_US&type=1)

IMT already has an unusually useful safeguard. A changed provider, endpoint, model or test version locks chat until it passes the configured testing process again.

---

## 1.8 Command Center, observability and analytics

Agentforce Observability is the current successor to Command Center. Salesforce also identifies 31 May 2026 as the retirement date for legacy Agent Analytics.

[Command Center history](https://www.salesforce.com/blog/command-center/) · [Legacy retirement](https://help.salesforce.com/s/articleView?id=005197695&language=en_US&type=1)

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Session tracing | Observability, AF | Records conversation turns and execution steps for investigation. | Agentforce | **Partly.** Private threads and tool names exist. Operational traces exclude chat content. `A/turn.ts`, `server/operations.ts` | High — diagnose failed work | M | [Tracing](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |
| Platform tracing | Observability | Follows operations across AI, actions and data services. | Agentforce | **Partly.** Request history and AI call metering exist. `server/operations.ts`, `src/RequestHistory.tsx` | High — find failures and delays | M | [Platform tracing](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |
| Interaction Summary | Builder and Observability | Shows selected subagents, actions and timing. | Agentforce | **Partly.** Skill and tool names are stored. No comparable diagnostic view. `A/turn.ts` | Medium — easier troubleshooting | M | [Interaction summary](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |
| Agent Analytics | Observability and Tableau Next | Reports adoption, effectiveness, quality, health and trust. | Agentforce | **Partly.** Cost and usage reporting exist, without task success or answer quality. `server/ai-cost.ts`, `src/AssistantSettings.tsx` | High — measure usefulness | M | [Analytics](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |
| Utterance Analysis | Legacy analytics | Groups similar user requests and shows whether they were handled. | Agentforce | **No.** No assistant request grouping found. `A/schema.ts`, `A/threads.ts` | High — discover missing skills | M | [Utterance Analysis](https://help.salesforce.com/s/articleView?id=sf.copilot_utterance_analysis.htm&language=en_US&type=5) |
| Intent clustering | Agent Optimization | Groups requests by underlying intent and identifies unresolved work. | Agentforce | **No.** Tools and skills are recorded without intent clusters. `A/turn.ts` | High — prioritize improvements | M | [Intent clustering](https://help.salesforce.com/s/articleView?id=ai.generative_ai_optimize_intent_use.htm&language=en_US&type=5) |
| Individual session analysis | Agent Optimization | Filters sessions by result, intent and quality. | Agentforce | **Partly.** Users can review their own conversations. Managers cannot inspect others' threads. `A/threads.ts` | Medium — preserve user privacy | M | [Optimization](https://help.salesforce.com/s/articleView?id=ai.generative_ai_optimize_about.htm&language=en_US&type=5) |
| Response latency and completion | Agent Analytics | Measures response speed and incomplete turns. | Agentforce | **Partly.** Operational timings and timeouts exist. No assistant-specific trend dashboard. `A/turn.ts`, `server/operations.ts` | High — identify slow models | S | [Metrics](https://help.salesforce.com/s/articleView?id=005135173&language=en_US&type=1) |
| Agent Health alerts | Observability | Alerts administrators when defined thresholds are exceeded. | Agentforce | **No for chat.** Project alert webhooks serve different purposes. `server/alerts.ts` | Medium — catch widespread failures | M | [Agent Health](https://help.salesforce.com/s/articleView?id=ai.agentforce_understand_observability_kpis_and_tools.htm&language=en_US&type=5) |
| Consumption monitoring | Digital Wallet | Tracks AI usage against purchased allowances. | Agentforce | **Yes.** Monthly token limits and AI cost reporting. `A/budget.ts`, `server/ai-cost.ts` | High — existing strength | S | [Pricing and monitoring](https://www.salesforce.com/agentforce/pricing/) |

### Recommended IMT assistant dashboard

A small team could use a single Manager screen showing:

| Metric | Why it matters |
|---|---|
| People using Ask IMT | Whether the team finds it useful |
| Questions answered | Overall usage |
| Questions the assistant could not handle | Missing capabilities |
| Questions by skill | Which skills matter most |
| Proposed changes | How much work the assistant prepares |
| Confirmed, cancelled and expired proposals | Whether suggestions are useful |
| Helpful and unhelpful ratings | Answer quality |
| Average response time | Frustration and delays |
| AI cost per completed task | Whether the model is economical |
| Access refusals and provider failures | Safety and reliability |

Keep these measurements separate from private conversation text. Managers should see aggregate categories and counts without gaining access to employees' chats.

---

## 1.9 Multi-agent support and Agent API

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Multiple specialist agents | Agentforce, AF | Provides different agents for different business tasks. | Agentforce | **Partly.** Three built-in skills share one assistant. `A/skills.ts` | Medium — useful specialization | M | [Multi-agent](https://help.salesforce.com/s/articleView?id=ai.agent_multi_orch.htm&language=en_US&type=5) |
| Agent orchestration | Agentforce, AF | Coordinates specialized agents from a primary agent. | Agentforce | **No.** No delegation between independent agents. `A/turn.ts` | Low — unnecessary complexity today | L | [Orchestration](https://help.salesforce.com/s/articleView?id=ai.agent_multi_orch.htm&language=en_US&type=5) |
| Shared task context | Multi-agent orchestration | Passes relevant context to connected specialists. | Agentforce | **No across agents.** Context stays within one assistant request. `A/turn.ts` | Medium — later expansion | L | [Connected agents](https://help.salesforce.com/s/articleView?id=ai.agent_multi_orch.htm&language=en_US&type=5) |
| User-level authentication | Multi-agent orchestration | Preserves applicable user authentication across delegated work. | Agentforce | **No cross-agent implementation.** Current tools use live session checks. `A/access.ts` | High if delegation is added | L | [Authentication](https://help.salesforce.com/s/articleView?id=ai.agent_multi_orch_auth.htm&language=en_US&type=5) |
| Agent2Agent protocol | Agentforce and external agents | Supports collaboration with compatible third-party agents. | Agentforce | **No.** No A2A protocol or agent discovery implementation found. | Low — outside current needs | L | [A2A support](https://www.salesforce.com/agentforce/multi-agent-orchestration/) |
| Coworker delegation | Agentforce Coworker | Sends work to other accessible Salesforce agents. | Agentforce | **No.** IMT chooses one fixed skill per turn. `A/skills.ts` | Medium — future specialist work | M | [Delegation](https://developer.salesforce.com/docs/data/agentforce-coworker/guide/agentforce-coworker-customize-delegate-agent.html) |
| External Agent API | Agentforce REST API | Lets another application interact with an agent. | Agentforce | **Partly.** Internal authenticated chat APIs exist, without a public integration API. `A/routes.ts` | Medium — other clients later | L | [Agent API](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-get-started.html) |
| Session lifecycle | Agent API | Creates a session, exchanges messages and ends it. | Agentforce | **Partly.** Private threads and message requests cover the core interaction. `A/routes.ts`, `A/threads.ts` | Medium — predictable integration | M | [Session lifecycle](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-lifecycle.html) |
| Streaming responses | Agent API | Delivers incremental responses as they become available. | Agentforce | **No.** IMT waits for the complete answer. `UI/Chat.tsx`, `A/converse.ts` | Medium — better perceived speed | M | [API examples](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-examples.html) |
| OAuth integration identity | Agent API | Authenticates external clients and selects the execution identity. | Agentforce | **No.** IMT chat requires its own server session. `A/access.ts` | Low — avoid unnecessary access paths | L | [Authentication](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-get-started.html) |

Important Agent API details:

- The REST Agent API does not support the older Agentforce (Default) type.
- The documented request timeout is 120 seconds.
- `bypassUser` determines whether the configured agent identity or the token's user identity applies.
- API activity can consume credits.

[API considerations](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-considerations.html) · [API examples](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-examples.html)

IMT should continue with one assistant and several controlled skills until there is a clear need for independent agents.

---

## 1.10 Standard CRM and Einstein features supporting sales agents

These underlying capabilities matter because an assistant can only provide reliable sales advice when the CRM records the necessary information.

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Separate leads, accounts, contacts and opportunities | Sales Cloud, Core | Separates companies, people and individual sales opportunities. | CRM | **Partly.** Company, contact, hand-off and deal records exist. One deal per company. `server/sales.ts`, `server/sales-schema.ts` | High — multiple deals per customer | L | [Sales configuration](https://trailhead.salesforce.com/content/learn/modules/sales-cloud-configuration-basics/customize-sales-cloud) |
| Tasks and events | Activities, Core | Tracks work, appointments, owners and due dates. | CRM | **Partly.** Calls and sequence tasks exist. No general task system. `server/calls.ts`, `server/funnels.ts` | High — track every next action | M | [Activities](https://help.salesforce.com/s/articleView?id=activities.htm&language=en_US&type=0) |
| Activity timeline | CRM records, Core | Shows past and upcoming customer activity. | CRM | **Yes.** Company Activity and related histories. `src/CompanyActivity.tsx` | High — central customer history | S | [Timeline](https://help.salesforce.com/s/articleView?id=xcloud.lex_pro_tips_activity_timeline.htm&language=en_US&type=5) |
| Sales cadences | Sales Engagement, SE | Organizes scheduled sales steps and follow-ups. | CRM | **Yes for basic sequences.** Email and call steps are supported. `server/funnels.ts`, `src/Funnels.tsx` | High — existing foundation | S | [Cadences](https://help.salesforce.com/s/articleView?id=sales.high_velocity_sales_cadences.htm&language=en_US&type=5) |
| Sales work queue | Sales Engagement, SE | Presents tasks requiring attention. | CRM | **Partly.** Today, Inbox, Calls and Start my day cover specific queues. `server/today.ts`, `A/queues.ts` | High — consolidate daily work | M | [Work queue](https://help.salesforce.com/s/articleView?id=sales.hvs_considerations_work_queue.htm&language=en_US&type=5) |
| Sales Workspace | Enterprise, Unlimited and Agentforce 1 Sales with Sales Foundation | Replaces Seller Home with priorities, metrics and suggested actions. | Agentforce | **Partly.** Today and Start my day provide deterministic priorities. `A/brief.ts`, `src/Today.tsx` | High — focus the team | M | [Sales Workspace](https://help.salesforce.com/s/articleView?id=sales.sales_workspace_intro.htm&language=en_US&type=5) |
| Einstein Activity Capture | Email and calendar, edition-dependent | Connects Google or Microsoft email and calendar activity to CRM records. | Einstein | **Partly.** IMAP reply matching exists. No full calendar or mailbox activity sync. `server/mailbox.ts` | High — meeting context | L | [Activity Capture](https://help.salesforce.com/s/articleView?id=einstein_sales_aac.htm&language=en_US&type=5) |
| Einstein Email Insights | Email, applicable Einstein entitlement | Highlights important customer email information. | Einstein | **Partly.** Reply classification and suggested answers exist. `server/reply-intelligence.ts`, `server/mailbox.ts` | High — prioritize real interest | M | [Email Insights](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_setup_enable_email_insights.htm&language=en_US&type=5) |
| Einstein Conversation Insights | Voice and video calls, ECI | Analyzes recorded conversations and surfaces themes and insights. | Einstein | **No.** IMT stores manually entered call results and notes. `server/calls.ts` | Medium — substantial privacy and integration work | L | [Conversation Insights](https://help.salesforce.com/s/articleView?id=sf.call_coaching.htm&language=en_US&type=5) |
| Predictive lead scoring | Sales Cloud Einstein | Learns conversion patterns from historical leads. | Einstein | **Partly.** IMT uses published qualification rules and outcome-based suggestions. No trained conversion model. `server/ai.ts`, `server/rule-suggestions.ts` | Medium — requires sufficient history | L | [Einstein scoring](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_scoring_parent.htm&language=en_US&type=5) |
| Opportunity scoring | Opportunity, applicable editions | Scores open opportunities from 1–99 using sales data. | Einstein | **No.** Fit score measures qualification, not probability of winning. `server/sales.ts`, `server/ai.ts` | High — separate sales risk from fit | L | [Opportunity scoring](https://help.salesforce.com/s/articleView?id=einstein_sales_opportunity_scoring.htm&language=en_US&type=5) |
| Einstein Forecasting | Sales Cloud Einstein, Performance and Unlimited or paid Enterprise | Predicts future sales using historical information. | Einstein | **No.** Revenue reporting exists without predictive forecasts. `server/revenue.ts`, `server/scorecard.ts` | Medium — useful with more deals | L | [Forecasting](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_forecasting.htm&language=en_US&type=5) |
| Generative sales emails | Einstein for Sales | Drafts personalized sales messages using CRM context. | Einstein | **Yes.** Individual and batch evidence-based drafting. `server/compose.ts`, `src/BulkEmailDrafts.tsx` | High — already useful | S | [Sales emails](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_emails_draft.htm&language=en_US&type=5) |

A significant CRM gap is that IMT cannot represent several independent opportunities for one company. That becomes important when a customer buys another service, renews or starts a separate project.

---

# 1.11 Agentforce for Sales — current agent catalogue

The official [AI Sales Agents guide](https://help.salesforce.com/s/articleView?id=sales.sales_cloud_agents.htm&language=en_US) groups the main capabilities into four families.

1. Agentforce Prospecting.
2. Agentforce Engagement.
3. Agentforce Sales Management.
4. Agentforce Sales Coach.

Qualification, Forecasting, partner support and quoting also have documented agent capabilities. I have included them below. Hunter is covered separately because Salesforce's current availability statements conflict.

## A. Prospecting and qualification

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Prospecting Agent | Accounts, leads and contacts, AF-S | Finds and prioritizes potential buyers against specified criteria. | Agentforce | **Partly.** Discovery, quick screening and qualification cover much of the work. `server/discovery.ts`, `server/quick-decision.ts` | High — better prospect lists | M | [Prospecting](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_parent.htm&language=en_US&type=5) |
| Scheduled prospect research | Reports and accounts, AF-S | Runs automatically each week or manually on a report or account. | Agentforce | **Partly.** Scheduled signal pulls and company refresh exist. No equivalent scheduled prospecting report. `server/signal-pulls.ts`, `server/dna-refresh.ts` | High — reliable prospect supply | M | [Runs](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Research Account and Qualify Account | Account, AF-S | Gathers information and applies the configured customer criteria. | Agentforce | **Yes for the core task.** Evidence-based research and published rules. `server/lead-research.ts`, `server/ai.ts` | High — existing strength | S | [Account research](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Get Prospect Attributes | Prospect, AF-S | Identifies the kinds of people needed for the sale. | Agentforce | **Partly.** Training and research identify suitable companies and contacts. No generated target-role plan. `server/enrich.ts` | High — find the right decision-maker | M | [Prospect attributes](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref.htm&language=en_US&type=5) |
| Find Potential Prospects and Validate Prospects | Prospect, AF-S | Finds people matching the required role and validates candidates. | Agentforce | **Partly.** IMT gathers website-published business contacts with supporting evidence. `server/enrich.ts` | High — identify relevant contacts | M | [Validation](https://help.salesforce.com/s/articleView?id=ai.agent_ref_validate_prospects.htm&language=en_US&type=5) |
| ZoomInfo enrichment | Account and prospect, AF-S plus vendor access | Adds external company and prospect information. | Agentforce | **No.** IMT relies on its controlled research sources. `server/web-search.ts`, `server/enrich.ts` | Low — cost and provenance concerns | L | [ZoomInfo](https://help.salesforce.com/s/articleView?id=ai.agent_ref_lookup_account_in_zoominfo.htm&language=en_US&type=5) |
| Automatic prospect record creation | Lead and Contact, AF-S | Creates records for qualifying new prospects from connected vendors. | Agentforce | **Partly.** Discovery previews and imports support reviewed creation. `server/discovery.ts`, `server/app.ts` | Medium — keep human approval | M | [Record creation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Prospect assignment and approval | Prospecting page, AF-S | Routes prospects to sellers with a reason and approval queue. | Agentforce | **Partly.** Assignments, workload sharing and review queues exist separately. `server/assign-even.ts`, `A/actions.ts` | High — clearer work allocation | M | [Routing](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Limit outstanding prospects | Prospecting, AF-S | Stops generating more prospects when a seller has enough waiting. | Agentforce | **Partly.** Even assignment uses current workload, without an equivalent backlog cap. `server/assign-even.ts` | High — prevent overloaded BDAs | S | [Limits](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_considerations.htm&language=en_US&type=5) |
| Limit repeated research | Prospecting, AF-S | Avoids researching the same company too often. | Agentforce | **Yes for core behavior.** Research revision checks and refresh schedules. `server/lead-research.ts`, `server/dna-refresh.ts` | High — control cost | S | [Research frequency](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Qualification Agent | Lead, Contact and Person Account, E-S | Rates engagement after an email or web conversation and recommends action. | Agentforce | **Partly.** IMT separately assesses company fit and reply intent. `server/ai.ts`, `server/reply-intelligence.ts` | High — separate interest from fit | M | [Qualification](https://help.salesforce.com/s/articleView?id=sales.sales_agents_qualify_your_leads.htm&language=en_US&type=5) |
| Hot, Warm and Cold ratings | Qualification, E-S | Assigns a temperature and creates seller tasks for hot prospects. | Agentforce | **Partly.** Reply categories and waiting queues exist. No separate conversation temperature. `server/inbox.ts`, `server/reply-intelligence.ts` | High — faster reply handling | M | [Qualification rules](https://help.salesforce.com/s/articleView?id=sales.considerations_for_agentforce_qualification.htm&language=en_US&type=5) |

**Important difference:** Salesforce's Qualification Agent considers interactions after contact. IMT requires a person to qualify the company before outreach. IMT could introduce a separate customer-interest assessment after communication while preserving the qualification gate.

## B. Engagement and inbound lead generation

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Engagement Agent | Leads and contacts, E-S or applicable Engagement entitlement | Handles initial prospect email, follow-ups and responses. | Agentforce | **Partly.** Funnels and reply assistance exist. No autonomous chat-controlled emailing. `server/funnels.ts`, `server/mailbox.ts` | High — prepare reviewed sequences | M | [Engagement](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_intro.htm&language=en_US&type=5) |
| Assign prospect to engagement | Engagement rules and Flow | Starts engagement from criteria, automation or a seller request. | Agentforce | **Partly.** Manual enrollment and sequence eligibility checks. `server/funnels.ts` | Medium — prepare enrollment for approval | M | [Processing](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Personalized initial outreach | Engagement email | Drafts the first message from CRM information. | Agentforce | **Yes for drafting.** Qualification evidence and first-email safeguards. `server/compose.ts`, `server/first-email-guards.ts` | High — existing strength | S | [Outreach](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Nudge emails | Engagement rules | Sends follow-ups when the prospect has not replied. | Agentforce | **Yes for scheduled follow-ups.** Project sequences include configurable steps and stop rules. `server/funnels.ts` | High — existing capability | S | [Nudges](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Send as Seller | Engagement, Inbox and Activity Capture | Uses the record owner's connected mailbox and signature. | Agentforce | **Partly.** Mailbox selection prefers the sending BDA's matching mailbox. `server/mailbox-pick.ts` | High — correct sender identity | S | [Sender requirements](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_considerations.htm&language=en_US&type=5) |
| Email approval queue | Engagement Control Center | Lets users review and approve AI-generated messages. | Agentforce | **Partly.** Individual and batch drafts can be reviewed. No unified queue for AI sequence and reply proposals. `src/BulkEmailDrafts.tsx` | High — clear human control | M | [Email approval](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_review_approve_email.htm&language=en_US&type=5) |
| Selective manual review | Engagement Builder, Winter ’27 | Selects initial emails, all emails or custom Flow conditions for review. | Agentforce | **Partly.** Deliberate sending and activation exist. No editable approval policies. `server/funnels.ts` | Medium — retain mandatory review for AI changes | M | [Review settings](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_setup_agent_builder.htm&language=en_US&type=5) |
| Knowledge-based replies | Engagement and Data Library | Answers customer questions using approved business material. | Agentforce | **Partly.** Reply suggestions use project and qualification information. No searchable approved FAQ. `server/reply-intelligence.ts` | High — more accurate replies | M | [Reply handling](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Meeting booking | Engagement and calendar | Offers available times or a calendar booking link. | Agentforce | **Partly.** Booking links and manual scheduling exist. No live availability lookup. `server/sales.ts`, `server/compose.ts` | High — reduce scheduling work | L | [Meetings](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Stop and hand off | Engagement | Stops automated outreach and transfers interested prospects. | Agentforce | **Yes for the core workflow.** Explicit hand-off stops sequences. `server/handoff.ts`, `server/funnels.ts` | High — existing strength | S | [Hand-off](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Detect requests to stop | Engagement | Recognizes an opt-out request and updates the prospect. | Agentforce | **Partly.** Suppression, unsubscribe and reply handling exist. Equivalent AI-driven automatic suppression was not established. `server/mailbox.ts`, `server/reply-intelligence.ts` | High — prevent unwanted contact | M | [Opt-outs](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Email-open reporting | Engagement | Records opens and filters selected false positives. | CRM | **Partly.** Funnel follow-up opens are tracked and identified as approximate. `server/funnel-opens.ts` | Medium — more reliable engagement data | M | [Open tracking](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_considerations.htm&language=en_US&type=5) |
| Inbound Lead Generation Agent | Web chat and messaging, Enterprise, Performance and Unlimited | Answers questions and captures prospective customer details. | Agentforce | **Partly.** Public campaign forms capture inbound leads. No customer-facing AI chat. `server/campaign-form.ts` | Medium — conversational intake | L | [Inbound generation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_lead_generation_parent.htm&language=en_US&type=5) |
| Sales Record Creation | Inbound and Service Agent | Collects required fields and creates lead, contact or person-account records. | Agentforce | **Partly.** Campaign intake creates or recognizes companies using fixed fields. `server/intake.ts`, `server/campaign-form.ts` | High — improve inbound intake | M | [Record creation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_lead_gen_asa_parent.htm&language=en_US&type=5) |
| Prospect email verification | Inbound agent, Foundations or Agentforce 1 | Sends and verifies a code to confirm a prospect's email address. | Agentforce | **No.** Campaign forms use anti-spam controls without prospect email verification. `server/campaign-form.ts` | Medium — reduce false submissions | M | [Send verification](https://help.salesforce.com/s/articleView?id=ai.agent_ref_send_verification_email.htm&language=en_US&type=5) |
| Prospect Meeting Scheduling | Inbound and Service Agent | Returns a meeting link during a prospect conversation. | Agentforce | **Partly.** Booking links exist outside public conversational intake. `server/compose.ts` | Medium — shorten inbound response time | M | [Scheduling](https://help.salesforce.com/s/articleView?id=sales.sales_agent_lead_gen_asa_parent.htm&language=en_US&type=5) |

## C. Sales Management, account research and pipeline

Salesforce combines Account Management and Pipeline Management under its Sales Agent template.

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Account Management | Sales Agent, AF-S | Researches accounts and suggests relevant next steps. | Agentforce | **Partly.** DNA, research, signals and company flow exist separately. `server/company-dna.ts`, `shared/flow.ts` | High — combine existing information | M | [Account Management](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |
| Account research brief | Account and Lead, AF-S | Summarizes business priorities, news and relevant developments. | Agentforce | **Partly.** Company DNA and captured buying signals exist. `server/company-dna.ts`, `server/signals.ts` | High — easier meeting preparation | M | [Research](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |
| Meeting preparation | Sales Agent, AF-S | Creates a brief before a meeting. | Agentforce | **Partly.** Company information and call openers exist. No combined preparation screen. `src/CompanyProfile.tsx`, `server/calls.ts` | High — immediate Sales benefit | M | [Meeting prep](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |
| Interaction summary | Account, AF-S | Summarizes calls, email and notes across related records. | Agentforce | **No in chat.** Private communication fields are explicitly excluded. `A/projections.ts`, `A/skills.ts` | High — useful with approved data scope | L | [Interaction summary](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |
| Strategic account planning | Account Plan, AF-S | Suggests customer objectives, challenges and next steps. | Agentforce | **No.** No dedicated account-plan entity found. `server/sales-schema.ts` | Medium — larger customer relationships | M | [Account planning](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |
| Account field suggestions | Account, AF-S | Suggests changes to stale account information. | Agentforce | **Yes for supported research fields.** IMT detects conflicts and preserves field history. `server/field-history.ts`, `server/lead-research.ts` | High — existing strength | S | [Components](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5) |
| Pipeline Management | Opportunity, AF-S | Reviews recent activity and recommends opportunity updates. | Agentforce | **Partly.** Automatic stage events and role-aware next steps exist. `server/stages.ts`, `shared/flow.ts` | High — prevent stale opportunities | M | [Pipeline Management](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_overview.htm&language=en_US&type=5) |
| Suggest Stage | Opportunity, AF-S | Recommends a new stage based on customer interactions. | Agentforce | **Partly.** IMT uses defined stage rules. No AI suggestion with supporting interaction evidence. `server/stages.ts` | High — maintain pipeline accuracy | M | [Pipeline actions](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_components.htm&language=en_US&type=5) |
| Suggest Next Step | Opportunity, AF-S | Recommends the next action from recent activity. | Agentforce | **Partly.** Existing next actions follow stored state and role. `shared/flow.ts` | High — more specific follow-ups | M | [Next steps](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_components.htm&language=en_US&type=5) |
| Accept, edit or decline suggestions | Pipeline Inspection, AF-S | Shows the reason and sources before the seller decides. | Agentforce | **Partly.** Research conflict review and assignment confirmation exist, without a combined suggestion inbox. `A/actions.ts`, `src/CompanyFacts.tsx` | High — practical human oversight | M | [Suggestion review](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_overview.htm&language=en_US&type=5) |
| Update AI-generated action item | Record Management, AF-S | Updates a proposed sales action. | Agentforce | **Partly.** Assignment cards can be confirmed or cancelled. General sales action items do not exist. `UI/ActionCard.tsx` | High — reusable proposal system | M | [Actions](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_components.htm&language=en_US&type=5) |
| Customer communication | Sales Agent, AF-S | Drafts messages and meeting requests. | Agentforce | **Partly.** Composer and booking links are outside chat. `server/compose.ts` | High — valuable next assistant skill | M | [Communication](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_components.htm&language=en_US&type=5) |
| Sales Management Routing | Sales Agent, AF-S | Routes a request by its intent and record type. | Agentforce | **Partly.** Routing is currently page-based. `A/skills.ts` | High — improve skill selection | M | [Routing](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5) |
| Record Retrieval | Sales Agent, AF-S | Retrieves accounts, activities, notes, emails and research. | Agentforce | **Partly.** Restricted company and qualification retrieval. `A/tools.ts` | High — controlled context expansion | M | [Retrieval](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5) |
| Web Retrieval | Sales Agent, AF-S | Searches the web and retrieves stored research. | Agentforce | **Partly.** Supported in research, outside the assistant. `server/web-search.ts` | Medium — avoid repeated searches | M | [Web retrieval](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5) |
| Slack Operations | Sales Agent and Slack | Searches channels, posts messages and manages shared canvases. | Agentforce | **Partly.** IMT has outbound alert webhooks only. `src/AlertSettings.tsx` | Low — small-team overhead | L | [Slack actions](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5) |

Winter ’27 also introduced automatic enablement of opportunity field-update functionality for qualifying organizations with at least ten call transcripts and the applicable licence. The release documentation describes suggestions for Next Step and Stage.

[Winter ’27 field updates](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agentforce_pipeline_management_autonomous_field_updates.htm&release=264&type=5)

## D. Sales Coach, forecasting and related agents

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Sales Coach | Foundations or Agentforce 1 in supported editions | Provides personalized speaking and selling practice. | Agentforce | **No.** Existing training is for qualification rules. `src/Training.tsx` | Medium — useful for new staff | L | [Sales Coach](https://help.salesforce.com/s/articleView?id=sales.sales_agents_coach_discover.htm&language=en_US&type=5) |
| Present Your Knowledge | Opportunity qualification stage | Evaluates how well a seller understands the opportunity. | Agentforce | **No.** No presentation evaluation. `server/calls.ts` | Medium — improve discovery | M | [Scenarios](https://help.salesforce.com/s/articleView?id=sales.sales_agent_coach_ootb_scenarios.htm&language=en_US&type=5) |
| Practice Your Pitch | Opportunity needs analysis | Gives feedback on a seller's pitch. | Agentforce | **Partly.** IMT supplies call openers and scripts without assessing delivery. `src/CompanyVideo.tsx`, `src/Calls.tsx` | Medium — useful practice | M | [Scenarios](https://help.salesforce.com/s/articleView?id=sales.sales_agent_coach_ootb_scenarios.htm&language=en_US&type=5) |
| Role-Play with Your Coach | Proposal and pricing stage | Simulates a customer discussing a proposal or price. | Agentforce | **No.** No customer role-play skill. `A/skills.ts` | Medium — prepare for objections | M | [Scenarios](https://help.salesforce.com/s/articleView?id=sales.sales_agent_coach_ootb_scenarios.htm&language=en_US&type=5) |
| Sharpen Your Negotiation Skills | Negotiation and review | Simulates negotiation and evaluates responses. | Agentforce | **No.** No negotiation practice. `A/skills.ts` | Medium — help Sales staff | M | [Scenarios](https://help.salesforce.com/s/articleView?id=sales.sales_agent_coach_ootb_scenarios.htm&language=en_US&type=5) |
| Custom coaching scenarios | Sales Coach | Adapts practice to a company's sales method and record data. | Agentforce | **No.** No coaching scenario editor. `src/AssistantSettings.tsx` | Low — build basic coaching first | L | [Coaching configuration](https://help.salesforce.com/s/articleView?id=sales.sales_agents_coach_scenario_overview.htm&language=en_US&type=5) |
| Knowledge-grounded coaching | Sales Coach and D360 | Uses company-specific knowledge to assess a practice conversation. | Agentforce | **No.** Training library only supports current research workflows. `server/training-library.ts` | Medium — accurate guidance | L | [Coach grounding](https://help.salesforce.com/s/articleView?id=sales.sales_agents_coach_discover.htm&language=en_US&type=5) |
| Forecasting Agent | Enterprise and Unlimited with AF Sales, or Agentforce 1 | Reviews changes, identifies likely wins and helps prepare forecasts. | Agentforce | **No.** IMT has recorded revenue and scorecards. `server/revenue.ts` | Medium — make sales estimates useful | L | [Forecasting Agent](https://help.salesforce.com/s/articleView?id=sales.forecasting_agent_forecast_insights.htm&language=en_US&type=5) |
| Forecast submission assistance | Forecasting Agent | Prepares forecast notes and submissions for confirmation. | Agentforce | **No.** No forecast submission workflow. `server/scorecard.ts` | Low — unnecessary at current scale | L | [Forecast submission](https://help.salesforce.com/s/articleView?id=sales.forecasting_agent_setup.htm&language=en_US&type=5) |
| Revenue Quote Management Agent | Revenue Cloud Advanced plus Employee Agent add-on | Selects products and creates or changes quotes and line items. | Agentforce | **Partly.** IMT records deal plan, fees, term and currency. No quote engine. `server/sales.ts` | Medium — simple offer drafts could help | L | [Revenue templates](https://help.salesforce.com/s/articleView?id=ind.rev_agent_templates.htm&language=en_US&type=5) |
| Partner Success Agent | Partner Cloud and applicable agent entitlement | Answers partner questions and recommends training and support. | Agentforce | **No.** IMT has no partner portal. | Low — outside scope | L | [Partner Success](https://help.salesforce.com/s/articleView?id=xcloud.pc_agent_psa.htm&language=en_US&type=5) |

The Forecasting Agent is a particularly relevant Winter ’27 addition. Salesforce distinguishes it from traditional Einstein Forecasting. One assists the seller in reviewing and submitting forecasts, while the other calculates predictive estimates.

---

## 1.12 Standard sales assistant actions

These actions appear in Salesforce's older Default agent setup, current standard action catalogue or newer Sales Management template. Individual actions can have additional prerequisites.

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Review My Day | Sales assistant, E-S | Reviews tasks, meetings, leads, opportunities and quota progress. | Agentforce | **Yes for the main task.** Ranked priorities and explanations. `A/brief.ts` | High — existing strength | S | [Sales setup](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Create a To-Do | Task, sales entitlement | Creates a follow-up task. | Agentforce | **No in chat.** No general task tool. `A/tools.ts` | High — prevent forgotten work | M | [Sales actions](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Log a Call | Task and call history | Records a customer call using supplied details. | Agentforce | **Partly.** Existing manual call logging. `server/calls.ts` | High — quick after-call updates | M | [Sales actions](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Add Record to Cadence | Sales Engagement | Enrolls a prospect in a sales sequence. | Agentforce | **Partly.** Supported manually. `server/funnels.ts` | High — reviewed enrollment proposals | M | [Sales actions](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Create a Label and Label a Record | CRM records | Organizes records using custom labels. | Agentforce | **No.** Existing filters cover defined fields. No general user-created record labels found. `shared/lead-filters.ts` | Medium — flexible organization | S | [Sales actions](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Prioritize Opportunities | Opportunity | Ranks deals and explains their priority. | Agentforce | **Partly.** Daily queues and fit-score sorting exist. `A/brief.ts`, `shared/lead-filters.ts` | High — focus Sales effort | M | [Prioritization](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Find Similar Opportunities | Opportunity | Finds comparable deals and explains the similarities. | Agentforce | **No.** Outcome-based rule suggestions do not return comparable deals. `server/rule-suggestions.ts` | High — learn from past wins | M | [Similar deals](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Identify Key Contacts | Account and Opportunity | Identifies important people involved in a deal. | Agentforce | **Partly.** Verified contacts exist without influence ranking. `server/enrich.ts` | High — reach relevant people | M | [Buying committee](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Identify Contact Role | Contact and Opportunity | Determines how a person influences a purchase. | Agentforce | **No.** No buyer-influence model found. `shared/types.ts` | Medium — understand who decides | M | [Contact roles](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Find Contact Interactions | Contact, account and deals | Shows which accounts or deals a person influenced. | Agentforce | **Partly.** Company history exists without cross-deal relationship analysis. `src/CompanyActivity.tsx` | Medium — understand history | M | [Interactions](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Find Past Collaborators | Premium Activity Capture | Finds colleagues who previously worked with stakeholders. | Agentforce | **No.** Team history exists without relationship-network analysis. `server/team-activity.ts` | Low — small team | L | [Collaborators](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Create Close Plan | Opportunity and Activity Capture | Creates steps for completing a specific deal. | Agentforce | **No.** Stage and next action exist without a closing plan. `shared/flow.ts` | High — move proposals forward | M | [Close plan](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Get Product Pricing | Product and historical opportunities | Retrieves relevant previous pricing. | Agentforce | **Partly.** Historical deal values exist without product-level price comparison. `server/sales.ts` | Medium — consistent offers | M | [Pricing action](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Explore Conversation | Calls, ECI | Answers questions about recorded calls. | Agentforce | **No.** No call recordings or transcripts. `server/calls.ts` | Medium — later capability | L | [Call explorer](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Meeting Follow-Up Email | Calls, ECI | Drafts a follow-up containing important meeting details. | Agentforce | **Partly.** Generic follow-up drafting exists without meeting transcript grounding. `server/compose.ts` | High — frequent Sales task | M | [Meeting follow-up](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Send Meeting Request | Inbox availability | Drafts a meeting invitation with available times and a link. | Agentforce | **Partly.** Booking link and internal call scheduling. `server/sales.ts`, `server/compose.ts` | High — reduce back-and-forth | L | [Meeting request](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Get Forecast Guidance | Salesforce Forecasting | Explains quota progress and risky deals for a seller. | Agentforce | **No.** Team activity and revenue reporting do not predict quota performance. `server/scorecard.ts` | Medium — later Manager reporting | L | [Forecast guidance](https://help.salesforce.com/s/articleView?id=sales_close_plan_copilot_setup.htm&language=en_US&type=5) |
| Find Similar Interactions | D360 plus Customer Signals Intelligence | Finds related interactions across multiple channels and summarizes them. | Agentforce | **No.** Project history is record-specific. `server/inbox.ts`, `server/calls.ts` | Low — limited data volume | L | [Similar interactions](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_find_similar_interactions.htm&language=en_US&type=5) |

The current Account Management catalogue also contains Get Account and Account Plan, Get Activities Timeline, Get Activity Details, Get Related Notes, Get Related Emails, Get Conversation Intelligence, Get Conversation Transcript, Search Conversations, Search Slack and Get Record Research.

These are covered by the retrieval, account research, conversation and Slack rows above. [Account Management components](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5)

---

# 1.13 Salesforce in Claude — complete published sales skill list

This is a separate Salesforce integration available through Claude. It is worth including because it provides a detailed catalogue of the work Salesforce expects a modern sales assistant to handle.

The December 2026 general availability announcement refers to **37 prebuilt sales skills**. The live Salesforce Help reference contains **38 named skill IDs**. I have included all 38 from that reference.

The published requirements are Enterprise, Performance, Unlimited or Developer Salesforce editions and Claude Enterprise. Individual skills can require additional Salesforce products.

Sources: [Current sales skills reference](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) and [General availability announcement](https://www.salesforce.com/news/stories/salesforce-in-claude-ga-announcement/).

In the following table, **SC** means Salesforce in Claude under those requirements. The skill IDs are included so that each feature can be checked directly.

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| 1. `account-context` | SC, Account | Combines ownership, current activity and customer context. | Agentforce | **Partly.** Company explanations and history. `A/projections.ts`, `src/CompanyActivity.tsx` | High — faster preparation | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 2. `research-prospect` | SC, Account | Researches a potential customer's business and fit. | Agentforce | **Yes for core research.** `server/lead-research.ts`, `server/company-dna.ts` | High — existing strength | S | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 3. `account-plan` | SC, Account Plan | Creates and maintains a strategic customer plan. | Agentforce | **No.** `server/sales-schema.ts` | Medium — strategic accounts | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 4. `account-tiering` | SC, Account | Groups customers by fit and engagement. | Agentforce | **Partly.** Fit-score bands and activity exist separately. `shared/lead-filters.ts` | High — prioritize prospects | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 5. `stakeholder-map` | SC, Contacts | Maps decision-makers and their influence. | Agentforce | **Partly.** Website contacts exist without influence mapping. `server/enrich.ts` | Medium — know who decides | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 6. `expansion-whitespace` | SC, Account | Identifies additional services a customer may need. | Agentforce | **No.** No purchased-product coverage model. `server/sales.ts` | Medium — repeat business | L | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 7. `deal-review` | SC, Opportunity | Reviews deal health, risk and next steps. | Agentforce | **Partly.** Stage and next action exist. `shared/flow.ts` | High — rescue weak deals | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 8. `deal-advance-gap` | SC, Opportunity | Explains what prevents the deal from moving forward. | Agentforce | **Partly.** IMT explains gates and missing qualification. `server/gate.ts`, `shared/flow.ts` | High — identify blockers | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 9. `deal-signals` | SC, Opportunity | Highlights dates slipping, silence and new risks. | Agentforce | **Partly.** Replies and outstanding work are tracked. `server/today.ts`, `server/inbox.ts` | High — prevent lost follow-ups | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 10. `deal-slip-scenario` | SC, Forecast | Calculates the effect of delayed or reduced deals. | Agentforce | **No.** `server/revenue.ts` | Medium — estimate risk | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 11. `close-plan` | SC, Opportunity | Drafts a shared plan for closing a deal. | Agentforce | **No.** `server/sales.ts` | High — structure late-stage work | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 12. `update-opportunity` | SC, Opportunity | Proposes or applies approved deal updates. | Agentforce | **Partly.** Manual deal editing and assignment confirmation exist. `server/sales.ts`, `A/actions.ts` | High — reduce data entry | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 13. `handle-objection` | SC, Opportunity | Suggests answers to customer concerns using previous evidence. | Agentforce | **No dedicated skill.** `A/skills.ts` | High — help Sales respond | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 14. `pipeline-review` | SC, Pipeline | Reviews deal age, coverage and risks by stage. | Agentforce | **Partly.** Pipeline and company stages exist. `src/Pipeline.tsx` | High — daily sales review | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 15. `team-pipeline` | SC, Team | Compares pipeline and risks across sellers. | Agentforce | **Partly.** Manager scorecard and team activity. `server/team-activity.ts`, `server/scorecard.ts` | High — Manager oversight | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 16. `forecast-narrative` | SC, Forecast | Writes a plain-language forecast explanation. | Agentforce | **No.** `server/revenue.ts` | Medium — management reporting | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 17. `sfdc-hygiene-check` | SC, CRM data | Finds missing fields, stale dates and inconsistent stages. | Agentforce | **Partly.** Missing evidence, outdated checks and gate checks exist. `server/stages.ts`, `server/lead-query.ts` | High — improve CRM quality | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 18. `weekly-wrap` | SC, Pipeline | Summarizes progress, delays and next week's work. | Agentforce | **Partly.** Scorecards and daily summaries exist. `server/scorecard.ts`, `A/brief.ts` | High — weekly team review | S | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 19. `win-loss-review` | SC, Closed deals | Identifies patterns in successful and unsuccessful deals. | Agentforce | **Partly.** Outcome comparisons and rule suggestions exist. `server/rule-suggestions.ts` | High — improve targeting | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 20. `customer-health` | SC, Customer account | Assesses relationship health and future risk. | Agentforce | **No.** IMT primarily tracks acquisition and sales. `server/sales.ts` | Low — post-sale scope | L | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 21. `renewal-radar` | SC, Renewals | Lists upcoming renewals and associated risks. | Agentforce | **No.** Deal terms exist without renewal workflows. `server/sales.ts` | Medium — recurring service revenue | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 22. `customer-voice` | SC, Calls and emails | Retrieves attributed customer comments grouped by subject. | Agentforce | **No.** Chat excludes email and call notes. `A/projections.ts` | Medium — customer learning | L | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 23. `lead-triage` | SC, Lead | Scores inbound prospects and recommends an action. | Agentforce | **Partly.** Inbound priority, quick decisions and qualification. `server/intake.ts`, `server/quick-decision.ts` | High — faster response | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 24. `assign-target-to-sdr` | SC, Engagement Agent | Assigns contacts or leads to automated outreach. | Agentforce | **No.** Chat assigns companies to people. `A/actions.ts` | Low — conflicts with preferred approval model | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 25. `draft-outreach` | SC, Email | Prepares personalized outreach for review. | Agentforce | **Yes outside chat.** `server/compose.ts` | High — connect existing composer | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 26. `cadence-sequence-management` | SC and SE | Builds, reviews and manages sequences from plain instructions. | Agentforce | **Partly.** Manual funnels and scheduled steps exist. `src/Funnels.tsx` | High — draft complete sequences | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 27. `call-prep` | SC, Meetings | Prepares a short customer brief and suggested questions. | Agentforce | **Partly.** Company research and call opener are separate. `src/CompanyProfile.tsx`, `src/Calls.tsx` | High — strong daily benefit | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 28. `call-follow-up` | SC, Meetings | Produces a customer recap and internal summary. | Agentforce | **Partly.** Email drafting exists without meeting-based summaries. `server/compose.ts` | High — save after-call time | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 29. `summarize-conversation-transcript` | SC, Recorded calls | Extracts the customer's impression and next steps from a transcript. | Agentforce | **No.** `server/calls.ts` | Medium — requires transcript support | L | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 30. `schedule-meeting` | SC, Calendar | Finds availability and prepares a meeting invitation. | Agentforce | **Partly.** Internal working-hour checks and booking exist. `server/sales.ts` | High — simpler scheduling | L | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 31. `calendar-events` | SC, Calendar | Displays meetings for a requested period. | Agentforce | **Partly.** Booked calls appear in daily queues. `server/today.ts` | Medium — planning support | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 32. `daily-briefing` | SC, Daily work | Summarizes meetings, important deals and unanswered messages. | Agentforce | **Yes for main use.** `A/brief.ts`, `A/queues.ts` | High — existing strength | S | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 33. `inbox-sweep` | SC, Email | Classifies unread emails, prioritizes them and prepares replies. | Agentforce | **Partly.** Matched reply queues, classifications and suggestions exist. `server/inbox.ts`, `server/reply-intelligence.ts` | High — save time on replies | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 34. `log-activity` | SC, Activity | Creates or updates a call, email or meeting log. | Agentforce | **Partly.** Manual calls and automatic email history exist. `server/calls.ts`, `server/email.ts` | High — easier records | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 35. `query-activity-history` | SC, Activity | Retrieves recent interactions with a customer. | Agentforce | **Partly.** Timeline exists outside chat. `src/CompanyActivity.tsx` | High — understand previous contact | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 36. `rep-context` | SC, Team | Prepares a Manager for a one-to-one review with a seller. | Agentforce | **Partly.** Team activity and Manager views exist. `server/team-activity.ts`, `server/today.ts` | High — practical coaching | S | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 37. `find-internal-answer` | SC, Knowledge | Finds an answer from an approved internal source. | Agentforce | **Partly.** Training sources exist without assistant document retrieval. `server/training-library.ts` | High — consistent team answers | L | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |
| 38. `voice-profile` | SC, Writing preferences | Learns the user's writing style for future drafts. | Agentforce | **No.** Sender details and brand settings exist without a learned writing profile. `server/compose.ts` | Medium — natural outreach | M | [Skills](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) |

The Salesforce reference marks seven skills as capable of creating or updating records. Administrators can restrict those tools. Several analytical skills also support sending results to Agentforce Grid.

The most useful additional insight for IMT is how Salesforce organizes skills around a person's job, such as preparing a call or reviewing a deal, rather than requiring users to understand database objects.

---

# 1.14 Pricing and limits

## Salesforce pricing models

The following are published US prices and consumption rules checked on 18 December 2026. Actual entitlements, discounts and additional data-service charges depend on the contract.

| Salesforce feature | Product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source |
|---|---|---|---|---|---|---|---|
| Conversation pricing | Agentforce Conversations | Published at $2 per billable conversation, designed mainly for external agents. | Agentforce | **No.** IMT tracks model usage instead. `A/metering.ts` | Low — unsuitable for internal chat | M | [Prices](https://www.salesforce.com/agentforce/pricing/) |
| Flex Credits | Agentforce consumption | $500 per 100,000 credits at published list price. | Agentforce | **Partly.** Token accounting and monthly limits serve a similar purpose. `A/budget.ts` | Medium — compare costs by task | M | [Prices](https://www.salesforce.com/agentforce/pricing/) |
| Standard and custom actions | Flex Credits | Each production action consumes 20 credits, equivalent to $0.10. | Agentforce | **No per-action billing.** Existing model calls are metered. `A/metering.ts` | High — report effective action cost | S | [November rate card](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/assets/pdf/agentforce/Flex-Credits-Rate-Card-11.30.26.pdf) |
| Voice actions | Flex Credits | Each production voice action consumes 30 credits, equivalent to $0.15. | Agentforce | **No voice agent.** `A/converse.ts` | Low — future capability | L | [Rate card](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/assets/pdf/agentforce/Flex-Credits-Rate-Card-11.30.26.pdf) |
| Sandbox actions | Flex Credits | Standard/custom actions consume 16 credits and voice actions 24 in sandbox. | Agentforce | **Partly.** Local evaluation has explicit paid-use controls and spending caps. `scripts/assistant-eval.ts` | High — avoid testing surprises | S | [Rate card](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/assets/pdf/agentforce/Flex-Credits-Rate-Card-11.30.26.pdf) |
| Leads Worked pricing | Engagement Agent | Offers a fixed allowance per prospect worked within 30 days, or individual action billing. | Agentforce | **No.** Model usage is recorded separately. `server/ai-cost.ts` | Medium — calculate cost per lead | S | [Engagement pricing](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_setup_pay_per_lead_worked.htm&language=en_US&type=5) |
| Agentforce User License | Employee access | $5 per user per month with Flex Credits and limited CRM object access. | Agentforce | **No equivalent licence.** IMT uses workspace roles and provider costs. | Low — different business model | L | [Prices](https://www.salesforce.com/agentforce/pricing/) |
| Agentforce sales add-on | Employee use | Published at $150 per user per month with covered unmetered employee usage. | Agentforce | **No equivalent bundle.** AI usage is budgeted directly. | Low — retain transparent cost controls | L | [Prices](https://www.salesforce.com/agentforce/pricing/) |
| Agentforce Max edition | Higher subscription tier | From $550 per user per month with published annual organization credits. | Agentforce | **No equivalent.** | Low — enterprise packaging | L | [Prices](https://www.salesforce.com/agentforce/pricing/) |
| Digital Wallet | Usage monitoring | Displays contracted allowances and consumption. | Agentforce | **Yes for core purpose.** Cost planner and monthly token usage. `src/CostPlanner.tsx`, `src/AssistantSettings.tsx` | High — further refine | S | [Digital Wallet](https://www.salesforce.com/agentforce/pricing/) |

### Example consumption

At the published standard production action rate:

| Workload | Actions | Credits | List-price equivalent |
|---|---:|---:|---:|
| One action | 1 | 20 | $0.10 |
| One request using three actions | 3 | 60 | $0.30 |
| 100 such requests | 300 | 6,000 | $30 |
| 1,000 such requests | 3,000 | 60,000 | $300 |
| 5,000 actions | 5,000 | 100,000 | $500 |

These examples exclude any separately metered prompts, retrieval, data processing or other services.

The November 2026 rate card also lists **400 production credits per Lead Worked**, equivalent to $2 at the published credit price. The Engagement documentation defines a 30-day billing period for that option.

[Flex Credits rate card](https://www.salesforce.com/en-us/wp-content/uploads/sites/4/assets/pdf/agentforce/Flex-Credits-Rate-Card-11.30.26.pdf) · [Leads Worked pricing](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_setup_pay_per_lead_worked.htm&language=en_US&type=5)

### What counts as a conversation

Conversation billing does not mean every message costs $2.

| Usage | Billing unit |
|---|---|
| Authenticated Service Agent messaging | A conversation window ending 24 hours after it starts |
| Unauthenticated Service Agent messaging | A conversation ending when the user ends it |
| Sales Coach | A request for feedback after a coaching session |
| Older SDR conversation pricing | Initial email to a prospect, including subsequent activities for that outreach |

Salesforce's pricing FAQ states that Flex Credits and Conversations cannot be used together in the same organization.

[Conversation definitions](https://help.salesforce.com/s/articleView?id=ai.generative_ai_usage_conversations.htm&language=en_US&type=5) · [Pricing FAQ](https://www.salesforce.com/agentforce/pricing/)

## Salesforce operational limits

| Limit | Documented Salesforce behavior | IMT comparison | Source |
|---|---|---|---|
| Agent count | Up to 100 agents including Einstein bots, subject to licence restrictions | One embedded assistant | [Considerations](https://help.salesforce.com/s/articleView?id=ai.copilot_considerations.htm&language=en_US&type=5) |
| Subagents per agent | Salesforce recommends 10 or fewer for performance | Three skills | [Considerations](https://help.salesforce.com/s/articleView?id=ai.copilot_considerations.htm&language=en_US&type=5) |
| Actions per subagent | Salesforce recommends 10 or fewer | Up to three available tools in each current skill | [Considerations](https://help.salesforce.com/s/articleView?id=ai.copilot_considerations.htm&language=en_US&type=5) |
| Sales agents | Default allowance of 20 in Engagement documentation | No independent sales agents | [Engagement limits](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_considerations.htm&language=en_US&type=5) |
| Prospecting agents | Up to 10 per organization | No independent prospecting agents | [Prospecting limits](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_considerations.htm&language=en_US&type=5) |
| Agent API | 120-second timeout | 60-second total assistant turn | [API limits](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-api-considerations.html) |
| Memory | 50 memories per agent per user, plus 50 user-level memories | Private threads without reusable memory | [Agent Memory](https://help.salesforce.com/s/articleView?id=ai.agent_memory.htm&language=en_US&type=5) |
| Qualification | Up to five configured required fields and one conversation channel per evaluation | Published business rules and website evidence | [Qualification](https://help.salesforce.com/s/articleView?id=sales.considerations_for_agentforce_qualification.htm&language=en_US&type=5) |
| Engagement email | Documented provider limits of 1,800 daily for Gmail and 9,800 for Exchange | Workspace mailbox caps, suppression and recipient limits | [Email limits](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_considerations.htm&language=en_US&type=5) |
| Pipeline notifications | Default maximum of 15 Slack notifications per day | Project alert webhooks | [Pipeline overview](https://help.salesforce.com/s/articleView?id=sales.pipeline_mgmt_overview.htm&language=en_US&type=5) |

The recommended 10 subagents and 10 actions are performance recommendations. They should not be treated as hard platform limits.

### IMT's current assistant limits

Verified in `A/settings.ts`, `A/budget.ts`, `A/turn.ts`, `A/actions.ts` and `docs/guides/assistant/user-guide.md`.

| Control | Current IMT setting |
|---|---|
| Default monthly workspace token budget | 5,000,000 estimated tokens |
| Maximum AI calls per turn | 8 |
| Maximum tool runs per turn | 12 |
| Maximum tools in a model reply | 4 |
| Maximum tool-result text per turn | 60,000 characters |
| Maximum user message | 4,000 characters |
| Maximum turn duration | 60 seconds |
| Messages per person | 20 per 15 minutes |
| Concurrent turns per person | 1 |
| Assignment proposal size | 1–50 companies |
| Proposal expiry | 15 minutes |
| Chat activation | Tested configuration plus Manager switch |
| Brief cost | No AI usage |

IMT should add **cost per useful outcome** to these controls. Examples include cost per answered question, reviewed company, approved assignment and prepared email.

---

# 2. Features not relevant to IMT

These capabilities have limited value for the present product and team size.

| Feature | Why it is not relevant now |
|---|---|
| [Enterprise multi-agent orchestration](https://help.salesforce.com/s/articleView?id=ai.agent_multi_orch.htm&language=en_US&type=5) | One assistant with several controlled skills is sufficient. |
| [Agent2Agent external networks](https://www.salesforce.com/agentforce/multi-agent-orchestration/) | IMT has no current requirement to delegate work to third-party agents. |
| [Partner Success Agent](https://help.salesforce.com/s/articleView?id=xcloud.pc_agent_psa.htm&language=en_US&type=5) | IMT does not manage partner portals, partner funds or reseller support. |
| [Full Revenue Cloud quoting and billing](https://help.salesforce.com/s/articleView?id=ind.rev_agent_templates.htm&language=en_US&type=5) | Product catalogues, taxes, billing and contract amendments exceed the current sales workflow. |
| [Autonomous customer outreach](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) | IMT requires deliberate human decisions and controlled sending. |
| [ZoomInfo-based contact acquisition](https://help.salesforce.com/s/articleView?id=ai.agent_ref_lookup_account_in_zoominfo.htm&language=en_US&type=5) | Additional cost and a different contact-evidence model. |
| [Large-scale sales-agent deployment](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_considerations.htm&language=en_US&type=5) | Multiple prospecting agents per territory would add unnecessary administration. |
| [Industry-specific sales planning](https://help.salesforce.com/s/articleView?id=ind.mfg_gen_ai_agentforce_sales_planning_agent.htm&language=en_US&type=5) | Manufacturing and other industry cloud features are outside the general IMT workflow. |
| [Slack canvas creation and management](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_components.htm&language=en_US&type=5) | Existing project comments and alerts cover most immediate collaboration needs. |
| [Enterprise forecast submissions](https://help.salesforce.com/s/articleView?id=sales.forecasting_agent_setup.htm&language=en_US&type=5) | IMT needs simple revenue and pipeline reviews before a formal forecast approval hierarchy. |
| [Full Data 360 infrastructure](https://help.salesforce.com/s/articleView?id=data.c360_a_ai_retriever_about.htm&language=en_US&type=5) | Project-scoped document retrieval can be implemented with a much smaller system. |
| [Agentforce consumption resale models](https://www.salesforce.com/agentforce/pricing/) | IMT already has direct provider metering and can retain simpler customer budgets. |

---

# 3. Not confirmed

## 3.1 Hunter's general availability

Hunter is Salesforce's newer sales agent designed to work over longer periods.

Salesforce describes capabilities including:

- Researching target accounts and prospects.
- Learning the company's selling process.
- Prioritizing people to contact.
- Preparing outreach across several channels.
- Building proposed sequences.
- Following up on stalled opportunities.
- Coordinating sales tasks over several weeks.
- Preparing recommendations for sellers to approve.

The evidence on availability conflicts.

| Official source | Statement |
|---|---|
| [Sales Cloud latest releases](https://www.salesforce.com/sales/latest-release/) | Describes general availability starting in autumn 2026. |
| [September 2026 announcement](https://www.salesforce.com/news/stories/agentforce-job-ready-ai-agents/) | Originally targeted November 2026 for general availability. |
| [7 December 2026 Hunter article](https://www.salesforce.com/blog/hunter-sales-agent/) | Identifies Hunter as being in pilot, with wider availability planned for Q1 2027. |

I give greater weight to the newer, dated December article. I have not counted Hunter as a generally available sales agent.

IMT already has some individual building blocks for this approach. A persistent sales plan covering several weeks would be a **large** addition.

## 3.2 Exact number of Salesforce sales skills

The [general availability announcement](https://www.salesforce.com/news/stories/salesforce-in-claude-ga-announcement/) refers to 37 prebuilt sales skills. The current [Salesforce Help catalogue](https://help.salesforce.com/s/articleView?id=sales.skills_ref.htm&language=en_US&type=5) contains 38 named entries.

The report uses all 38 identifiable entries. I could not establish whether the difference is a later addition, a counting convention or an outdated announcement.

## 3.3 Complete Hunter skill catalogue

Salesforce describes Hunter's capabilities and support for custom sales skills. I did not find a verified, exhaustive list of generally available Hunter-specific skill IDs.

The separate Salesforce in Claude skills should not be assumed to be Hunter's exact skill catalogue.

## 3.4 Universal confirmation before changes

Salesforce supports mandatory confirmation settings for applicable actions. Coworker also provides confirmed record changes.

I found no basis for claiming that every Salesforce agent requires confirmation before every write. Engagement and automated field-update capabilities demonstrate that behavior can differ.

## 3.5 Universal masking of all agent data

Salesforce's general Trust Layer material describes masking. Its agent-specific documentation explicitly identifies limitations.

Automatic masking for every agent request is therefore unsupported by the published evidence.

[Agent masking limitations](https://help.salesforce.com/s/articleView?id=ai.agent_trust_data_masking.htm&language=en_US&type=5)

## 3.6 IMT provider zero-retention guarantees

The repository confirms restricted assistant inputs, encrypted credentials and privacy-conscious request tracing. It cannot establish the retention agreements of the actual configured provider account.

A contractual zero-retention claim requires separate verification.

## 3.7 Automatic learning from feedback

Salesforce provides feedback capture, analytics, optimization and prompt changes. I did not establish that every agent automatically retrains itself from thumbs-down responses.

IMT should keep changes to rules, prompts and skills subject to review.

## 3.8 One fixed cost for every sales agent task

Flex Credits have published action rates. Different sales features can consume additional prompt, data, retrieval or other usage units. Engagement also has a separate Leads Worked option.

A single universal price per completed sales task cannot be confirmed from the standard action rate.

[Sales agent billing](https://help.salesforce.com/s/articleView?id=sales.sales_agents_billing.htm&language=en_US&type=5)

---

# 4. Top 10 ideas for IMT

The following recommendations are ranked together from 1 to 10 and divided into CRM and AI assistant work.

## A. CRM improvements

### 1. Give every active company a next action

**Value: High · Size: M**

Every active company should have a clear record of:

- What needs to happen next.
- Who is responsible.
- When it is due.
- What is preventing progress.
- When the customer was last contacted.

Start with simple tasks such as calling again, answering a question, preparing an offer and checking a company.

Show overdue tasks prominently in Today and Start my day.

**Why first:** This supplies the information needed for reliable sales reminders, deal reviews and assistant recommendations.

**Build on:** `shared/flow.ts`, `server/today.ts`, `server/calls.ts`, `A/queues.ts`.

### 2. Add a sales risk and stalled-company view

**Value: High · Size: M**

Show companies that need attention using understandable rules.

| Situation | Suggested message |
|---|---|
| Interested reply waiting | The customer is waiting for an answer. |
| No Sales owner | Nobody has taken this hand-off. |
| Proposal without follow-up | Check whether the customer has reviewed the offer. |
| Scheduled call without a result | Record what happened on the call. |
| No next action | Decide what to do next. |
| Company waiting too long in one stage | Review whether this opportunity is still active. |

Make the time thresholds configurable. The qualification score should remain separate from sales risk.

**Build on:** `server/stages.ts`, `server/inbox.ts`, `server/sales.ts`, `src/Pipeline.tsx`.

### 5. Create one place to review proposed changes

**Value: High · Size: M**

Combine proposals from several sources into a review screen:

- Assignments.
- Research corrections.
- Suggested next actions.
- Draft email replies.
- Proposed sequence enrollment.
- Training rule suggestions.
- Proposed call results or hand-offs.

Every item should show the proposed change, affected company, reason, supporting evidence and available choices.

Offer **Confirm**, **Edit** where appropriate and **Cancel**.

Preserve the existing business rules and permissions. Expired or stale proposals must be checked again.

**Build on:** `A/actions.ts`, `UI/ActionCard.tsx`, `server/rule-suggestions.ts`, `src/BulkEmailDrafts.tsx`.

### 7. Introduce a weekly Manager review

**Value: High · Size: S–M**

Produce a weekly report using existing records.

- Companies found, assigned and checked.
- Qualified companies.
- Replies waiting and average response time.
- Hand-offs waiting for Sales.
- Calls booked and completed.
- Offers made.
- Deals won and lost.
- Monthly revenue gained and lost.
- Companies that need attention next week.

Include a short explanation of important changes, with links to the underlying companies.

IMT can calculate most of this without paid AI.

**Build on:** `server/scorecard.ts`, `server/team-activity.ts`, `server/revenue.ts`.

### 9. Support more than one opportunity per customer

**Value: High · Size: L**

Keep the company as the main customer record, with separate opportunities beneath it.

Each opportunity should contain:

- Service or offer.
- Sales owner.
- Stage.
- Expected value and currency.
- Expected decision date.
- Next action.
- Won or lost result.

This would allow repeat purchases, separate services and future renewals without duplicating company records.

**Build on:** `server/sales-schema.ts`, `server/sales.ts`, `server/revenue.ts`.

---

## B. AI assistant improvements

### 3. Let Ask IMT prepare more actions for confirmation

**Value: High · Size: M per action group**

Reuse the existing assignment proposal system.

| What the person asks | What IMT prepares | What the person does |
|---|---|---|
| Assign these companies evenly. | Assignment card | Confirm |
| Remind me to call on Friday. | Follow-up task | Confirm |
| Log my call with this company. | Call record and proposed next action | Confirm |
| Give this company to Sales. | Hand-off and required note | Confirm |
| Prepare a follow-up email. | Editable draft | Review and send |
| Put these companies into this sequence. | Eligible company list with exclusions | Confirm enrollment |
| Check these 15 companies. | Check list and estimated AI cost | Confirm job |
| Add this rule to training. | Draft qualification rule | Confirm draft, then publish separately |

Every tool should call the same business functions used by the existing screens.

The model should never be able to confirm its own proposal, override the qualification gate, send an email directly or change permissions.

**Build on:** `A/actions.ts`, `A/routes.ts`, `A/tools.ts`, `UI/ActionCard.tsx`.

### 4. Add “Prepare me for this call”

**Value: High · Size: M**

Create a read-only company briefing containing:

- What the company does.
- Why it qualified.
- Which service fits.
- Supporting website evidence.
- What the team has already done.
- The current stage.
- Important unanswered questions.
- A suggested opening sentence.
- Three discovery questions.
- A suggested outcome for the call.

Example using a fictional company:

> The company qualified because it supplies industrial equipment and has a limited online product catalogue. The last recorded step was a Sales hand-off. No call result has been recorded.
>
> Ask how customers currently request product information, how enquiries are handled and whether improving the catalogue is a priority.

Start with fields already permitted in assistant chat. Any future access to private correspondence or call notes should have its own explicit data rules and tests.

**Build on:** `A/projections.ts`, `server/company-dna.ts`, `shared/flow.ts`, `server/calls.ts`.

### 6. Let people ask questions about the entire pipeline

**Value: High · Size: M**

Extend Ask IMT beyond basic company filters.

Support questions such as:

- Which qualified companies have not been contacted?
- Which companies are waiting for Sales?
- Who has the largest checking backlog?
- Which replies have been waiting longest?
- How many companies moved from Qualified to Contacted this week?
- Which companies have an overdue next action?
- Which services generated the most won deals?
- Why did our conversion rate change this month?

The server should calculate all counts, totals, comparisons and date ranges. The AI can explain the returned results in plain English.

Provide a link to the matching company list wherever possible.

**Build on:** `A/tools.ts`, `server/lead-query.ts`, `server/team-activity.ts`, `server/scorecard.ts`.

### 8. Add a searchable, approved team knowledge library

**Value: High · Size: M–L**

Let Managers maintain approved material for:

- Services offered.
- Customer qualification rules.
- Frequently asked questions.
- Pricing guidance.
- Delivery expectations.
- Sample projects.
- Objection handling.
- Approved customer-facing claims.

For example:

> What should I say when a customer asks how long a website redesign takes?

The assistant should retrieve the approved answer, show its source and say when the information is missing.

Start with keyword and full-text retrieval over approved project documents. Introduce semantic retrieval when the size of the library justifies it.

Keep qualification rules, customer-facing knowledge and private company records separately scoped.

**Build on:** `server/training-library.ts`, `server/documents.ts`, `src/Training.tsx`.

### 10. Build an assistant quality and testing screen

**Value: High · Size: M**

Give Managers a simple place to check assistant quality.

Include:

- Helpful and unhelpful answer buttons.
- Common unsupported requests.
- Failed tool calls.
- Average response time.
- Monthly usage and cost by skill.
- Proposal confirmation and cancellation rates.
- A collection of approved test questions.
- Results before and after a model or skill change.

When a person reports an answer as wrong, allow them to submit the specific answer voluntarily for review. Preserve private conversation ownership.

**Build on:** `scripts/assistant-eval.ts`, `tests/fixtures/assistant-questions.json`, `A/settings.ts`, `A/metering.ts`, `src/AssistantSettings.tsx`.

---

# 5. Suggested implementation order

IMT already has a sensible assistant roadmap in `docs/plans/imt-v2/assistant-roadmap.md`. I recommend extending its existing direction.

| Delivery group | Work | Expected result |
|---|---|---|
| **First** | Next actions, stalled-company rules and richer company filters | The team can see what needs attention |
| **Second** | Pipeline questions and call preparation | The assistant provides useful answers across the sales process |
| **Third** | Reusable confirmation cards for tasks, calls, hand-offs and email drafts | The assistant saves data-entry time while people retain control |
| **Fourth** | Approved knowledge retrieval, training assistance and feedback | Answers become more consistent and easier to improve |
| **Fifth** | Weekly reviews, multiple opportunities and basic forecasting | Managers gain better visibility into future revenue |
| **Later** | Calendar integration, advanced coaching, external clients and specialist agents | Additional capabilities when demand justifies them |

The current roadmap places training assistance before company, contact and Sales assistance. The order above is my recommendation based on immediate daily usefulness, subject to the project's existing approval process.

---

# 6. Final assessment

| Capability | IMT position |
|---|---|
| Evidence-backed qualification | Strong |
| Human approval of assistant changes | Strong |
| Role and project isolation | Strong |
| Assistant cost controls | Strong |
| Daily priorities | Good |
| Email composition and sequences | Good outside chat |
| Account and company research | Good |
| Natural-language CRM reporting | Limited |
| Assistant actions | Limited |
| Meeting preparation | Limited |
| Sales risk detection | Limited |
| Configurable assistant skills | Missing |
| Assistant knowledge retrieval | Missing |
| Assistant feedback and quality reporting | Missing |
| Predictive sales forecasting | Missing |
| Independent agent orchestration | Missing, low priority |

**The most valuable outcome for IMT is an assistant that helps a person complete the next piece of sales work safely.**

A Manager should be able to ask:

> Which qualified companies are being neglected, why are they waiting, and what should we do next?

IMT should return a verified list, explain the problem, prepare the appropriate actions and wait for a person's confirmation.

That would bring together the most useful lessons from Salesforce's CRM, Einstein and Agentforce capabilities while preserving IMT's existing strengths.

---

*Review limitations: This was a live documentation comparison and read-only source-code review. I did not run the application, execute paid AI evaluations or test a licensed Salesforce organization. Feature availability can depend on Salesforce contracts, rollout dates and configuration. No repository files were changed, and no report file was created.*