# W4-D: A7 assistant quality screen

Coder: whoever is free first. Worktree and branch are given in the launch note.
Read [rules-for-coders.md](rules-for-coders.md), the "IMT Lightning" standard in [README.md](README.md), AGENTS.md
(assistant privacy: conversations are private per person, even Managers cannot read others' threads) and
`server/assistant/metering.ts`, `server/assistant/budget.ts`, `server/ai-usage-schema.ts`, `scripts/assistant-eval.ts`.

## Files you own
New: `server/assistant-quality.ts`, `server/assistant-feedback-schema.ts`, `src/AssistantQuality.tsx` (+ CSS),
`tests/a7-*.test.ts`. Small additive edits: `server/app.ts`, `server/database.ts`, `server/export-projections.ts`,
`src/App.tsx` or the Settings navigation (one entry, Manager only), `AGENTS.md`.
Do NOT edit `server/assistant/**` or `src/assistant/**` (another stream owns them). For the thumbs buttons, export a small
`FeedbackButtons` component from `src/AssistantQuality.tsx` and a route; Claude wires it into the answer card at merge.

## 1. Feedback
- `POST /projects/:id/assistant/messages/:messageId/feedback` with `up` or `down` and, for down, one reason from a list
  (Wrong facts, Not useful, Too long, Unsafe or private, Other). Only the message's own author may rate it, once (they may change it).
  View as: not allowed. Archived project: 409. Store message id, skill, rating, reason, account, time. Never store or show message text.

## 2. Quality screen (Managers only)
Page "Assistant quality" in Settings, IMT Lightning style:
- Header with period picker (7, 30, 90 days).
- Cards: questions asked, people using it, thumbs up rate, AI cost this month vs budget (from existing usage tables and budget).
- Table by skill: uses, up, down, top down reason, average answer time, failures (timeouts, provider errors) if recorded.
- Latest evaluation: test version, date, passed / total and pass threshold, from wherever `scripts/assistant-eval.ts` records
  results; if it does not record them yet, add a small `assistant_eval_runs` table and make the script write one row per run
  (that one-line write in the script is allowed).
- No message text, no person-level drill-down of questions. Per-person counts only for usage (not ratings).
- Empty states in plain English.

## Tests
Role checks (BDA and Sales get 403), View as read-only, archived project, author-only feedback, change of rating, period maths,
cost totals, no text leaks in any response.

## Finish
`npm run lint`, `tests/a7-*.test.ts`, `npm run build`. Update AGENTS.md. Report to the file named in the launch note.
