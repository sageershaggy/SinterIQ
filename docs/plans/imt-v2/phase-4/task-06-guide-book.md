# Task 4.6: Guide books for Phase 4 (team guide and sandbox test guide)

**Phase:** 4 · **Depends on:** every other Phase 4 task (4.1, 4.2, 4.3, 4.4, 4.5) merged **and deployed to the sandbox** · **Size:** M (2–3 days)
**Implementer:** agy drafts from the task files and the running sandbox; Claude reviews against the sandbox
**Plan:** [plan.md](../plan.md) §5, Phase 4: image, video and WhatsApp (weeks 8 to 12)

## Why
When a phase is finished, the team has to know how to use it, and the testing team has to know how to test it, on the sandbox (https://imt.sb.zengineeringapp.com), before it goes to production. The user asked for this as the last task of every phase.

## What exists today
- The phase's task files (`phase-4/task-*.md`): each has a "UI" section with the exact wording and an "Acceptance" list. They are the source of truth for what was built.
- The sandbox and its accounts: Manager `sb-manager`, BDA `sb-bda`, Sales `sb-sales`, project "Sandbox test project" (see `STATUS.md`). Passwords are given to the user, never written into the guides.
- Earlier phases' guides in `docs/guides/` (from Phase 2 on).

## What changes

### Data
None. Sandbox test data only: a CSV of fictional test companies (`docs/guides/phase-4/test-companies.csv`, example.com/example.org domains and 555 phone numbers, never real companies).

### Deliverables
Two documents in `docs/guides/phase-4/`, plain short sentences, the exact on-screen wording, no jargon:

1. **`user-guide.md`: for the team.**
   - One section per role: **Manager**, **BDA**, **Sales**. Each covers what the role sees in this phase, the daily routine, and how to do each job step by step: where to click and what happens next.
   - "What is new in Phase 4" at the top, and "What you cannot do, and why" (the rules the server enforces) at the end.
   - Screenshots of the sandbox pages, taken with a headless browser on the sandbox accounts, stored next to the guide (`img/`). No real company data in any screenshot.
2. **`test-guide.md`: for the testing team, on the sandbox.**
   - Setup: which account to use and the test CSV to import, plus how to reset (a fresh test project per test round).
   - **One test case per acceptance item** of every Phase 4 task, as a table: ID, role, steps, expected result, pass/fail, notes. Each row cites the task (for example "4.1, acceptance 3").
   - **Negative tests**: everything that must be refused (role access, the qualified gate, Sales limits, invalid input), with the exact error text expected.
   - **End-to-end scenario**: the full flow for this phase, from the first role to the last, on one test company.
   - Known issues and what is out of scope in this phase.
   - A "How to report a bug" section: the page, the account, the steps, a screenshot, and what was expected.

### Features this guide covers
- 4.1 The company image from a template filled with DNA facts, for the Day 4 email
- 4.2 The video: script from the DNA, link on the company, "Send the video"
- 4.3 Audit sent: the stage, the video link and the 10-a-week cap
- 4.4 WhatsApp opt-in record and click-to-chat
- 4.5 AI cost per image, video and script

### Server / UI
None. Documentation only. Do not change code.

### Access rules
Guides never contain passwords, API keys, real prospect data or customer names.

## Tests (write these first)
- Every acceptance item of every Phase 4 task file appears as at least one test case (checked by a short script that lists the acceptance items and the test-case citations).
- A reviewer runs the end-to-end scenario on the sandbox from the test guide alone, without help, and it passes.

## Acceptance
- [ ] `docs/guides/phase-4/user-guide.md` covers Manager, BDA and Sales for this phase.
- [ ] `docs/guides/phase-4/test-guide.md` covers every acceptance item, the negative tests and one end-to-end scenario.
- [ ] Screenshots come from the sandbox and contain only test data.
- [ ] No password, key or real company in either guide.
- [ ] The user (or their testing lead) has walked through the test guide once on the sandbox.

## Out of scope
- Production rollout notes (in the phase's own tasks and `AGENTS.md`).
- Translating the guides.

## Open questions
- Should the guides also be published as a PDF or a shared page for the team? Proposed: Markdown in the repo plus a PDF export for the testing team.
