# IMT Salesforce-parity programme

**Approved by the user on 18 Dec 2026:** build every CRM and assistant phase in the
[Salesforce comparison](../../../research/salesforce-2026-12/README.md) except those marked "Not worth building".
BDAs may see deal values. Claude chooses the order. The look must be professional and like Salesforce.
No back-and-forth with the user: Claude decides and records decisions here. A guide book closes the programme.

Still needs the user: paid AI tests, push, sandbox and production (asked once, together, at the end).

## Decisions taken by Claude
1. The assistant phases replace roadmap Releases 3–6: A6 contains Releases 3 and 4 (coach, draft rules, build training),
   A5 is Release 5 (companies), A3 and A4 are Release 6 (contact and Sales). Release 7 (per customer) stays later.
2. Revenue rule changes: BDAs see deal values, expected revenue and revenue targets everywhere Managers and Sales do.
   AGENTS.md is updated in the stream that changes it (W1-D), and every test that asserted the old rule is updated.
3. The user's local test IMT runs from the `SinterIQ-assistant-d` worktree, frozen at the tested build, so that
   merges into the integration branch never change what they are using. It moves forward only after a passed paid test.
4. Every AI feature uses the existing connector, budget, `liveAccess` checks and the Confirm card. Chat stays locked
   behind `testVersion` until one paid test at the end covers all new tools.
5. Calendar sync and the Slack app are built behind settings that need the customer's own app credentials.
   Without credentials the feature is hidden, and tests use local fakes. No real Google, Microsoft or Slack calls in tests.

6. After a Codex review of this plan (21 findings, all accepted), each Wave 1 stream gets a second pass with exact fixes:
   unsubscribe acts only on a clear request in the newly written part of a reply, never on quoted footers; one
   recipient-specific unsubscribe operation; an audited Manager correction for wrong automatic blocks; the assistant stream owns
   the lead filter files in Wave 1; a written forecast contract (monthly recurring value, weights 0.7 / 0.4 / 0.1); the commercial
   next step is `sales_next_step`; calendar UIDs survive moved calls; alerts have durable delivery records.
7. **Monday summary email:** sent by the workspace's system sender only to active members who have not turned it off in their
   account settings, at 08:00 workspace time on Mondays, with counts and links only (no contact data). AGENTS.md is updated to allow it.
8. **Several deals per customer (Wave 4):** forecast fields move from the hand-off to a per-deal row by a migration that copies
   them to the first deal; close-date history and reasons attach to the deal.
9. **Assistant privacy in later waves:** every new assistant source gets a projection (what fields, what length, what is masked)
   written into its brief and AGENTS.md before it is built. Email bodies and call notes go to the AI only when the person asks for
   a draft or summary of that one item, never in background tools.

10. **Must-have rules (roadmap decision 2):** in this build they are a flag shown to people and do not change the score.
11. **Wave 4 split** into W4-A1 (several deals, after W2-A), W4-A2 (calendar, Slack, extension; independent), W4-B (A5, after W3-B),
    W4-C (A6, after W3-B) and W4-D (A7 quality; independent), so no coder waits. Coders are reassigned the moment one finishes.
12. **Final QA (user, 18 Dec 2026):** after everything is merged into sandbox, Claude, Codex and agy each run an independent code
    check and hands-on test pass, report bugs to Claude, and Claude orchestrates the fixes.

## Look and feel standard ("IMT Lightning")
Salesforce Lightning is the reference for layout and density, not for colours or branding. No Salesforce names,
logos or icons. Keep IMT's fonts and the "Mineral & saffron" colours.

Shared components live in `src/ui/` (one file each, one CSS file each) and every new or reworked page uses them:

| Component | What it looks like |
|---|---|
| `PageHeader` | Object icon in a coloured square, object name small above, page title, a **list view picker** (`All companies ▾`), record count and "sorted by" line, action buttons on the right with an overflow `▾` menu. No marketing headlines or taglines. |
| `DataTable` | Compact rows (40 px), sticky header, sortable columns, checkbox column, row action menu (`▾`) at the end, inline status badges, optional column chooser, empty state with one action. |
| `ListViewPicker` | Saved views: pinned, mine, shared; "New view", "Rename", "Share with project", "Delete"; filters shown as chips under the header. |
| `RecordHeader` (highlights panel) | Icon, record type, record name, follow/assign action, then a row of 4–6 key fields (Stage, Owner, Brand, Fit score, Expected value, Close date). Action button group with at most 3 visible buttons and the rest in `▾`. |
| `Path` | Stage chevrons with the current stage highlighted, "Mark as current stage" button and a collapsible "Guidance for success" panel with the key fields for that stage. |
| `RecordLayout` | Two columns: main tabs (Details, Related, Qualification, Outreach) and a right column for **Activity** (composer tabs: Email, Call, Task, Note; then an upcoming and past timeline). |
| `RelatedList` | Card with title and count, compact table of up to 5 rows, "View all", "New" button. |
| `Kanban` | Columns per stage with count and summed value, compact cards (name, owner avatar, value, close date, days in stage, stalled flag), drag to move stage when the user may, otherwise a menu. |
| `ActivityTimeline` | Grouped by "Upcoming & overdue", then by month; each item has an icon, title, actor, time, expandable body. |
| `UtilityBar` | Bottom-right docked buttons (Assistant, My tasks, Notes) that open a docked panel, replacing floating buttons. |
| `Modal`, `Toast`, `Badge`, `Avatar`, `Menu`, `Tabs`, `EmptyState`, `Spinner`, `FormField` | Consistent sizes: controls 32 px high, radius 4–6 px, 13–14 px text, 12 px labels in muted ink. |

Rules: tables over cards for lists; no page uses more than one large number band; headings 18–22 px; 16 px page padding;
keyboard focus visible; works at 1440, 1024 and 390 px (tables become stacked rows on phones).

## Waves and streams
Each stream has a brief in this folder, runs in its own worktree and branch, writes tests first, and ends with
`npm run lint`, its own tests and `npm run build`. Claude reviews every stream's diff before merging into
`feat/imt-assistant`, runs the full suite after each merge, and resolves conflicts. Two streams never own the same file;
shared files (`server/app.ts`, `server/schema.ts`, `src/App.tsx`, `src/api.ts`, `src/index.css`, `AGENTS.md`) get small
additive edits only, and Claude merges them.

| Wave | Stream | Coder | Worktree | Scope |
|---|---|---|---|---|
| 1 | **W1-A UX foundation** | Codex | `-a` | `src/ui/*`; rebuild Companies list, company record page header and Path, Pipeline as Kanban, app shell with utility bar |
| 1 | **W1-B C1 safety and alerts** | agy | `-b` | Unsubscribe reply blocks at once; alerts (hand-off waiting, won/lost, mailbox paused, 15 min before a call); `.ics` invite; Manager audit and sign-in history (server + new Settings page) |
| 1 | **W1-C A1 assistant numbers** | Codex | `-c` | Read-only assistant tools for pipeline, scorecard, campaigns, sequences, revenue; Manager warnings in Start my day; Ctrl+K plain-English filters |
| 1 | **W1-D C2 data** | agy | `-e` | Deal value, expected close date, confidence, next step, won/lost reasons and competitor, monthly revenue target, manual contacts with buying roles, tasks; APIs and tests; revenue visible to BDAs |
| 2 | W2-A C1/C2 screens | Codex | `-a` | Saved list views, days in stage and inactivity filters, deal fields on record and Kanban, My tasks, What moved, Monday email |
| 2 | W2-B C3 lead flow | agy | `-b` | Assignment rules with preview, duplicate review and merge, inbound escalation, website form endpoint with UTM, "Do our checks find good customers" report |
| 2 | W2-C A2 prepare me | Codex | `-c` | Call prep and "why now" briefs with sources |
| 3 | W3-A C4 campaigns and email | agy | `-g` | Template library, brand voice kit, send later, per-company pause, if-no-reply steps, campaign cost and payback, multi-campaign, results by revision and step, send-time insights |
| 3 | W3-B A3 + A4 actions and email help | Codex | `-c` (branch `-w3b`) | New Confirm cards, proposals list, email drafting in chat, reply triage |
| 4 | [W4-A1 Several deals](w4-a1-several-deals.md) | next free | new | Per-deal rows, migration, forecast per deal, Deals related list (after W2-A) |
| 4 | [W4-A2 Calendar, Slack, extension](w4-a2-calendar-slack-extension.md) | Codex | `-h` | One-way calendar sync, Slack alerts and `/imt`, extension status card |
| 4 | [W4-B A5 Find and fill](w4-b-find-fill-companies.md) | next free | new | Find companies like this with cost, fill missing details (after W3-B) |
| 4 | [W4-C A6 Coach](w4-c-coach-training.md) | next free | new | Training coach, draft rules, build training, practice call, approved answers (after W3-B) |
| 4 | [W4-D A7 Quality](w4-d-assistant-quality.md) | agy | `-i` | Feedback buttons and Manager quality screen |
| 5 | Finish | Claude + Codex + agy | all | UX pass over every remaining page, Codex and Claude full reviews, Chrome check of every role and size, guide book |

## Definition of done for the programme
- Full suite and build pass; lint clean; no new `npm audit` high issues.
- Every screen checked in Chrome for Manager, BDA and Sales, and View as, at 1440, 1024 and 390.
- Codex (fresh session) and Claude review the whole programme separately; real findings fixed.
- Guide book `docs/guides/imt-guide-book.md` plus per-phase test guides.
- STATUS.md says exactly what is waiting for the user.
