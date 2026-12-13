# Task 1.3: The qualified gate on the server

**Phase:** 1 · **Depends on:** 1.2 (stages, `lockedStages`, `currentStage`) · **Size:** M (2–3 days)
**Implementer:** Claude (security rule)
**Plan:** [plan.md](../plan.md) §3.3; goal line §1 ("no email or call goes out before it is checked and qualified")

## Why
Step 3 (Check) must happen before step 5 (Contact). The mock-up hides the buttons and the
contact details of a company that is New or Assigned (`isLocked`,
`docs/design/imt-prototype/IMT-prototype.html:3919-3922`; contacts panel `:11437-11455`
"Email and phone open when the company is qualified"). Hiding is not enough: anyone can call
the API. After this task the server refuses to send, to log a call, or to show a contact's
email and phone for a company that has not passed the check.

## What exists today
**Sending.** Every outreach email passes through `outreach.send` (`server/outreach.ts:101-…`).
Its reservation transaction (`server/outreach.ts:166-206`) runs `assertCanContact`
(`:172`) and the caller's `beforeSend` (`:192`), and a refusal there is logged as a FAILED
message (`:219-223`). Callers:
- **The composer** `POST /api/projects/:projectId/leads/:leadId/email`
  (`server/compose.ts:318-486`). **It does not check qualification at all** today: it checks
  archive (`:320-321`), the mailbox (`:323-328`) and merge fields only. A campaign started from
  it (`funnel_id`) goes through `planCampaign` → `eligible`.
- **Bulk send** is the browser calling the composer once per lead
  (`src/BulkEmailDrafts.tsx:182`); bulk AI drafts are `POST /email/draft-ai/batch`
  (`server/compose.ts:620`).
- **Funnels.** `eligible()` (`server/funnels.ts:495-532`) already requires a current
  `QUALIFIED` result (409 "… needs a current, qualified result before enrollment or
  sending.") for enrollment (`:1399`, `:1423`), preview (`:1517-1529`), `planCampaign`
  (`:867`) and delivery (`verify()` in the tick, `:1618-1650`). When delivery refuses, the
  enrollment becomes **BLOCKED** with the reason (`:1755-1775`).

**Calls.** Two routes write a call, both through `recordCall` (`server/calls.ts:40`):
`POST …/leads/:leadId/calls` (`server/app.ts:2708-2714`) and
`POST …/leads/:leadId/call-status` (`server/calls.ts:227-237`). Neither checks
qualification.

**Contact email and phone leave the server in these places:**
- `serializeLead` (`server/app.ts:241-262`) returns the whole row, including
  `contact_email` and `contact_phone`. It is used by `getLead` (`:363-368`), the lead list
  (`:1402-1440`), create (`:1459`), edit (`:2013`), assignment (`:2622`) and others.
- `GET …/leads/:leadId/contacts` (`server/lead-research.ts:726-729`, `contactsOf` `:684-…`):
  researched people with `email` and `phone`.
- `GET …/leads/export` (`server/app.ts:1639-…`), including `mode=contacts`.
- The Calls page queue (`server/calls.ts:89` `queueColumns`, and `:184-186` warm leads).
- The composer's draft and preview (`server/compose.ts:271`, `:489`) put the address in `to`.

**There is no "reveal" route.** Contact details are part of the ordinary lead payloads, so the
gate on reveal has to be a **redaction** in those payloads, not a 409 on a route (see open
question Q1).

## What changes

### Data
None. The gate reads the stage from task 1.2.

### Server

**1. One rule, in one file** — `server/gate.ts` (new):
```ts
export const GATE_MESSAGE = 'Check and qualify this company first.';
/** True when the company may be contacted: its stage is not New, Assigned or Not a fit. */
export function stageOpen(stage: Stage) { return !lockedStages.includes(stage); }
/** Throws 409 GATE_MESSAGE when the lead's current stage is locked. Use inside transactions. */
export function assertStageOpen(db: DB, projectId: number, leadId: number): void;
```
For `NOT_A_FIT` the message is "This company was marked not a fit." (still 409), so the person
knows why. Every check below calls these two functions; nothing else decides.

**2. Sends.**
- `outreach.send` (`server/outreach.ts`): call `assertStageOpen(db, options.projectId,
  options.leadId)` inside the reservation transaction, right after `assertCanContact`
  (`:172`). This is the one place every email passes, so the composer, a campaign's first
  email, every funnel step, the bulk send and any future path are covered. A refusal is
  recorded as a FAILED message like other refusals (`AGENTS.md:43`: "record refused sends
  rather than discarding them").
- The composer (`server/compose.ts:318`): also call `assertStageOpen` before building the
  message, so the person gets the 409 at once and nothing else is attempted.
- The composer's other lead routes answer the same 409 on a locked company: draft GET/DELETE
  (`:271`, `:308`), preview (`:489`), improve (`:543`), draft-ai (`:589`). The batch
  (`:620`) does not fail as a whole: each locked lead comes back with
  `status: 'skipped'` and `reason: GATE_MESSAGE` (the existing `skipped` shape,
  `server/compose.ts:669-703`).
- `eligible()` (`server/funnels.ts:495`): add the stage check before the qualification check,
  so enrollment, preview, `planCampaign` and delivery all refuse with `GATE_MESSAGE`.
  At delivery (`verify()`, `:1618`) the refusal makes the enrollment BLOCKED with
  `GATE_MESSAGE` as its reason and nothing is sent (existing handling, `:1755-1775`). See Q3
  for "skipped".
- Keep the existing "current, qualified result" rule in `eligible()`: funnels need both.

**3. Calls.**
- `recordCall` (`server/calls.ts:40`): call `assertStageOpen` first, inside its
  transaction. Both call routes are then covered. Sales calls (task 1.9) are on companies at
  Replied or later, so they pass.

**4. Reveal (redaction).** `redactContact(lead, stage)` in `server/gate.ts`. When the stage is
locked it returns the lead with:
- `contact_email: ''`, `contact_phone: ''`;
- `contact_locked: true`, `has_contact_email: boolean`, `has_contact_phone: boolean` (so the
  UI can say "Email on file" without showing it).
`contact_name` and `contact_role` stay (the mock-up shows the name and role while locked).
Apply it:
- in `serializeLead` (`server/app.ts:241`): add `stage` to the lead queries (`getLead`
  `:363-368`, the list `:1402-1440`) with `stageSql AS stage`, and redact there. Every
  route that returns a lead then redacts, including create, edit, assignment and the list;
- in `contactsOf` (`server/lead-research.ts:684`): `email` and `phone` become `''` for each
  person, plus `locked: true`;
- in the CSV export (`server/app.ts:1639`), both modes: blank cells for locked companies;
- in the Calls queue (`server/calls.ts:89`, `:184`): blank `contact_phone` and
  `contact_email`, and `locked: true`.

**5. Writes on a locked company must not erase what is hidden.** The edit form gets `''` back
for a hidden email or phone. So `PUT …/leads/:leadId` (`server/app.ts:2013-2050`): when the
stage is locked and the body's `contact_email` (or `contact_phone`) is `''`, keep the stored
value. A new non-empty value replaces it (a BDA may correct it before the check). Erasing stays
the explicit `DELETE …/leads/:leadId/contact` (`server/app.ts:2828`).

**6. Who the gate applies to.** Every role, the Manager included (Q2). The role rules of task
1.1 come first: Sales gets 403 on the send routes before the gate is ever reached.

### UI
- `src/EmailComposer.tsx`, `src/BulkEmailDrafts.tsx`, `src/LeadCalls.tsx`,
  `src/ContactCampaigns.tsx`, `src/Calls.tsx`: on a locked company show the mock-up's lock
  line instead of the send or call controls: "Check and qualify this company first." with a
  button "Open the check" (to the qualification tab). Mock-up: `IMT-prototype.html:8629`
  (lock panel) and `:7144-7164` (drawer).
- Contact panel and lead header (`src/CompanyFacts.tsx`, `src/Leads.tsx`): when
  `contact_locked`, show "Email and phone open when the company is qualified" under the
  name (mock-up `:11450-11451`), and "Email on file" / "Phone on file" chips from the
  `has_contact_*` flags.
- The lead form: the email and phone inputs show the placeholder "Hidden until qualified"; an
  empty input keeps the stored value; typing replaces it.
- Any 409 with `GATE_MESSAGE` from these routes shows as the same lock line, not a red error.

### Access rules
Add to `AGENTS.md` (outline in task 0.3, item 3):
"The qualified gate (server/gate.ts): while a company's stage is New, Assigned or Not a fit,
outreach.send, recordCall and funnel eligibility refuse with 409 'Check and qualify this
company first.' (a refused send is recorded), the composer's lead routes answer the same
409, and every payload that carries a contact's email or phone (lead, list, contacts, export,
Calls queue) blanks them and says contact_locked. An edit never erases a hidden value."

## Tests (write these first)
New file `tests/qualified-gate.test.ts`. Fixture: a project with a configured mailbox (fake
`sendMail` that records), a public HTTPS origin and copy address, an active funnel, a BDA
member, a Manager, and leads at stages NEW, ASSIGNED, NOT_A_FIT, QUALIFIED, CONTACTED and
REPLIED (set the stage with direct `lead_status_events` rows; set `leads.status` and the run
fields so that funnels' own qualification check passes for the open ones).

**Sends**
1. For NEW, ASSIGNED and NOT_A_FIT: `POST …/leads/:id/email` → 409 with the exact message
   (NOT_A_FIT: "This company was marked not a fit."); the fake sender was not called; no
   `email_deliveries` row with status SENT or SENDING.
2. Same three stages, as the **Manager** → 409 (Q2).
3. QUALIFIED, CONTACTED, REPLIED → 201 and one message sent.
4. Calling `outreach.send` directly (unit test, bypassing the route) for an ASSIGNED lead →
   throws 409, and an `email_messages` row with status FAILED and the gate message exists.
5. Composer draft, preview, improve, draft-ai on an ASSIGNED lead → 409 each.
6. Draft-ai batch with one QUALIFIED and one ASSIGNED lead → 200; the ASSIGNED item is
   `skipped` with the gate message; the QUALIFIED one is processed (use the fake `generate`).
7. Funnel enrollment of an ASSIGNED lead → 409; of a QUALIFIED lead → 201.
8. Enroll a QUALIFIED lead, then move it back to ASSIGNED by hand (task 1.2 allows a person to
   move back); step the tick → nothing sent, enrollment BLOCKED with the gate message.
9. A campaign started from the composer (`funnel_id`) for an ASSIGNED lead → 409, nothing sent,
   no enrollment created.
10. Race: the stage is moved back between the composer's first check and the reservation
    (call `outreach.send` with a `beforeSend` that moves it) → refused, nothing sent.

**Calls**
11. `POST …/leads/:id/calls` and `POST …/leads/:id/call-status` on NEW, ASSIGNED, NOT_A_FIT →
    409; no `call_logs` row.
12. On QUALIFIED → 201, and the stage becomes CONTACTED (task 1.2 trigger).

**Reveal**
13. `GET …/leads/:id` for an ASSIGNED lead with email and phone: `contact_email === ''`,
    `contact_phone === ''`, `contact_locked === true`, `has_contact_email === true`,
    `contact_name` present.
14. The same lead in `GET …/leads` (list), in the response of `PUT …/assignment`, and in
    `POST …/leads` (create) is redacted the same way.
15. `GET …/leads/:id/contacts` for a locked lead: every person's `email` and `phone` are `''`.
16. `GET …/leads/export` and `?mode=contacts`: no email or phone text of a locked lead appears
    anywhere in the CSV body (search the body for the stored address).
17. `GET …/calls`: the locked lead's phone is blank and `locked` is true.
18. A QUALIFIED lead shows its email and phone in all of the above.
19. **Edit keeps hidden values:** `PUT …/leads/:id` on a locked lead with
    `contact_email: ''` leaves the stored email unchanged; with a new address replaces it;
    `DELETE …/leads/:id/contact` still erases it.
20. An AI run that saves QUALIFIED leaves the values hidden (the stage does not move, task
    1.2). Once a person marks it qualified (by-hand decision), the same GET shows the values.

**No bypass**
21. No route returns a locked lead's stored email: a test that calls every GET route under
    `/api/projects/:projectId` (walk the router stack, as in task 1.1 test 12, with the lead's
    id filled in) and asserts the stored address string is not in any response body.

## Acceptance
- [ ] No email can be sent, by any path, to a company at New, Assigned or Not a fit; refusals
      are recorded as FAILED messages.
- [ ] No call can be logged for such a company.
- [ ] No response carries such a company's contact email or phone; the router-walk test (21)
      passes.
- [ ] Editing a locked company never erases a hidden contact.
- [ ] The UI shows the lock line instead of an error.
- [ ] `AGENTS.md` gate invariant added.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- How a company becomes Qualified (the check and the threshold): task 1.6.
- First-email content guards (plain text, length, links): task 2.6.
- Phone numbers in imported files during the upload preview: the uploader's own file, shown
  to the uploader before anything is saved; not gated (task 1.4).

## Open questions
- **Q1. "Reveal" is redaction, not a 409.** Plan.md §3.3 says a reveal "answers 409", but no
  reveal route exists; the details are inside ordinary lead payloads. This file blanks them
  and adds `contact_locked`. If the team wants an explicit "Show contact" action that is
  logged, that is a new route and a new task.
- **Q2. Does the gate apply to the Manager?** This file says yes (the Manager can run the
  check first). If the Manager must see contacts of unchecked companies (for example to judge
  an uploaded list), make the redaction skip `admin` but keep the send and call refusals.
- **Q3. Funnels: "skipped" or "blocked"?** Plan.md §3.3 says the step "is skipped and logged".
  Today a refused delivery makes the enrollment BLOCKED with its reason, and later steps do not
  run. Skipping the step and moving on would send the next step later without the first one.
  This file keeps BLOCKED (the step is not sent; the reason is logged). Confirm.
- **Q4. Stale qualification.** The gate is on the stage, so a company that is Qualified (or
  later) stays open after its record or the training changes. The composer does not recheck
  the result (funnels still do). Is that what we want, or should the composer also require a
  current result as funnels do?
- **Q5. Calls today.** BDAs currently call assigned companies that have no qualification. After
  this task those calls are refused until the check is done. Confirm the team is ready for
  that on the day Phase 1 ships.
