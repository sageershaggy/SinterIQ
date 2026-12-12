# Task 3.4: Company page tabs: Profile (DNA), Outreach, Qualification, Activity

**Phase:** 3 · **Depends on:** 1.11 (the company page header) · **Size:** L (4–5 days)
**Implementer:** agy, then Claude reviews against the acceptance list
**Plan:** [plan.md](../plan.md) §5 Phase 3 row 3.4; gap plan §4 "Company page"; decision P3-6

## Why
Step 3 (Check) is one person reading one company. Today the facts are spread over nine tabs.
After this task the company page has four tabs, and the Profile tab is the company's DNA: who
they are, how they sell, what is weak, what changed and what to offer, each fact with its source
and date.

## What exists today
- The nine tabs are listed in `src/Leads.tsx:1773-1814` and rendered in `:1815-2154`. The tab
  type is `LeadTab` in `src/navigation.ts:5-16`; the route
  `#projects/<id>/leads/<leadId>/<tab>` is parsed at `src/navigation.ts:56` and built by
  `leadLink` (`:60-67`). The default is `overview` (`src/Leads.tsx:200`, `src/navigation.ts:45,56`).
- Deep links to a tab exist in: `src/Calls.tsx:208,375` (`calls`), `src/ConversionDashboard.tsx:193,293`
  (`email`), `:243` (`calls`), `:341` (`overview`), `src/Notifications.tsx:21-28` (`reasoning`,
  `calls`, `email`, `overview`), `src/Mailbox.tsx:99`, `src/CompanyOverview.tsx:453,674`
  (`onTab('reasoning')`), `:573` (`onTab('campaigns')`), `src/Leads.tsx:1115` (`email`) and
  `:2096` (`campaigns`), `src/LeadComments.tsx:23,30`. Bookmarked and emailed links with the old
  names must keep working.
- The header (name, score, research and qualify buttons, status, assign) is `LeadHeader` and
  `LeadStatus` at `src/Leads.tsx:1703-1730`; task 1.11 redoes it with "Step n of 7". This task
  does not touch the header.
- The Overview content is `CompanyOverview` (`src/CompanyOverview.tsx:328-787`): quick decision
  card (`:578`), research section (`:586`, defined `:140`), Company card (`:590`), Research summary
  (`:670`), "Still to confirm" gaps (`:746`), `ContactsCard` (`:758`), Recent activity (`:772`).
- Data already stored that a DNA page can use: current values with their source and date
  (`lead_field_history`, `server/field-history.ts`; `lead_research_citations`,
  `server/research-schema.ts:17-27`; `GET …/leads/:leadId/research-profile`,
  `server/lead-research.ts:709`), the list's own columns (`leads.list_data`), the latest run's
  `criteria`, `gaps`, `blockers`, `opportunity`, `service_fit`, `outreach` and `pages_read`
  (`shared/types.ts:166-198`), evidence of kind `site_health` and `website` (`:211`), people
  found on the site (`lead_contacts`), and posts (`signals`, `server/signals-schema.ts`).
- The mock-up: `renderCompany` (`IMT-prototype.html:10996`), the four tabs
  `renderCompanyProfileTab` (`:11240`), `…OutreachTab` (`:11507`), `…QualificationTab` (`:12016`),
  `…ActivityTab` (`:12147`). The five DNA cards and their footnote "Refreshes weekly while the
  score is 80 or more" are `:11337-11373`. Locked companies show a card instead of the DNA
  (`renderDnaGate`, `isLocked`).

## What changes

### Where each current tab goes

| Today (tab id, title) | New home | What moves |
|---|---|---|
| `overview` Overview | **Profile** | Company card with sources, list data, contacts card, research controls ("Missing details", "What the last research did"), gaps. The quick decision card moves to Qualification. "Recent activity" moves to Activity. |
| `email` Email & templates | **Outreach** | Composer, outcome form, incoming replies, email history. |
| `campaigns` Campaigns | **Outreach** | The "Sequences" section (enroll, progress). The word "Campaigns" is dropped here; it means the online form (3.1). |
| `calls` Calls | **Outreach** | The calls list and form, as one more kind of entry in the same page. |
| `reasoning` Reasoning | **Qualification** | Metrics, fit bands, why, findings, outreach box, criteria, exclusions, gaps, next steps, and the "Record your review" form. |
| `evidence` Source evidence | **Qualification** | The evidence list (a section "Evidence"). |
| `history` Analysis history | **Qualification** | Runs list and "Human review record" (a section "History"). |
| `feedback` Training feedback | **Qualification** | The feedback form and list (a section "Training feedback"). |
| `comments` Comments | **Activity** | Comments, with the status history (`StatusHistory`, `src/LeadStatus.tsx`). |
| (inside Overview) Recent activity | **Activity** | `ActivityLog` events, the per-company research log (`ResearchTrail`), field history. |

New tab ids: `profile`, `outreach`, `qualification`, `activity`. Default is `profile`.

### Data
None in the database. One new shared file `shared/lead-tabs.ts` (pure, testable in
`tests/*.test.ts`):

```ts
export const leadTabs = ['profile', 'outreach', 'qualification', 'activity'] as const;
export type LeadTab = (typeof leadTabs)[number];
export type LeadSection = 'email' | 'sequences' | 'calls' | 'reasoning' | 'evidence'
  | 'history' | 'feedback' | 'comments';
/** Old tab names still open: they land on the new tab and scroll to the old content. */
export const legacyTabs: Record<string, { tab: LeadTab; section?: LeadSection }> = {
  overview: { tab: 'profile' },
  email: { tab: 'outreach', section: 'email' },
  campaigns: { tab: 'outreach', section: 'sequences' },
  calls: { tab: 'outreach', section: 'calls' },
  reasoning: { tab: 'qualification', section: 'reasoning' },
  evidence: { tab: 'qualification', section: 'evidence' },
  history: { tab: 'qualification', section: 'history' },
  feedback: { tab: 'qualification', section: 'feedback' },
  comments: { tab: 'activity', section: 'comments' },
};
export function resolveTab(raw: string): { tab: LeadTab; section?: LeadSection };
```
`resolveTab` returns the new tab for a new name, the mapped pair for an old name, and
`{ tab: 'profile' }` for anything else.

### Server
One new read route, so every DNA fact is built in one place with its source and date (and so a
role check sits on the server, not in the browser):

`GET /api/projects/:projectId/leads/:leadId/dna`
- Caller: any member of the project. 200 JSON `{ ready, score, facts }`. 404 for a non-member,
  another project's company, or an unknown id (`getProject` then `getLead` scoped by project,
  `server/app.ts:195`, `:363`).
- **Gate (task 1.3):** while the stage is before Qualified, the response has `ready: false` and
  no contact email or phone in any fact. The facts themselves (public company information) are
  returned, as the mock-up's "Check" step needs them.
- New file `server/company-dna.ts`: `buildDna(db, project, lead)`. No AI call, no network, no
  write. Each fact is `{ text, source_label, source_url, date, quote? }`.

How each section is built (all from stored data, decision P3-6):

| Section | Built from | Source and date shown |
|---|---|---|
| Who they are | `leads` industry, city and country, employee count, website; each `leads.list_data` pair | The latest `lead_field_history` row for the field (origin "Verified by research" + page + `changed_at`, "Entered by <person>", "From your list"); list data: "Your lead list" + the lead's `created_at` |
| How they sell | The latest current run's `criteria` with `outcome='MATCH'`: the rule text and its `evidence` sentence; roles sought (`research-profile.roles_sought`); accepted signals (`signals` with this `lead_id`) | The evidence item the criterion cites (`source_ids`) with its `captured_at`; signal URL and `posted_at` |
| What is weak | The run's `blockers`, `gaps`, and evidence of kind `site_health` (observations such as no booking form, slow site) | "Qualification run #n" and `created_at`; site-health `captured_at` |
| What changed | `company_changes` (task 3.5), newest 4; before 3.5 ships: `lead_field_history` rows with origin `research` or `person` in the last 90 days | The note's `source_url` and `detected_at` |
| What to offer | The run's `opportunity.summary`, the lead's `service_fit` (GOOD first), and `outreach.why_qualified`; the person to speak to: `outreach.contact_name` and role (names only, no email or phone) | The run id and date, and the cited evidence |

A run counts only when current (`lead.stale` false). A stale run's facts are returned with
`stale: true` and the page says "These facts are from an earlier analysis."

### UI
Files: `src/Leads.tsx` (tab bar and bodies), `src/navigation.ts`, `src/CompanyOverview.tsx` (split
into Profile parts), new `src/CompanyProfile.tsx`, `src/CompanyProfile.css`, new
`src/CompanyOutreach.tsx`, `src/CompanyQualification.tsx`, `src/CompanyActivity.tsx` (thin
wrappers that import the existing components), `src/Notifications.tsx:21-28`, and every link in
the list above.
- `src/navigation.ts`: `leadTabs` and `LeadTab` come from `shared/lead-tabs.ts`; `readRoute`
  (line 31) calls `resolveTab(parts[4])` and returns `{ tab, section }`; `leadLink(…, tab = 'profile')`.
  Calling code that passes an old name keeps compiling through the `LeadSection` type but should be
  changed to the new pair. Update each caller listed in "What exists today".
- Tab bar (`src/Leads.tsx:1773`): four tabs, wording "Profile", "Outreach", "Qualification",
  "Activity", `role="tab"`, `aria-selected`, arrow-key navigation between tabs, and the selected
  tab stays in the URL.
- **Profile**: layout of the mock-up, five cards (Who they are, How they sell, What's weak, What
  changed, What to offer) fed by the `dna` route, each fact with a source button showing the
  quote and "source · date" (mock-up `evidence-btn`). The right column keeps contacts, brand
  (1.7), "Where it came from" (3.3), Sales and Deal panels (1.8, 1.9). The research buttons and
  "Missing details" stay here. The footnote "Refreshes weekly while the score is 80 or more. Next
  on <date>." and the button "Refresh now" appear when task 3.5 is installed; until then the
  footnote and button are hidden.
- A company before Qualified shows the mock-up's locked card in place of "What to offer" contact
  details only (the facts stay visible).
- **Outreach**: one page with four stacked sections and a section menu ("Email", "Sequences",
  "Calls"); the existing components unchanged inside. When a `section` is in the route, scroll that
  section into view (reuse the 50 ms `scrollIntoView` pattern at `src/Leads.tsx:1546-1554`) and
  keep opening the composer when `openEmailComposer` is used (`:1556-1559`).
- **Qualification**: the quick decision card on top, then the five old tab bodies as sections
  Reasoning, Evidence, History, Training feedback, each collapsible; "Record your review" stays
  at the end of Reasoning exactly as now (`:2164`). Empty states unchanged ("Ready for a closer look").
- **Activity**: one list, newest first, of status changes, comments, research passes, and field
  history, with the comment form on top. Components: `ActivityLog`, `LeadComments`, `StatusHistory`,
  `ResearchTrail`.
- Keep every existing control and behaviour. The only visible removals are the nine tab buttons.
  Plain wording as in the mock-up.

### Access rules
- Unchanged: the tab a role may open is the same as before. Sales (1.1) sees Profile, Qualification
  (read only) and Activity; the Outreach tab shows calls and replies but no composer and no
  sequences (Sales cannot send, plan §3.2); its server routes already answer 403.
- The `dna` route follows the same scoping as every lead route. No new invariant beyond: "The DNA
  view (server/company-dna.ts) is built only from stored data, each fact with its source and date,
  and never returns a contact email or phone before the company is qualified."

## Tests (write these first)
`tests/lead-tabs.test.ts` (pure) and `tests/company-dna.test.ts` (server, `createApp` fixture).
1. `resolveTab`: each of the nine old names maps as in the table; the four new names map to
   themselves with no section; `''`, `undefined`, `'../x'`, `'PROFILE'` give `profile`.
2. `readRoute('#projects/3/leads/9/calls')` returns tab `outreach`, section `calls`;
   `…/9/overview` returns `profile`; `…/9` returns `profile`; `…/review/9/reasoning` keeps the
   queue view and maps the tab.
3. `leadLink(3, 9)` ends `/profile`; no caller in `src/` still passes an old tab name (a test that
   greps `src/` for `leadLink(` calls with a legacy name and fails if any are found).
4. `dna` route: 200 for a member; 404 for a non-member, for another project's lead id and for an
   unknown id; 401 without a session.
5. Sections: for a fixture company with field history (import, person, research), a current run
   with two MATCH criteria, one gap, one blocker, a `site_health` evidence item, an opportunity,
   service fit and an accepted signal, each section holds the expected facts and each fact has a
   non-empty `source_label` and a valid ISO `date`.
6. A stale run: facts flagged `stale: true`; a company with no run: sections hold only "Who they
   are" and "What changed", and the others are empty arrays, not errors.
7. Before Qualified (needs 1.3): no fact contains the contact email or phone; the contact name
   and role may appear; after qualification the same call is unchanged (the DNA never carries
   email or phone at any stage).
8. The route writes nothing (row counts of every table equal before and after) and makes no
   network or AI call (the `noAi` generator and a throwing `fetchWebsite` are never called).
9. A contact erased from the company disappears from the DNA response.
10. UI (browser preview or render test): four tabs present, nine gone; each legacy link opens the
    right tab and scrolls to its section; arrow keys move between tabs; Sales sees no composer.

## Acceptance
- [ ] The company page has exactly four tabs and every old control is still reachable.
- [ ] Every old link and bookmark opens the right place.
- [ ] Each DNA fact shows its source and date; a fact with none is not shown.
- [ ] No contact email or phone reaches the DNA response.
- [ ] Tests 1 to 10 pass; `npm test` and `npm run build` pass.
- [ ] The `AGENTS.md` sentence above is added.

## Out of scope
The header and "Step n of 7" (1.11). The scheduled refresh and the "What changed" notes
themselves (3.5). New prose DNA sentences written by AI (needs its own checked AI step; later).
The image, video and WhatsApp sections of Outreach (Phase 4).

## Open questions
1. The mock-up's DNA cards hold short prose sentences ("Launched 6 new Dubai Creek Harbour
   pages…"). Today's stored data gives quote-backed facts, not sentences. Is the factual layout
   above acceptable for Phase 3, with a verified AI summary as a later task (P3-6)?
2. "How they sell" depends on what the project's published rules ask. For a project whose rules do
   not mention selling, the card will hold little. Should a project be able to name which rules
   feed which card?
3. Should the Outreach tab hide the "Sequences" section from a BDA while a company is before
   Qualified, or show it greyed out with the gate's message? This task greys it out.
