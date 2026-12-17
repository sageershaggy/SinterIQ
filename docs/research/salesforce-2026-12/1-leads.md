# Salesforce comparison — Leads and prospecting

**Report SF-1 · 18 December 2026**  
**IMT version reviewed:** Git commit `242672f`  
**Scope:** Lead management, prospecting, qualification, enrichment, routing and AI assistance.

## Executive summary

IMT already covers much of the work a small business-development team needs. Its strongest areas are company research, evidence-backed qualification, lead discovery, buying signals, controlled outreach and human approval.

Salesforce has a clear advantage in five areas.

| Area | Main gap in IMT | Priority |
|---|---|---|
| Lead routing | Configurable assignment rules, specialist queues and escalation | High |
| Lead prioritisation | Separate measures of company fit, buying interest and likelihood of conversion | High |
| Duplicate management | Fuzzy matching, duplicate review and safe merging | High |
| Prospecting | Scheduled searches for buyers and decision-makers, with recommendations for each rep | High |
| AI assistant | Research, enrichment, import and follow-up actions available directly through conversation | High |

**My main recommendation is to build a prioritised prospecting workspace on top of IMT's existing company records.** It should tell each person which companies need attention, why they matter, what evidence supports that conclusion and what action to take next.

A complete reconstruction of Salesforce's separate Lead, Account, Contact and Opportunity objects would add considerable complexity for IMT's current users.

---

## Research and comparison method

I reviewed Salesforce Help, release notes, product documentation and Salesforce's application marketplace through live web searches. I compared them with IMT's project instructions, README, phase guides, assistant guide, implementation plan, assistant roadmap and relevant server and frontend code.

I also searched the repository for alternative names for missing features, including routing, territory, round robin, saved views, duplicate matching, merging, engagement scoring, conversion, identity resolution and agent actions.

This was a read-only code and documentation review. I did not run the application, change the repository or test a live Salesforce organisation. Features marked **No** mean I found no implementation in the reviewed code.

### Current Salesforce product names

| Current name | Previous name or distinction | Source |
|---|---|---|
| Agentforce Sales | Sales Cloud | [Sales Basics](https://help.salesforce.com/s/articleView?id=sf.sales_core.htm&language=en_US) |
| Marketing Cloud Account Engagement | Pardot, also called MCAE | [Marketing Cloud product comparison](https://help.salesforce.com/s/articleView?id=001496483&language=en_US&type=1) |
| Sales Engagement | High Velocity Sales | [Sales Engagement rename](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_se.htm&language=en_US&release=240&type=5) |
| Data 360 | Data Cloud, renamed in October 2025 | [About Data 360](https://help.salesforce.com/s/articleView?id=data.c360_a_data_cloud.htm&language=en_US&type=5) |
| Agentforce Employee Agent | Einstein Copilot became Agentforce (Default). Salesforce subsequently introduced migration to Employee Agent. | [Original rename](https://help.salesforce.com/s/articleView?id=release-notes.rn_copilot_new_name_agentforce_default.htm&language=en_US&release=252&type=5) · [Migration](https://help.salesforce.com/s/articleView?id=release-notes.rn_einstein_migrate_agentforce_default_aea.htm&language=en_US&release=256&type=5) |
| Agentforce Engagement | Agentforce SDR, then Agentforce Lead Nurturing | [SDR rename](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents_sdr_lead_nurturing_name_change.htm&language=en_US&release=258&type=5) · [Current overview](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_intro.htm&language=en_US&type=5) |
| Agentforce Prospecting | Separate agent for finding potential buyers | [Prospecting overview](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_learn_about.htm&language=en_US&type=5) |

### Table key

- **Yes** — IMT provides the main capability.
- **Partly** — IMT provides part of the capability or a narrower equivalent.
- **No** — No corresponding implementation was found.
- **S** — A small change using existing components.
- **M** — A feature requiring new screens, logic or storage.
- **L** — A substantial feature involving several systems, new integrations or data structures.

Sizes estimate the work needed to add or improve the corresponding IMT capability. For existing features, they indicate the likely size of useful improvements.

### Edition abbreviations

- **Core Sales** — Salesforce's standard Sales editions, including Starter through Unlimited where supported.
- **EPU** — Enterprise, Performance and Unlimited.
- **AE** — Marketing Cloud Account Engagement.
- **MCE** — Marketing Cloud Engagement.
- **MC Next** — Marketing Cloud Next.
- **AF Sales** — Agentforce for Sales add-on or an edition that includes the relevant capability.

Some Salesforce documentation still uses older product and licensing names. Where the official pages disagree, I have identified the uncertainty below.

---

# 1. Feature comparison

## 1.1 Lead records, fields and sources

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Lead record | Core Sales · Lead | Stores a potential customer before formal conversion. | CRM | **Yes.** Project-scoped company records in `server/database.ts` and `shared/types.ts`. | **High.** Foundation of the existing workflow. | S | [Lead Fields](https://help.salesforce.com/s/articleView?id=sales.leads_fields.htm&language=en_US&type=5) |
| Standard lead fields | Core Sales · Lead | Records company, person, job title, address, contact details, revenue, industry and other facts. | CRM | **Partly.** IMT has company, location, industry, employee count, contacts and notes. Several structured Salesforce fields are missing. `shared/types.ts`, `server/validation.ts`. | **High.** Better information improves filtering and qualification. | M | [Lead Fields](https://help.salesforce.com/s/articleView?id=sales.leads_fields.htm&language=en_US&type=5) |
| Custom lead fields | Sales · Lead customisation | Allows businesses to store additional structured facts about prospects. | CRM | **Partly.** Imports preserve extra columns as list data. Managers cannot define reusable field types and validation. `server/import.ts`, `README.md`. | **High.** Different projects need different facts. | M | [Custom field mapping](https://help.salesforce.com/s/articleView?id=sf.customize_mapleads.htm&language=en_US&type=5) |
| Lead Source | Core Sales · Lead | Records where the lead originated using a configurable list of sources. | CRM | **Yes.** Creation method, intake channel, campaign, lane, channel and signal source are recorded. `shared/types.ts`, `server/intake.ts`, `server/campaigns.ts`. | **High.** Shows which acquisition channels work. | S | [Lead Fields](https://help.salesforce.com/s/articleView?id=sales.leads_fields.htm&language=en_US&type=5) |
| Lead Rating | Core Sales · Lead | Allows a prospect to be marked Hot, Warm or Cold. | CRM | **Partly.** Fit scores, fit bands and warm email leads exist. No independent, general-purpose interest rating. `shared/types.ts`, `server/calls.ts`. | **High.** Separates urgency from suitability. | S | [Lead Fields](https://help.salesforce.com/s/articleView?id=sales.leads_fields.htm&language=en_US&type=5) |
| Lead owner | Core Sales · Lead | Assigns responsibility for a lead to a user or queue. | CRM | **Yes.** BDA and Manager ownership, with separate Sales ownership after hand-off. `server/assign.ts`, `server/handoff.ts`, `server/sales.ts`. | **High.** Makes responsibility visible. | S | [Lead ownership](https://help.salesforce.com/s/articleView?id=sales.leads_assign.htm&language=en_US&type=5) |
| Campaign membership | Professional, EPU and Developer · Campaign Member | Connects leads and contacts to campaigns and tracks their participation. | CRM | **Partly.** IMT records campaign origin, submissions and sequence enrolments. General campaign membership with individual response statuses is missing. `server/campaign-schema.ts`, `shared/types.ts`. | **High.** Helps compare campaigns and repeat interest. | M | [Campaign members](https://help.salesforce.com/s/articleView?id=sales.campaigns_managemembers.htm&language=en_US&type=5) |
| Lead activity and history | Sales · Lead | Shows interactions, record changes, ownership and progress. | CRM | **Yes.** Activity, stage history, calls, emails, comments, research and field provenance. `src/CompanyActivity.tsx`, `server/stages.ts`, `server/field-history.ts`. | **High.** Preserves the reasons behind decisions. | S | [Lead reports and history](https://help.salesforce.com/s/articleView?id=sf.reports_lead.htm&language=en_US&type=5) |
| Source and response reports | Sales · Lead reports | Reports lead origins, response times, neglected leads and status history. | CRM | **Partly.** Funnel analytics, acquisition attribution, scorecards and overdue indicators exist. Response-time reporting by source and owner remains limited. `server/analytics.ts`, `server/scorecard.ts`, `shared/intake.ts`. | **High.** Reveals slow follow-up and missed opportunities. | M | [Lead Reports](https://help.salesforce.com/s/articleView?id=sf.reports_lead.htm&language=en_US&type=5) |

## 1.2 Lead capture, forms and imports

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Manual lead creation | Core Sales · Lead | Lets a user create an individual prospect. | CRM | **Yes.** Company creation and manual inquiries. `server/app.ts`, `src/Leads.tsx`. | **High.** Everyday work. | S | [Creating leads](https://help.salesforce.com/s/articleView?id=sales.leads_create_guidelines.htm&language=en_US&type=5) |
| Web-to-Lead | Essentials, Professional, EPU and other supported editions · Lead | Generates website form HTML that creates leads, with a standard limit of 500 requests a day. | CRM | **Partly.** Public hosted campaign forms create leads with consent, limits and spam protection. No general HTML form generator. `server/campaign-form.ts`. | **High.** Makes existing customer websites easier to connect. | M | [Web-to-Lead](https://help.salesforce.com/s/articleView?id=setting_up_web-to-lead.htm&language=en_US&type=0) |
| Web form spam protection | Web-to-Lead | Uses reCAPTCHA to reduce automated submissions. | CRM | **Yes.** IMT provides rate limits, a hidden field, signed timing checks and campaign caps through a different mechanism. `server/campaign-form.ts`. | **High.** Protects public intake. | S | [Web-to-Lead setup](https://help.salesforce.com/s/articleView?id=setting_up_web-to-lead.htm&language=en_US&type=0) |
| Lead auto-response rules | Sales · Lead and email templates | Selects an acknowledgement email using ordered conditions and a fallback template. | CRM | **No.** The form shows a confirmation page. No conditional acknowledgement email system was found. `server/campaign-form.ts`, `server/outreach.ts`. | **Medium.** Useful for confirming receipt, subject to IMT's outreach rules. | M | [Auto-response rules](https://help.salesforce.com/s/articleView?id=creating_auto-response_rules.htm&language=en_US&type=5) |
| Hosted marketing forms | AE · Prospect | Builds and hosts forms that collect prospect information. | CRM | **Yes.** Campaigns supply hosted forms with configurable wording, branding, consent and optional ownership. `src/Campaigns.tsx`, `server/campaign-form.ts`. | **High.** Supports inbound campaigns. | S | [Create a form](https://help.salesforce.com/s/articleView?id=mktg.pardot_forms_versus_form_handlers.htm&language=en_US&type=5) |
| External form handlers | AE · Prospect | Receives submissions from forms already built on another website. | CRM | **No.** IMT's public route accepts its own controlled form submission. `server/campaign-form.ts`. | **High.** Customers can keep their current websites. | M | [Forms and form handlers](https://help.salesforce.com/s/articleView?id=mktg.pardot_forms_versus_form_handlers.htm&language=en_US&type=5) |
| Progressive profiling | AE hosted forms | Asks returning prospects for information that is still missing. | CRM | **No.** IMT uses a fixed set of form fields. Repeat submissions are retained separately. `server/campaign-form.ts`. | **Medium.** Reduces repeated questions. | M | [Hosted form capabilities](https://help.salesforce.com/s/articleView?id=mktg.pardot_forms_versus_form_handlers.htm&language=en_US&type=5) |
| Form completion actions | All AE editions · Prospect | Starts configured actions when a prospect interacts with a form or other marketing asset. | CRM | **Partly.** Campaign submissions can assign a person, create a company and notify staff. No configurable action list. `server/campaign-form.ts`. | **High.** Reduces manual intake work. | M | [Completion actions](https://help.salesforce.com/s/articleView?id=mktg.pardot_completion_actions_add.htm&language=en_US&type=5) |
| Campaign signup flow | MC Next Growth or Advanced with Enterprise or Unlimited, plus Starter and Pro Suite options | Combines signup forms, consent, lead creation and landing pages. | CRM | **Partly.** Campaign forms, consent and lead creation exist. No general landing-page or flow builder. `docs/guides/phase-3/user-guide.md`. | **Medium.** Useful for campaign setup. | M | [Campaign signup forms](https://help.salesforce.com/s/articleView?id=mktg.mktg_campaigns_generate_leads.htm&language=en_US&type=5) |
| Smart Capture | MCE · CloudPages and Journey Builder | Enters a marketing contact into a journey after a form submission. | CRM | **Partly.** Forms create companies. Sequences require separate controlled enrolment. `server/campaign-form.ts`, `server/funnels.ts`. | **Medium.** Could prepare follow-up tasks after qualification. | M | [Smart Capture](https://help.salesforce.com/s/articleView?id=mktg.mc_jb_use_cloudpages_to_admit_contacts.htm&language=en_US&type=5) |
| Data Import Wizard | All supported editions except Database.com · Lead | Imports up to 50,000 records per operation. | CRM | **Yes.** IMT accepts CSV, TSV, TXT, JSON and XLSX, supports large uploads and processes slices of up to 5,000 rows. It also previews and screens them. `server/import.ts`, `src/LeadImport.tsx`. | **High.** Already a strong IMT feature. | S | [Data Import Wizard](https://help.salesforce.com/s/articleView?id=sf.data_import_wizard.htm&language=en_US&type=5) |
| Import matching options | Sales · Lead | Matches imports by Salesforce ID, external ID, name or email. | CRM | **Partly.** IMT matches mainly by normalised company name and website domain, with skip or update choices. `server/lead-import.ts`. | **High.** Reliable repeat imports prevent wasted checks. | M | [Lead import matching](https://help.salesforce.com/s/articleView?id=for_leads.htm&language=en_US&type=5) |
| Import directly into a campaign | Professional, EPU and Developer · Lead and Campaign Member | Creates leads and adds them to a selected campaign during import. | CRM | **Partly.** Imports support lane, channel and assignment. General campaign membership during import is missing. `src/LeadImport.tsx`, `server/lead-import.ts`. | **Medium.** Useful for trade shows and purchased lists. | S | [Campaign lead import](https://help.salesforce.com/s/articleView?id=sf.lead_import_wizard.htm&language=en_US&type=5) |
| Data Loader | EPU and Developer · Bulk data | Imports, updates, exports and processes much larger datasets through an external tool. | CRM | **Partly.** File slicing, bulk import and CSV export exist. No equivalent external bulk-data application. `server/import.ts`, `server/lead-import.ts`. | **Low.** Current batch sizes suit most small teams. | L | [Import tool comparison](https://help.salesforce.com/s/articleView?id=import_which_data_import_tool.htm&language=en_US&type=5) |
| Prospect-to-CRM synchronisation | AE · Prospect, Lead and Contact | Synchronises prospects with CRM records and can create leads for newly assigned prospects. | CRM | **No.** IMT has a single company workflow without a separate marketing prospect database or connector. `server/database.ts`, `server/intake.ts`. | **Low.** Adds little unless an external marketing system is introduced. | L | [Salesforce connector](https://help.salesforce.com/s/articleView?id=sf.pardot_sf_connector_considerations.htm&language=en_US&type=5) |

**IMT documentation finding.** The README still describes a 4 MB import limit. The current import implementation and interface support uploads up to 50 MB with 5,000-row batches. The README needs updating. See `server/import.ts` and `src/LeadImport.tsx`.

## 1.3 List views, queues and routing

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Filtered lead lists | Sales Lightning · Lead | Filters and sorts leads using record fields. | CRM | **Yes.** Search, owner tabs, stages, service fit, location and other filters. `src/Leads.tsx`, `server/lead-filters.ts`. | **High.** Core daily work. | S | [List views](https://help.salesforce.com/s/articleView?id=customviews_lex.htm&language=en_US&type=5) |
| Saved and shared list views | Sales Lightning · Lead | Saves named filters and lets authorised users share views. | CRM | **Partly.** Filter parameters and links exist. No named personal or team view library was found. `src/Leads.tsx`, `src/LeadFilters.tsx`. | **High.** Removes repeated filtering every morning. | M | [Custom list views](https://help.salesforce.com/s/articleView?id=customviews_lex.htm&language=en_US&type=5) |
| Bulk editing | Core Sales · Lead | Updates multiple records or lead statuses from a list. | CRM | **Partly.** Bulk assignment, archiving, checking and drafting exist. General multi-record field editing is limited. `src/Leads.tsx`, `src/ArchiveControls.tsx`. | **High.** Saves time on imported lists. | M | [Display and edit leads](https://help.salesforce.com/s/articleView?id=sf.leads_edit.htm&language=en_US&type=5) |
| Kanban | Sales Lightning · Lead | Groups cards by a field and moves eligible records between columns. | CRM | **Partly.** Pipeline provides stage counts, filters and company lists. It lacks a drag-and-drop company board. `src/Pipeline.tsx`. | **Medium.** Makes bottlenecks easier to see. | M | [Kanban](https://help.salesforce.com/s/articleView?id=xcloud.kanban.htm&language=en_US&type=5) |
| Lead Intelligence View | Core Sales · Lead | Combines activity totals, filters and direct follow-up actions in one view. | CRM | **Partly.** Today, Companies, Calls and scorecards provide separate pieces. `src/Leads.tsx`, `server/today.ts`, `server/analytics.ts`. | **High.** Reduces switching between pages. | M | [Lead Intelligence View](https://help.salesforce.com/s/articleView?id=sales.leads_intelligence_view.htm&language=en_US&type=5) |
| Shared lead queues | Sales · Lead and Queue | Allows groups of eligible users to share unclaimed leads and take ownership. | CRM | **Partly.** IMT has a project-wide unassigned pool and Sales hand-off pool. Multiple named queues with separate membership are missing. `server/assign.ts`, `server/sales.ts`. | **High.** Supports separate services and teams. | M | [Set up queues](https://help.salesforce.com/s/articleView?id=queues_overview.htm&language=en_US&type=0) |
| Take and reassign leads | Core Sales · Lead | Lets eligible users claim queue records and authorised users transfer ownership. | CRM | **Yes.** Take, release and Manager reassignment are implemented. `server/assign.ts`, `src/AssignDialog.tsx`. | **High.** Avoids ownership conflicts. | S | [Reassign queue leads](https://help.salesforce.com/s/articleView?id=sales.leads_assign.htm&language=en_US&type=5) |
| Lead assignment rules | Sales · Lead | Evaluates ordered conditions and assigns the lead to the first matching user or queue. | CRM | **Partly.** Campaign-specific owners and import assignment exist. A configurable ordered rules engine is missing. `server/campaign-form.ts`, `server/assign-even.ts`. | **High.** Routes leads consistently. | M | [Assignment rules](https://help.salesforce.com/s/articleView?id=sf.creating_assignment_rules.htm&language=en_US&type=5) |
| Round-robin assignment | Sales · Configured formula and assignment rules | Rotates incoming leads through a set of users. | CRM | **Partly.** IMT distributes work by the fewest companies waiting for a check, with name-based tie breaking. No persistent rotation. `server/assign-even.ts`. | **Medium.** Useful where equal distribution matters. | S | [Round-robin setup](https://help.salesforce.com/s/articleView?id=essentials_round_robin_lead_assignment.htm&language=en_US&type=5) |
| Marketing round-robin assignment | AE · Prospect assignment actions | Assigns an unowned prospect to a group member in rotation. | CRM | **Partly.** An individual campaign owner can be selected. A rotating campaign team cannot. `server/campaign-form.ts`, `server/assign-even.ts`. | **High.** Distributes incoming inquiries fairly. | M | [Assignment actions](https://help.salesforce.com/s/articleView?id=mktg.pardot_prospect_assignment_actions.htm&language=en_US&type=5) |
| Territory-based lead coverage | Sales Territories · EPU and Developer, subject to Sales licensing | Connects leads to territories and controls territory access. | CRM | **No.** Location filters and project membership exist. No territory model or territory membership was found. `server/assign.ts`, `server/lead-filters.ts`. | **Medium.** Useful when teams specialise by country. | L | [Assign leads to territories](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_features_core_territory_management_leads.htm&language=en_US&release=240&type=5) |
| Inbound lead routing | Sales · Web-to-Lead and assignment rules | Sends website leads to the appropriate person or queue using configured conditions. | CRM | **Partly.** Campaign owners, inbound priority, notifications and overdue indicators exist. No general fallback or escalation rules. `server/campaign-form.ts`, `server/intake.ts`, `shared/intake.ts`. | **High.** Prevents warm inquiries from being missed. | M | [Assignment guidelines](https://help.salesforce.com/s/articleView?id=sf.customize_leadrules.htm&language=en_US&type=5) |
| Outbound lead routing | Sales · Lead import and assignment rules | Routes imported or manually sourced records according to ownership criteria. | CRM | **Partly.** Import can choose an individual or distribute work evenly. No reusable rules by industry, service or region. `src/LeadImport.tsx`, `server/lead-import.ts`. | **High.** Reduces Manager workload. | M | [Assignment guidelines](https://help.salesforce.com/s/articleView?id=sf.customize_leadrules.htm&language=en_US&type=5) |
| Sales Engagement work queue | Sales Engagement, included in selected higher editions or paid add-on | Gives sellers a queue of calls, emails and other cadence tasks. | CRM | **Partly.** Sequences, call tasks, Today and inbox waiting items exist. A single working queue for all outreach actions is missing. `server/funnels.ts`, `server/today.ts`, `server/calls.ts`. | **High.** Gives each person a clear working list. | M | [Sales Engagement Work Queue](https://help.salesforce.com/s/articleView?id=sales.hvs_user_work_queue_add.htm&language=en_US&type=5) |
| Cadence automation | Sales Engagement · Lead and Contact | Uses conditions and events to start configured cadence actions. | CRM | **Partly.** IMT sequences support scheduled emails, call tasks and stop conditions. General condition-based enrolment is missing. `server/funnels.ts`. | **Medium.** Useful for preparing eligible follow-ups. | M | [Cadence automation](https://help.salesforce.com/s/articleView?id=sf.hvs_cadences_automation_tools.htm&language=en_US&type=5) |
| Prioritised sales signals | Sales Workspace · Enterprise, Unlimited and Agentforce 1 Sales with Sales Foundation | Surfaces newly assigned and untouched leads with suggested next actions. | CRM | **Partly.** Start my day prioritises queues, and Today includes actionable records. More detailed lead-level prioritisation is missing. `server/assistant/brief.ts`, `server/assistant/queues.ts`. | **High.** Helps staff start with urgent work. | M | [Prioritised signals](https://help.salesforce.com/s/articleView?id=sales.sales_workspace_manage_prioritized_suggestions.htm&language=en_US&type=5) |

### What IMT already does well in routing

IMT already has several valuable controls that should be retained.

- Inbound leads appear ahead of found companies.
- Older inbound inquiries receive priority.
- A four-working-hour overdue threshold exists.
- Managers can assign companies individually or in batches.
- Workload distribution counts companies waiting for checks.
- Sales ownership remains separate from BDA ownership.
- Assistant assignment cards require explicit Manager confirmation.

The next improvement should be configurable routing and escalation using these existing controls.

## 1.4 Duplicate management, status and lead conversion

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Standard duplicate matching | Sales · Lead | Identifies records that appear to describe the same prospect. | CRM | **Yes.** Import, discovery and manual creation use normalised name or domain matching. Forms also check email. `server/lead-import.ts`, `server/campaign-form.ts`. | **High.** Prevents repeated work. | S | [Standard matching rule](https://help.salesforce.com/s/articleView?id=sales.matching_rules_standard_contact_rule.htm&language=en_US&type=5) |
| Fuzzy matching | Sales · Lead and Contact | Finds similar names and other approximate matches using several comparison methods. | CRM | **Partly.** Normalisation covers some spelling and formatting differences. No configurable fuzzy comparison or combined confidence score. `server/lead-import.ts`. | **High.** Finds duplicates missed by exact matching. | M | [Matching methods](https://help.salesforce.com/s/articleView?id=sales.matching_rules_matching_methods.htm&language=en_US&type=5) |
| Cross-object duplicate detection | Sales · Lead and Contact | Checks whether a new lead duplicates an existing contact. | CRM | **Partly.** IMT stores multiple contacts and checks some existing emails. It lacks a general comparison across all company contacts during every intake route. `server/lead-import.ts`, `server/campaign-form.ts`. | **High.** Prevents repeated outreach to the same person. | M | [Lead duplicate rule](https://help.salesforce.com/s/articleView?id=sf.duplicate_rules_standard_lead_rule.htm&language=en_US&type=5) |
| Configurable duplicate rules | Essentials, Professional, EPU and Developer | Controls when users receive a warning, can proceed or are blocked from creating duplicates. | CRM | **Partly.** Fixed checks and import choices exist. Managers cannot configure the matching policy. `server/lead-import.ts`, `src/LeadImport.tsx`. | **High.** Different projects have different matching needs. | M | [Duplicate prevention](https://help.salesforce.com/s/articleView?id=sf.duplicate_prevention.htm&language=en_US&type=5) |
| Duplicate jobs | Performance and Unlimited · Lead, Account and Contact | Scans existing records for duplicate groups. | CRM | **No.** Checks run during intake and selected operations. No project-wide duplicate scan was found. `server/lead-import.ts`, `server/discovery.ts`. | **High.** Cleans historical lists. | M | [Duplicate jobs](https://help.salesforce.com/s/articleView?id=duplicate_jobs_run_and_manage.htm&language=en_US&type=5) |
| Compare and merge leads | Core Sales Lightning · Lead | Lets users compare duplicate leads and retain selected field values. | CRM | **No.** Updating an imported duplicate is available. Merging two existing companies and their histories is missing. `server/lead-import.ts`, `src/Leads.tsx`. | **High.** Preserves research and outreach history. | L | [Merge duplicate leads](https://help.salesforce.com/s/articleView?id=leads_merge_lex.htm&language=en_US&type=5) |
| Lead Status | Core Sales · Lead | Tracks the current stage of a prospective customer. | CRM | **Yes.** IMT has one visible stage and append-only stage history. `shared/stages.ts`, `server/stages.ts`. | **High.** The current model is suitable. | S | [Lead Status](https://help.salesforce.com/s/articleView?id=sales.leads_fields.htm&language=en_US&type=5) |
| Multiple lead processes | EPU and Developer · Lead record types | Lets different teams use different subsets of lead statuses. | CRM | **Partly.** Workspace stage labels can be renamed. The underlying workflow is shared. `src/WorkspaceSettings.tsx`, `shared/stages.ts`. | **Medium.** Useful for distinct services and sales cycles. | L | [Business processes](https://help.salesforce.com/s/articleView?id=sf.customize_processes.htm&language=en_US&type=5) |
| Path and stage guidance | Sales Lightning · Lead | Shows key fields and instructions for the current step. | CRM | **Yes.** IMT calculates the current step, next action and guidance from stage, role and ownership. `shared/flow.ts`, `src/LeadInsight.tsx`. | **High.** Helps inexperienced team members. | S | [Path](https://help.salesforce.com/s/articleView?id=sf.path_overview.htm&language=en_US&type=5) |
| Lead conversion | Core Sales · Lead, Account and Contact | Converts a qualified prospect into a new or existing account and contact. | CRM | **Partly.** IMT qualifies the company and hands it to Sales while preserving the same record. No separate Account conversion exists. `server/handoff.ts`, `server/sales.ts`. | **Medium.** A clearer hand-off is valuable. Separate objects are less urgent. | L | [Convert qualified leads](https://help.salesforce.com/s/articleView?id=leads_convert.htm&language=en_US) |
| Opportunity creation during conversion | Core Sales · Opportunity | Creates or links an opportunity when a lead represents a potential deal. | CRM | **Partly.** Sales hand-offs, calls, offers and one deal per company exist. Multiple independent opportunities are missing. `server/sales.ts`, `shared/sales.ts`. | **High.** Repeat business can involve several deals. | L | [Lead conversion](https://help.salesforce.com/s/articleView?id=leads_convert.htm&language=en_US) |
| Standard conversion mapping | Core Sales · Lead fields | Transfers standard lead values to the corresponding account, contact and opportunity fields. | CRM | **Partly.** Existing fields remain available because IMT keeps one company record. No separate conversion mapping layer. `shared/types.ts`, `server/handoff.ts`. | **Low.** The existing record already preserves most information. | M | [Conversion field mapping](https://help.salesforce.com/s/articleView?id=sales.lead_conversion_mapping.htm&language=en_US&type=5) |
| Custom conversion mapping | Supported Sales editions using Apex Lead Convert | Lets administrators map additional lead fields into destination records. | CRM | **No.** IMT has imported list data and no configurable conversion mappings. `server/import.ts`, `server/handoff.ts`. | **Low.** Only needed if separate destination objects are introduced. | M | [Custom mapping](https://help.salesforce.com/s/articleView?id=sf.customize_mapleads.htm&language=en_US&type=5) |
| Converted status and access | Sales · Lead | Defines converted statuses and controls access to converted lead records. | CRM | **Partly.** IMT has controlled stages, hand-off records and role-based access. A separate converted record lifecycle is absent. `server/stages.ts`, `server/roles.ts`. | **Medium.** Clear conversion reporting would help. | M | [Converted lead statuses](https://help.salesforce.com/s/articleView?id=000385358&language=en_US&type=1) |
| Journey-based conversion | MCE Journey Builder · Connected Sales records | Creates, updates or converts CRM leads when marketing journey steps are reached. | CRM | **No.** Sequence outcomes do not convert or qualify companies automatically. `server/funnels.ts`, `server/gate.ts`. | **Low.** Automatic conversion conflicts with IMT's human qualification policy. | L | [Journey Builder activities](https://help.salesforce.com/s/articleView?id=sf.mc_jb_sales_service_cloud_activities.htm&language=en_US&type=5) |

### How Salesforce conversion compares with IMT

| Salesforce | Current IMT equivalent | Recommended direction |
|---|---|---|
| Lead | Company before qualification | Keep the existing company record. |
| Account | Company after conversion | Keep the same company identity and history. |
| Contact | Individual linked to an account | Improve the existing multiple-contact support. |
| Opportunity | Potential sale | Allow separate deals for repeat business when needed. |
| Converted status | Qualified and handed to Sales | Report qualification and Sales acceptance as separate milestones. |
| Conversion mapping | Transfer of lead values | Show a hand-off preview containing the facts Sales needs. |

Salesforce conversion is irreversible through its normal conversion operation. IMT should retain its existing history and controlled stage changes. [Salesforce conversion documentation](https://help.salesforce.com/s/articleView?id=leads_convert.htm&language=en_US)

---

## 1.5 Lead scoring, grading and prioritisation

Salesforce offers several scoring systems. They answer different questions.

| Measure | Question answered |
|---|---|
| Lead Rating | How important does a person think this lead is? |
| Account Engagement Grade | How closely does this prospect match the desired customer profile? |
| Account Engagement Score | How much has this prospect interacted with us? |
| Einstein Lead Score | How closely does this lead resemble leads that converted previously? |
| Einstein Behavior Score | Which prospect interactions suggest readiness to buy? |
| Einstein Engagement Score | How likely is this person to engage with future marketing? |

IMT currently concentrates on company fit, verified evidence and human qualification. That is a good foundation for separate interest and priority measures.

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Einstein Lead Scoring | Sales Cloud Einstein · EPU, licensing varies | Learns from earlier conversions and ranks current leads by their similarities. | Einstein | **No.** IMT scores published qualification rules. It has no trained lead-conversion prediction model. `server/quick-decision.ts`, `server/rule-suggestions.ts`, `README.md`. | **Medium.** Valuable after enough outcomes are recorded. | L | [Einstein Lead Scoring](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_lead_insights.htm&language=en_US&type=5) |
| Segmented scoring models | Sales Cloud Einstein · Lead | Builds separate models for groups of leads and allows selected fields to be excluded. | Einstein | **Partly.** Each IMT project has its own published rules and service-fit assessment. No learned models by segment. `shared/types.ts`, `server/rule-suggestions.ts`. | **Medium.** Different markets can behave differently. | L | [How Einstein scores leads](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_els_how_it_works.htm&language=en_US&type=5) |
| Global scoring model | Sales Cloud Einstein · Lead | Can use a shared model when an unsegmented organisation lacks enough conversion history. | Einstein | **No.** IMT relies on project training and evidence. `server/quick-decision.ts`. | **Low.** A shared model would introduce data and relevance concerns. | L | [Scoring model selection](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_els_how_it_works.htm&language=en_US&type=5) |
| Score explanations | Sales Cloud Einstein · Lead | Shows the principal factors behind a lead's score. | Einstein | **Yes.** IMT shows rule outcomes, supporting passages, sources and explanations. `src/CompanyQualification.tsx`, `server/assistant/projections.ts`. | **High.** Supports accountable decisions. | S | [Lead score factors](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_lead_insights.htm&language=en_US&type=5) |
| Lead scoring dashboard | Sales Cloud Einstein · Lead | Compares conversion rates across scoring bands. | Einstein | **Partly.** IMT has AI agreement, outcome comparisons and funnel reporting. A dedicated score-band conversion report is missing. `server/analytics.ts`, `server/rule-suggestions.ts`, `docs/guides/phase-5/user-guide.md`. | **High.** Checks whether scores predict real results. | M | [Scoring dashboard](https://help.salesforce.com/s/articleView?id=sf.sales_einstein_standard_reports.htm&language=en_US&type=5) |
| Account Engagement scoring | All AE editions · Prospect | Adds or removes points according to marketing activities. | CRM | **Partly.** IMT records opens, replies, calls, submissions and outcomes. It has no configurable engagement-point system. `server/funnel-opens.ts`, `server/analytics.ts`, `server/calls.ts`. | **High.** Helps prioritise interested prospects. | M | [Default scoring](https://help.salesforce.com/s/articleView?id=mktg.pardot_leadqual_scoring_baseline.htm&language=en_US&type=5) |
| Account Engagement grading | All AE editions · Prospect | Grades prospect suitability against a target customer profile, from A+ to F. | CRM | **Partly.** IMT uses project-specific evidence-backed fit scores and exclusions. It lacks separate profile grades. `README.md`, `shared/qualify.ts`. | **High.** The existing fit score already serves much of this purpose. | S | [Prospect grading](https://help.salesforce.com/s/articleView?id=mktg.pardot_leadqual_grading_guidelines.htm&language=en_US&type=5) |
| Grading profiles | AE · Prospect profiles | Defines which characteristics improve or reduce a prospect's grade. | CRM | **Partly.** Published rubrics and service-specific criteria exist. Multiple independent target profiles inside one project are limited. `README.md`, `src/CompanyQualification.tsx`. | **Medium.** Useful where services target different buyers. | M | [Grading profiles](https://help.salesforce.com/s/articleView?id=sf.pardot_leadqual_grading_profiles_create.htm&language=en_US&type=5) |
| Scoring categories | AE Plus, Advanced and Premium · Prospect | Tracks separate engagement scores for products or business units. | CRM | **Partly.** IMT assesses suitability for individual services. It does not track interest points for each service. `shared/types.ts`, `server/analytics.ts`. | **High.** Helps identify which service to discuss. | M | [Scoring categories](https://help.salesforce.com/s/articleView?id=mktg.pardot_leadqual_scoring_categories.htm&language=en_US) |
| Einstein Behavior Scoring | AE Advanced and Premium with Salesforce EPU · Prospect | Learns which interactions matter and produces a changing score between 0 and 100. | Einstein | **No.** IMT has event data and basic warm-lead rules. No learned behavioural score. `server/calls.ts`, `server/analytics.ts`. | **Medium.** Begin with transparent rules before machine learning. | L | [Einstein Behavior Scoring](https://help.salesforce.com/s/articleView?id=mktg.pardot_einstein_behavior_scoring.htm&language=en_US&type=5) |
| Combined marketing score | MC Next · Unified Individual and Account | Combines engagement and fit using configurable weightings. | CRM | **Partly.** IMT has fit scores and activity history without a combined prioritisation system. `server/analytics.ts`, `shared/types.ts`. | **High.** Helps staff choose the next company. | M | [Score people and accounts](https://help.salesforce.com/s/articleView?id=mktg.mktg_data_scoring_parent.htm&language=en_US&type=5) |
| Einstein Engagement Scoring | MCE Corporate, Enterprise and Enterprise+ · Subscriber | Predicts email interaction, retention, conversion and overall engagement. | Einstein | **No.** IMT records observed outreach outcomes without forecasting individual behaviour. `server/funnel-opens.ts`, `server/funnels.ts`. | **Low.** Small email volumes limit its usefulness. | L | [Email engagement model](https://help.salesforce.com/s/articleView?id=mktg.mc_anb_EES_email_model_card.htm&language=en_US&type=5) |
| Einstein Engagement Scoring for Next | MC Next Advanced · Individual | Predicts marketing engagement and classifies individual engagement levels. | Einstein | **No.** No corresponding predictive model exists. `server/analytics.ts`. | **Low.** Similar limitations for smaller datasets. | L | [MC Next model card](https://help.salesforce.com/s/articleView?id=mktg.mktg_einstein_model_card_ees.htm&language=en_US&type=5) |
| Behaviour-based nurture branches | All AE editions · Engagement Studio | Routes prospects along different paths using actions, conditions and observed behaviour. | CRM | **Partly.** IMT sequences have scheduled steps, response handling, pauses and stop rules. General branching is missing. `server/funnels.ts`, `server/mailbox.ts`. | **High.** Makes follow-up more relevant. | M | [Engagement program steps](https://help.salesforce.com/s/articleView?id=mktg.pardot_engagement_studio_step_types.htm&language=en_US&type=5) |

### Why IMT should delay predictive lead scoring

Salesforce documents substantial historical data requirements for a customer-specific Einstein Lead Scoring model. These include at least 1,000 recently created leads and 120 qualifying conversions within the stated period. Salesforce also offers a global fallback for eligible unsegmented customers. [Sales Cloud Einstein data requirements](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_data_requirements.htm&language=en_US)

There is no reason to apply those exact thresholds to IMT. They illustrate why a small team's predictive model can be unreliable when outcomes are scarce.

IMT can first measure how its existing scores perform.

| Fit score | Companies checked | Qualified by a person | Replied | Meetings booked | Won |
|---|---:|---:|---:|---:|---:|
| 80–100 | Count | Rate | Rate | Rate | Rate |
| 60–79 | Count | Rate | Rate | Rate | Rate |
| 40–59 | Count | Rate | Rate | Rate | Rate |
| Below 40 | Count | Rate | Rate | Rate | Rate |

These are proposed report columns. No example results have been invented.

---

## 1.6 Enrichment, buyer intent and account research

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Third-party company enrichment | Salesforce marketplace · Lead and Account, separate vendor arrangements | Adds company details from external business information providers. | CRM | **Partly.** IMT researches websites, uses discovery providers and supports an offline Apollo contact index. `server/enrich.ts`, `server/apollo-index.ts`, `server/discovery.ts`. | **High.** Reduces missing company information. | M | [D&B Connect](https://appexchange.salesforce.com/appxListingDetail?listingId=a0N4V00000Gg3xwUAB) |
| Connected prospect data vendors | Agentforce Prospecting · AF Sales | Looks for decision-makers using connected commercial data services. | Agentforce | **Partly.** IMT has offline Apollo matching and website research. A configurable live vendor integration is missing. `server/apollo-index.ts`, `server/lead-research.ts`. | **Medium.** Improves contact coverage where authorised. | L | [Use a data vendor](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_use_own_data_vendor.htm&language=en_US&type=5) |
| Data ingestion and unification | Data 360 · Additional licensing and usage limits | Combines records and interactions from multiple connected systems. | CRM | **Partly.** Several sources feed company records. No general customer data platform exists. `server/database.ts`, `server/intake.ts`, `server/signals.ts`. | **Medium.** A smaller unified company history would be useful. | L | [Data 360](https://help.salesforce.com/s/articleView?id=data.c360_a_data_cloud.htm&language=en_US&type=5) |
| Identity resolution | Data 360 · Lead and Account data models | Links matching records from different datasets using shared attributes. | CRM | **Partly.** IMT performs project-scoped duplicate checks and contact matching. No general identity resolution service. `server/lead-import.ts`, `server/apollo-index.ts`. | **High.** Helps reconcile imports and repeat inquiries. | L | [Lead identity resolution](https://help.salesforce.com/s/articleView?id=005232556&language=en_US&type=1) |
| Copy-field enrichment | Data 360 · Supported Salesforce records | Copies approved information from connected data into CRM fields. | CRM | **Partly.** Website research and imports fill fields with provenance and replacement rules. No configurable external data mapping. `server/lead-research.ts`, `server/field-history.ts`. | **High.** Makes enrichment easier to control. | M | [Copy-field enrichment](https://help.salesforce.com/s/articleView?id=data.c360_a_create_a_copy_field_enrichment.htm&language=en_US&type=5) |
| Related-list enrichment | Data 360 · Supported Salesforce records | Displays relevant external information alongside CRM records. | CRM | **Partly.** Company DNA, evidence, imported data and prior research appear on the company page. External related datasets are not configurable. `src/CompanyDna.tsx`, `src/PreviousResearch.tsx`. | **Medium.** Useful for viewing additional evidence. | M | [Data enrichments](https://help.salesforce.com/s/articleView?id=data.c360_a_enrich_your_org_with_data_and_insights.htm&language=en_US&type=5) |
| Website page actions | All AE editions · Prospect | Recognises visits to important website pages and triggers selected actions. | CRM | **No.** IMT tracks campaign forms and some email opens. No marketing website visitor tracking was found. `server/campaign-form.ts`, `server/funnel-opens.ts`. | **Medium.** Can reveal interest where appropriate consent exists. | L | [Page actions](https://help.salesforce.com/s/articleView?id=mktg.pardot_automation_page_actions.htm&language=en_US&type=5) |
| External buyer intent data | Marketplace providers such as Bombora and 6sense · Account | Supplies indicators that businesses are researching particular subjects. | CRM | **Partly.** IMT identifies public job posts, requests for proposals, expansion and other buying clues. No commercial intent feed was found. `server/signals.ts`, `server/discovery-screen.ts`. | **High.** Timely evidence improves prospect selection. | M | [Bombora](https://appexchange.salesforce.com/appxListingDetail?listingId=a0N3A00000EOCfTUAX) · [6sense](https://appexchange.salesforce.com/appxListingDetail?listingId=a0N3A00000DqipkUAB) |
| Sales Signals from conversations | Einstein Conversation Insights with Einstein for Sales and Data 360 | Finds product and competitor discussions across sales conversations. | Einstein | **Partly.** IMT detects reply categories and prepares reply suggestions. No recorded-call analysis or conversation-wide product dashboard was found. `server/reply-intelligence.ts`, `server/mailbox.ts`. | **Medium.** Helps identify objections and buying needs. | L | [Sales Signals](https://help.salesforce.com/s/articleView?id=sf.eci_conv_signals.htm&language=en_US&type=5) |
| Sales Account Research | EPU with AF Sales or included in Agentforce 1 Sales | Uses web research to answer strategic company questions with citations. | Einstein | **Yes.** Company DNA, website research, quoted answers and configurable research questions serve the main purpose. `server/company-dna.ts`, `server/dna.ts`, `src/CompanyDna.tsx`. | **High.** One of IMT's strongest capabilities. | M | [Account Research](https://help.salesforce.com/s/articleView?id=sales.account_research_overview.htm&language=en_US&type=5) |
| Custom research questions | Sales Account Research and Prompt Builder | Creates additional research subjects and maps the answers into account fields. | Einstein | **Partly.** IMT allows DNA question configuration and selected field updates. General answer-to-field mappings are missing. `src/DnaQuestionsSettings.tsx`, `server/field-history.ts`. | **High.** Helps each project capture relevant facts. | M | [Research customisation](https://help.salesforce.com/s/articleView?id=sales.account_research_overview.htm&language=en_US&type=5) |
| Research Account action | Agentforce · Business Account with supported add-on | Answers a user's account research question through an external web search. | Agentforce | **Partly.** Research exists in the application. Ask IMT can read stored results but cannot start new research. `server/enrich.ts`, `server/assistant/tools.ts`. | **High.** Makes research accessible during conversation. | M | [Research Account](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_research_account.htm&language=en_US&type=5) |
| Agentforce Account Management | AF Sales or supported industry editions · Account | Combines internal customer history with external research and recommends next steps. | Agentforce | **Partly.** IMT has company DNA, scheduled change detection and next-step guidance. Chat has deliberately restricted access to private activity. `server/dna-refresh.ts`, `server/assistant/projections.ts`. | **High.** Helps a rep understand a company quickly. | M | [Account Management](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |

### Important distinction about buyer intent

IMT already has buying-signal capabilities worth preserving.

- Chrome capture of individual public posts.
- Automated signal collection from supported sources.
- Matching of signals to existing companies.
- Service-based company discovery.
- Searches for requests for proposals.
- Identification of operational problems and business expansion.
- AI screening that requires supporting quotations.
- Warm email leads identified through existing outreach activity.
- Scheduled website change detection.

Relevant evidence includes `server/signal-pulls.ts`, `server/signal-sources/`, `server/discovery-screen.ts`, `server/calls.ts` and `server/dna-refresh.ts`.

The missing capability is a **single, dated view of why a particular company deserves attention now**.

Salesforce's older Prospecting Center combined fit, engagement and intent scores. Its official documentation says it was scheduled for retirement in April 2026. I have therefore treated it as a historical design reference and excluded it from the active feature comparison. [Prospecting Center retirement notice](https://help.salesforce.com/s/articleView?id=sales.pc_find_your_next_customer.htm&language=en_US&type=5)

---

## 1.7 Agentforce prospecting, lead generation and nurturing

Salesforce now separates prospecting, inbound lead generation, qualification and engagement into distinct capabilities.

| Capability | Main job |
|---|---|
| Agentforce Prospecting | Find potential buyers at target companies. |
| Agentforce Inbound Lead Generation | Speak to website visitors, capture leads and offer meetings. |
| Agentforce Qualification | Assess a prospect using information from a conversation. |
| Agentforce Engagement | Conduct email outreach and follow-up. |
| Agentforce Employee Agent | Help employees find information and perform permitted actions. |

The Winter '27 release notes confirm the newer Engagement name and expanded prospecting functionality. [Winter '27 AI Agents for Sales](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents.htm&language=en_US&release=264&type=5)

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Agentforce Prospecting | EPU and Developer with AF Sales or eligible industry licensing | Researches target accounts and recommends potential buyers. | Agentforce | **Partly.** IMT discovers and screens companies and researches contacts. No dedicated agent produces a rep's prospect recommendations. `server/discovery.ts`, `server/discovery-screen.ts`, `server/enrich.ts`. | **High.** Reduces manual prospect research. | L | [Agentforce Prospecting](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_learn_about.htm&language=en_US&type=5) |
| Scheduled prospecting | Agentforce Prospecting | Runs account research on a configured schedule using reports and selection criteria. | Agentforce | **Partly.** Signal collection and website refresh can run automatically. General scheduled buyer discovery is missing. `server/signal-pulls.ts`, `server/dna-refresh.ts`. | **High.** Provides a regular supply of prospects. | M | [Prospecting runs](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| On-demand account prospecting | Agentforce Prospecting · Account | Lets a rep request potential buyers for one company. | Agentforce | **Partly.** Company research, multiple contacts and Apollo matching exist. No role-targeted assistant action. `server/apollo-index.ts`, `server/lead-research.ts`. | **High.** Helps find the correct decision-maker. | M | [Manual prospecting](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Buyer role selection | Agentforce Prospecting | Identifies likely job titles using the seller's prospect criteria. | Agentforce | **Partly.** IMT classifies roles and provides contact selection. Automatic buyer-role planning per service is limited. `server/lead-import.ts`, `shared/types.ts`. | **High.** Directs research towards relevant people. | M | [Prospecting process](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Prospect prioritisation by engagement | Agentforce Prospecting · Winter '27 | Gives preference to contacts who have interacted with the business previously. | Agentforce | **Partly.** Warm leads and prior interaction data exist. Discovery does not generally combine them into prospect rankings. `server/calls.ts`, `server/analytics.ts`. | **High.** Helps revive promising relationships. | M | [Winter '27 prospecting](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents_prospecting.htm&language=en_US&release=264&type=5) |
| Prospect recommendations and review | Agentforce Prospecting | Shows proposed buyers for a rep to review and approve. | Agentforce | **Partly.** Discovery previews and import selection exist. No persistent recommendation inbox for each rep. `src/LeadDiscovery.tsx`, `src/LeadImport.tsx`. | **High.** Keeps people responsible for new records. | M | [Prospecting review](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |
| Automatic prospect record creation | Agentforce Prospecting · Lead or Contact | Creates qualified new records from vendor results using fixed field mappings. | Agentforce | **Partly.** IMT can import selected discoveries and append matched contacts. Discovery requires user selection. `server/discovery.ts`, `server/lead-import.ts`. | **Medium.** Preserve explicit approval for new records. | M | [Lead and contact creation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_record_creation.htm&language=en_US&type=5) |
| Prospect assignment and capacity controls | Agentforce Prospecting | Assigns prospects according to configured rules and limits outstanding recommendations. | Agentforce | **Partly.** IMT balances current BDA workloads and limits assistant assignment cards. No prospect recommendation capacity settings. `server/assign-even.ts`, `server/assistant/actions.ts`. | **High.** Prevents overwhelming individual reps. | M | [Prospecting limits](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_considerations.htm&language=en_US&type=5) |
| Inbound Lead Generation agent | EPU with Agentforce for Sales as described in release notes | Answers visitors' questions, collects lead information and helps schedule meetings. | Agentforce | **No.** IMT has hosted forms and authenticated internal chat. No public conversational sales agent. `server/campaign-form.ts`, `server/assistant/routes.ts`. | **Medium.** Useful for websites receiving frequent inquiries. | L | [Inbound Lead Generation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_lead_generation_parent.htm&language=en_US&type=5) |
| Service Agent lead creation | Agentforce Service Agent with supported licensing | Adds lead creation and meeting scheduling to a customer-service agent. | Agentforce | **No.** No public service agent or corresponding actions. `server/assistant/tools.ts`, `server/campaign-form.ts`. | **Low.** IMT currently focuses on business development. | L | [Service Agent lead generation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_lead_gen_asa_parent.htm&language=en_US&type=5) |
| Inbound-to-nurturing hand-off | Inbound Lead Generation and Agentforce Engagement | Passes eligible leads to email nurturing when a visitor does not book a meeting. | Agentforce | **No.** Inbound leads must complete IMT's qualification process before outreach. `server/gate.ts`, `server/funnels.ts`. | **Medium.** A suggested follow-up after qualification would help. | M | [Agent hand-off requirements](https://help.salesforce.com/s/articleView?id=sales.sales_agent_lead_generation_considerations.htm&language=en_US&type=5) |
| Agentforce Qualification | EPU with Einstein for Sales · Lead, Contact and Person Account | Evaluates a prospect using an email or web conversation. | Agentforce | **Partly.** IMT checks companies against published evidence rules. It does not conduct an interactive qualification interview. `server/quick-decision.ts`, `src/CheckCompany.tsx`. | **High.** Can identify missing answers for human review. | M | [Agentforce Qualification](https://help.salesforce.com/s/articleView?id=sales.sales_agent_qual_overview.htm&language=en_US&type=5) |
| Qualification summary and rating | EPU with Einstein for Sales | Produces a rating, explanation and recommended sales action following qualification. | Agentforce | **Yes.** IMT provides fit scores, evidence, reasons, human decisions and next actions. The assessment uses a different evidence base. `src/CompanyQualification.tsx`, `shared/flow.ts`. | **High.** Already central to IMT. | S | [Qualification summaries](https://help.salesforce.com/s/articleView?id=sales.sales_agents_qualify_your_leads.htm&language=en_US&type=5) |
| Agentforce Engagement, formerly SDR | EPU with relevant Sales AI or Engagement licence | Handles initial sales email, follow-up, replies and meeting requests. | Agentforce | **Partly.** AI drafts, sequences, reply analysis and meeting links exist across separate features. `server/compose.ts`, `server/funnels.ts`, `server/reply-intelligence.ts`. | **High.** A joined-up, human-approved workflow would save time. | L | [Engagement overview](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_intro.htm&language=en_US&type=5) |
| Assign a prospect to an agent | Agentforce Engagement · Lead, Contact and Person Account | Starts an agent's work manually or through rules without changing the underlying record owner. | Agentforce | **Partly.** IMT has sequence enrolment and human ownership. No independent agent assignment. `server/funnels.ts`, `server/assign.ts`. | **Medium.** Makes follow-up responsibility clearer. | M | [Engagement assignment](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_auto_actions.htm&language=en_US&type=5) |
| Initial outreach generation | Agentforce Engagement | Writes an individual first email using the prospect record. | Agentforce | **Yes.** AI-generated individual and batch drafts are available. `server/compose.ts`, `src/BulkEmailDrafts.tsx`. | **High.** Existing feature could be exposed through chat. | S | [Engagement process](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Follow-up generation | Agentforce Engagement | Generates follow-ups according to timing and attempt limits. | Agentforce | **Partly.** IMT provides AI-assisted sequences and scheduled messages. It lacks a conversational agent that prepares each follow-up from new context. `server/funnels.ts`. | **High.** Improves relevance while keeping approval. | M | [Engagement process](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Product questions and answers | Agentforce Engagement · Product Q&A subagent | Uses approved product knowledge to answer prospect questions. | Agentforce | **Partly.** IMT stores training material and suggests replies. A dedicated product-answer action with required supporting evidence is missing. `server/reply-intelligence.ts`, `server/mailbox.ts`. | **High.** Reduces incorrect product claims. | M | [Engagement actions](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Meeting response | Agentforce Engagement | Recognises meeting interest and prepares a response with a calendar link. | Agentforce | **Partly.** IMT has booking links, reply classification and Sales scheduling. No dedicated meeting-response agent action. `server/reply-intelligence.ts`, `server/sales.ts`. | **High.** Helps convert positive replies into calls. | M | [Meeting actions](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Opt-out handling | Agentforce Engagement | Recognises an opt-out and stops prospect outreach. | Agentforce | **Yes.** IMT has unsubscribe links, suppression, reply detection and sequence stops. `server/reply-intelligence.ts`, `server/mailbox.ts`, `server/funnels.ts`. | **High.** Existing safeguards must remain. | S | [Manage Opt-Out](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Send as seller | Agentforce Engagement | Sends using the record owner's connected email account and signature. | Agentforce | **Partly.** IMT prefers a matching brand mailbox belonging to the sender, then eligible shared mailboxes. `server/mailbox-pick.ts`. | **Medium.** Existing brand and mailbox controls already cover much of this. | S | [Send as Seller](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Review before sending | Agentforce Engagement | Places generated emails into an approval queue for review and editing. | Agentforce | **Partly.** IMT provides individual and batch draft review. It lacks a unified approval queue across agent-generated follow-ups and replies. `src/BulkEmailDrafts.tsx`, `server/compose.ts`. | **High.** Strong fit with IMT's approval policy. | M | [Review agent emails](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_work_with.htm&language=en_US&type=5) |
| Engagement Control Center | Agentforce Engagement | Lets sellers and managers monitor agent email activity and pending work. | Agentforce | **Partly.** IMT provides inbox, sequence reporting, activity history and AI cost controls in separate places. `server/inbox.ts`, `server/funnels.ts`, `server/assistant/metering.ts`. | **Medium.** Important as assistant actions grow. | M | [Work with Engagement](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_work_with.htm&language=en_US&type=5) |

### Agentforce Engagement subagents and actions

Salesforce's current documentation calls these **subagents**. Older configurations use different topics and action names.

| Salesforce subagent | Main actions | IMT opportunity |
|---|---|---|
| Initial Outreach | Retrieve record details | Prepare an evidence-backed first email. |
| Follow-up Outreach | Retrieve record details and calendar link | Prepare a follow-up using approved context. |
| Product Q&A | Answer through knowledge and retrieve record details | Draft an answer with a supporting training source. |
| Meeting Response | Retrieve record details and calendar link | Prepare a meeting invitation. |
| Generic Response | Retrieve record details and calendar link | Draft a safe reply or refer the question to a person. |
| Manage Opt-Out | Opt out the target | Retain IMT's existing suppression controls. |

Source: [Engagement Agent Subagents, Actions, and Prompt Templates](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5).

This is a useful model for dividing IMT's assistant capabilities into narrow, understandable actions.

---

## 1.8 Lead summaries, assistant actions and Atlas Reasoning Engine

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Einstein lead summary | Enterprise and Unlimited with AF Sales or eligible Agentforce 1 Sales | Generates a concise summary directly on a lead record. | Einstein | **Partly.** IMT shows company DNA, check summaries, activity and next steps. A single business-development briefing remains useful. `src/LeadInsight.tsx`, `src/CompanyDna.tsx`. | **High.** Helps someone understand a company quickly. | M | [AI record summaries](https://help.salesforce.com/s/articleView?id=sales.sales_core_einstein_summary.htm&language=en_US&type=5) |
| Summarize Record action | Agentforce Employee Agent · Foundations or eligible editions and permissions | Generates a record summary from a conversation using a prompt template. | Agentforce | **Yes.** Ask IMT can explain a company using safe fields, its current check and next action. `server/assistant/tools.ts`, `server/assistant/projections.ts`. | **High.** Expand safe context where useful. | S | [Summarize Record](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_generative_ai_sales_summaries_setup.htm&language=en_US&type=5) |
| Query Records | Agentforce Platform · Foundations or eligible editions | Retrieves records matching a natural-language request. | Agentforce | **Partly.** `find_companies` supports words, stage, ownership and calls due. Most advanced company filters remain unavailable in chat. `server/assistant/tools.ts`. | **High.** Makes prospecting easier for nontechnical users. | M | [Query Records](https://help.salesforce.com/s/articleView?id=sf.copilot_actions_ref_query_records.htm&language=en_US) |
| Update Record | Agentforce Platform · Foundations or eligible editions | Extracts proposed field changes and offers confirmation, editing or cancellation. | Agentforce | **Partly.** Confirmed assignment exists. General company field edits through chat are unavailable. `server/assistant/actions.ts`, `src/assistant/ActionCard.tsx`. | **High.** The existing confirmation mechanism can be reused. | M | [Update Record](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_update_record.htm&language=en_US) |
| Research through conversation | Agentforce Sales · Account | Uses a research action to answer new business questions. | Agentforce | **Partly.** Ask IMT can explain stored evidence. It cannot request a new website search or research pass. `server/assistant/tools.ts`, `server/web-search.ts`. | **High.** Removes several manual steps. | M | [Research Account action](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_research_account.htm&language=en_US&type=5) |
| Recommended next actions | Agentforce Account Management | Uses available account information to suggest the next useful action. | Agentforce | **Yes.** IMT determines next steps from stage, owner, current role and qualification. `shared/flow.ts`, `server/assistant/projections.ts`. | **High.** Add reasons and supporting dates. | S | [Account Management](https://help.salesforce.com/s/articleView?id=sales.account_mgmt_overview.htm&language=en_US&type=5) |
| Atlas Reasoning Engine | Agentforce Platform · EPU and Developer, add-ons depend on agent | Interprets a request, selects relevant instructions and actions, and uses results to continue the task. | Agentforce | **Partly.** IMT runs a controlled AI tool loop with role checks and fixed tools. Its skill is selected from page context before the turn. `server/assistant/skills.ts`, `server/assistant/turn.ts`. | **High.** Better multi-step assistance would reduce navigation. | L | [How agents work](https://help.salesforce.com/s/articleView?id=ai.agent_builder_reasoning_engine.htm&language=en_US&type=5) |
| Subagents and action permissions | Agentforce Builder | Divides work into specialised areas with defined instructions and allowed actions. | Agentforce | **Partly.** IMT has three built-in skills with role-based tool access. Managers cannot yet configure their own capabilities. `server/assistant/skills.ts`, `server/assistant/tools.ts`. | **High.** A safe way to extend the assistant. | M | [Agent reasoning](https://help.salesforce.com/s/articleView?id=ai.agent_builder_reasoning_engine.htm&language=en_US&type=5) |
| Multi-step prospecting assistance | Agentforce Prospecting and Employee Agent | Combines research, selection, record preparation and follow-up actions. | Agentforce | **Partly.** IMT has the individual discovery, research, import and assignment functions. Assistant tools do not yet connect most of them. `server/assistant/tools.ts`, `docs/plans/imt-v2/assistant-roadmap.md`. | **High.** The main opportunity for Ask IMT. | L | [Prospecting workflow](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_how_it_works.htm&language=en_US&type=5) |

### IMT assistant capabilities confirmed in code

The assistant currently exposes four tools.

| Current tool | What it can do |
|---|---|
| `get_my_day` | Read the person's priority queues. |
| `find_companies` | Find companies using the supported search conditions. |
| `get_company` | Retrieve a safe company summary and qualification information. |
| `propose_assignment` | Prepare an assignment card for a Manager to confirm. |

Source: `server/assistant/tools.ts`.

The current assignment mechanism is a strong foundation for later actions.

- A Manager requests a proposed assignment.
- The assistant prepares a card.
- The card shows the proposed changes.
- A person confirms or cancels.
- The server checks access, ownership and current state again.
- The card expires after 15 minutes and can apply only once.

The assistant already limits AI spending, tool calls and record exposure. Its current privacy rules exclude many sensitive fields from model requests.

The roadmap identifies company discovery, imports, duplicate checking and contact actions as future work. These should be treated as planned features until implemented.

Evidence: `server/assistant/actions.ts`, `server/assistant/access.ts`, `server/assistant/projections.ts`, `server/assistant/budget.ts`, `docs/guides/assistant/user-guide.md` and `docs/plans/imt-v2/assistant-roadmap.md`.

---

# 2. Not relevant to IMT

These Salesforce capabilities have limited value for IMT's current small-team business-development workflow.

| Feature | Why it is not a priority |
|---|---|
| Person Accounts | IMT primarily sells to businesses and already stores people against companies. |
| Full enterprise territory hierarchy | Simple rules for country, industry and service would cover most current needs. |
| Salesforce Maps Territory Planning | Geographic territory modelling would add substantial complexity for a small team. |
| Separate marketing prospect and CRM databases | IMT already works from a shared company record. |
| Full Data 360 implementation | The infrastructure and administration exceed current requirements. |
| Global predictive lead scoring | IMT's project-specific qualification criteria are more useful at present. |
| Autonomous qualification decisions | IMT requires a person to decide whether a checked company qualifies. |
| Autonomous prospect outreach | IMT requires qualification and controlled human approval. |
| Automatic creation of vendor-sourced contacts | Personal data requires appropriate source, access and erasure controls. |
| Consumer-focused predictive marketing models | IMT's primary use is targeted business development. |
| Public customer-service agent | The current product has no customer support department workflow. |
| Large-scale marketing journey builder | A small set of controlled follow-up conditions would cover the most useful cases. |
| Automatic conversion from a marketing journey | A marketing interaction alone should never qualify a company. |
| Opportunity creation for every qualified lead | Many suitable companies have no active deal yet. |
| Full no-code agent builder | A curated set of assistant skills is more manageable for IMT's current users. |
| Recorded-call intelligence infrastructure | It would introduce additional recording, privacy, storage and processing requirements. |

---

# 3. Not confirmed

The following points could not be established confidently enough to treat as confirmed capabilities or commercial terms.

| Item | What was found |
|---|---|
| A single built-in round-robin switch for all Salesforce Sales customers | Salesforce documents a formula-based approach. Account Engagement separately supports group rotation. I found no basis for claiming universal one-click round robin. [Round-robin configuration](https://help.salesforce.com/s/articleView?id=essentials_round_robin_lead_assignment.htm&language=en_US&type=5) |
| Automatic lead territory assignment through standard account territory rules | Salesforce documents manual lead territory assignment, bulk imports and Salesforce Maps Territory Planning. The documented account assignment rules do not establish equivalent automatic lead behaviour. [Territory assignment](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_features_core_territory_management_leads.htm&language=en_US&release=240&type=5) |
| Prospecting Center's actual retirement status in every organisation | Official Help schedules retirement for April 2026. I did not verify individual customer deployments or a final retirement completion notice. [Retirement notice](https://help.salesforce.com/s/articleView?id=sales.pc_find_your_next_customer.htm&language=en_US&type=5) |
| A current native Salesforce replacement for every Prospecting Center intent feature | Agentforce Prospecting and Sales Workspace cover several related tasks. I could not confirm an equivalent standard replacement for the entire earlier intent-scoring system. |
| Commercial buyer intent data included in standard Sales editions | Salesforce marketplace integrations are confirmed. Their inclusion in ordinary Sales subscriptions was not established. [Bombora listing](https://appexchange.salesforce.com/appxListingDetail?listingId=a0N3A00000EOCfTUAX) |
| Unlimited free lead and account enrichment | Salesforce supports connected datasets and vendors. I found no evidence of unrestricted free enrichment for all Sales customers. [Data 360 overview](https://help.salesforce.com/s/articleView?id=data.c360_a_data_cloud.htm&language=en_US&type=5) |
| Exact Einstein Lead Scoring entitlement for every current contract | One official page describes inclusion in Performance and Unlimited, while another describes additional cost across EPU. [Scoring overview](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_lead_insights.htm&language=en_US&type=5) · [Scoring operation](https://help.salesforce.com/s/articleView?id=ai.einstein_sales_els_how_it_works.htm&language=en_US&type=5) |
| One definitive Agentforce Engagement licence name | Current documentation refers to Einstein for Sales, the Agentforce Engagement add-on and the earlier Lead Nurturing add-on on different pages. Exact entitlement depends on the customer's contract. [Overview](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_intro.htm&language=en_US&type=5) · [Actions](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| A separate current SDR agent alongside Lead Nurturing and Engagement | Official documentation describes successive renames. I found no reason to count these as three independent current products. |
| A universal public-web prospecting agent that discovers any company from a plain-English request | Agentforce Prospecting documents target accounts, reports, CRM data and connected vendors. Unrestricted public-web company discovery equivalent to IMT's existing Tavily workflow was not confirmed. |
| Guaranteed support for arbitrary custom fields in Agentforce Prospecting record creation | The current record creation documentation describes fixed mappings and limitations. [Prospecting record creation](https://help.salesforce.com/s/articleView?id=sales.sales_agent_prospecting_record_creation.htm&language=en_US&type=5) |
| General autonomous import and duplicate merging through the standard Employee Agent | Record querying and updating are documented. I did not confirm a standard end-to-end import and merge action for ordinary users. |
| All Marketing Cloud Next scoring features in every Growth and Advanced configuration | The scoring documentation refers to supported editions without consistently displaying the complete entitlement on each feature page. [Marketing scoring](https://help.salesforce.com/s/articleView?id=mktg.mktg_data_scoring_parent.htm&language=en_US&type=5) |

---

# 4. Top 10 ideas for IMT

These are ranked across both categories. The numbers indicate overall priority.

## CRM improvements

### 1. Give every company a clear priority

**Value: High · Size: M**

Add separate indicators to the company list.

| Indicator | Meaning |
|---|---|
| Fit | How closely the company matches published rules. |
| Interest | What the company has done to show interest. |
| Urgency | Whether someone needs to act soon. |
| Next action | What the responsible person should do. |

Suggested examples of the resulting display:

| Company | Fit | Interest | Why now | Next action |
|---|---:|---|---|---|
| Example A | 86 | High | Requested a demonstration today | Check inquiry |
| Example B | 91 | Unknown | No contact attempted | Prepare first email |
| Example C | 74 | High | Asked about pricing | Review reply |
| Example D | 82 | Low | No response after follow-up | Review next step |

These are illustrative records.

Use existing events first. Give greater weight to explicit inquiries, human replies, meeting requests and recent buying signals. Treat email opens as weak evidence because automated mail systems can trigger them.

An interest indicator must never change the company's qualification decision.

**Reuse:** `server/analytics.ts`, `server/calls.ts`, `server/intake.ts`, `server/funnel-opens.ts`, `shared/flow.ts`.

### 2. Add configurable assignment rules

**Value: High · Size: M**

Give Managers a simple list of rules evaluated from top to bottom.

| Order | When | Assign to |
|---:|---|---|
| 1 | Existing company submits another inquiry | Current eligible owner |
| 2 | Campaign has a nominated BDA | Campaign BDA |
| 3 | Country is Germany | German-speaking team |
| 4 | Service is website development | Website team |
| 5 | Everything else | Available BDA with the fewest waiting checks |

The Manager should be able to preview the result against existing companies before activating a rule.

Add a fallback when a person is unavailable or loses access. Every assignment must remain within the project's existing membership rules.

**Reuse:** `server/assign.ts`, `server/assign-even.ts`, `server/campaign-form.ts`, `src/AssignDialog.tsx`.

### 3. Build a duplicate review and merge screen

**Value: High · Size: L**

Show likely duplicates together with the reason they matched.

Potential comparisons include:

- Identical website domains.
- Similar company names in the same country.
- Shared business email addresses.
- Matching phone numbers.
- Similar names with different legal suffixes.
- A new inquiry matching an existing company or contact.

Provide three choices.

1. **Same company — review merge**
2. **Different companies**
3. **Decide later**

A merge preview should identify the surviving field values, contacts, ownership, research, calls, emails, submissions and deal history.

Keep matches within the project. Never merge automatically. Preserve all suppression records and historical evidence.

**Reuse:** `server/lead-import.ts`, `server/field-history.ts`, `server/campaign-form.ts`, `server/handoff.ts`.

### 4. Create an inbound inquiry queue with escalation

**Value: High · Size: M**

Extend the existing inbound priority mechanism.

Show four groups.

- **New inquiries**
- **Inquiries waiting for a check**
- **Overdue inquiries**
- **Companies that contacted us again**

Use the current four-working-hour overdue marker as the starting point.

Notify the current eligible owner when an existing company submits another inquiry. Notify the Manager when the inquiry remains unattended. Keep the actual reassignment subject to approval.

Add a report showing average and median time to ownership, first check and first permitted response by source.

**Reuse:** `server/intake.ts`, `shared/intake.ts`, `server/notifications.ts`, `server/campaign-form.ts`.

### 6. Save and share company lists

**Value: High · Size: S–M**

Let people save their current filters under a clear name.

Examples:

- My high-fit companies.
- Inquiries waiting more than four working hours.
- Qualified companies with no email.
- Companies with a new buying signal.
- Companies missing a decision-maker.
- Previous customers with new opportunities.

Managers can share useful views with their project team. Each view must respect the viewer's actual permissions.

**Reuse:** `src/Leads.tsx`, `src/LeadFilters.tsx`, `server/lead-filters.ts`.

### 9. Measure whether qualification scores predict business results

**Value: High · Size: M**

Add a report called **Do our checks find good customers?**

Show results by project, training version, score band, service, source and time period.

Useful measures include:

- Human qualification rate.
- Reply rate.
- Positive reply rate.
- Meeting booking rate.
- Win rate.
- Revenue per qualified company.
- Number of companies behind each percentage.

Highlight small samples and distinguish recent companies that have not yet had enough time to convert.

Managers should use this report to review suggested training improvements. Publishing rules remains a separate human decision.

**Reuse:** `server/analytics.ts`, `server/scorecard.ts`, `server/rule-suggestions.ts`, `docs/guides/phase-5/user-guide.md`.

---

## AI assistant improvements

### 5. Add “Find companies for me” to Ask IMT

**Value: High · Size: M–L**

A BDA could enter:

> Find manufacturers in Germany that appear to need help automating manual order processing.

The assistant should:

1. Read the project's approved services and criteria.
2. Prepare search queries.
3. Show the locations, search terms and estimated cost.
4. Wait for confirmation before starting paid searches.
5. Return likely companies with source links and supporting quotations.
6. Flag companies already in the project.
7. Let the user select the records to import.
8. Show the final import count and ask for confirmation.

IMT already has much of the underlying functionality. The work is mainly connecting it safely to the assistant and adding previews.

**Reuse:** `server/discovery.ts`, `server/discovery-plan.ts`, `server/discovery-screen.ts`, `server/assistant/actions.ts`.

### 7. Add “Why should I contact this company now?”

**Value: High · Size: M**

Produce a short business-development briefing for one company.

An illustrative response:

> **Why it fits**  
> The company meets four of five published rules.
>
> **Why now**  
> A recent public announcement describes a new facility.
>
> **What is missing**  
> The purchasing decision-maker has not been verified.
>
> **Recommended next step**  
> Check the company's procurement page before preparing an email.

Each factual statement should refer to an available source, event or stored decision.

Use the existing assistant privacy rules. Private correspondence and personal details should remain outside model requests unless a separately approved design changes that boundary.

**Reuse:** `server/assistant/projections.ts`, `server/dna-refresh.ts`, `server/signals.ts`, `shared/flow.ts`.

### 8. Let the assistant prepare research and enrichment updates

**Value: High · Size: M**

A user could ask:

> Check these 12 companies for missing websites and employee counts.

The assistant should prepare a research request showing:

- Companies included.
- Fields to investigate.
- Expected search and AI cost.
- Existing values that will be protected.

After confirmation, research runs through the existing guarded research functions.

Present results with a clear comparison.

| Field | Current value | Suggested value | Evidence |
|---|---|---|---|
| Website | Missing | Verified website | Company homepage |
| Employee count | 50 | 85 | Company careers page |
| Industry | Missing | Industrial equipment | Company description |

The user selects the changes to approve. Preserve existing provenance rules and never overwrite protected human edits.

**Reuse:** `server/enrich.ts`, `server/lead-research.ts`, `server/field-history.ts`, `server/assistant/actions.ts`.

### 10. Build a human-approved follow-up assistant

**Value: High · Size: M–L**

Bring email drafting, reply assistance and follow-up recommendations into Ask IMT.

Useful requests include:

- “Prepare a first email for this qualified company.”
- “Draft a follow-up using the latest verified company news.”
- “Prepare a reply to the product question using our approved material.”
- “Prepare a meeting invitation.”
- “Show me the qualified companies that need a follow-up today.”

The result should be an editable proposal with evidence, recipient eligibility and the intended mailbox.

The assistant should never send a message itself. The person approves the final email through the existing sending workflow.

All qualification, brand, consent, suppression, mailbox, recipient-limit and role checks must continue to apply.

**Reuse:** `server/compose.ts`, `server/reply-intelligence.ts`, `server/mailbox-pick.ts`, `server/gate.ts`, `src/BulkEmailDrafts.tsx`.

---

# Recommended implementation order

| Order | Delivery | Size | Main benefit |
|---:|---|---|---|
| 1 | Fit, interest and urgency indicators | M | Better daily prioritisation |
| 2 | Configurable assignment rules | M | Less manual routing |
| 3 | Duplicate review and safe merging | L | Cleaner company data |
| 4 | Inbound queue and escalation | M | Faster response to inquiries |
| 5 | Find companies through Ask IMT | M–L | Faster prospect discovery |
| 6 | Saved and shared lists | S–M | Less repeated filtering |
| 7 | Company briefing with reasons to act | M | Better preparation |
| 8 | Confirmed research and enrichment | M | Less manual data entry |
| 9 | Qualification outcome reporting | M | Better training decisions |
| 10 | Confirmed follow-up assistant | M–L | Faster, more relevant outreach |

## Final assessment

IMT's strongest opportunity is to connect the capabilities it already has.

Salesforce provides useful examples of configurable assignment, behavioural scoring, duplicate resolution, prospect recommendations and conversational actions. IMT already has a particularly valuable combination of verified research, project-specific qualification, company history and human-controlled outreach.

The ideal IMT experience would let a BDA open the application each morning and immediately understand:

- Which companies deserve attention.
- Why they deserve attention today.
- What evidence supports the recommendation.
- What information is missing.
- Who owns the next action.
- What the assistant can prepare for approval.

That would address the most valuable Salesforce gaps while keeping IMT understandable for small teams.