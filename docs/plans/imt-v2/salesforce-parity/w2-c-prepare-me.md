# W2-C: A2 "Prepare me" and tasks in Start my day

Coder: Codex. Worktree `SinterIQ-assistant-c`, branch `feat/imt-assistant-c`, started after Wave 1 is merged.
Read [rules-for-coders.md](rules-for-coders.md), README decision 9 (assistant privacy), and the assistant section of AGENTS.md.
You own `server/assistant/**`, `src/assistant/**`, `scripts/assistant-eval.ts`, `tests/assistant-*.test.ts`.

## 1. Tasks in Start my day
Call `listDueTasks(db, projectId, accountId, now)` from the deal-data stream: overdue and today's tasks become brief items for their
owner ("Task due: <title>" for the owner only; in View as the Manager sees the person's day as today). Task titles never go to AI.

## 2. "Prepare for this call" (Sales and BDA, also Manager)
A button on booked calls (Sales leads, Calls, company page) and a chat skill. It builds, for one company, a short brief:
who they are (verified DNA facts with quotes), why they qualified (rules matched, with quotes), what happened so far (stage
history, emails sent and replies as counts and dates, last call result), the hand-off note, open questions, 3 suggested questions to
ask, likely objections with an answer from the company's verified facts, and the deal fields.
Privacy projection (write it into AGENTS.md):
- Sent to the AI: verified DNA facts and quotes, qualification results, stage history, counts and dates, deal fields, the hand-off
  note and the last call result note for this one company only and only when the person pressed the button or asked about this
  company. Contact names, emails, phone numbers and teammates' names are removed with the existing stripping helpers.
- Never: email bodies, other companies' data, private notes marked private, tasks.
- Every line in the brief cites its source (quote, event or field); lines without a source are dropped by code before display.
The result shows in the assistant panel as a structured card (sections with headings), can be copied, and is not stored as a tool
result (store only the final text, as chat does today).

## 3. "Why contact this company now?" (BDA and Manager)
A button on companies at New, Assigned or Qualified and a chat skill: why it fits (rules), why now (signals, "what changed",
recent inquiry), what is missing (unknown rules, no decision maker), and the recommended next step from the existing flow. Same
source rule and privacy projection.

## 4. Chat lock and evaluation
Raise `testVersion`. Add 6 eval questions (3 per brief type) as their own group (needs 5 of 6, and a brief with an uncited line
fails), using their own test accounts. Scripted provider tests for the source rule, privacy (no contact data in provider requests,
assert on the request bodies), roles, View as and archived projects. Do not run the paid test.

## Done when
Lint, all assistant tests and the build pass. Do not commit (Claude commits). Give the report as your final message.
