# What Salesforce has that IMT does not (December 2026)

**Status:** approved on 18 Dec 2026; being built under the [Salesforce-parity programme](../../plans/imt-v2/salesforce-parity/README.md).

Seven parts of Salesforce Sales Cloud, Marketing Cloud, Einstein and Agentforce were researched on 18 Dec 2026
with live web search, mostly on help.salesforce.com. Each part was also checked against the IMT code (Yes / Partly / No, with the file).
Codex did parts 1, 3 and 6. agy (Gemini 4 Neon High) did parts 2, 4, 5 and 7. Claude checked their claims against
the code and wrote this page. The shared brief is in [brief.md](brief.md).

| Part | Salesforce areas | Report |
|---|---|---|
| 1 | Lead object, Web-to-Lead, assignment rules, duplicates, conversion, Einstein Lead and Behavior Scoring, enrichment, Prospecting and SDR agents | [1-leads.md](1-leads.md) |
| 2 | Campaign and CampaignMember, Account Engagement (forms, Engagement Studio, scoring and grading), Marketing Cloud Next, Agentforce Campaigns | [2-campaigns.md](2-campaigns.md) |
| 3 | EmailTemplate, list email, tracking, Activity Capture, Einstein Sales Emails, Prompt Builder, Sales Engagement cadences, reply handling | [3-email.md](3-email.md) |
| 4 | Opportunity, Path, pipeline inspection, Opportunity Scoring, Deal Insights, forecasting, Sales Coach | [4-funnel.md](4-funnel.md) |
| 5 | Account, Contact, Task and Event, calls, Conversation Insights, meeting prep, Slack, mobile | [5-accounts.md](5-accounts.md) |
| 6 | Atlas Reasoning Engine, Agentforce Assistant, Agent Builder, topics and actions, Trust Layer, Testing Center, Command Center, all sales agents, pricing | [6-agentforce.md](6-agentforce.md) |
| 7 | Reports, dashboards, CRM Analytics, Tableau Next, data quality, Flow, audit, goals, manager views | [7-analytics.md](7-analytics.md) |

Each report has the full feature table with source links, a list of what is not relevant to IMT, a list of what
could not be confirmed, and that part's top 10 ideas.

## What IMT already does well
Evidence-based qualification with quotes from the company's own site, the qualified gate before any email,
brands and mailboxes, sequences that stop on a reply, hand-off to Sales, signals, the Start my day list, and
an assistant that asks a person to confirm a change. Salesforce has these in many separate paid products;
IMT has them in one flow for small teams.

## Checked in the code
- **Real gap:** a reply that says "unsubscribe" is labelled, but the address is blocked only after a person
  chooses that outcome in Inbox. A sequence set to continue after replies would keep emailing until then
  (`server/mailbox.ts` `linkedReply`, `server/inbox.ts`).
- **Confirmed missing:** expected value and close date for open deals (`deals` keeps the amount only at Won or Lost),
  saved list views, a screen to read the audit log, and a duplicate review that can merge two companies.

## Proposed phases

Each phase is useful alone, starts locally, and ends with a team guide and a test guide.
The two tracks can run side by side, in separate worktrees.

### CRM track

| Phase | What people get | Size |
|---|---|---|
| **C1. Safety and quick wins** | An "unsubscribe" reply blocks the address at once. Saved, shareable list views. Days in stage and a "no activity for 7 / 14 / 30 days" filter. Lost reasons from a list, plus competitor and won reason. More alerts: hand-off waiting, deal won or lost, mailbox paused, 15 minutes before a call, plus a calendar invite file for booked calls. A Manager screen for the audit and sign-in history. | S each |
| **C2. Funnel and forecast** | Open offer value, expected close date and confidence on Sales leads, Manager and Sales only. Expected revenue beside revenue won, and a monthly target. A "Next step" line on every company. Contacts added by hand, with a buying role. Your own dated tasks and a "My tasks" list. "What moved this week" on Pipeline, plus a Monday summary email. | M |
| **C3. Lead flow and clean data** | Assignment rules a Manager writes top to bottom and previews before turning them on. Possible duplicates shown with the reason, merged only after a person confirms. Inbound inquiries escalate when nobody acts, and the owner is told when a company writes again. Forms on your own website feed IMT, with the ad source (UTM). A report: do our checks find good customers? | M to L |
| **C4. Campaigns and email** | A template library per brand: draft, approved, retired, with revisions and snippets. A voice and approved-proof kit per brand for every AI draft. Send later. Pause one company's sequence until a date. Simple "if no reply, then" steps. Campaign dates, cost and payback, and a company in more than one campaign. Results by template revision and sequence step, and the best send times from your own replies. | M |
| **Later** | More than one deal per customer, calendar sync with Google or Microsoft, a Slack app, the Chrome extension showing a company's IMT status while browsing. | L |

### Assistant track

| Phase | What people get | Paid AI |
|---|---|---|
| **A1. Ask about the numbers** | Read-only questions about the pipeline, scorecard, campaigns and sequences, answered from exact counts. BDAs never see revenue. Start my day warns a Manager about stalled offers, falling reply rates and mailbox problems. Ctrl+K understands "qualified companies in UAE with no email". | Yes (chat) |
| **A2. Prepare me** | "Prepare for this call" and "Why contact this company now", each line tied to a quote, event or decision. | Yes |
| **A3. More Confirm cards** | Log a call result, set the next step, move a stage, set a Later date, give to Sales with a drafted note, reopen Not a fit, add up to 50 companies to a sequence, pause a campaign. One place lists every change the assistant has proposed. | Yes |
| **A4. Email help** | Draft a first email, a reply or a follow-up after a call, in chat. A person always presses Send, and every current gate stays. Replies are sorted and come with a suggested next step. | Yes |
| **A5. Find and fill in companies** | "Find companies like this" with the cost shown first, results with sources, import after Confirm. Missing details filled in, shown as old value, new value and proof. (Was Release 5 on the assistant roadmap.) | Yes |
| **A6. Coach** | The training coach and draft rules (Releases 3 and 4 on the roadmap), a short practice call with likely objections, and a library of approved answers. | Yes |
| **A7. Quality** | A screen showing assistant tests, use, cost and thumbs up or down, so a Manager can see if it is working. | No |

### Not worth building for IMT
Quotes, products and price books, territories, approval processes, a Flow-style automation builder, Data Cloud,
voice agents and full forecast hierarchies. They serve large sales teams; IMT's users are small teams.

## Suggested order
1. C1 and A1 together. Both are small, low risk and useful at once; C1 also closes the unsubscribe gap.
2. C2 and A2, since call preparation is better once deals have a value, a date and a next step.
3. A3 and A4, which reuse the Confirm card.
4. C3, C4, A5, A6 and A7 in the order the team asks for.

## Decisions for the user
1. Which phases, and in what order.
2. Whether BDAs may ever see deal values (today they cannot).
3. Whether the assistant's phases replace Releases 3 to 6 on the [assistant roadmap](../../plans/imt-v2/assistant-roadmap.md) or follow them.
