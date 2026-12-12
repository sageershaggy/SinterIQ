# Task N.M: <short title>

**Phase:** N · **Depends on:** <task ids or "none"> · **Size:** S (≤1 day) / M (2–3 days) / L (4–5 days)
**Implementer:** agy or Claude (Claude for roles, the gate, migrations, public endpoints)
**Plan:** [plan.md](../plan.md) §<section>

## Why
One or two sentences: which process step this serves, and what the user can do afterwards.

## What exists today
The current code this builds on, with `file:line` references, read from the code (not guessed).

## What changes

### Data
Tables and columns added (exact SQL shape), migrations, defaults, and how existing rows are
filled. "None" if none.

### Server
Routes (method, path, who may call it, the answers: 200 / 400 / 403 / 404 / 409), functions
and rules. Name the files.

### UI
Screens and components (files in `src/`), what each role sees, and the exact wording. Point to
the matching screen in the v2 mock-up (`docs/design/imt-prototype/IMT-prototype.html`).

### Access rules
Who can do what, and the invariant to add to `AGENTS.md` if any.

## Tests (write these first)
Numbered list of test cases with the file they go in (`tests/*.test.ts`): each role's access,
edge cases, migration counts.

## Acceptance
Checkbox list a reviewer can tick by hand or by test. Includes "`npm test` and
`npm run build` pass".

## Out of scope
What this task does not do, and which task does.

## Open questions
Anything the decision list (plan.md §2) does not settle. "None" if none.
