# Task 2.9: Guide books for Phase 2 (team guide and sandbox test guide)

**Phase:** 2 · **Depends on:** every other Phase 2 task (2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8) merged **and deployed to the sandbox** · **Size:** M (2–3 days)
**Implementer:** agy drafts from the task files and the running sandbox; Claude reviews against the sandbox
**Plan:** [plan.md](../plan.md) §5, Phase 2: contact at volume, by brand (weeks 3 to 7)

## Why
When a phase is finished, the team has to know how to use it, and the testing team has to know how to test it, on the sandbox (https://imt.sb.zengineeringapp.com), before it goes to production. The user asked for this as the last task of every phase.

## What exists today
- The phase's task files (`phase-2/task-*.md`): each has a "UI" section with the exact wording and an "Acceptance" list. They are the source of truth for what was built.
- The sandbox and its accounts: Manager `sb-manager`, BDA `sb-bda`, Sales `sb-sales`, project "Sandbox test project" (see `STATUS.md`). Passwords are given to the user, never written into the guides.
- Earlier phases' guides in `docs/guides/` (from Phase 2 on).

## What changes

### Data
None. Sandbox test data only: a CSV of fictional test companies (`docs/guides/phase-2/test-companies.csv`, example.com/example.org domains and 555 phone numbers, never real companies).

### Deliverables
Two documents in `docs/guides/phase-2/`, plain short sentences, the exact on-screen wording, no jargon:

1. **`user-guide.md`: for the team.**
   - One section per role: **Manager**, **BDA**, **Sales**. Each covers what the role sees in this phase, the daily routine, and how to do each job step by step: where to click and what happens next.
   - "What is new in Phase 2" at the top, and "What you cannot do, and why" (the rules the server enforces) at the end.
   - Screenshots of the sandbox pages, taken with a headless browser on the sandbox accounts, stored next to the guide (`img/`). No real company data in any screenshot.
2. **`test-guide.md`: for the testing team, on the sandbox.**
   - Setup: which account to use and the test CSV to import, plus how to reset (a fresh test project per test round).
   - **One test case per acceptance item** of every Phase 2 task, as a table: ID, role, steps, expected result, pass/fail, notes. Each row cites the task (for example "2.1, acceptance 3").
   - **Negative tests**: everything that must be refused (role access, the qualified gate, Sales limits, invalid input), with the exact error text expected.
   - **End-to-end scenario**: the full flow for this phase, from the first role to the last, on one test company.
   - Known issues and what is out of scope in this phase.
   - A "How to report a bug" section: the page, the account, the steps, a screenshot, and what was expected.

### Features this guide covers
- 2.1 Several mailboxes per project, each with a brand (migration from `project_mailboxes`)
- 2.2 A daily cap per mailbox, rotation and warm-up state
- 2.3 Sending health: SPF, DKIM and DMARC check on save; bounce rate; pause above 2%
- 2.4 The brand suggestion: a score per brand, with the reason
- 2.5 The contact rhythm: Day 1 email, Day 2 call task, Day 4 second email
- 2.6 First-email guards: plain text, no links, under 80 words, no unfilled placeholders
- 2.7 A daily target per BDA, with progress on Today
- 2.8 Inbox for owners, with "Interested → Give to Sales" and the age of each reply

### Server / UI
None. Documentation only. Do not change code.

### Access rules
Guides never contain passwords, API keys, real prospect data or customer names.

## Tests (write these first)
- Every acceptance item of every Phase 2 task file appears as at least one test case (checked by a short script that lists the acceptance items and the test-case citations).
- A reviewer runs the end-to-end scenario on the sandbox from the test guide alone, without help, and it passes.

## Acceptance
- [ ] `docs/guides/phase-2/user-guide.md` covers Manager, BDA and Sales for this phase.
- [ ] `docs/guides/phase-2/test-guide.md` covers every acceptance item, the negative tests and one end-to-end scenario.
- [ ] Screenshots come from the sandbox and contain only test data.
- [ ] No password, key or real company in either guide.
- [ ] The user (or their testing lead) has walked through the test guide once on the sandbox.

## Out of scope
- Production rollout notes (in the phase's own tasks and `AGENTS.md`).
- Translating the guides.

## Open questions
- Should the guides also be published as a PDF or a shared page for the team? Proposed: Markdown in the repo plus a PDF export for the testing team.
