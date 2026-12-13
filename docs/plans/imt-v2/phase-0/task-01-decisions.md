# Task 0.1: Record the decisions D1 to D12

**Phase:** 0 · **Depends on:** none · **Size:** S (≤1 day)
**Implementer:** Claude (it changes the plan that every later task reads)
**Plan:** [plan.md](../plan.md) §2, §9

## Why
Phase 1 cannot start until D1 to D7 are answered (plan.md §5, Phase 0 gate). Every later task
file points at these answers, so they must live in one place, with who answered and when.

## What exists today
- `docs/plans/imt-v2/plan.md:33-51`: the table of decisions D1 to D12, each with a proposed
  answer and the phase it blocks. There is no column for the answer that was given.
- `docs/plans/imt-v2/plan.md:313-319`: the sign-off table, empty.
- The gap plan lists the same questions in other words:
  `docs/strategy/2026-12-12-growth-strategy-gap-plan.md:196-214`.

## What changes

### Data
None.

### Server
None.

### UI
None.

### The document
1. In `plan.md` §2, add two columns to the table: **Answer** and **Answered by, date**.
   - Copy the proposed answer only if Sageer ticks it. Otherwise write his answer word for word.
   - A decision with no answer keeps the cell empty. Never fill it in for him.
2. Under the table, add a short **Changes from the proposal** list. One line for each answer
   that differs from the proposal, and the task files it affects. Use the "Open questions"
   sections of the Phase 1 task files to find them (for example D3 affects 1.2, 1.3 and 1.6).
3. Fill the first row of the sign-off table in §9 ("Decisions D1 to D7 answered") with the
   name and date.
4. For D1, record the people by first name only, as in the proposal. Do not add email
   addresses to the plan.
5. For D10, record only the list of databases and "may email: yes or no" for each. Do not
   paste licence text or prices.
6. Also record the answers to the "Open questions" that the Phase 1 task files raise (roles,
   stages, the gate). Put them in a new §2a "Phase 1 questions" table with the same columns,
   one row per question, each naming its task file. The questions are listed in
   [phase-1/README.md](../phase-1/README.md#open-questions-to-settle-in-task-01).

### Access rules
None.

## Tests (write these first)
None. This is a document change.

## Acceptance
- [ ] D1 to D7 each have an answer, a name and a date.
- [ ] D8 to D12 have an answer or are marked "open, blocks Phase N".
- [ ] Every answer that differs from the proposal is listed under "Changes from the proposal",
      with the task files it affects.
- [ ] §2a lists every Phase 1 open question with its answer or "open".
- [ ] §9 first row is signed.
- [ ] No email address, password, price or licence text is in the file.

## Out of scope
- Changing any design call in §3. If an answer changes a design call, write that in "Changes
  from the proposal" and raise it with Furqan; do not edit §3 in this task.
- Mailbox setup (task 0.2) and `AGENTS.md` (task 0.3).

## Open questions
None. This task records answers; it does not make them.
