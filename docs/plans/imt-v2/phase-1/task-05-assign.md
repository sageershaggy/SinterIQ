# Task 1.5: Step 2, the "No person yet" list, Assign, Assign all, Share evenly

**Phase:** 1 · **Depends on:** 1.1 (Sales role), 1.2 (stages and the New ↔ Assigned move) · **Size:** M (2–3 days)
**Implementer:** agy (server rules reviewed by Claude: they touch who may own a company)
**Plan:** [plan.md](../plan.md) §1 step 2, §3.1, §3.2, §3.7 (lead ownership is reused)

## Why
Step 2 of the process: the Manager gives each new company to one person in business
development, one at a time or shared evenly. Afterwards the Manager sees every company that has
no person, can assign one, assign them all, or share them evenly, and a BDA can take one.

## What exists today
- Ownership is `leads.assigned_to` with `leads.assigned_at` (added by an additive column, read
  in the lead select at `server/app.ts:1419-1422`).
- One function does every assignment: `assign()` at `server/app.ts:2569-2614`. Rules today:
  - a non-admin may only take unassigned leads for themselves or release their own
    (`server/app.ts:2570-2571`, `2581-2586`), otherwise 403;
  - the new owner must reach the project (`assertAssignee`, `server/app.ts:1500-1514`: 404 for
    an unknown, inactive or removed account, 400 for one without project access);
  - one notification to the new owner and one audit event (`server/app.ts:2592-2611`).
- Routes: `PUT /api/projects/:projectId/leads/:leadId/assignment` (`server/app.ts:2615-2624`)
  and `POST /api/projects/:projectId/leads/assign` with up to 500 ids (`server/app.ts:2625-2636`,
  404 when no id matches).
- `GET /api/projects/:projectId/assignees` (`server/app.ts:2696-2705`) lists active admins and
  project members. It is commented "Researchers who may hold an assignment" but also returns
  admins, and after 1.1 it would also return Sales.
- The lead-list filter `UNASSIGNED` means "assigned_to IS NULL AND status='QUALIFIED'"
  (`server/app.ts:327-328`), labelled "Qualified, not yet assigned" (`src/Leads.tsx:2460`). That
  is the old order (qualify, then assign for calling). v2 assigns **before** the check.
- UI: `src/LeadAssign.tsx` (row button and the lead-page chip, wording "Assign … for calling",
  modal "Assign this lead for calling", `src/LeadAssign.tsx:64`), and the bulk assign in
  `src/Leads.tsx:353-410`.
- AGENTS.md lines 40–41 (calling assignment never widens access; members take or release,
  only an administrator assigns to someone else).
- Mock-up: `openAssignDialog` (`IMT-prototype.html:8898-8921`), the choice cards `assignCards`
  (`8878-8896`), the "No person yet" panel in `renderManagerPanels` (`9606-9618`),
  `applyOwnerStage` (`8350-8353`), `bdaTeam` (`8355-8357`), the bulk "Assign" button shown to
  the Manager only (`10825-10830`). The mock-up's `ownerFor` (`8871-8876`) shares by
  `index % team.length`; this task replaces that with the fairer rule below.

## What changes

### Data
None. Ownership stays in `leads.assigned_to`. Getting an owner moves the stage NEW → ASSIGNED
through 1.2 (`advanceStage` in `server/stages.ts`, in the same transaction as the owner update).
Losing the owner does **not** move the stage back (1.2's rule): "No person yet" is read from
`assigned_to IS NULL`, not from the stage.

### Server
New file `server/assign-even.ts` (pure, so 1.4's "assign on upload: share evenly" calls the same
code):

```ts
/** Decide an owner for each lead. Never writes. */
export function shareEvenly(
  db: DB,
  projectId: number,
  leadIds: number[],          // already filtered to the project
): Array<{ leadId: number; accountId: number }>;
```

**The even-share algorithm (exact):**
1. **Candidates** = the project's active BDAs:
   ```sql
   SELECT a.id, a.name FROM accounts a
   JOIN project_members m ON m.account_id=a.id AND m.project_id=?
   WHERE a.role='researcher' AND a.active=1 AND a.removed_at IS NULL
   ```
   Managers (`admin`) and Sales are never candidates. If there are none, throw
   `HttpError(409, 'Nobody in business development works on this project yet. Add a person to the project first.')`.
2. **Load** for each candidate = the number of that person's **open** companies in this project:
   leads with `assigned_to = a.id`, `archived_at IS NULL`, stage `ASSIGNED` (waiting for a
   check; read with 1.2's `stageSql`), **excluding the leads in this request** (so sharing the same selection twice gives the
   same answer). This is the number the mock-up shows on each card ("N waiting for a check now",
   `IMT-prototype.html:8881-8884`), so the person can see why the split came out as it did.
3. **Order of leads**: the requested leads sorted by `id ASC` (oldest first).
4. For each lead in that order: pick the candidate with the **lowest load**; ties go to the
   **name**, compared case-insensitively (`lower(name)`), then `id ASC`. Give the lead to them
   and add 1 to their load.
5. Return the list. The caller applies it through `assign()` grouped by account, in **one**
   transaction, so a share is all or nothing.

Worked example: loads Asma 2, Shahmin 0; five leads, oldest first →
Shahmin (0<2), Shahmin (1<2), Asma (tie 2–2, "asma" before "shahmin"), Shahmin (2<3),
Asma (tie 3–3). New companies: Shahmin 3, Asma 2. Final loads: Asma 4, Shahmin 3. After a share
any two people differ by at most 1, unless someone already had more than the share could even
out.

**Routes** (all project-scoped; 404 for a project the caller cannot reach, as today):

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/no-person-yet` | Manager, BDA | 200 `{ leads: Lead[], count }`: leads in this project with `assigned_to IS NULL`, `archived_at IS NULL` and a stage of `NEW` or `ASSIGNED` (a released lead keeps ASSIGNED, 1.2), newest first, at most 500. Sales: 403 (not on 1.1's `salesGuard` allowlist). |
| `POST /api/projects/:projectId/leads/assign` (existing, extended) | Manager: any `mode`. BDA: only `{ account_id: self }` on unowned leads, or `null` on own leads (unchanged rule). | Body `{ ids: number[1..500], account_id: number \| null }` **or** `{ ids, mode: 'even' }` (exactly one of `account_id`, `mode`). 200 `{ assigned, by_person: [{ account_id, name, count }] }`. 400 bad body. 403 BDA using `mode:'even'` or assigning to someone else; Sales any call. 404 no id in project. 409 no BDA on the project (even only). |
| `PUT /api/projects/:projectId/leads/:leadId/assignment` (existing) | unchanged, plus Sales → 403 | unchanged |
| `GET /api/projects/:projectId/assignees` (existing) | unchanged | Each row gains `open_count` (the load from step 2 above) and `role`. Sales accounts are **left out**, because a company is not owned by Sales before step 6 (mock-up `ownerChoices`, `IMT-prototype.html:8363-8366`). |

- Sales is refused by 1.1's deny-by-default `salesGuard` (`server/roles.ts`, mounted on
  `/api/projects/:projectId`): none of these routes goes on its allowlist. `assign()`
  (`server/app.ts:2569`) also checks `user.role === 'sales'` → 403 'Sales does not assign
  companies.', so a call from outside the project routes (1.4's import) is covered too.
- `assertAssignee` refuses a Sales account as owner (1.1 Q1: Sales never holds
  `leads.assigned_to`), unless 1.1 already does: 400
  `'<name> is in Sales. Give a company to Sales with "Give to Sales" instead.'`.
- "Assign all" is not a separate route: the UI sends the ids of the "No person yet" list it
  shows. The server re-filters to the project, so a stale list cannot reach another project.
- Audit: the existing `leads.assigned` event; for a share the detail reads
  `"5 lead(s) shared evenly: Shahmin 3, Asma 2."` (names, not ids, like the mock-up's
  `assignSummary`, `IMT-prototype.html:8923-8927`).
- Notifications: unchanged (`notifyLeadAssignment` once per person who received leads).

### UI
- `src/LeadAssign.tsx`: rename the wording from "for calling" to the v2 words:
  - row button title: "Assign" / "Assigned to <name>. Change the person";
  - modal title: `Assign <company>` for one, `Assign <n> companies` for many (mock-up
    `IMT-prototype.html:8902`).
- New `src/AssignDialog.tsx` (replaces the bulk-assign picker in `src/Leads.tsx:1198-1210` and the
  lead-page modal): choice cards as in the mock-up `assignCards`:
  - **Share evenly**: "Everyone in business development gets the same number" (only when more
    than one company is selected; selected by default then);
  - one card per BDA: name, and "<open_count> waiting for a check now";
  - **Decide later**: "Goes to the “No person yet” list" (sends `account_id: null`).
  - Footer: "Cancel", "Assign". Toast: the server's `by_person` as "Shahmin: 3, Asma: 2", or
    "Left without a person".
  - Managers see all cards. A BDA never sees this dialog; on a New company the BDA sees
    "Take it" (toast "You have <company> now. Next: check it.", mock-up `8417-8419`).
- New `src/NoPersonYet.tsx`: panel titled **"No person yet"**, a button **"Assign all <n>"**
  (Manager only, opens the dialog with every listed id), one row per company with its source
  line, and the empty text **"Every company has a person."** (mock-up `9614-9618`). Shown to the
  Manager on the project Overview until 1.10 moves it to Today.
- Lead list: the `UNASSIGNED` option is relabelled **"No person yet"** and changes meaning to
  the same filter as the route above (see Open questions on the old meaning).
- Sales sees no Assign button, no "Take it", and no "No person yet" panel.

### Access rules
- Only a Manager assigns to someone else, shares evenly or assigns all.
- A BDA may take an unowned company or give back their own (unchanged).
- Sales may not assign, take or release: 403 on every assignment route.
- A Sales account is never an owner before step 6.
- AGENTS.md, after the "Lead ownership" bullet (line 41), add: "Sharing evenly gives each lead,
  oldest first, to the project's active business development member with the fewest companies
  waiting for a check (ties by name); Managers and Sales are never in the share. Sales never
  assigns, takes or holds lead ownership."

## Tests (write these first)
In `tests/assign-even.test.ts` unless noted:
1. `shareEvenly` with loads {Asma 2, Shahmin 0} and five leads gives, oldest lead first,
   Shahmin, Shahmin, Asma, Shahmin, Asma (the worked example).
2. Ties go by name case-insensitively ("asma" before "Shahmin"), then by id.
3. Leads in the request are not counted in the load (sharing the same five twice gives the same
   split).
4. Archived leads and leads past `ASSIGNED` do not count in the load.
5. Admins, Sales, inactive, removed and non-member researchers are never chosen.
6. No BDA on the project: `mode:'even'` answers 409 with the message above and changes nothing.
7. A share is one transaction: if one lead fails (simulate by deleting one id mid-way with a
   trigger or a stubbed `assign`), no lead changes owner.
8. Manager: `POST …/leads/assign {ids, mode:'even'}` → 200 with `by_person`; each lead's stage
   is `ASSIGNED` (1.2) and `assigned_at` is set.
9. BDA: `mode:'even'` → 403; assigning to another BDA → 403; taking an unowned lead → 200 and
   stage ASSIGNED; releasing own → 200, stage stays ASSIGNED, and the lead is back on
   "No person yet".
10. Sales: every assignment route (`PUT …/assignment`, `POST …/leads/assign`) → 403;
    `GET …/no-person-yet` → 403.
11. Assigning a Sales account as owner → 400.
12. A project the caller cannot reach: every route above → 404 (extend
    `tests/team-access.test.ts`).
13. `GET …/no-person-yet` lists only unowned, unarchived leads at stage NEW or ASSIGNED of that
    project (a released lead is included; a Qualified lead without an owner is not), never
    another project's.
14. `GET …/assignees` leaves out Sales and returns `open_count`.
15. Body with both `account_id` and `mode`, or neither → 400.
16. Existing assignment tests (`tests/accounts.test.ts`, `tests/calls-crm.test.ts`,
    `tests/workflow.test.ts`, `tests/funnels.test.ts`) still pass unchanged, apart from the
    `UNASSIGNED` filter meaning (update that assertion if one exists).

## Acceptance
- [ ] The Manager sees "No person yet" with every unowned New company and "Assign all <n>".
- [ ] "Share evenly" splits by fewest waiting-for-a-check, ties by name; the toast names the split.
- [ ] One company can be given to one named BDA, or left with "Decide later".
- [ ] A BDA can take an unowned company and give back their own, nothing else.
- [ ] Sales gets 403 on every assignment route and sees no assignment controls.
- [ ] Assigning moves the stage New → Assigned (1.2); releasing puts the company back on
      "No person yet" without moving the stage.
- [ ] AGENTS.md updated with the sharing rule.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Assign on upload, including "Share evenly" on upload (1.4 calls `shareEvenly`).
- The Manager's Today page and per-person table (1.10; this task's panel moves there).
- "They came to us" priority order in the list (3.3).
- Reassigning when a person leaves: removing an account already releases its leads (AGENTS.md
  accounts bullet), so they show on "No person yet" through `assigned_to IS NULL`.

## Open questions
1. **What counts as "open" for the share?** This task uses stage Assigned (waiting for a check),
   to match the card text. The alternative is everything still in the BDA's hands before
   hand-off (Assigned, Qualified, Contacted), which balances total work rather than the check
   queue. Sageer to choose; the code change is one `IN (...)` list.
2. **The old `UNASSIGNED` filter** ("Qualified, not yet assigned") disappears. Anyone who used
   it to find qualified leads without a caller loses it. Proposed: drop it, because in v2 a
   company is owned before it is checked.
3. **Can the Manager be given companies?** Today an admin can hold an assignment. The share
   leaves Managers out; a named assignment to a Manager is still allowed. Confirm.
