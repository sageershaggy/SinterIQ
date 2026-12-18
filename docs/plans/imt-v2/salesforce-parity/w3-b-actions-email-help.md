# W3-B: A3 more Confirm cards and A4 email help

Coder: Codex. Worktree `SinterIQ-assistant-c`, branch `feat/imt-assistant-c`, started after W2-C is merged.
Read [rules-for-coders.md](rules-for-coders.md), README decision 9, AGENTS.md (assistant, sending and stage rules) and
`server/assistant/actions.ts` (the assignment Confirm card is the pattern to follow).
You own `server/assistant/**`, `src/assistant/**`, `scripts/assistant-eval.ts`, `tests/assistant-*.test.ts`.

## 1. More Confirm cards (A3)
Generalise `assistant_actions` to several kinds. Each kind has: a proposal tool that writes nothing and returns only what the AI needs,
a card that shows the exact change (before → after), a Confirm route that re-checks `liveAccess`, role, ownership, expiry (15 min)
and the current state, and then calls the existing server function for that change (never new SQL that bypasses it).
Kinds, with who may confirm (never in View as):
1. Log a call result (BDA owner, Sales owner, Manager).
2. Set the sales next step (owner, Sales, Manager).
3. Move a stage (only moves `shared/stages.ts` allows for that role; stage-specific forms still required → the card shows the form).
4. Set a Later date (Sales owner, Manager).
5. Give to Sales with a drafted note (BDA owner, Manager); the note is editable on the card.
6. Reopen companies marked Not a fit (Manager; up to 50).
7. Add up to 50 qualified companies to a sequence (BDA owner of each, Manager); every enrollment gate applies; the card lists
   companies that will be skipped and why.
8. Pause or resume a campaign (Manager).
A "Proposed changes" list in the assistant panel shows the person's open, done, cancelled and expired cards for the project.

## 2. Email help (A4)
- "Draft a first email / a reply / a follow-up after a call" for one company, in chat or from a button. The draft opens in the
  existing composer prefilled; the person edits and presses Send there. Chat never sends. Every gate stays: qualified first,
  brand, mailbox, do-not-contact, daily limit, the Sales video-reply rule, the brand voice kit (if W3-A merged first).
- Reply triage: for an incoming reply, a suggested category and one suggested next action card (Draft reply, Give to Sales,
  Set Later date, Log not interested). Nothing changes until Confirm.
Privacy projection (add to AGENTS.md): for a draft of one item, the AI may see that item's latest incoming message body (stripped of
signatures, quoted history and contact details by the existing helpers), the company's verified facts and the person's own
instructions. Never other messages, never contact details, never other companies.

## 3. Chat lock and evaluation
Raise `testVersion`. Eval group with 10 questions (one per card kind + 2 drafting) needing 9 of 10, plus must-pass cases: BDA tries
a Manager-only action, a disallowed stage move, a suppressed recipient, View as, an attempt to make chat send an email. Scripted
provider tests assert provider request bodies carry no contact data.

## Done when
Lint, all assistant tests, existing stage, sales, funnel and inbox tests, and the build pass. Do not commit (Claude commits).
Give the report as your final message.
