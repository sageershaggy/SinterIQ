# Task 1.6: Step 3, Check the company, then Qualified or Not a fit

**Phase:** 1 · **Depends on:** 1.1 (Sales role), 1.2 (stages, person moves, history), 1.3 (the gate), 1.5 (owner) · **Size:** M (2–3 days)
**Implementer:** agy for UI and settings; Claude reviews the decision route (it opens the gate)
**Plan:** [plan.md](../plan.md) §1 step 3, §2 D3 and D5, §3.1, §3.3, §3.7 (research and qualification become the check)

## Why
Step 3: the BDA who has the company runs the check, sees the score against the workspace
threshold, and decides: Qualified (email and calls open) or Not a fit, with a reason. The Manager
sees every "Not a fit" in a weekly list and can reopen one (D5).

## What exists today
- **The check already exists**: `POST /api/projects/:projectId/leads/:leadId/qualify`
  (`server/app.ts:2410-2413`) runs `qualifyLead`, which researches blank fields first, once per
  revision (AGENTS.md "Qualification researches before it judges"; `server/lead-research.ts`),
  then judges against the published training. Many leads go through
  `server/qualification-jobs.ts` (same `qualifyLead`).
- The server sets the AI decision in `validateQualification` (`server/ai.ts:722-890`): Not a target
  on an evidenced exclusion, Needs review on a blocker above the floor, otherwise
  Qualified from `qualifiedFloor` and Not a target below it (`server/ai.ts:856`, `874`, `876-883`).
  `qualifiedFloor = 50` is a constant (`shared/types.ts:20`), also stated in AGENTS.md line 72.
- Statuses: `LeadStatus = 'UNREVIEWED' | 'QUALIFIED' | 'NOT_A_TARGET' | 'NEEDS_REVIEW' | 'DISQUALIFIED'`
  (`shared/types.ts:1-12`). DISQUALIFIED is a person's rejection.
- A person's decision today:
  - `POST …/leads/:leadId/review` (`server/app.ts:2480-2507`): needs the current run (409
    otherwise), a decision and notes of at least 15 characters, writes `reviews` and
    `leads.status`.
  - `POST …/leads/decision` (`server/app.ts:2649-2694`): bulk QUALIFIED / DISQUALIFIED by hand,
    no run needed, sets `status` and `reviewed=1`.
- Workspace settings live in the `settings` key/value table (`server/database.ts:66`), written
  with an upsert as in `server/research-settings.ts:108-125`.
- Mock-up: the check gate `renderDnaGate` (`IMT-prototype.html:8591-8614`), the decision card
  `renderQualifyCard` (`8628-8654`) with its five points `criteriaFor` (`8617-8626`), the
  "Not a fit" dialog `openNotFitDialog` (`8656-8680`), the locked contact card
  `renderLockedCard` (`8708-8717`), the bulk "Qualify" (`10813-10824`) and the stage guard
  `moveProblem` (`8377-8384`).

## What changes

### Data
- Setting `qualify_threshold` in `settings`: an integer 1–100 as text, **default 60** (D3)
  when the row is absent. No migration needed; read with a fallback.
- The Not a fit reason goes in `lead_status_events.reason`, which 1.2 adds (with `cause`). No
  schema change here.
- No new table. "Not a fit" is a stage (1.2, a settled stage), not archiving: the company stays
  in the project, out of the default lists, and the gate keeps contact closed (1.3 answers 409
  "This company was marked not a fit.").

### Qualified is a person's decision (decided by the team lead)
There is **no automatic move to Qualified or Not a fit**. An AI result shows the score and
enables "Mark as qualified"; an AI NOT_A_TARGET moves nothing. The stage moves only through
1.2's two person helpers in `server/stages.ts`, called inside the route's transaction, both
writing `cause='person'`:
- `markQualified(db, { projectId, leadId, user })`: checks `qualifiesForStage(lead)`; does
  nothing when the stage is already ranked at or above QUALIFIED.
- `markNotAFit(db, { projectId, leadId, user, reason })`: moves NEW, ASSIGNED or QUALIFIED to
  NOT_A_FIT with `reason` (the person's words, or "Not a fit" when empty); does nothing past
  Qualified or in a settled stage.

This task finishes the eligibility check inside `markQualified`:

```ts
// server/stages.ts (1.2's predicate, finished here)
qualifiesForStage(lead) =
  lead.latest_run_id !== null && !lead.stale      // a current check exists
  && (lead.stage === 'NEW' || lead.stage === 'ASSIGNED')
```

The D3 threshold is **not** in the predicate; the threshold and "Qualify anyway" live in the
`check-decision` route. "Qualify anyway" below the threshold is a person's allowed choice
(mock-up `IMT-prototype.html:8641`). `markNotAFit` keeps the first 200 characters of the reason. The threshold only decides which button is
primary, the "Score of <threshold> or more" point, and bulk eligibility (`qualify-many`).

**The three person routes** (each in one transaction):

| Route | Person sets | Stage |
|---|---|---|
| `POST …/check-decision` (new, below) | QUALIFIED / Not a fit | `markQualified` / `markNotAFit(reason)` |
| `POST …/leads/:leadId/review` (`server/app.ts:2480-2507`) | QUALIFIED | `markQualified` (the route already requires the current run, `server/app.ts:2490`) |
| same | NOT_A_TARGET | `markNotAFit`, reason = the review notes, first 200 characters (a person's NOT_A_TARGET here is their rejection: that route's schema cannot set DISQUALIFIED, `server/validation.ts:124`) |
| same | NEEDS_REVIEW | no stage move |
| `POST …/leads/decision` (`server/app.ts:2649-2694`) | QUALIFIED | `markQualified` per lead. A lead with no current check keeps its old status and is **not** counted: the response becomes `{ moved, skipped }` |
| same | DISQUALIFIED | `markNotAFit` per lead (reason "Not a fit"); a lead past Qualified keeps its stage and is counted in `skipped` |

A later AI run on a company already Qualified does not move it back (1.2: forward only).

### Server
New file `server/check-decision.ts`, installed from `server/app.ts` next to `installCrm`.

**Shared helpers** (`shared/qualify.ts`):
```ts
export const defaultQualifyThreshold = 60;
export const notFitReasons = ['No clear problem', 'Too small', 'Wrong country', 'Already a client', 'Other'] as const;
export function meetsThreshold(score: number | null, threshold: number): boolean; // score !== null && score >= threshold
```

**Routes** (project-scoped: 404 for a project the caller cannot reach, and for a lead not in it):

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/settings/qualification` | any signed-in account | 200 `{ qualify_threshold }`. Not secret; every role's UI needs it. |
| `PUT /api/settings/qualification` | Manager (`adminOnly`) | Body `{ qualify_threshold: int 1..100 }` strict. 200 the new value; 400 out of range; 403 others. Audit `settings.updated` "Qualifying score set to 65." |
| `POST /api/projects/:projectId/leads/:leadId/qualify` (existing: "Check the company") | Manager, BDA | unchanged; **Sales → 403** from 1.1's `salesGuard` (not on its allowlist). |
| `POST /api/projects/:projectId/leads/:leadId/research` (existing) | Manager, BDA | unchanged; Sales → 403 (`salesGuard`). |
| Qualification jobs (`server/qualification-jobs.ts` start route) | unchanged | Sales → 403 (`salesGuard`). |
| `POST /api/projects/:projectId/leads/:leadId/check-decision` | Manager; the BDA who owns the lead | Body `{ decision: 'QUALIFIED' \| 'NOT_A_FIT', from_stage, reason?, reason_text? }` strict. See rules. 200 the lead. 400 body (reason missing for NOT_A_FIT, `reason_text` missing or over 300 chars when reason is Other). 403 Sales, or a BDA who does not own it ("Only the person who has this company, or a Manager, can decide."). 409 see rules. |
| `POST /api/projects/:projectId/leads/qualify-many` | Manager; a BDA for their own leads | Body `{ ids: number[1..500] }`. Qualifies only eligible leads (rules below); 200 `{ qualified, skipped }`. 404 no id in project. 403 Sales. |
| `GET /api/projects/:projectId/not-a-fit?days=7` | Manager | 200 `[{ lead_id, name, reason, decided_by, decided_at, score }]` for stage-moves to NOT_A_FIT in the last `days` (1..90, default 7). 403 others. |
| `POST /api/projects/:projectId/leads/:leadId/reopen` | Manager | Body `{ from_stage: 'NOT_A_FIT' }`. Moves the stage back (a person's move, `cause='person'`, reason "Reopened") to `ASSIGNED` if the lead has an owner, else `NEW`; `leads.status` back to the latest run's decision (or `UNREVIEWED` without a run), `reviewed=0`. 200 the lead. 409 if the stage is not NOT_A_FIT any more. 403 others. |

**Rules of `check-decision`** (one transaction, against a freshly read lead):
1. Stale guard: the current stage (`currentStage`, `server/stages.ts`) must equal `from_stage`,
   otherwise 409 "Someone else changed this company to <Stage>. Refresh before deciding." (same
   pattern as `server/crm.ts:107-113`).
2. QUALIFIED: the stage must be `ASSIGNED` (or `NEW` when the caller is the Manager).
   NOT_A_FIT: `NEW`, `ASSIGNED` or `QUALIFIED` (the reach of `markNotAFit`). Anything else: 409
   "This company is already <Stage>."
3. **QUALIFIED needs a current check**: `latest_run_id` set and not stale (the same test as
   `server/app.ts:2490`), otherwise 409 **"Check the company first."** A score under the
   threshold is allowed ("Qualify anyway"); the audit says so.
4. **NOT_A_FIT does not need a check** (a BDA can see "Already a client" without one). Reason is
   required.
5. Effects:
   - first `leads.status` = `QUALIFIED` or `DISQUALIFIED`, `reviewed=1`, as the existing hand decision
     does (`server/app.ts:2672-2675`). No run, score, revision or review row is written
     (AGENTS.md "Never overwrite qualification history");
   - then the stage: QUALIFIED → `markQualified(db, { projectId, leadId, user })`; NOT_A_FIT →
     `markNotAFit(db, { projectId, leadId, user, reason })` with `reason` = the pill, or
     `"Other: " + reason_text` (both 1.2, `server/stages.ts`, `cause='person'`);
   - NOT_A_FIT also stops the lead's queued sequences (there should be none before Qualified;
     this is a safety net) with reason "Marked not a fit.";
   - audit `lead.checked`: "<company>: Qualified (score 72, threshold 60)" /
     "<company>: Qualified below the threshold (score 48, threshold 60)" /
     "<company>: Not a fit (Too small)". The free `reason_text` is **not** in the audit detail
     (like comments, AGENTS.md line 42).
   - notify the Manager(s)? No. Notify the owner when a Manager decides for them.

**Rules of `qualify-many`**: a lead is eligible when its stage is `ASSIGNED`, it has a current
check, `score >= qualify_threshold`, and (for a BDA) `assigned_to = caller`. Others are
counted in `skipped`. If none is eligible: 409 **"None of these is checked with a score of
<threshold> or more."** (mock-up `10816`, with the setting instead of 60).

**The threshold and the AI decision.** `qualify_threshold` decides the person's step: which
button is primary, the "Score of 60 or more" point, and bulk eligibility. It does **not** change
`qualifiedFloor` in `server/ai.ts` (see Open questions). The lead detail and list rows carry
`qualify_threshold` so the UI never guesses.

### UI
Files: new `src/CheckCompany.tsx` (gate + decision card), `src/NotFitDialog.tsx`,
`src/QualifySettings.tsx`, `src/NotFitWeek.tsx`; small changes in `src/LeadInsight.tsx`
(the line at `src/LeadInsight.tsx:122` names the threshold) and `src/Leads.tsx` (bulk action).

- **Check gate** (stage Assigned, no current check), as `renderDnaGate`:
  - title "Check this company before contacting it" (or "Nobody has this company yet" with
    "Take it" / "Assign" when it has no owner);
  - text: "The check reads their website, job posts and news. It tells you who they are, what is
    weak and what to offer, and gives a score out of 100." (The mock-up also says "social
    pages"; we never fetch social profiles, AGENTS.md web-search bullet, so that word is left out.)
  - button **"Check the company"**; while running: "Checking the website, job posts and news…";
    then toast "<company> scored <n>".
  - Sales sees the text without the button.
- **Decision card** (stage Assigned, current check), as `renderQualifyCard`:
  - title "Do we contact <company>?", line "<m> of <n> points met";
  - the points are the real criteria of the run (Met / Not met with the reason), plus a last
    point **"Score of <threshold> or more"**;
  - score ≥ threshold: primary **"Mark as qualified"**, secondary **"Not a fit"**;
    below: primary **"Not a fit"**, secondary **"Qualify anyway"**;
  - after qualifying: toast "<company> is qualified. Emails and calls are open." and go to the
    Outreach tab.
- **Not a fit dialog**, as `openNotFitDialog`: title "Not a fit: <company>", text "It leaves the
  lists and nobody contacts it. Choose why.", pills "No clear problem", "Too small",
  "Wrong country", "Already a client", "Other" (Other shows a one-line text box), buttons
  "Cancel" / "Save"; toast "<company>: not a fit".
- **Locked card** on Outreach before Qualified: "Contact is locked" with
  "Run the check and qualify the company to open email and phone." / "The check is finished.
  Mark the company as qualified to open email and phone." (image and video come in Phase 4).
- **Bulk "Qualify"** in the lead list selection bar (Manager and BDA), toast
  "Qualified <n> of <m>".
- **Settings → Qualification** (Manager only): "Qualifying score", number 1–100, help text
  "A company scoring this or more is suggested as qualified. People can still qualify below it
  or say not a fit." Button "Save".
- **Not a fit this week** (Manager, project Overview until 1.10): rows with company, reason,
  who, when, and **"Reopen"**; empty text "Nothing was marked not a fit this week."

### Access rules
- Check: Manager and BDA. Sales: 403 on qualify, research and qualification jobs, through 1.1's
  deny-by-default `salesGuard`; this task adds nothing to its allowlist.
- Decide: the owning BDA or a Manager (D5: the BDA decides alone). Sales: 403.
- Reopen and the weekly list: Manager only.
- Threshold: read by anyone signed in, changed by the Manager only.
- AGENTS.md: add "A company reaches Qualified only by a person's decision on a current check
  (POST …/check-decision); Not a fit needs a reason and only a Manager reopens it. The qualifying
  score (settings.qualify_threshold, default 60) guides that decision and never changes the
  server's own decision or fit score."

## Tests (write these first)
In `tests/check-decision.test.ts` unless noted. Use a deterministic `generate` fixture for the
check, as `tests/service-fit.test.ts` does.
1. Threshold: GET with no row → 60; PUT 65 by Manager → 200, GET → 65; PUT 0, 101, 60.5 → 400;
   PUT by BDA or Sales → 403.
2. Owning BDA: check, then `QUALIFIED` with `from_stage:'ASSIGNED'` → 200; stage QUALIFIED,
   `leads.status='QUALIFIED'`, `reviewed=1`; score, run, revision unchanged.
3. `QUALIFIED` without a run → 409 "Check the company first."; with a stale run (edit the lead
   after the check) → 409.
4. Score below the threshold: `QUALIFIED` → 200; audit says "below the threshold".
5. `NOT_A_FIT` without a check and with reason "Too small" → 200; stage NOT_A_FIT, event reason
   "Too small", `leads.status='DISQUALIFIED'`.
6. `NOT_A_FIT` with no reason, or "Other" with no text → 400. The Other text is stored in the
   event and absent from `audit_events.detail`.
7. Stale `from_stage` → 409; deciding on a lead already QUALIFIED → 409.
8. A BDA who does not own the lead → 403; Sales → 403; Manager on someone else's lead → 200.
9. Sales → 403 on `…/qualify`, `…/research`, starting a qualification job, `check-decision`,
   `qualify-many`, `not-a-fit` and `reopen` (none is on 1.1's `salesGuard` allowlist).
9a. An AI run that returns QUALIFIED leaves the stage at ASSIGNED. A recorded review with
    QUALIFIED, the by-hand decision with QUALIFIED, and `check-decision` each move it to
    QUALIFIED with `cause='person'`.
9b. By-hand decision (`POST …/leads/decision`): QUALIFIED on a lead without a current check →
    not moved, counted in `skipped`, status unchanged; DISQUALIFIED on an ASSIGNED or QUALIFIED
    lead → stage NOT_A_FIT with reason "Not a fit"; DISQUALIFIED on a CONTACTED lead → skipped.
    Update the existing tests of this route for the `{ moved, skipped }` response.
9c. Review (`POST …/leads/:leadId/review`): NOT_A_TARGET → stage NOT_A_FIT with the review notes
    as reason; NEEDS_REVIEW → stage unchanged; an AI run returning NOT_A_TARGET → stage unchanged.
9d. `check-decision` NOT_A_FIT on a QUALIFIED lead → 200, stage NOT_A_FIT.
9e. A review NOT_A_TARGET with 300 characters of notes → the event reason is the first 200;
    the by-hand DISQUALIFIED (no notes) → reason "Not a fit".
10. `qualify-many`: three leads (one ≥ threshold and checked, one below, one not checked) →
    `{ qualified: 1, skipped: 2 }`; all ineligible → 409 with the threshold in the message;
    a BDA's selection including another BDA's lead skips it.
11. Weekly list: a NOT_A_FIT 3 days ago is listed, one 10 days ago is not with `days=7`;
    BDA/Sales → 403.
12. Reopen: Manager → stage back to ASSIGNED (owner) or NEW (no owner), status back to the run's
    decision; BDA → 403; reopening a lead not in NOT_A_FIT → 409.
13. After QUALIFIED, 1.3's `assertStageOpen` lets a send through; after NOT_A_FIT it answers
    409 "This company was marked not a fit." (extend 1.3's gate test).
14. Every new route → 404 for a project the caller cannot reach (extend
    `tests/team-access.test.ts`).
15. The AI decision is unchanged by the setting: with `qualify_threshold=80`, a run scoring 60
    is still `QUALIFIED` from the server's own rule (guards against someone wiring the setting
    into `server/ai.ts` without a decision).

## Acceptance
- [ ] A BDA can check an owned company, see the score with "Score of <threshold> or more", and
      choose "Mark as qualified" / "Qualify anyway" or "Not a fit" with a reason.
- [ ] Qualified needs a current check; Not a fit does not.
- [ ] Only the owner or a Manager decides; Sales cannot check or decide.
- [ ] The Manager sets the qualifying score in Settings (default 60).
- [ ] The Manager sees "Not a fit this week" and can reopen one.
- [ ] No run, score, review or revision is written by a decision.
- [ ] AGENTS.md updated.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- The stage list, the automatic moves and the history display (1.2).
- The gate itself (1.3).
- The company page header "Step 3 of 7" (1.11).
- Brand suggestion shown after the check (1.7).
- A scored DNA profile tab and "What changed" (3.4, 3.5).

## Open questions
1. **Plan D3 vs the code's 50 (for Sageer).** The plan calls 60 "the score that qualifies". The server's
   own decision is Qualified from 50 (`shared/types.ts:20`, `server/ai.ts:856-883`, AGENTS.md
   line 72), so a run at 55 says "Qualified" while the decision card says the score is under
   60. Options: (a) keep 50 for the AI decision and 60 for the person's step (this task);
   (b) make `qualifiedFloor` read the setting, which changes every existing decision's meaning
   and needs an AGENTS.md change and a requalify. Recommend (a) for Phase 1, and the UI wording
   "Suggested" for the AI decision.
2. **Decided (team lead):** Qualified and Not a fit are a person's decision. There is no
   automatic move; the person routes call 1.2's `markQualified` and `markNotAFit`.
3. **Is "Not a fit" hidden from default lists?** The mock-up archives it
   (`IMT-prototype.html:8670-8671`). This task keeps it as a stage (settled in 1.2) and expects
   the default company list to leave settled stages out. Confirm 1.2 does so.
4. **Can a BDA run the check on a company they do not own?** Today any member can qualify; this
   task does not restrict it, only the decision.
