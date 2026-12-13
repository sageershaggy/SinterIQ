# Task 0.3: Update AGENTS.md scope and invariants for v2

**Phase:** 0 · **Depends on:** 0.1 (D1, D2, D5, D6, D7 answered) · **Size:** S (≤1 day)
**Implementer:** Claude (security invariants)
**Plan:** [plan.md](../plan.md) §3, §4

## Why
`AGENTS.md` is the rule book every implementer (agy and Claude) follows. Today it rules out
deals and allows only one mailbox per project. If it is not changed first, every Phase 1 task
breaks a written rule, and reviewers cannot tell a real violation from an intended change.

## What exists today
Lines in `AGENTS.md` that v2 changes:
- `AGENTS.md:1-3`: the product is "Innovista Research AI", and Sintertechnik is the starter
  project.
- `AGENTS.md:8-9`: calling assignment and "a light CRM layer … a manual lead status".
- `AGENTS.md:10`: "One mailbox per project".
- `AGENTS.md:11`: "No deals, commissions, orders or unrestricted bulk email blasting."
- `AGENTS.md:30`: "Administrator rights use the persisted role. A researcher reaches only
  assigned projects …" (two roles only).
- `AGENTS.md:40-41`: calling assignment and lead ownership rules.
- `AGENTS.md:42`: "The manual lead status and comments are team bookkeeping …"
- `AGENTS.md:43`: "a mailbox belongs to exactly one project (project_mailboxes, keyed by
  project_id)".
- `AGENTS.md:44`: funnels recheck "membership, qualification, lead revision, recipient and
  suppression before delivery".

## What changes

### Data
None.

### Server
None.

### UI
None.

### The document
Write each change as a short invariant in the existing style. Keep every current invariant
that v2 does not change. Mark each new or changed line with the task that implements it, in
brackets, for example "(task 1.3)", so reviewers can check it; remove the brackets when the
phase merges.

1. **Scope (lines 1-12).**
   - Name: "Innovista Marketing Tool (IMT)". Sintertechnik is no longer the starter project
     (task 0.4).
   - Replace "No deals, commissions, orders" with: "Deals (value, won, lost, later) are
     recorded by Sales. No commissions, orders, payments or unrestricted bulk email
     blasting."
   - Add the seven steps and three roles in one sentence each.
2. **Roles (line 30).** Three stored roles: `admin` (Manager), `researcher` (BDA), `sales`
   (Sales). The stored role of the signed-in account is the only access boundary; nothing
   the browser sends (including "View as") changes it. Sales reaches only assigned projects,
   like a BDA, and every project route it may not use answers 403. List what Sales can and
   cannot do, as in plan.md §3.2. (task 1.1)
3. **The qualified gate (new).** "A send, a call log, or a reveal of a contact's email or phone
   for a company whose stage is New, Assigned or Not a fit answers 409 'Check and qualify this
   company first'. The check is on the server, at the one place each action is written
   (outreach send, recordCall, lead serialization), never only in the UI." Use the final
   wording from task 1.3. (task 1.3)
4. **Stages (replace line 42).** "The stage is the one status people see. It is the newest row
   of lead_status_events. Qualification and outreach events move it forward automatically,
   with the system as the actor; it never moves back automatically; a person's move back is
   recorded. History rows are never rewritten." Keep the rule that the stage never touches
   the qualification, fit score, decision, review or revision. (task 1.2)
5. **Lead ownership (line 41).** Add: only a BDA or a Manager may hold `leads.assigned_to`;
   a Sales person's ownership is the Sales hand-off, not `assigned_to`. (tasks 1.1, 1.8;
   depends on the open question in task 1.1)
6. **Brands (new).** "Brands are workspace settings. A company's brand is set by a person or at
   its first send, and is fixed after the first email." (task 1.7)
7. **Mailbox (line 43).** Keep "one per project" for Phase 1. Add a note that Phase 2 changes it
   to "a mailbox belongs to one project and one brand" (task 2.1). Do not change the rule
   itself until task 2.1, because Phase 1 still uses one mailbox.
8. **Funnels (line 44).** Add "stage" to the list of things rechecked before delivery. (task 1.3)
9. **Sales hand-off (new).** "Give to Sales needs a note; the hand-off is append-only."
   (task 1.8)
10. **View as (new).** "Manager only, read-only, logged; the server never acts as the viewed
    person." (task 1.12)
11. **Public form (new, Phase 3).** One line saying the public campaign form is the second
    public endpoint that writes, with rate limits, a hidden-field check, size limits and no
    data returned. Mark it "(Phase 3, task 3.2)".

Send the diff to Sageer for approval. The Phase 0 gate needs "AGENTS.md is approved".

### Access rules
This task writes them. It does not change code.

## Tests (write these first)
None. Later tasks test each invariant.

## Acceptance
- [ ] Every item 1 to 11 above is in `AGENTS.md`, each with its task id.
- [ ] No current invariant was removed except the ones v2 replaces (scope line 11, line 42).
- [ ] The roles invariant says the stored role is the only boundary and names 403/404.
- [ ] The gate invariant names the 409 and the three actions (send, call log, reveal).
- [ ] `README.md` scope paragraph matches (one sentence; the full rename is task 0.4).
- [ ] Sageer approved the diff (name and date in the PR).

## Out of scope
- The product rename across the UI, Docker and Jenkins: task 0.4.
- Any code change.

## Open questions
- Whether the reveal gate also applies to the Manager. Task 1.3 asks this; the invariant
  should use its answer.
