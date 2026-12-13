# Task 1.11: The company page header: "Step n of 7" and one next action

**Phase:** 1 · **Depends on:** 1.1 (roles), 1.2 (stage on the lead), 1.5 (Assign dialog), 1.6 (Qualified / Not a fit and reopen), 1.7 (brand on the company), 1.8 (Give to Sales dialog), 1.9 (Sales dialogs and `LeadSales`) · **Size:** M (2–3 days)
**Implementer:** agy, reviewed by Claude
**Plan:** [plan.md](../plan.md) §1 (the seven steps), §3.1 (one stage), §3.2 (what each role can do), §3.3 (the UI lock is the visible half of the gate)

## Why
On any company, everyone sees at a glance which of the seven steps it is at, and the one thing
they should do next. A BDA, a Sales person and the Manager each get the action their role can
take, or a plain line saying who has it now.

## What exists today
- The lead page is `LeadDetail` (`src/Leads.tsx:1483`). Its header is `LeadHeader`
  (`src/LeadInsight.tsx:235-340`), mounted at `src/Leads.tsx:1704-1751` with the controls row
  as children: `LeadStatus` (`:1717`), `AssignForCalling` (`:1729`) and `LeadArchiveButton`.
- The header always offers the same three actions, whatever the lead's state: "Create email"
  as the primary button (`src/LeadInsight.tsx:298-308`), "Run AI qualification" and research.
  There is no step line and no notion of whose turn it is.
- The lead detail payload is built at `server/app.ts:1952-2011` and spreads in `leadCrm`
  (`server/crm.ts:32`, at `server/app.ts:1987`), which carries `pipeline_status` (the stage after
  1.2).
- `NextStepBadge` (`src/Leads.tsx:2263`) is the outreach band from the fit score (call, email,
  review). It is a different thing and stays as it is.
- Mock-up (line numbers as of 13 Dec 04:47; grep the function name if they move):
  - `flowGuide` (`IMT-prototype.html:8558-8577`) gives the step title and line;
  - `renderFlowLine` (`:8579-8582`) draws it, under the header on the company page (`:11401`)
    and at the top of the drawer (`:7275`);
  - `nextStepFor` (`:8519-8532`) gives the button label, and `runFlowStep` (`:8535-8556`) with
    `openCompanyNextStep` (`:7034`) what it does;
  - when the company is with Sales and the viewer cannot act, the button becomes a status chip
    (`:11364`, `:7246`).

## What changes

### Data
None. Everything is read from the lead payload.

### Server
- No new routes. Every action the header offers is an existing route of tasks 1.5–1.9, which
  checks the role and the stage itself; the header only decides what to show.
- The lead detail (`server/app.ts:1952`) must carry the inputs of the rule below. Add whatever
  earlier tasks have not already added:
  - `stage` (1.2), `assigned_to` and its name (exists), `brand_id` (1.7);
  - `has_check`: the lead has a current qualification run (`latest_run_id` and not `stale`);
  - `sales`: the 1.9 summary `{ owner_id, owner_name, step, later_on, next_call_at }` or `null`.

### The rule (shared, pure)
New `shared/flow.ts`:

```ts
export type FlowAction =
  | 'assign' | 'take' | 'check' | 'qualify_or_not' | 'choose_brand' | 'send_first_email'
  | 'contact_again' | 'give_to_sales' | 'take_sales' | 'schedule_call' | 'call_result'
  | 'won_lost_later' | 'open_deal' | 'reopen';
export interface FlowGuide {
  step: 2 | 3 | 4 | 5 | 6 | 7 | null;  // null = finished
  title: string;                        // "Step 3 of 7: Check"
  text: string;                         // the line under it
  action: { id: FlowAction; label: string } | null;
  chip: string | null;                  // shown instead of a button when someone else acts
}
export function flowGuide(lead: FlowInput, viewer: { id: number; role: Role }): FlowGuide;
```

Step 1 (Find) is done once a company exists, so the banner starts at Step 2, as the mock-up does.

**Title and line** (wording from `flowGuide`, `IMT-prototype.html:8558-8577`; rows marked *new*
are not in the mock-up):

| Stage (and condition) | Title | Line |
|---|---|---|
| NEW | Step 2 of 7: Assign | Give this company to one person in business development. |
| ASSIGNED, no check | Step 3 of 7: Check | Run the DNA check. Emails and calls stay locked until it is qualified. |
| ASSIGNED, checked | Step 3 of 7: Check | The score is <score>. Decide: qualified, or not a fit. |
| QUALIFIED | Step 4 of 7: Choose the brand | "<brand> is chosen." or "The CRM suggests <brand>." then " Then send the first email." |
| CONTACTED | Step 5 of 7: Contact | Email, then phone, then the image, then the video. When they say yes, give them to Sales. |
| REPLIED or AUDIT_SENT, no hand-off | Step 6 of 7: Give to Sales | They answered. If they are interested, give them to Sales. |
| REPLIED or AUDIT_SENT, hand-off | Step 7 of 7: Call and offer | "With <name> in Sales." or "Waiting for someone in Sales to take it." then " Next: schedule a call." |
| CALL_BOOKED | Step 7 of 7: Call and offer | "<name> has the call. Call <day, time>." |
| PROPOSAL | Step 7 of 7: Call and offer | The offer is with them. Mark it won, lost or later. |
| LATER *new* | Step 7 of 7: Call and offer | "Call again on <date>, <name>." or "Call again on <date>. No one in Sales has it." |
| WON | Finished | Won. The deal is saved on the Sales panel. |
| LOST | Finished | Lost. The reason is saved on the Sales panel. |
| NOT_A_FIT *new* | Finished | Not a fit. The reason is on the Reasoning tab. |

**The one action, per stage and role** (labels from `nextStepFor`, `IMT-prototype.html:8519-8532`).
"—" means no button; the chip text is shown instead (or nothing when the chip is empty).

| Stage | Manager | BDA | Sales |
|---|---|---|---|
| NEW | **Assign** (1.5 dialog) | **Take it** (`PUT …/assignment` to self) | — |
| ASSIGNED, no check | **Check the company** (runs qualification) | **Check the company** if mine; else chip "With <owner>" | chip "With business development" |
| ASSIGNED, checked | **Qualify or not** (1.6) | **Qualify or not** if mine; else chip "With <owner>" | chip "With business development" |
| QUALIFIED, no brand | **Choose the brand** (1.7) | **Choose the brand** if mine | chip "With business development" |
| QUALIFIED, brand set | **Send first email** (composer) | **Send first email** if mine | chip "With business development" |
| CONTACTED | **Contact again** (composer) | **Contact again** if mine | chip "With business development" |
| REPLIED / AUDIT_SENT, no hand-off | **Give to Sales** (1.8) | **Give to Sales** if mine | chip "With business development" |
| … hand-off, nobody has it | **Schedule call** (1.9) | chip "With Sales: waiting to be taken" | **Take** |
| … hand-off, someone has it | **Schedule call** | chip "With Sales: <name>" | **Schedule call** if mine; else chip "With Sales: <name>" |
| CALL_BOOKED | **Call result** | chip "With Sales: <name>" | **Call result** if mine; else chip |
| PROPOSAL | **Won, lost or later** | chip "With Sales: <name>" | **Won, lost or later** if mine; else chip |
| LATER | **Schedule call** | chip "With Sales: <name>" | **Schedule call** if mine or nobody's; else chip |
| WON / LOST | **Open deal** | — | **Open deal** if mine; else — |
| NOT_A_FIT | **Reopen** (D5, 1.6) | — | — |

Differences from the mock-up, on purpose:
- The mock-up offers Sales "Open" on a New company and "Contact again" on a Contacted one
  (`:8524`, `:8527`). Plan §3.2 says Sales cannot send outreach, assign or qualify, so Sales gets
  a chip instead.
- A BDA sees the action only on companies they own (`leads.assigned_to`); on someone else's the
  chip names the owner. This follows `AGENTS.md:41` (members take unassigned leads for
  themselves; only an administrator reassigns).
- "Won, lost or later" opens a small menu of the three (1.9's deal dialog with Won or Lost
  preselected, or the Later dialog).

### UI
- `src/FlowLine.tsx`: the banner, `role="status"`, bold title then the line (mock-up
  `renderFlowLine`). Placed directly under `LeadHeader` in `LeadDetail` (after `</LeadHeader>`, `src/Leads.tsx:1751`),
  above the tabs.
- `LeadHeader` (`src/LeadInsight.tsx:235`) gets a `next` prop (`FlowGuide`) and an `onNext`
  handler:
  - the action is the **only** `button primary` in the header; "Create email" becomes
    `secondary` (`src/LeadInsight.tsx:298-308`), and is disabled with the 1.3 wording while the
    stage is before Qualified;
  - when there is no action, the chip is shown where the button would be (mock-up `:11364`).
- `LeadDetail` maps each `FlowAction` to the dialog or handler that already exists after 1.5–1.9
  (Assign dialog, take, `qualifyLead`, the 1.6 decision, the 1.7 brand picker,
  `openEmailComposer`, Give to Sales, the 1.9 dialogs, reopen). After any action the lead is
  reloaded, so the banner and the button move on.
- The same `flowGuide(...).action.label` is used for the row buttons on Today (task 1.10), so a
  company shows the same next step everywhere.
- While "View as" is on (task 1.12), the button is shown but disabled with the title
  "Read-only while viewing as someone else" (mock-up `READ_ONLY_TIP`, `:4047`).

### Access rules
- The header is display only. Each action's own route enforces the role, the project, the stage
  and the gate (1.3, 1.5–1.9); hiding a button never replaces a server check.
- Invariant to add to `AGENTS.md`: "The company header's step and next action
  (shared/flow.ts) are computed from the stored stage, owner, hand-off and the viewer's stored
  role; they only choose what to show, and every action is checked again by its own route."

## Tests (write these first)
1. `tests/flow-guide.test.ts`, table-driven: one case per row of both tables above for each of
   Manager, BDA (owner), BDA (not owner) and Sales (owner, not owner, nobody owns): expected
   `step`, `title`, `text`, `action.id`, `action.label` and `chip`.
2. Same file: wording checks: every title is "Step n of 7: …" with n from 2 to 7, or "Finished";
   no label is empty; Sales never gets `send_first_email`, `contact_again`, `assign`,
   `check`, `qualify_or_not`, `choose_brand` or `give_to_sales`.
3. Same file: QUALIFIED with no brand gives "The CRM suggests <brand>." and the action
   `choose_brand`; with a brand, "<brand> is chosen." and `send_first_email`.
4. Server check that the header never stands in for authorisation (in the tests of the owning
   tasks, listed here so the reviewer can tick them): a Sales account calling the composer send
   gets 403 (1.1/1.3); a BDA calling `…/sales/calls` gets 403 (1.9); a BDA calling
   `PUT …/assignment` for someone else gets 403 (`AGENTS.md:41`, existing test).
5. The repo has no React render tests (no `renderToStaticMarkup` or testing-library in
   `tests/`), so "one primary button" is checked by hand in the browser preview
   (`tests/browser-preview.ts`) and listed in Acceptance. `tests/flow-guide.test.ts` already
   proves there is at most one action per case.

## Acceptance
- [ ] Every company page shows "Step n of 7: …" (or "Finished") and one line under it.
- [ ] The header has one primary button, the next action for the viewer's role, or a chip that
      says who has it.
- [ ] The labels match Today's row buttons for the same company.
- [ ] Sales never sees an outreach, assign or qualify action; BDA never sees Sales actions.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- The stepper bar with every stage (mock-up `STEPPER_STAGES`, `:3921`): the company page tabs of
  task 3.4.
- The drawer that opens from lists (mock-up `:7275`): not in Phase 1; lists open the lead page.
- The actions themselves (dialogs and routes): tasks 1.5–1.9.

## Open questions
1. Wording for the three rows the mock-up does not have: Later, Not a fit, and the Won/Lost line
   (the mock-up says "saved on the Profile tab", which does not exist until task 3.4; this task
   says "on the Sales panel").
2. Should the Manager's action on ASSIGNED companies owned by a BDA be the BDA's action (as
   proposed, so a Manager can step in), or a chip "With <owner>"?
3. AUDIT_SENT is treated like REPLIED until Phase 4 (D11). Is that right for companies that the
   1.2 migration put there?
