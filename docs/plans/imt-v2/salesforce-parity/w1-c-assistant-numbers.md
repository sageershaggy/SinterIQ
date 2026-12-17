# W1-C: A1 "Ask about the numbers"

Coder: Codex. Worktree `SinterIQ-assistant-c`, branch `feat/imt-assistant-c`.
Read [rules-for-coders.md](rules-for-coders.md), then `server/assistant/` and the assistant section of AGENTS.md.
Report file: given in the start message.

## Files you own
`server/assistant/**` (tools, skills and skill files, brief, projections, settings), new `server/assistant/metrics.ts`,
`src/CommandPalette.tsx` + CSS, new `shared/plain-filters.ts`, `scripts/assistant-eval.ts`, tests `tests/assistant-*.test.ts`
and new `tests/plain-filters.test.ts`. Read, do not change: `server/scorecard.ts`, `server/analytics.ts`, `server/revenue.ts`,
`shared/lead-filters.ts` (another stream changes revenue visibility and deal fields at the same time).

## 1. Read-only number tools for chat
Add tools that return exact numbers computed by SQL on the server (the AI never does the maths):
- `get_pipeline`: companies per stage, optionally grouped by owner, brand, lane, channel or industry; stalled companies
  (Call booked or Proposal with no call, email or note for 7 days) with links.
- `get_scorecard`: this week's and last 4 weeks' scorecard numbers against targets.
- `get_campaign_results` and `get_sequence_results`: sent, replies, positive replies, calls booked, hand-offs, bounces,
  unsubscribes, per campaign or sequence (and A/B variant where it exists), for a date range up to 90 days.
- `get_revenue`: revenue won and lost per month and currency. All roles may use it (the user decided BDAs see revenue).
Privacy: owners appear as "you" or "Person 1, Person 2…" numbered per answer, never names, unless the person typed that
name in the current message (reuse the typed-name rule from `propose_assignment`). No contact data. Results are capped in
size like the existing tools. Each tool is in the skills where it makes sense, and the system prompt tells the AI to
quote the numbers as given.

## 2. Manager warnings in Start my day (no AI)
For Managers only, add brief items computed by code: stalled offers (as above), reply rate this week more than 30% below
the 4-week average (needs at least 20 sent), a mailbox paused, a BDA with checks waiting 3 days or more, inquiries
waiting more than 4 working hours. Each item has a reason line and a link, ranked with the existing ranking.

## 3. Ctrl+K understands plain filters (no AI)
`shared/plain-filters.ts` parses phrases into the existing lead filter object, for example "qualified companies in UAE with no
email", "my overdue calls", "not a fit this week", "new companies from LinkedIn", "unassigned in Germany". The palette shows the
parsed filter as chips ("Stage: Qualified · Country: United Arab Emirates · Email: none") and Enter opens Companies with
those filters. Unknown words are ignored and shown as "not understood: …". Test at least 25 phrases.

## 4. Chat lock and test
Raise `testVersion` in `server/assistant/settings.ts` (chat can do something new). Add 8 questions to
`scripts/assistant-eval.ts` that need the new tools, with scoring, and update `tests/assistant-eval.test.ts` with a scripted
provider. Do not run the paid test.

## Done when
Lint, every `tests/assistant-*.test.ts`, the new tests and the build pass. Commit on your branch.
