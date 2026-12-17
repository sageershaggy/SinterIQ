# Salesforce comparison — Email, templates and sales engagement

**Research date:** 18 December 2026  
**IMT revision reviewed:** `242672f`  
**Scope:** Sales Cloud, Sales Engagement, Marketing Cloud Account Engagement, Marketing Cloud Engagement, Marketing Cloud Next, Einstein and Agentforce.

## Executive summary

IMT already has much of the email functionality a small business-development team needs. Its strongest capabilities are evidence-based drafting, qualification controls, brand-specific mailboxes, recipient limits, scheduled sequences, reply handling and human review.

The biggest opportunities are **better follow-up management, smarter reply handling, reusable AI instructions and bringing the existing email tools into Ask IMT.**

| Area | IMT position |
|---|---|
| Email templates and composition | Strong foundation. Missing template governance, sharing and version management. |
| Email delivery and safety | Strong. Several protections are particularly well suited to small-team outreach. |
| Email tracking | Basic. Follow-up opens and replies are tracked, but link clicks are missing. |
| Gmail and Outlook | Limited. SMTP and IMAP are supported without native integrations. |
| Sequences | Good foundation. Missing conditional paths, individual pauses and manual email tasks. |
| Reply intelligence | Good foundation. AI classification, suggested replies and automatic out-of-office handling already exist. |
| Generative email drafting | Strong. Individual drafting, rewriting, batch drafts and sequence generation exist. |
| AI assistant | Significant gap. Ask IMT cannot yet use the existing email drafting and reply tools. |
| Autonomous sales agents | Appropriate to exclude autonomous sending. Adopt their preparation, monitoring and review features. |

**Important finding:** IMT recognises unsubscribe requests in incoming messages, but automatic recognition and durable suppression appear to be separate operations. This deserves attention before adding more automation.

---

# 1. Feature comparison

## Reading the tables

**IMT status**

- **Yes** — IMT has a working equivalent.
- **Partly** — IMT covers some of the workflow.
- **No** — I found no equivalent after checking the relevant guides, server code, shared types and interface.

**Size** estimates the remaining work for IMT. S means a small change, M means several connected changes, and L means substantial new infrastructure or integration. A dash means the main capability already exists.

**Salesforce licence abbreviations**

| Abbreviation | Meaning |
|---|---|
| Core | Essentials, Professional, Enterprise, Performance, Unlimited and Developer, where listed by Salesforce |
| SE | Sales Engagement, included in Performance, Unlimited and Einstein 1 Sales, paid in Professional and Enterprise |
| EAC | Einstein Activity Capture. Standard is available in Starter, Pro Suite, Professional and Enterprise, with additional capabilities through paid licences |
| AE | Marketing Cloud Account Engagement |
| MCE | Marketing Cloud Engagement |
| MCN | Marketing Cloud Next, generally Growth or Advanced with Enterprise or Unlimited |
| E/P/U | Enterprise, Performance and Unlimited |
| EFS | Einstein for Sales add-on |
| AFE | Agentforce Engagement add-on |

Salesforce's feature documentation sometimes lists different licences for setup, individual actions and complete agents. The tables preserve those distinctions where they matter.

**IMT evidence:** File names ending in `.ts` refer to `server/` unless another folder is shown. `.tsx` files refer to `src/`. Guide references refer to `docs/guides/`.

## 1.1 Product names and recent changes

| Earlier name | Current name | Relevant change |
|---|---|---|
| High Velocity Sales | Sales Engagement | Same product family for cadences and sales work queues. [Release notes](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_se.htm&language=en_US&release=240&type=5) |
| Pardot | Marketing Cloud Account Engagement | B2B marketing automation and prospect nurturing. [Trailhead](https://trailhead.salesforce.com/content/learn/modules/salesforce-marketing-cloud-quick-look/discover-salesforce-marketing-solutions) |
| ExactTarget | Marketing Cloud Engagement | Email Studio, Journey Builder and subscriber management. [Trailhead](https://trailhead.salesforce.com/content/learn/modules/salesforce-marketing-cloud-quick-look/discover-salesforce-marketing-solutions) |
| Einstein Copilot for Salesforce | Agentforce / Agentforce (Default) | Salesforce's embedded AI assistant. [Release notes](https://help.salesforce.com/s/articleView?id=release-notes.rn_einstein_copilot.htm&language=en_US&release=252&type=5) |
| Agentforce SDR | Agentforce Lead Nurturing, now Agentforce Engagement | The email outreach agent was renamed again in Winter ’27. [Winter ’27 release notes](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents_sdr.htm&language=en_US&release=264&type=5) |
| Agent topics | Subagents | Salesforce changed the terminology in April 2026. [Atlas reasoning engine](https://help.salesforce.com/s/articleView?id=ai.agent_builder_reasoning_engine.htm&language=en_US&type=5) |

Recent changes relevant to this comparison include Winter ’26 email threading and contact suggestions, Spring ’26 post-meeting drafting and email insight reporting, Summer ’26 browser engagement notifications, and Winter ’27 finer control over agent email approvals. The relevant sources appear below.

---

## 1.2 Email templates and composition

Salesforce officially distinguishes three template types. Enhanced Letterheads and Enhanced Folders are separate capabilities within Lightning templates.

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Classic text templates | Sales Cloud, `EmailTemplate`, all editions | Saves reusable plain-text emails. | CRM | **Yes** — `email-templates.ts`, `workspace.ts` | High — suitable for introductions | — | [Classic templates](https://help.salesforce.com/s/articleView?id=email_templates_classic_types.htm&language=en_US&type=5) |
| Classic HTML and custom templates | Sales Cloud, `EmailTemplate`, except Personal | Creates formatted emails with HTML or a letterhead. | CRM | **Yes** — `email-html.ts`, `email-blocks.ts`, `RichEmailEditor.tsx` | High — consistent follow-ups | — | [Classic template types](https://help.salesforce.com/s/articleView?id=email_templates_classic_types.htm&language=en_US&type=5) |
| Visualforce email templates | Sales Cloud, `EmailTemplate`, except Personal | Uses programmed templates to produce complex dynamic content. | CRM | **No** — `email-blocks.ts` uses controlled content types | Low — unnecessary complexity | L | [Visualforce templates](https://help.salesforce.com/s/articleView?id=email_templates_classic_types.htm&language=en_US&type=5) |
| Lightning email templates | Sales Cloud, `EmailTemplate`, Core | Creates and inserts reusable templates through the email composer. | CRM | **Yes** — `workspace.ts:168–235`, `EmailComposer.tsx` | High — saves writing time | — | [Lightning templates](https://help.salesforce.com/s/articleView?id=sales.email_templates_lightning_parent.htm&language=en_US&type=5) |
| Email Template Builder | Sales Cloud, Professional through Developer, AE | Builds emails visually from components. | CRM | **Partly** — `email-blocks.ts`, `EmailComposer.tsx` support designed content but lack a comparable template design environment | Medium — easier branded layouts | M | [Template comparison](https://help.salesforce.com/s/articleView?id=sales.email_templates_three_types.htm&language=en_US&type=5) |
| Enhanced Letterheads | Sales Cloud, Core | Reuses a standard header, footer, logo and company details across templates. | CRM | **Partly** — `email-blocks.ts:496–558`, `brands.ts`, `outreach.ts` provide common presentation and sender details | High — prevents brand mistakes | M | [Enhanced Letterheads](https://help.salesforce.com/s/articleView?id=sales.email_templates_lightning_parent.htm&language=en_US&type=5) |
| Merge fields | Sales Cloud, `EmailTemplate`, Core | Inserts data from recipient, sender and related records. | CRM | **Yes** — `email-blocks.ts:73–94` defines 18 fields including qualification, signals and booking links | High — personalisation | — | [Merge fields](https://help.salesforce.com/s/articleView?id=sales.access_sharing_merge_fields.htm&language=en_US&type=5) |
| HML and SML merge languages | Sales Cloud, all editions | HML supports modern templates, while SML supports older templates. | CRM | **Yes** for the purpose — `email-blocks.ts:237–260` supports controlled placeholders and fallback values | Medium — reliable substitution | — | [Merge languages](https://help.salesforce.com/s/articleView?id=difference_hml_sml_merge_languages.htm&language=en_US&type=5) |
| Related-record templates | Sales Cloud, `EmailTemplate`, Core | Restricts available templates to suitable record types. | CRM | **Partly** — template categories exist in `email-templates.ts`, but there is no comparable brand, stage or service eligibility system | High — avoids unsuitable messages | M | [Related records](https://help.salesforce.com/s/articleView?id=sales.access_sharing_merge_fields.htm&language=en_US&type=5) |
| Private and shared templates | Sales Cloud, `EmailTemplate`, Core | People can keep personal templates or publish them for others. | CRM | **Partly** — `workspace.ts` has project templates and private drafts, but no private reusable template library | Medium — supports individual working styles | S | [Public and private templates](https://help.salesforce.com/s/articleView?id=sf.email_templates_use_public_lex.htm&language=en_US&type=5) |
| Template folders and inherited sharing | Sales Cloud, `Folder`, Professional through Developer | Groups templates into folders with inherited access. | CRM | **No** — `workspace.ts:168–235` stores a flat project library with categories | High — improves access and organisation | M | [Folder sharing](https://help.salesforce.com/s/articleView?id=sf.template_folder_create_share_considerations.htm&language=en_US&type=5) |
| Template management permissions | Sales Cloud, Core | Separates permission to use templates from permission to maintain public templates. | CRM | **Partly** — project and role access exist, but `workspace.ts` lacks a full publishing and editorial workflow | High — protects approved wording | M | [Template permissions](https://help.salesforce.com/s/articleView?id=sf.email_templates_use_public_lex.htm&language=en_US&type=5) |
| Attachments on individual emails | Sales Cloud, Salesforce Files | Attaches documents and other files to outgoing email. | CRM | **Yes** — `email-files.ts`, `EmailComposer.tsx:500–523`, `email.ts` | High — proposals and supporting documents | — | [Email attachments](https://help.salesforce.com/s/articleView?id=000385326&language=en_US&type=1) |
| Attachments saved with templates | Sales Cloud, `EmailTemplate` and Files | Automatically includes a saved attachment when a template is selected. | CRM | **Partly** — `workspace.ts:194–235` preserves template images, but ordinary attachment IDs are absent from the template schema | Medium — reusable brochures | S | [Template attachments](https://help.salesforce.com/s/articleView?id=000385326&language=en_US&type=1) |
| Enhanced Email | Sales Cloud, `EmailMessage` and `Task` | Stores sent emails as structured records for history and reporting. | CRM | **Yes** — `outreach.ts`, `mailbox.ts`, `EmailHistory.tsx` retain sent and incoming records | High — complete contact history | — | [Enhanced Email](https://help.salesforce.com/s/articleView?id=sales.emailadmin_enhanced_email_overview.htm&language=en_US&type=5) |
| Email conversation threads | Sales Cloud, `EmailMessage`, EAC with activity sync | Groups related messages on the activity timeline. | CRM | **Partly** — `email.ts:427–428`, `compose.ts:425–439`, `Inbox.tsx` support replies and references, but scheduled sequence threading is limited | High — easier conversation review | M | [Winter ’26 EAC changes](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_productivity_einstein_activity_capture.htm&language=en_US&release=258&type=5) |

### What IMT should take from this

The most useful improvement is a small template library with brand, purpose, owner, approval status and revision history.

IMT already has good controls over unresolved merge fields. Keep those controls even if more fields become available.

---

## 1.3 Sending, scheduling, deliverability and unsubscribe

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| List Email | Sales Cloud, `ListEmail`, Core | Sends personalised copies to selected leads, contacts or campaign members. | CRM | **Partly** — `BulkEmailDrafts.tsx` supports individual review and `funnels.ts` supports batch enrolment | Medium — useful for controlled campaigns | M | [List Email](https://help.salesforce.com/s/articleView?id=sales.email_list_email.htm&language=en_US&type=5) |
| Classic mass email | Sales Cloud, Professional through Unlimited | Sends a template to recipients selected from a list view. | CRM | **Partly** — `funnels.ts` can deliver to an approved audience, without unrestricted mass sending | Low — limited fit for IMT | M | [Mass email](https://help.salesforce.com/s/articleView?id=email_mass.htm&language=en_US&type=5) |
| Daily sending allocation | Sales Cloud, `ListEmail` | Limits daily recipients and the size of list selections. | CRM | **Yes** — `sending-policy.ts`, `daily-progress.ts`, `outreach.ts` enforce mailbox and recipient limits | High — protects sender reputation | — | [List email limits](https://help.salesforce.com/s/articleView?id=sf.limitations_email_list_email.htm&language=en_US&type=5) |
| Send Later for individual email | Sales Cloud, Scheduled Emails, Professional through Unlimited, SE Basic or Inbox permission | Schedules a single email and lets the sender edit or cancel it before delivery. | CRM | **Partly** — `EmailComposer.tsx:1100–1114` schedules follow-ups, but a standalone introduction lacks equivalent scheduling | High — useful across time zones | M | [Send Later](https://help.salesforce.com/s/articleView?id=sf.email_schedule_send_later.htm&language=en_US&type=5) |
| Send Later for list email | Sales Cloud, `ListEmail`, SE Basic or Inbox permission | Schedules and reschedules a group email. | CRM | **Partly** — `funnels.ts` and `shared/schedule.ts` support delayed first steps and later steps | Medium — most needs already covered | M | [Schedule list email](https://help.salesforce.com/s/articleView?id=sf.email_schedule_send_later_list_email.htm&language=en_US&type=5) |
| Send through Gmail or Microsoft 365 | Sales Cloud, Core | Sends from Salesforce using a connected external email account. | CRM | **Partly** — `email.ts`, `mailboxes.ts` use SMTP, without native Google or Microsoft account connections | High — easier mailbox setup | L | [External email services](https://help.salesforce.com/s/articleView?id=email_enable_send_through_external.htm&language=en_US&type=5) |
| Deliverability settings | Salesforce platform, all except Database | Limits which types of outgoing email an organisation can send. | CRM | **Partly** — `sending-policy.ts`, `mailboxes.ts` and `funnels.ts` have multiple controls, but no comparable workspace-wide delivery mode | High — useful emergency control | S | [Deliverability settings](https://help.salesforce.com/s/articleView?id=emailadmin_deliverability.htm&language=en_US&type=0) |
| Email domain verification | Salesforce platform | Requires verification of sending domains through DKIM or an authorised domain. | CRM | **Partly** — `mail-domain.ts` checks SPF, DKIM and DMARC, without Salesforce's equivalent domain ownership process | High — improves delivery confidence | M | [Spring ’26 verification rules](https://help.salesforce.com/s/articleView?id=005316090&language=en_US&type=1) |
| Permanent bounce handling | Sales Cloud, Lead, Contact and Person Account, Core | Identifies permanent delivery failures and flags invalid addresses. | CRM | **Yes** — `bounces.ts:216–353` handles SMTP refusals and verified delivery reports, then suppresses the address | High — prevents repeated failures | — | [Bounce handling](https://help.salesforce.com/s/articleView?id=sales.emailadmin_bounce_enable.htm&language=en_US&type=5) |
| Temporary bounce handling | Sales Cloud, Core | Distinguishes temporary failures from invalid addresses. | CRM | **Partly** — `bounces.ts:7–13` excludes temporary reports from permanent suppression, but lacks a detailed temporary-failure workflow | Medium — fewer unexplained failures | M | [Soft and hard bounces](https://help.salesforce.com/s/articleView?id=sales.emailadmin_bounce_enable.htm&language=en_US&type=5) |
| Delivery diagnostics | Salesforce platform, Email Logs | Helps administrators investigate delivery failures. | CRM | **Partly** — `outreach.ts`, `mailboxes.ts`, `Mailbox.tsx` show delivery history and failures, with limited diagnostic analysis | High — faster troubleshooting | M | [Delivery troubleshooting](https://help.salesforce.com/s/articleView?id=000332655&language=en_US&type=1) |
| Email Opt Out | Sales Cloud, `HasOptedOutOfEmail`, Core | Records that a person should no longer receive commercial email. | CRM | **Yes** — `outreach.ts:50–83`, `suppression-import.ts` maintain workspace-wide suppression | High — fundamental protection | — | [Email Opt Out](https://help.salesforce.com/s/articleView?id=emailadmin_opting_out_differences.htm&language=en_US&type=5) |
| Individual privacy preferences | Sales Cloud, `Individual`, Core | Separates marketing permission from other email and tracking preferences. | CRM | **Partly** — `outreach.ts`, `campaign-form.ts` retain suppression and submission consent, without complete individual preferences | High — clearer permission handling | M | [Individual privacy](https://help.salesforce.com/s/articleView?id=emailadmin_opting_out_differences.htm&language=en_US&type=5) |
| Dynamic unsubscribe links | AE and MCE | Gives recipients a direct way to unsubscribe. Basic Sales Cloud mass and list email lack a built-in dynamic unsubscribe mechanism. | CRM | **Yes** — `outreach.ts:493–528`, `email.ts:418–421` implement secure unsubscribe and one-click headers when configured | High — IMT already covers this well | — | [Sales Cloud limitations](https://help.salesforce.com/s/articleView?id=000384350&language=en_US&type=1), [AE unsubscribe](https://help.salesforce.com/s/articleView?id=mktg.pardot_emails_unsubscribe_page.htm&language=en_US&type=5) |
| Unsubscribe requests received by reply | MCE, Reply Mail Management | Can automatically unsubscribe recipients whose replies match the unsubscribe filter. | CRM | **Partly** — `reply-intelligence.ts:156–183` identifies requests, while `inbox.ts:300–317` applies suppression after a person's classification | High — prevents unwanted follow-ups | S | [Reply Mail Management](https://help.salesforce.com/s/articleView?id=mktg.mc_es_rmm_perform_initial_configuration.htm&language=en_US&type=5) |
| Subscription centre | MCE, Subscriber and Publication List | Lets recipients choose particular publications or unsubscribe from everything. | CRM | **No** — `outreach.ts` implements a general opt-out rather than subscription choices | Low — IMT currently has limited marketing publications | M | [Subscription centre](https://help.salesforce.com/s/articleView?id=mktg.mc_es_preview_subscription_center.htm&language=en_US&type=5) |

### Important Salesforce limits

Salesforce documents a typical daily allocation of 5,000 recipients for list and mass email. A user can manually select up to 200 contacts or leads from a list view. These are Salesforce allocations, not recommended targets for IMT. [Salesforce list email limits](https://help.salesforce.com/s/articleView?id=sf.limitations_email_list_email.htm&language=en_US&type=5)

Salesforce Send Later supports scheduling up to two months ahead and currently excludes replies and organisation-wide sender addresses. Salesforce also warns that deleting a recipient record does not necessarily cancel a scheduled email. [Send Later considerations](https://help.salesforce.com/s/articleView?id=sales.email_schedule_send_later_things_to_know.htm&language=en_US&type=5)

IMT should continue checking recipient eligibility immediately before actual delivery.

---

## 1.4 Email tracking, engagement and reporting

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Email open tracking | Sales Cloud, HTML Email Status, Core | Records an open when an HTML email loads a tracking image. | CRM | **Partly** — `funnel-opens.ts`, `funnels.ts:2130` cover eligible scheduled follow-ups only | Medium — useful as a weak signal | S | [HTML open tracking](https://help.salesforce.com/s/articleView?id=email_enable_email_tracking.htm&language=en_US&type=5) |
| Link click tracking | Sales Cloud, Inbox and SE | Records when a recipient follows a tracked email link. | CRM | **No** — `funnel-opens.ts` records image loads, with no equivalent click events or tracked redirect service | Medium — useful for proposals and videos | M | [Tracking opens and clicks](https://help.salesforce.com/s/articleView?id=email_track.htm&language=en_US&type=5) |
| Individual tracking preference | Sales Cloud, `Individual` | Allows a person to receive email without open tracking. | CRM | **Partly** — `funnels.ts` supports a sequence-level switch, without recipient-level tracking preferences | High — finer privacy control | S | [Tracking preferences](https://help.salesforce.com/s/articleView?id=sales.emailadmin_tracking_parent.htm&language=en_US&type=5) |
| Internal engagement filtering | Sales Cloud, tracking settings | Excludes opens from configured internal networks. | CRM | **No** — `funnel-opens.ts` deliberately avoids storing IP addresses | Low — avoid additional personal data | M | [Tracking filters](https://help.salesforce.com/s/articleView?id=sales.emailadmin_tracking_parent.htm&language=en_US&type=5) |
| Engagement feed | Sales Engagement, Work Queue, SE | Shows opens, clicks, replies, bounces and assignments in one feed. | CRM | **Partly** — `notifications.ts`, `Inbox.tsx`, `Calls.tsx` and `Funnels.tsx` display separate signals | High — one place to see what changed | M | [Engagement feed](https://help.salesforce.com/s/articleView?id=hvs_engagement.htm&language=en_US&type=5) |
| Browser engagement notifications | Sales Engagement, SE | Sends browser notifications about email engagement. | CRM | **Partly** — `notifications.ts`, `alerts.ts` provide application and webhook alerts, without equivalent browser push | Medium — faster reply handling | M | [Summer ’26 notifications](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_engagement_push_notifications_more_browsers.htm&language=en_US&release=264&type=5) |
| Engagement on CRM records | Sales Engagement, Lead, Contact, Account and Opportunity | Shows recent engagement directly beside the customer record. | CRM | **Partly** — `CompanyOutreach.tsx`, `EmailHistory.tsx`, `IncomingReplies.tsx` show history, but engagement detail is distributed | High — easier preparation | S | [Record engagement](https://help.salesforce.com/s/articleView?id=hvs_engagement.htm&language=en_US&type=5) |
| Template and step performance | Sales Engagement, asset engagement reports, SE | Compares email templates, call scripts, steps and cadences. | CRM | **Partly** — `analytics.ts`, `funnels.ts`, `shared/funnels.ts` report sequence and variant outcomes, with limited template attribution | High — identifies effective wording | M | [Asset engagement reports](https://help.salesforce.com/s/articleView?id=sf.hvs_reports_asset_engagement.htm&language=en_US&type=5) |
| Email engagement reporting | MCN, All Email Activities | Records individual send, open, click, bounce and unsubscribe events. | CRM | **Partly** — `analytics.ts`, `outreach.ts`, `funnel-opens.ts`, `bounces.ts` cover most events except clicks | Medium — better investigation | M | [Email activities report](https://help.salesforce.com/s/articleView?id=005237272&language=en_US&type=1) |

**Recommendation:** Keep IMT's existing warning that opens are approximate. Email previews, security scanners and image blocking make open data unreliable. Salesforce documents these limitations too. [Account Engagement tracking](https://help.salesforce.com/s/articleView?id=pardot_emails_open_tracking.htm&language=en_US&type=5)

Do not automatically mark a company interested because someone opened a message.

---

## 1.5 Gmail, Outlook, Inbox and Einstein Activity Capture

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Gmail integration | Sales Cloud, Gmail integration, Essentials through Developer | Opens CRM records and actions beside Gmail messages. | CRM | **No** — `mailboxes.ts`, `Mailbox.tsx` provide internal mailbox access only | High — fewer application switches | L | [Gmail and Outlook integration](https://help.salesforce.com/s/articleView?id=sf.email_int_user_view_work_parent.htm&language=en_US&type=5) |
| Outlook integration | Sales Cloud, Outlook add-in, Essentials through Developer | Opens and creates CRM records from Outlook. | CRM | **No** — no corresponding Outlook add-in or Microsoft Graph integration found | High — important for Microsoft 365 teams | L | [Outlook integration](https://help.salesforce.com/s/articleView?id=sf.email_int_user_view_work_parent.htm&language=en_US&type=5) |
| Manual email and attachment logging | Gmail and Outlook integrations | Links selected messages and attached files to CRM records. | CRM | **Partly** — `mailbox.ts` supports manual linking of unmatched incoming mail, but no external-client logging interface | Medium — reduces lost history | M | [Log emails and attachments](https://help.salesforce.com/s/articleView?id=000387784&language=en_US&type=1) |
| Templates inside Gmail and Outlook | Sales Cloud, Lightning templates | Inserts Salesforce templates without leaving the email client. | CRM | **No** — templates are available only through `EmailComposer.tsx` | Medium — useful after native integration | M | [Templates in email clients](https://help.salesforce.com/s/articleView?id=sales.lightning_email_lextemplates.htm&language=en_US&type=5) |
| Inbox scheduling links | Salesforce Inbox, paid productivity features | Inserts a meeting-booking link into an email. | CRM | **Yes** — `email-blocks.ts`, `email.ts` and `mailboxes.ts` support `booking_link` | High — easier meeting requests | — | [Inbox features](https://help.salesforce.com/s/articleView?id=email_int_features.htm&language=en_US&type=5) |
| Insert available meeting times | Salesforce Inbox | Offers available calendar slots inside an email. | CRM | **Partly** — `sales.ts` validates booked calls within working hours, without fetching calendar availability | High — fewer scheduling exchanges | L | [Availability features](https://help.salesforce.com/s/articleView?id=email_int_features.htm&language=en_US&type=5) |
| Text shortcuts | Salesforce Inbox | Inserts frequently used short phrases. | CRM | **No** — `RichEmailEditor.tsx`, `EmailComposer.tsx` have full templates, without a separate snippet library | Medium — faster replies | S | [Productivity features](https://help.salesforce.com/s/articleView?id=email_int_features.htm&language=en_US&type=5) |
| Inbox engagement alerts | Inbox, Unlimited, Einstein 1 Sales and Agentforce 1 Sales, paid Professional/Enterprise | Shows tracked opens, clicks, replies and automatic absence replies in the email client. | CRM | **Partly** — `Inbox.tsx`, `IncomingReplies.tsx`, `notifications.ts` provide internal alerts | Medium — useful for active sellers | M | [Inbox engagement alerts](https://help.salesforce.com/s/articleView?id=sales.email_int_user_inbox_engagements.htm&language=en_US&type=5) |
| Automatic email capture | EAC, email messages and activities | Captures sent and received messages from connected accounts and relates them to CRM records. | Einstein | **Partly** — `mailbox.ts` synchronises incoming mail and `outreach.ts` records IMT sends, but external sent mail is missing | High — more complete history | L | [How EAC works](https://help.salesforce.com/s/articleView?id=aac_how_it_works.htm&language=en_US&type=5) |
| Sync Email as Salesforce Activity | EAC, `EmailMessage` and `Task` | Saves captured email as ordinary records available to reports, actions and APIs. | Einstein | **Partly** — IMT stores its own messages in SQLite, but has no comparable broad external capture | Medium — supports reliable reporting | M | [Activity sync](https://help.salesforce.com/s/articleView?id=sales.eac_email_activity.htm&language=en_US&type=5) |
| Configurable email matching and exclusions | EAC | Excludes sensitive messages and controls related-record matching. | Einstein | **Partly** — `mailbox.ts:410` requires matching message references and the original recipient, without administrator-defined capture rules | High — maintain project boundaries | M | [Email capture rules](https://help.salesforce.com/s/articleView?id=sales.eac_email_activity.htm&language=en_US&type=5) |
| Calendar event sync | EAC, `Event` | Synchronises Salesforce meetings with Google or Microsoft calendars. | Einstein | **No** — `sales.ts`, `SalesDialogs.tsx` manage internal appointments only | High — avoids double bookings | L | [Calendar synchronisation](https://help.salesforce.com/s/articleView?id=aac_how_it_works.htm&language=en_US&type=5) |
| Contact sync | EAC, `Contact` | Synchronises contacts with Google or Microsoft accounts. | Einstein | **No** — IMT maintains controlled contacts in its own project records | Low — broad sync conflicts with contact provenance | L | [Contact synchronisation](https://help.salesforce.com/s/articleView?id=aac_how_it_works.htm&language=en_US&type=5) |
| Suggested contacts from email | EAC, Lead and Contact | Suggests creating CRM records for people found in captured communications. | Einstein | **No** — `enrich.ts` and contact research require verified website evidence | Low — conflict with existing contact rules | M | [Winter ’26 suggestions](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_productivity_einstein_activity_capture.htm&language=en_US&release=258&type=5) |
| Standard Email Insights | Einstein Email Insights, EAC | Highlights useful information in incoming messages, including out-of-office indications. | Einstein | **Yes** — `reply-intelligence.ts`, `IncomingReplies.tsx` already identify and summarise replies | High — faster triage | — | [Email Insights](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_setup_enable_email_insights.htm&language=en_US&type=5) |
| Custom Email Insights | Sales Cloud Einstein, Inbox or SE | Administrators define keyword sets that identify important messages. | Einstein | **No** — `reply-intelligence.ts` contains fixed patterns and categories | High — adapts to each team's business | S | [Custom insights](https://help.salesforce.com/s/articleView?id=sf.aac_custom_email_insights.htm&language=en_US&type=5) |
| Email insight reporting | EAC with activity sync, supported Sales editions | Includes email insight details in custom CRM reports. | Einstein | **Partly** — `analytics.ts`, `scorecard.ts` use reply categories but offer limited insight-specific reporting | Medium — reveals common objections | M | [Spring ’26 reporting](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_productivity_insight_reporting_gap.htm&language=en_US&release=260&type=5) |

**Architecture lesson:** Salesforce is moving away from its older capture-specific reporting tools towards ordinary activity records. Four legacy EAC features are scheduled for retirement in Spring ’27. IMT should continue keeping communication history in its own reportable records. [Salesforce retirement notice](https://help.salesforce.com/s/articleView?id=005384640&language=en_US&type=1)

---

## 1.6 Sales Engagement, cadences and follow-ups

The main Salesforce objects are `ActionCadence`, `ActionCadenceStep`, `ActionCadenceTracker` and `ActionCadenceStepTracker`. They represent a sequence, its instructions and each prospect's progress. [Salesforce object reference](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-actioncadence.html)

IMT's closest equivalents are `funnels`, `funnel_enrollments`, `sequence_tasks` and the delivery ledger.

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Standard cadences | SE, `ActionCadence` | Defines a scheduled series of activities for prospects. | CRM | **Yes** — `funnels.ts:272–273`, `Funnels.tsx` support up to four steps | High — core outreach workflow | — | [Cadences](https://help.salesforce.com/s/articleView?id=sales.high_velocity_sales_cadences.htm&language=en_US&type=5) |
| Lead and contact enrolment | SE, `ActionCadenceTracker` | Adds selected leads, contacts and person accounts to a cadence. | CRM | **Yes** — `funnels.ts:1146–1288` supports company and individual contact enrolments | High — targeted outreach | — | [Cadence tracker](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-actioncadencetracker.html) |
| Quick Cadences | Sales Cloud, Professional through Unlimited | Creates a simple reminder or repeated outreach task without building a full cadence. | CRM | **Partly** — `calls.ts` and `funnels.ts` support dated calls and short sequences, but lack quick personal email reminders | High — simple daily follow-ups | S | [Quick Cadences](https://help.salesforce.com/s/articleView?id=sales.hvs_quick_cadences.htm&language=en_US&type=5) |
| Automated email steps | SE, `ActionCadenceStep` | Sends a preconfigured email at the scheduled step. | CRM | **Yes** — `funnels.ts:2083–2184` | High — reduces repetitive work | — | [Automated emails](https://help.salesforce.com/s/articleView?id=sf.hvs_considerations_email.htm&language=en_US&type=5) |
| Manual email steps | SE, `ActionCadenceStep` | Creates an email task that the seller reviews and sends. | CRM | **Partly** — `BulkEmailDrafts.tsx` supports reviewed sends, but `shared/funnels.ts` lacks a dedicated manual email step | High — essential for sensitive follow-ups | M | [Manual steps](https://help.salesforce.com/s/articleView?id=sf.hvs_cadences_create.htm&language=en_US&type=5) |
| Threaded follow-up emails | SE, cadence email step | Allows an email to continue the previous cadence conversation. | CRM | **Partly** — `compose.ts` threads actual replies, while `funnels.ts` lacks an equivalent per-step option | High — more natural follow-ups | M | [Threaded cadence emails](https://help.salesforce.com/s/articleView?id=sf.hvs_cadences_create.htm&language=en_US&type=5) |
| Call steps and scripts | SE, cadence step and call script | Adds a call to the seller's queue with suggested wording. | CRM | **Yes** — `funnels.ts`, `Calls.tsx`, Phase 2 guide §205–212 and fit-based call openers | High — combines email and calling | — | [Call steps](https://help.salesforce.com/s/articleView?id=sales.high_velocity_sales_cadences.htm&language=en_US&type=5) |
| Wait steps and weekend handling | SE | Delays later steps and can avoid weekends. | CRM | **Yes** — `shared/schedule.ts:184–223` supports delays, country offsets and weekend skipping | High — appropriate timing | — | [Weekend handling](https://help.salesforce.com/s/articleView?id=sf.hvs_setup_enable.htm&language=en_US&type=5) |
| LinkedIn InMail and connection steps | SE plus LinkedIn Sales Navigator Team or Enterprise | Adds seller-operated LinkedIn activities to a cadence. | CRM | **No** — `shared/funnels.ts` supports email and call channels only | Medium — add manual reminders first | M | [LinkedIn integration](https://help.salesforce.com/s/articleView?id=sales.sc_linkedin_sales_navigator.htm&language=en_US&type=5) |
| Custom activity steps | SE | Creates tasks for other sales activities. | CRM | **No** — `shared/funnels.ts` has no general task channel | High — useful for research, video and manual follow-ups | M | [Custom cadence steps](https://help.salesforce.com/s/articleView?id=sf.se_cadences_example_1.htm&language=en_US&type=5) |
| Cadence Builder 2.0 tracks | SE, `ActionCadence` | Moves people between main, positive and negative paths according to entry rules. | CRM | **No** — `funnels.ts` advances through a linear step list | High — different responses deserve different next actions | L | [Cadence Builder 2.0](https://help.salesforce.com/s/articleView?id=sf.se_cadences_builder_2.htm&language=en_US&type=5) |
| Branch on email reply | SE, listener steps or track entry rules | Moves a prospect to a different activity when a reply arrives. | CRM | **Partly** — `mailbox.ts:278–307` stops applicable sequences but does not select a new path | High — better reply handling | M | [Reply branching](https://help.salesforce.com/s/articleView?id=sf.se_cadences_example_1.htm&language=en_US&type=5) |
| Branch on call result | SE, call results and cadence rules | Changes the next action according to the result of a call. | CRM | **Partly** — `calls.ts`, `sales.ts` store outcomes and next dates, without conditional sequence paths | High — prevents unsuitable follow-ups | M | [Cadence rules](https://help.salesforce.com/s/articleView?id=000356485&language=en_US&type=1) |
| Stop on reply | SE, cadence rules and listener steps | Ends or redirects outreach when a qualifying reply is recognised. | CRM | **Yes** — `funnels.ts:188`, `mailbox.ts:278–307` include a default-on stop option | High — avoids repeated outreach | — | [Reply behaviour](https://help.salesforce.com/s/articleView?id=005239539&language=en_US&type=1) |
| Pause an individual target | SE, `ActionCadenceTracker` | Pauses a prospect until a chosen date or indefinitely. | CRM | **Partly** — `reply-intelligence.ts:187–206` handles absence snoozing and `funnels.ts` supports whole-sequence pause, but no general individual pause | High — supports “contact me next month” | M | [Scheduled pauses](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_hvs_scheduled_pause_target.htm&language=en_US&release=236&type=5) |
| Automated cadence actions | SE | Uses criteria to add, remove, pause, resume or reassign prospects. | CRM | **Partly** — IMT has fixed rules for replies, bounces, opt-outs, archives and hand-offs | High — useful with a controlled rule set | L | [Automated Actions](https://help.salesforce.com/s/articleView?id=sales.hvs_automated_actions_create.htm&language=en_US&type=5) |
| Prioritised Work Queue | SE | Places due outreach activities in one ordered list. | CRM | **Partly** — `Today.tsx`, `Calls.tsx`, `Inbox.tsx`, `assistant/queues.ts` already provide separate prioritised queues | High — fewer missed tasks | M | [Work Queue](https://help.salesforce.com/s/articleView?id=sales.high_velocity_sales_cadences.htm&language=en_US&type=5) |
| Adjust task timing | SE, Work Queue and To Do List | Lets sellers delay or pause an individual activity. | CRM | **Partly** — `calls.ts` supports dated next actions, but scheduled email tasks lack this control | High — easier daily planning | M | [Adjust timing](https://trailhead.salesforce.com/content/learn/modules/quick-cadences-for-sales-teams/add-targets-adjust-timing-set-up-automated-actions) |
| Step-level A/B testing | SE, email templates and call scripts | Tests different messages or scripts using chosen proportions. | CRM | **Partly** — `shared/funnels.ts:30–54`, `Funnels.tsx:769`, `funnels.ts` support email A/B variants at 50/50 | Medium — improve message performance | M | [Cadence variants](https://help.salesforce.com/s/articleView?id=sf.hvs_sales_cadence_variant_testing.htm&language=en_US&type=5) |
| Cadence dispositions | SE, `ActionCadenceTracker` | Records how a prospect finished, including no response, bad data and contact later. | CRM | **Partly** — `funnels.ts`, `shared/funnels.ts` retain status and stop cause but lack a full business outcome set | High — explains unsuccessful outreach | S | [Target dispositions](https://help.salesforce.com/s/articleView?id=sf.hvs_cadences_target_disposition.htm&language=en_US&type=5) |
| Engagement-based prioritisation | SE, Work Queue | Helps sellers choose who to contact based on engagement. | CRM | **Partly** — `calls.ts:269–327` already identifies unassigned companies with repeated opens or a completed sequence without a reply | High — extend to owned companies | S | [Prioritise outreach](https://help.salesforce.com/s/articleView?id=hvs_engagement.htm&language=en_US&type=5) |
| Follow-up reminders | Sales Cloud, `Task` and `Event`, all except Database | Displays reminder notifications for upcoming tasks and events. | CRM | **Partly** — `calls.ts`, `today.ts`, `assistant/queues.ts` cover calls and waiting replies, but arbitrary email reminders are missing | High — prevents forgotten commitments | S | [Activity reminders](https://help.salesforce.com/s/articleView?id=sales.activities_reminder_lex.htm&language=en_US&type=5) |

### Best sequence design for IMT

IMT does not need a large visual workflow builder initially.

A few clear choices would cover much of the useful behaviour.

| What happened | Suggested IMT behaviour |
|---|---|
| No reply after the agreed period | Create a follow-up task or continue the approved sequence |
| Interested | Stop outreach and offer Give to Sales |
| Question | Stop outreach and prepare a reply for review |
| Referral | Ask the owner to verify the new contact |
| Not now | Offer a date to resume |
| Not interested | Stop the sequence and record the outcome |
| Out of office | Use the existing return-date handling |
| Explicit unsubscribe | Block further email immediately |
| Permanent bounce | Keep the existing workspace-wide suppression |
| Repeated opens without reply | Suggest a call without treating the open as proof of interest |

---

## 1.7 Reply detection and classification

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Detect replies to tracked email | SE and EAC | Recognises a recipient's response and updates the cadence or engagement feed. | CRM | **Yes** — `mailbox.ts:410` matches message references and original recipient within the project | High — essential for reliable automation | — | [Reply detection](https://help.salesforce.com/s/articleView?id=005239539&language=en_US&type=1) |
| Identify out-of-office replies | Einstein Email Insights and Inbox | Recognises automatic absence responses. | Einstein | **Yes** — `reply-intelligence.ts:156–206` detects absence and estimates the return date | High — avoids chasing absent people | — | [Out-of-office insight](https://help.salesforce.com/s/articleView?id=005166884&language=en_US&type=1) |
| Filter automated replies | MCE, Reply Mail Management | Separates automatic messages from ordinary replies. | CRM | **Yes** — `mailbox.ts:220–263`, `inbox.ts`, `scorecard.ts` exclude absence replies from ordinary handling | High — more accurate reply figures | — | [Reply filters](https://help.salesforce.com/s/articleView?id=mktg.mc_es_rmm_perform_initial_configuration.htm&language=en_US&type=5) |
| Identify important reply content | Einstein Email Insights | Applies standard or custom insights to inbound messages. | Einstein | **Yes** — `reply-intelligence.ts:210–262` supports seven sales reply categories and summaries | High — reduces reading time | — | [Email insights](https://help.salesforce.com/s/articleView?id=sf.aac_custom_email_insights.htm&language=en_US&type=5) |
| Route replies by intent | MCN, Conversational Email, Agentforce and Data 360 | Uses reply intent to route conversations to people, agents or flows. | Agentforce | **Partly** — `Inbox.tsx`, `inbox.ts` support owner routing and an Interested hand-off, without configurable intent routes | High — faster response | M | [Conversational Email](https://help.salesforce.com/s/articleView?id=mktg.mktg_content_conversational_email.htm&language=en_US&type=5) |
| Answer product questions | Agentforce Engagement, E/P/U plus AFE | Uses company knowledge to answer a prospect's question. | Agentforce | **Partly** — `reply-intelligence.ts:281–308`, `mailbox.ts:881` generate a suggested response using project and qualification context | High — stronger evidence-backed replies | M | [Engagement actions](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Meeting-request replies | Agentforce Engagement, Meeting Response | Drafts a meeting response and retrieves a calendar link. | Agentforce | **Partly** — `reply-intelligence.ts` accepts booking links, without a dedicated meeting request workflow | High — faster hand-off to Sales | M | [Meeting response](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Generic and off-topic replies | Agentforce Engagement, Generic Response | Produces an appropriate fallback when the message is outside the expected sales conversation. | Agentforce | **Partly** — `reply-intelligence.ts` has a general reply generator, without a specific uncertainty route | Medium — reduces unsuitable answers | S | [Agent overview](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_intro.htm&language=en_US&type=5) |

IMT's seven current classifications are already useful.

| Current IMT category | Useful addition |
|---|---|
| Interested | Show the requested service and proposed next step |
| Question | Identify what needs answering and cite the supporting evidence |
| Referral | Identify that verification is required |
| Not now | Extract the requested follow-up date |
| Not interested | Capture a short reason for later analysis |
| Out of office | Show the evidence for the detected return date |
| Unsubscribe | Show whether suppression is already active |

The existing implementation also protects a person's classification from being overwritten by AI in `mailbox.ts:815–835`. Keep this behaviour.

---

## 1.8 Einstein Sales Emails and Prompt Builder

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Draft with Einstein | Einstein Sales Emails, EFS, permission required | Generates an email inside the standard composer. | Einstein | **Yes** — `compose.ts`, `EmailComposer.tsx:1174` | High — saves preparation time | — | [Sales Email drafting](https://help.salesforce.com/s/articleView?id=einstein_sales_emails_draft.htm&language=en_US&type=5) |
| Personal drafting instructions | Einstein Sales Emails, EFS | Lets a seller describe what the email should achieve. | Einstein | **Partly** — `compose.ts:87–97` accepts custom batch instructions, while individual drafting uses fixed angles | High — improves individual drafts | S | [Personal instructions](https://help.salesforce.com/s/articleView?id=sales.einstein_sales_emails_draft_gen_AI.htm&language=en_US) |
| Predefined email types | Einstein Sales Emails, EFS | Generates introductions, check-ins, follow-up nudges, reconnects and meeting requests. | Einstein | **Partly** — `compose.ts:87–93` supports introduction, follow-up, meeting and weak-website angles | High — easy additions to current composer | S | [Available email types](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_emails_overview.htm&language=en_US&type=5) |
| Rewrite and refine emails | Einstein Sales Emails, EFS | Changes a draft using the seller's instructions. | Einstein | **Partly** — `compose.ts:146–154`, `EmailComposer.tsx:1195` support improvement without a full conversation | High — useful for tone and length | S | [Drafting and refinement](https://help.salesforce.com/s/articleView?id=sales.sales_emails_differences.htm&language=en_US&type=5) |
| CRM-grounded drafting | Einstein Sales Emails, Contact, Lead, User and Product | Uses CRM data to personalise the email. | Einstein | **Yes** — `compose.ts:188–243` uses qualification, verified research, signals, site findings and sender evidence | High — reduces invented claims | — | [Email grounding](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_emails_overview.htm&language=en_US&type=5) |
| Sales Email prompt templates | Prompt Builder, EFS | Administrators create reusable AI instructions available as email types in the composer. | Einstein | **No** — `compose.ts` contains built-in instructions, while `workspace.ts` stores finished email templates | High — one of the largest useful gaps | M | [Create Sales Email prompts](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_create_sales_email_template.htm&language=en_US) |
| Selectable prompt input records | Prompt Builder, EFS | Defines the recipient type and an optional related object for each prompt. | Einstein | **Partly** — `compose.ts` builds a fixed set of trusted inputs without administrator selection | Medium — useful for service-specific emails | M | [Prompt inputs](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_add_merge_fields_sales_email.htm&language=en_US&type=5) |
| Related-list and automation grounding | Prompt Builder, E/P/U with qualifying Einstein, Agentforce or Foundations access | Adds related records, Flow results, Apex results and Data 360 data to a prompt. | Einstein | **Partly** — `compose.ts`, `reply-intelligence.ts` assemble relevant information from known records | High — add approved services and evidence selectively | M | [Grounding resources](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_ground_template.htm&language=en_US&type=5) |
| Prompt preview and testing | Prompt Builder, EFS | Tests a prompt against selected records before making it available. | Einstein | **No** — `compose.ts`, `workspace.ts` lack a reusable prompt testing and publication interface | High — catch poor drafts before rollout | M | [Prompt preview](https://help.salesforce.com/s/articleView?id=ai.prompt_builder_create_sales_email_template.htm&language=en_US) |
| AI drafting inside Gmail and Outlook | Einstein Sales Emails, EFS and respective integration | Uses AI drafting within the seller's email application. | Einstein | **No** — AI drafting currently runs inside IMT | Medium — useful after client integration | L | [Sales Email integrations](https://help.salesforce.com/s/articleView?id=sales.sales_emails_differences.htm&language=en_US&type=5) |
| Marketing email content generation | AE Advanced or Premium, Einstein Assistant | Drafts email subjects, headings and body text. | Einstein | **Yes** for the main purpose — `compose.ts`, `funnels.ts:371–384` generate email content | High — existing capability | — | [Einstein Assistant](https://help.salesforce.com/s/articleView?id=sf.mcae_einstein_assistant.htm&language=en_US&type=5) |
| Brand-grounded campaign email generation | MCN, Agentforce content editing | Uses the campaign brief, assigned brand and existing content to draft or refine sections. | Agentforce | **Partly** — `funnels.ts` generates sequences from project context and approved services, with less detailed brand control | High — more consistent outreach | M | [Marketing Cloud Next email creation](https://help.salesforce.com/s/articleView?id=mktg.mktg_content_email_create.htm&language=en_US&type=5) |

### Existing IMT capabilities worth preserving

IMT already implements several useful features that should be reused when building the assistant.

| Capability | Evidence |
|---|---|
| Generate up to 50 personalised AI drafts in a batch | `compose.ts:936–955` |
| Review each draft and deliberately select Send & next | `BulkEmailDrafts.tsx:210–222, 449–456` |
| Use a selected template and custom instructions for batch drafting | `compose.ts:89–97` |
| Generate a multi-step sequence with optional A/B testing | `funnels.ts:347–384`, `Funnels.tsx:1304–1396` |
| Use qualification evidence and verified website findings | `compose.ts:188–243` |
| Detect missing or unresolved merge fields | `email-blocks.ts:237–260`, `shared/first-email-guards.ts` |
| Generate a reply from the incoming question and project context | `reply-intelligence.ts:281–308` |
| Prepare company-specific images and video follow-ups | `phase-4/user-guide.md:39–50` |

The next investment should connect these capabilities and make them easier to control.

---

## 1.9 Agentforce email agents and Atlas reasoning

The current Agentforce Engagement documentation lists six email-related subagents. Older documents describe the previous SDR actions. Salesforce warns against combining the old and new configurations.

[Current and legacy Engagement subagents, actions and prompts](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5)

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Draft or Revise Email action | Agentforce Platform, E/P/U and Developer with Foundations or eligible Agentforce/Einstein editions | Creates or revises an email through conversational instructions. | Agentforce | **Partly** — `compose.ts` supports drafting, but `assistant/skills.ts` and `assistant/tools.ts` expose no email action | High — best immediate assistant improvement | M | [Draft or Revise Email](https://help.salesforce.com/s/articleView?id=copilot_actions_ref_draft_or_revise_email.htm&language=en_US&type=5) |
| Record-aware email conversation | Agentforce assistant | Uses the current record and continued instructions to refine an email. | Agentforce | **Partly** — `assistant/skills.ts`, `assistant/projections.ts` provide company context, without composer integration | High — natural follow-up questions | M | [Agentforce versus Sales Emails](https://help.salesforce.com/s/articleView?id=sales.sales_emails_differences.htm&language=en_US&type=5) |
| Combine summarising and drafting | Agentforce standard actions | Passes an earlier action's summary into an email draft. | Agentforce | **No** — `assistant/tools.ts` lacks an email drafting action | High — useful after qualification and calls | M | [Combined actions](https://help.salesforce.com/s/articleView?id=copilot_actions_ref_draft_or_revise_email.htm&language=en_US&type=5) |
| Initial Outreach subagent | Agentforce Engagement, E/P/U plus AFE | Uses prospect record details to prepare an introduction. | Agentforce | **Partly** — `compose.ts` generates introductions, without an outreach agent | High — reuse existing email generation | S | [Initial Outreach](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Follow-up Outreach subagent | Agentforce Engagement, E/P/U plus AFE | Prepares further contact when a prospect has not replied. | Agentforce | **Partly** — `compose.ts` has a follow-up angle and `funnels.ts` schedules prepared messages, but no fresh agent-generated proposal when due | High — more relevant follow-ups | M | [Prospect processing](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Generic Response subagent | Agentforce Engagement, E/P/U plus AFE | Handles ordinary or off-topic email replies. | Agentforce | **Partly** — `IncomingReplies.tsx`, `reply-intelligence.ts` generate reviewed replies | Medium — add clearer fallback behaviour | S | [Generic Response](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Product Q&A subagent | Agentforce Engagement, E/P/U plus AFE | Uses knowledge sources to answer product or service questions. | Agentforce | **Partly** — `reply-intelligence.ts:281–308` uses project context but lacks detailed answer citations | High — reduces inaccurate promises | M | [Product Q&A](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Meeting Response subagent | Agentforce Engagement, E/P/U plus AFE | Retrieves calendar information and drafts a meeting response. | Agentforce | **Partly** — existing booking-link support, without availability checking | High — prepares a clear next step | M | [Meeting Response](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Manage Opt-Out subagent | Agentforce Engagement, E/P/U plus AFE | Uses an explicit action to prevent further outreach to the target. | Agentforce | **Partly** — `inbox.ts:300–317` can suppress an address after human classification | High — protect recipients | S | [Manage Opt-Out](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |
| Agent assignment | Agentforce Engagement | Assigns prospects to an agent while retaining the existing record owner. | Agentforce | **No** — `assistant/actions.ts` supports assignments to team members only | Low — use human-owned review queues | M | [Engagement overview](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_intro.htm&language=en_US&type=5) |
| Agent-managed outreach schedule | Agentforce Engagement | Runs a dedicated cadence with configured delays and maximum attempts. | Agentforce | **Partly** — `funnels.ts` handles scheduled delivery of deliberately activated sequences, without autonomous agent decisions | Medium — useful for reminder preparation | M | [Agent schedule](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Send as Seller | Agentforce Engagement plus connected Inbox | Sends using the prospect owner's address, signature and business hours. | Agentforce | **Partly** — `mailbox-pick.ts` already selects suitable personal and shared brand mailboxes | Medium — preserve deliberate sender selection | S | [Send as Seller](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Require Manual Approval | Agentforce Engagement | Queues generated emails for the owner or manager to review and approve. | Agentforce | **Partly** — `BulkEmailDrafts.tsx` provides individual review, but lacks a central assistant proposal queue | High — directly fits IMT | M | [Manual approval](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_lead_process.htm&language=en_US&type=5) |
| Configurable email review rules | Agentforce Engagement, Winter ’27 | Selects all outreach, initial outreach or Flow-defined cases for approval. | Agentforce | **Partly** — `assistant/actions.ts` demonstrates confirmation for assignment, without email proposal rules | Medium — IMT should require review for every AI change | M | [Winter ’27 approval controls](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents_sdr.htm&language=en_US&release=264&type=5) |
| Agent reply testing | Agentforce Builder, E/P/U with qualifying Sales AI access | Simulates a prospect response so administrators can inspect the proposed reply. | Agentforce | **No** — reply tests exist in code, but no manager-facing simulation tool | High — test difficult questions safely | M | [Reply testing](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_test_reply_email.htm&language=en_US&type=5) |
| Engagement monitoring | Agentforce Engagement, E/P/U plus AFE | Shows prospects assigned, contacted, replied, opted out and booked. | Agentforce | **Partly** — `analytics.ts`, `scorecard.ts`, `Funnels.tsx` measure outcomes without AI draft attribution | Medium — measure assistant usefulness | M | [Engagement monitoring](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_control_center.htm&language=en_US&type=5) |
| Post-meeting follow-up suggestions | Agentforce Pipeline Management, Foundations plus eligible Sales AI licences and Conversation Insights | Uses meeting transcripts to suggest and draft emails or meeting requests for approval. | Agentforce | **No** — `sales.ts`, `calls.ts` store call results, without post-call email generation | High — useful from confirmed call outcomes | M | [Spring ’26 post-meeting suggestions](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_agents_sales_management_pipeline_management_pmf.htm&language=en_US&release=260&type=5) |
| Suggested email actions from signals | Sales Workspace, Enterprise, Unlimited and Agentforce 1 Sales with Sales Foundation | Offers an email or meeting draft as the next action for a relevant signal. | Agentforce | **Partly** — `compose.ts` uses signal evidence, but `assistant/tools.ts` cannot turn a signal into an email proposal | High — makes research actionable | M | [Actions on signals](https://help.salesforce.com/s/articleView?id=sales.sales_workspace_take_actions_on_suggestions.htm&language=en_US&type=5) |
| Atlas reasoning and action selection | Agentforce Platform, E/P/U and Developer, licences vary by agent | Combines controlled workflows, natural-language instructions and actions to decide what to do next. | Agentforce | **Partly** — `assistant/skills.ts`, `assistant/turn.ts`, `assistant/tools.ts`, `assistant/actions.ts` already separate skills, tools and confirmation | High — extend the existing architecture | M | [Atlas reasoning engine](https://help.salesforce.com/s/articleView?id=ai.agent_builder_reasoning_engine.htm&language=en_US&type=5) |

### Current and legacy Agentforce email actions

The legacy actions remain useful for understanding how Salesforce divides responsibilities.

| Legacy action | Purpose | IMT equivalent |
|---|---|---|
| Draft Initial Outreach Email | Creates the first introduction. [Action mapping](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) | **Partly** — `compose.ts` |
| Draft Nudge Email | Creates a follow-up when the recipient has not replied. [Action reference](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_sales_sdr_draft_nudge_email.htm&language=en_US&type=5) | **Partly** — `compose.ts`, `funnels.ts` |
| Draft Meeting Request Email | Responds to meeting interest. [Action reference](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_sales_sdr_draft_meeting_request_email.htm&language=en_US&type=5) | **Partly** — `reply-intelligence.ts` |
| Draft Generic Reply Email | Prepares a general response. [Action mapping](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) | **Yes** — `IncomingReplies.tsx` |
| Draft Email for Lead Question | Answers a specific product question. [Action mapping](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) | **Partly** — `reply-intelligence.ts` |
| Schedule Email | Schedules generated introductions, nudges or replies. [Action reference](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_sales_sdr_schedule_email.htm&language=en_US&type=5) | **Partly** — `funnels.ts`, without autonomous agent sending |
| Opt-Out Lead | Updates the lead's email opt-out state. [Action reference](https://help.salesforce.com/s/articleView?id=ai.copilot_actions_ref_sales_sdr_opt_out_lead.htm&language=en_US&type=5) | **Partly** — `inbox.ts`, `outreach.ts` |

### What Atlas teaches IMT

IMT already has the beginnings of a controlled assistant architecture. It should extend that architecture with narrowly defined email capabilities.

| Proposed assistant tool | What the person receives |
|---|---|
| `explain_email_readiness` | Reasons an email can or cannot be sent |
| `prepare_intro_email` | An introduction based on verified company facts |
| `prepare_follow_up` | A follow-up draft with a reason for contacting the company again |
| `suggest_reply` | A proposed response with supporting information |
| `suggest_reply_category` | A proposed label and explanation |
| `prepare_meeting_response` | A meeting invitation draft using approved availability |
| `prepare_sequence` | A proposed sequence for Manager review |
| `prepare_handoff` | A proposed Sales hand-off with the relevant context |
| `explain_sequence_status` | A plain-English explanation of why a sequence is waiting or stopped |

Every proposed change should require explicit confirmation. Sending should remain a separate deliberate action in the composer.

---

## 1.10 Marketing Cloud email and automation

| Salesforce feature | Salesforce product, object and edition | What it does | Kind | IMT today and evidence | Value for IMT | Size | Source URL |
|---|---|---|---|---|---|---|---|
| Marketing email templates | AE, all editions | Creates reusable templates for list messages, autoresponders, programmes and individual emails. | CRM | **Partly** — `email-templates.ts`, `workspace.ts`, `funnels.ts` provide several reusable message types | Medium — unify the libraries | M | [AE templates](https://help.salesforce.com/s/articleView?id=mktg.pardot_create_email_template.htm&language=en_US&type=5) |
| Form autoresponders | AE, completion actions | Sends an automatic message after a form submission. | CRM | **No** — `campaign-form.ts:888–960` records submissions and notifies the team | Low — IMT requires qualification before outreach | M | [Form autoresponder](https://help.salesforce.com/s/articleView?id=mktg.pardot_content_gated_content.htm&language=en_US&type=5) |
| Engagement Studio | AE, all editions | Combines actions, rules, triggers and different waiting periods to nurture prospects. | CRM | **Partly** — `funnels.ts` supports scheduling without general event branches | High — adopt selected rules | L | [Engagement Studio waits](https://help.salesforce.com/s/articleView?id=mktg.pardot_how_does_time_work_in_engagement_studio.htm&language=en_US&type=5) |
| A/B test with winner delivery | AE, all editions | Tests messages and sends the winning version after a specified period. | CRM | **Partly** — `funnels.ts`, `analytics.ts` compare variants, without automatic winner selection | Medium — recommend a winner for review | M | [A/B testing](https://help.salesforce.com/s/articleView?id=mktg.pardot_emails_ab_test.htm&language=en_US&type=5) |
| Marketing email tracking controls | AE | Controls open tracking, click tracking and optional advanced analytics. | CRM | **Partly** — `funnel-opens.ts` and `Funnels.tsx` control opens only | Medium — useful if tracking expands | S | [Tracking settings](https://help.salesforce.com/s/articleView?id=mktg.mcae_pixel_tracking_define.htm&language=en_US&type=5) |
| Content Builder | MCE, Email Studio | Builds emails from reusable layouts and content. | CRM | **Partly** — `email-blocks.ts`, `RichEmailEditor.tsx` provide controlled content editing | Medium — improve reusable sections | M | [Content Builder](https://help.salesforce.com/s/articleView?id=sf.mc_ceb_create_emails.htm&language=en_US&type=5) |
| Journey Builder engagement split | MCE, Journey Builder | Selects a path based on an open, click or bounce. | CRM | **Partly** — `bounces.ts` reacts to delivery failures and `calls.ts` uses engagement, without general paths | Medium — use stronger signals first | L | [Engagement Split](https://help.salesforce.com/s/articleView?id=mktg.mc_jb_use_the_engagement_split_activity.htm&language=en_US&type=5) |
| Subscriber bounce management | MCE, Subscriber | Records bounce history and manages subscriber delivery state. | CRM | **Partly** — `bounces.ts`, `sending-policy.ts` cover permanent failures and mailbox health | Medium — add temporary-failure history | M | [Bounce management](https://help.salesforce.com/s/articleView?id=mktg.mc_es_bounce_mail_management.htm&language=en_US&type=5) |
| Einstein Send Time Optimization | AE Advanced/Premium and MCE | Predicts when an individual is likely to engage with email. | Einstein | **Partly** — `shared/schedule.ts` uses business hours, country offsets and weekends, without prediction | Low — insufficient history for many prospects | L | [AE optimisation](https://help.salesforce.com/s/articleView?id=sf.pardot_einstein_send_time_how_it_works.htm&language=en_US&type=5), [MCE optimisation](https://help.salesforce.com/s/articleView?id=sf.mc_anb_einstein_sto_app.htm&language=en_US&type=5) |
| Einstein Engagement Scoring | MCN, Data 360 | Estimates engagement likelihood using prior behaviour. | Einstein | **No** — IMT has qualification scores and engagement counts, without a separate predictive email model | Low — retain clear business rules for now | L | [Engagement scoring](https://help.salesforce.com/s/articleView?id=mktg.mktg_einstein_dc_reports.htm&language=en_US&type=5) |
| Einstein Engagement Frequency | MCN, Data 360 | Identifies customers who may be receiving too many messages. | Einstein | **Partly** — `outreach.ts` enforces strict recipient limits and `sending-policy.ts` controls mailbox capacity | Low — current limits already protect recipients | L | [Frequency reporting](https://help.salesforce.com/s/articleView?id=mktg.mktg_einstein_dc_reports.htm&language=en_US&type=5) |
| Marketing Cloud Next email builder | MCN Growth/Advanced, with some Starter and Pro capabilities | Creates, previews, tests and publishes branded emails with protected content. | CRM | **Partly** — `EmailComposer.tsx`, `email-blocks.ts` support composition and checks, without locked brand components | High — maintain approved brand content | M | [MCN email builder](https://help.salesforce.com/s/articleView?id=mktg.mktg_content_email_create.htm&language=en_US&type=5) |
| Communication subscriptions | MCN Growth/Advanced | Stores channel and subscription-specific consent. | CRM | **Partly** — `campaign-form.ts`, `outreach.ts` retain submission consent and general suppression | Medium — useful when marketing categories expand | M | [Consent management](https://help.salesforce.com/s/articleView?id=sf.mktg_consent_tools_ref.htm&language=en_US&type=5) |
| Wait Until Event | MCN Growth/Advanced, Flow | Resumes an automated flow when an engagement event occurs. | CRM | **Partly** — `mailbox.ts`, `funnels.ts` act on specific events without a configurable general mechanism | High — useful for reply-based work | M | [Wait Until Event](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_wait_until_event.htm&language=en_US&type=5) |
| AI-based flow decisions | MCN Growth/Advanced, Einstein Decision | Uses engagement predictions to select different paths. | Einstein | **No** — `funnels.ts` does not use predictive engagement decisions | Low — limited value at IMT scale | L | [Einstein Decision](https://help.salesforce.com/s/articleView?id=platform.flow_ref_elements_mktg_einstein_decision.htm&language=en_US&type=5) |
| AI campaign preparation | MCN, generative AI features | Creates campaign briefs, campaign components and suggested audiences. | Einstein | **Partly** — `funnels.ts` generates email sequences, while `campaigns.ts` manages campaign records separately | Medium — useful for Managers | M | [MCN AI features](https://help.salesforce.com/s/articleView?id=mktg.mktg_admin_setup_einstein.htm&language=en_US&type=5) |
| Two-way marketing conversations | MCN, Conversational Email with Agentforce and Data 360 | Processes campaign replies and routes them according to their intent. | Agentforce | **Partly** — `mailbox.ts`, `inbox.ts`, `reply-intelligence.ts` already support two-way project outreach | High — build on the existing Inbox | M | [Conversational Email](https://help.salesforce.com/s/articleView?id=mktg.mktg_content_conversational_email.htm&language=en_US&type=5) |

---

## 1.11 Important IMT findings

### A. Incoming unsubscribe requests need stronger protection

**Priority: High**

The relevant code paths are:

- `reply-intelligence.ts:156–183` recognises explicit unsubscribe phrases.
- `mailbox.ts:207–220` stores the automatically recognised category.
- `mailbox.ts:278–307` stops applicable queued sequences based on the sequence's reply setting.
- `inbox.ts:300–317` invokes durable suppression when a person explicitly marks a reply Unsubscribe.
- `outreach.ts:50–83` maintains the workspace-wide suppression.
- `tests/inbox-owners.test.ts:800–813` tests the human classification path.

I found no corresponding durable suppression call in the automatic unsubscribe detection path.

This creates a potential gap when an unsubscribe request arrives by reply, especially if the sequence has its stop-on-reply option disabled.

**Recommended behaviour**

1. Identify an explicit unsubscribe request using the existing deterministic detection.
2. Immediately prevent further sends to the affected address.
3. Stop applicable sequences regardless of the ordinary reply setting.
4. Show the event in the Inbox and contact history.
5. Require a person to review ambiguous AI classifications.
6. Keep existing recipient-owned unsubscribe links and suppression history.

**Acceptance test:** A matched recipient replies “Please remove me” during a sequence whose stop-on-reply option is disabled. The next scheduled delivery must be refused, and a later manual send to that address must also be refused.

This is a static code finding. I did not execute the delivery workflow.

### B. Ask IMT cannot yet use the email capabilities already present

The existing assistant has three built-in skills.

- Start my day
- Explain company
- Find companies

The confirmed assignment workflow demonstrates how to propose a change safely.

Relevant evidence:

- `server/assistant/skills.ts:41–58`
- `server/assistant/tools.ts`
- `server/assistant/actions.ts`
- `docs/guides/assistant/user-guide.md:183–205`
- `docs/plans/imt-v2/assistant-roadmap.md:15–25`

The roadmap already places email drafting in Release 6.

The current assistant deliberately excludes email bodies, replies, contact details, private notes and call notes from general chat context. That protects information but means the new email features need a deliberate design.

**Recommended approach:** Let Ask IMT invoke the existing specialised drafting service through a restricted server action. Return a proposed draft to an authorised review screen. Keep private communication outside general chat history.

### C. The README understates current sequence functionality

`README.md` still describes an earlier setup with three messages and a simpler mailbox arrangement.

Current code and the Phase 2 guide establish that IMT supports:

- Multiple branded mailboxes.
- Four sequence steps.
- Email and call steps.
- Optional email variants.
- Return-date handling for absence replies.
- Per-contact enrolment.
- AI sequence creation.

Relevant evidence includes `funnels.ts:272–273, 347–384`, `shared/funnels.ts`, `mailboxes.ts` and `docs/guides/phase-2/user-guide.md`.

The comparison uses the current implementation wherever the older documentation differs.

### D. IMT's existing warm-lead feature is useful but narrow

`calls.ts:269–327` finds companies that opened messages at least twice or completed a sequence without replying. It currently restricts this to unassigned companies.

An owner-specific equivalent would give BDAs a practical follow-up list without needing predictive AI.

---

# 2. Not relevant to IMT

These Salesforce capabilities should remain outside the immediate product scope.

| Feature | Reason |
|---|---|
| Visualforce template programming | A controlled visual editor is easier for small teams to maintain. |
| Unrestricted mass email | Conflicts with IMT's qualification, recipient and mailbox controls. |
| High-volume enterprise sending allocations | IMT benefits from deliberate, lower-volume outreach. |
| Fully autonomous email sending | A person must remain responsible for AI-generated customer communication. |
| Automatic approval after a review timeout | An unanswered proposal should expire without sending. |
| General-purpose Flow or Apex development | A small set of understandable outreach rules covers the immediate need. |
| Full Journey Builder replica | Excessive complexity for the existing four-step outreach model. |
| Data 360 infrastructure | IMT already stores the relevant customer and outreach history locally. |
| Predictive sending-time models | Many companies receive too few emails to support reliable predictions. |
| Predictive engagement frequency | The existing recipient cap already provides strong protection. |
| Advertising and retail customer journeys | IMT focuses on business development and sales-qualified companies. |
| Automatic import of everyone found in a mailbox | Conflicts with IMT's contact evidence and privacy rules. |
| Automatic marketing emails after form submission | Campaign submissions still require qualification before outreach. |
| Native LinkedIn messaging automation | Manual LinkedIn tasks would deliver much of the value with less complexity. |
| IP-based reader profiling | IMT deliberately avoids storing recipient IP addresses for open tracking. |
| Automatic deletion of absence replies | Preserving the reply helps explain why a sequence was delayed. |
| Separate enterprise analytics products for email agents | Existing scorecards and outreach reports can accommodate the useful measures. |

---

# 3. Not confirmed

The following points should not be treated as established Salesforce behaviour.

| Question | What I found |
|---|---|
| Is there a universal Salesforce “pause every cadence on any reply” switch? | Salesforce documents reply listeners, track changes, exit rules, manual pauses and automated actions. I did not confirm a universal switch covering every cadence configuration. [Reply branching](https://help.salesforce.com/s/articleView?id=sf.se_cadences_example_1.htm&language=en_US&type=5), [Automated Actions](https://help.salesforce.com/s/articleView?id=sales.hvs_automated_actions_create.htm&language=en_US&type=5) |
| Does standard Sales Engagement automatically understand positive and negative reply sentiment? | Positive and negative tracks are documented. Their existence does not establish automatic natural-language sentiment interpretation. [Cadence tracks](https://help.salesforce.com/s/articleView?id=sf.se_cadences_builder_2.htm&language=en_US&type=5) |
| Does standard Einstein Email Insights provide exactly IMT's seven reply categories? | Out-of-office detection and custom insights are documented. I could not verify an identical standard seven-category taxonomy. [Email Insights](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_setup_enable_email_insights.htm&language=en_US&type=5) |
| Does Salesforce Inbox have a universal “remind me if nobody replies” option? | Quick Cadences and task reminders support follow-up workflows. I could not establish a universal conditional reminder inside every Inbox composer. [Quick Cadences](https://help.salesforce.com/s/articleView?id=sales.hvs_quick_cadences.htm&language=en_US&type=5) |
| Does Sales Engagement automatically extract an absence return date and resume all ordinary cadences? | Salesforce documents absence insights and timed pauses separately. I did not confirm equivalent automatic date extraction and resumption in every cadence. [Timed pause](https://help.salesforce.com/s/articleView?id=release-notes.rn_sales_hvs_scheduled_pause_target.htm&language=en_US&release=236&type=5) |
| Can a standard cadence generate a fresh AI message at every automated email step? | Standard automated steps and Agentforce's dedicated agent cadence are documented separately. I did not verify this as a general standard-cadence capability. [Email steps](https://help.salesforce.com/s/articleView?id=sf.hvs_considerations_email.htm&language=en_US&type=5), [Engagement agent](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_intro.htm&language=en_US&type=5) |
| Is all email click tracking included without additional permissions? | Salesforce's integration comparison mentions clicks in both integration columns, while other documentation requires Inbox permissions and tracking setup for particular workflows. Entitlement depends on the sending surface. [Integration comparison](https://help.salesforce.com/s/articleView?id=email_int_features.htm&language=en_US&type=5), [SE tracking](https://help.salesforce.com/s/articleView?id=sf.hvs_considerations_email.htm&language=en_US&type=5) |
| Does standard Sales Cloud provide dynamic unsubscribe links for all list emails? | Salesforce explicitly says its standard list and mass email features lack this built-in mechanism. Marketing Cloud products offer it. [Salesforce clarification](https://help.salesforce.com/s/articleView?id=000384350&language=en_US&type=1) |
| Is the same Agentforce Engagement licence sufficient for every configuration? | Overview pages mention Einstein for Sales, while newer setup and monitoring pages specify the Agentforce Engagement add-on. Confirm the complete licence combination before purchasing. [Overview](https://help.salesforce.com/s/articleView?id=sf.sales_agent_sdr_parent.htm&language=en_US&type=5), [Monitoring](https://help.salesforce.com/s/articleView?id=sales.sales_agent_sdr_monitoring.htm&language=en_US&type=5) |
| Are all historical Agentforce SDR actions still appropriate for new agents? | Salesforce documents a different action structure for newer agents and warns against mixing versions. [Current and legacy actions](https://help.salesforce.com/s/articleView?id=sales_agent_sdr_topics_actions_prompts.htm&language=en_US&type=5) |

---

# 4. Top 10 ideas for IMT

The numbering gives the overall priority across both groups.

## CRM

### 1. Close the incoming unsubscribe gap

**Value: High · Size: S**

An explicit unsubscribe received by email should immediately prevent further contact.

Show a clear status:

> This person asked us to stop emailing them. Further emails are blocked.

Apply the existing workspace-wide suppression mechanism. Keep uncertain AI interpretations in a review queue.

**Measure:** Number of sends attempted or completed after a confirmed unsubscribe.

### 2. Add a personal follow-up queue

**Value: High · Size: M**

Extend Today with one section called **Follow-ups**.

Include:

- Replies waiting for an answer.
- People who asked to be contacted later.
- Introductions with no reply after the selected period.
- Completed sequences without a response.
- Calls requiring another attempt.
- Promised information that has not been sent.

Each item should show why it is due and offer **Open**, **Remind me later** and **Mark done**.

Use the existing owner, project, working-hours and contact controls.

**Measure:** Overdue follow-ups and average response time.

### 4. Add individual sequence pauses and simple conditional steps

**Value: High · Size: M**

Allow a BDA to pause a company's sequence until a chosen date without pausing everyone else.

Start with five understandable rules:

- If they reply, stop and show the reply.
- If they ask to be contacted later, offer a reminder date.
- If they are away, use their return date.
- If there is no reply, create a call or email task.
- If they unsubscribe or permanently bounce, block further delivery.

A person confirms any AI-proposed change to the sequence.

**Measure:** Unnecessary follow-ups and missed requested contact dates.

### 6. Build an approved brand and template library

**Value: High · Size: M**

Give templates a short set of management fields.

| Field | Example |
|---|---|
| Name | Website review introduction |
| Brand | Selected workspace brand |
| Purpose | First email |
| Service | Website improvement |
| Owner | Template author |
| Status | Draft / Approved / Retired |
| Revision | 3 |
| Available to | Project team |

Add reusable snippets, approved signatures, optional follow-up attachments and a preview with sample company data.

First-email restrictions must take precedence over template contents.

**Measure:** Template reuse, corrections before sending and reply rates by revision.

### 8. Add Send Later for individual emails

**Value: High · Size: M**

Give the composer three options:

- Send now
- Send later
- Save draft

Show scheduled emails in the Outbox with edit, cancel and reschedule controls.

At delivery time, recheck qualification, recipient, authorisation, company revision, suppression, mailbox health, brand and daily limits.

A scheduled AI-generated draft requires explicit human approval before it enters the queue.

**Measure:** Scheduled delivery success and sends prevented by changed eligibility.

### 10. Improve email and sequence performance reporting

**Value: Medium · Size: M**

Show Managers which approaches lead to actual conversations.

| Measure | Why it matters |
|---|---|
| First emails sent | Outreach volume |
| Human replies | Genuine responses |
| Positive replies | Potential sales interest |
| Questions received | Opportunities requiring an answer |
| Calls booked | Progress towards commercial discussion |
| Hand-offs | Qualified opportunities passed to Sales |
| Permanent bounces | Address quality |
| Unsubscribes | Relevance and contact quality |
| Results by template revision | Which wording performs better |
| Results by sequence step | Which follow-ups are useful |

Keep opens as secondary information. Label small samples clearly.

**Measure:** Improvement in positive replies and booked calls per 100 first emails.

## AI assistant

### 3. Let Ask IMT prepare an email

**Value: High · Size: M**

Connect Ask IMT to `compose.ts` and the existing email editor.

Example request:

> Draft a first email for this company using the strongest verified reason they might need us.

The assistant should return:

- Suggested subject.
- Proposed email.
- Evidence used.
- Missing information.
- Any reason sending is currently blocked.
- **Open in composer**.

The person reviews, edits and presses Send.

The assistant must continue respecting the qualification gate, project boundaries, role restrictions, brand, recipient limits and first-email rules.

**Measure:** Draft acceptance, editing time and unsupported claims caught during review.

### 5. Turn replies into proposed next actions

**Value: High · Size: M**

Extend the existing reply classifier so each suggestion includes a useful next step.

| Incoming reply | Assistant proposal |
|---|---|
| “Can you send your prices?” | Prepare an answer using approved pricing information |
| “Speak with our purchasing team.” | Suggest verifying the referred contact |
| “Try us again in March.” | Prepare a dated reminder |
| “Can we meet next week?” | Prepare a meeting response |
| “We are interested.” | Prepare a Sales hand-off |
| “We already have a supplier.” | Suggest an objection category and a suitable response |

The person confirms the proposed category, reminder or hand-off. The person separately sends any email.

Use the existing Inbox and the restricted reply service. Avoid copying private correspondence into general assistant chat history.

**Measure:** Time from receipt to response and the percentage of correctly suggested actions.

### 7. Add reusable AI email instructions

**Value: High · Size: M**

Create a small Manager-controlled equivalent of Prompt Builder.

Example:

**Instruction name:** Website improvement introduction

**Purpose:** First contact

**Instructions:**

> Use one verified website finding. Explain its practical effect. Ask one short question. Avoid unsupported claims, links and attachments.

Allow Managers to select approved input sources:

- Company DNA.
- Current qualification.
- Published service information.
- Verified website findings.
- Relevant signal.
- Approved brand information.
- Confirmed sender evidence.

Add preview, revision history, approval and rollback. Test each instruction against sample records before publishing.

**Measure:** Draft quality by instruction version and number of corrections required.

### 9. Prepare post-call and post-meeting follow-ups

**Value: High · Size: M**

After a person records a call result, offer **Prepare follow-up**.

The assistant should show:

- Confirmed outcome.
- Agreed next action.
- Proposed deadline.
- Proposed email.
- Any missing information needed before sending.

Example:

> They asked for an example of previous work and a call next Thursday. I can prepare the email and reminder for your review.

Use only information the person confirms for that purpose. Preserve the current restriction that Sales cannot send ordinary outreach emails.

**Measure:** Percentage of promised follow-ups completed on time.

---

# 5. Recommended implementation order

| Phase | Deliverables | Main existing code to reuse |
|---|---|---|
| 1. Safety and follow-ups | Unsubscribe protection, personal reminders, overdue follow-up queue | `outreach.ts`, `inbox.ts`, `reply-intelligence.ts`, `today.ts` |
| 2. Assistant drafting | Ask IMT email preparation, proposed reply actions, human review | `compose.ts`, `assistant/tools.ts`, `assistant/actions.ts`, `IncomingReplies.tsx` |
| 3. Sequence improvements | Individual pauses, manual email tasks, conditional next actions, Send Later | `funnels.ts`, `shared/funnels.ts`, `shared/schedule.ts`, `EmailComposer.tsx` |
| 4. Template management | Approved brand templates, reusable AI instructions, previews and revisions | `workspace.ts`, `email-templates.ts`, `email-blocks.ts` |
| 5. Learning and integration | Template performance, post-call drafts, calendar connection and optional native mailbox integration | `analytics.ts`, `scorecard.ts`, `sales.ts`, `mailboxes.ts` |

## Rules to retain throughout

- A company must be checked and qualified before outreach.
- The existing stored role and project membership determine access.
- View as remains read-only.
- The selected brand controls the available sending mailbox.
- First emails remain plain text, under 80 words, without links, attachments or tracking images.
- Recipient suppression and sending limits remain workspace-wide.
- Every AI-proposed change requires human confirmation.
- A person deliberately sends customer-facing emails.
- AI must not invent company facts, services, prices or commitments.
- Reply text and contact information remain outside unrestricted assistant context.
- Scheduled delivery rechecks the current record and eligibility.
- Existing delivery and qualification history remain separate.

## Final assessment

IMT already has a credible alternative to the parts of Salesforce Sales Engagement that matter most for a small business-development team.

Its next advantage should come from helping a person answer four questions quickly:

1. **Who needs my attention today?**
2. **What happened in the last conversation?**
3. **What should I do next?**
4. **Can you prepare it for me to review?**

The existing composer, Inbox, qualification evidence, sequences and confirmed assignment workflow provide most of the foundation required to deliver that experience.

**Verification note:** This report uses live Salesforce documentation and release notes alongside a read-only review of the IMT guides, plans, source code and relevant tests. I did not run the application, execute tests, send emails or change any repository files. Implementation sizes and priorities are recommendations based on the current architecture.