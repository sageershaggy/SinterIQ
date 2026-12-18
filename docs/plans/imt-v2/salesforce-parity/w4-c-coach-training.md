# W4-C: A6 coach, training and approved answers (assistant)

Coder: given in the launch note. Starts after W3-B is merged; runs alongside W4-B (agree no shared new files; each adds its own
Confirm kinds in its own files and registers them with one line).
Read [rules-for-coders.md](rules-for-coders.md), README decisions 1, 4 and 9, the roadmap notes for Releases 3 and 4
([assistant-roadmap.md](../assistant-roadmap.md)), AGENTS.md (training, rules, publishing, assistant rules), and
`server/training-library.ts`, `server/rule-suggestions.ts`, `server/rule-search.ts`, `src/Training.tsx`, `src/SuggestedRules.tsx`.

## Decision already taken (do not ask)
Must-have rules do **not** change the score in this build. The coach may mark a rule "must have" as a flag shown to people;
scoring is unchanged. (Recorded in README decisions.)

## Files you own
New `server/assistant/coach.ts`, `server/assistant/answers.ts`, `server/answers-schema.ts`, `src/assistant/Coach*.tsx`,
`src/ApprovedAnswers.tsx` (+ CSS), `tests/assistant-a6-*.test.ts`; small registrations in `server/assistant/**` and
`src/assistant/**`; `scripts/assistant-eval.ts` (new questions). Call training and rule functions; do not change publishing rules.

## Build
1. **Training coach** (Manager): reviews the draft training for one project and lists issues: duplicate rules, one idea split into
   several rules, vague rules, rules with no way to verify on a website. Each issue cites the rule numbers.
2. **Draft rules with Confirm** (Manager): the assistant proposes new or reworded rules; the card shows before → after per rule;
   Confirm saves them as **draft** only through the existing training save function. Publishing keeps its own confirmation, outside chat.
3. **Build training from a description or upload** (Manager): a description or uploaded text (existing upload limits) → draft
   rules → the coach's gaps → Confirm to save the draft → "Publish" stays the normal button.
4. **Practice call** (BDA, Sales): for one company, the assistant plays the prospect for up to 6 turns using only that company's
   verified facts and likely objections, then gives three short tips. Never stored beyond the person's private thread rules.
5. **Approved answers library** (Managers write and approve; everyone reads): question, approved answer, brand, tags, owner,
   status (Draft, Approved, Retired). The assistant may quote only Approved answers, cited as `[Answer #id]`. Plain list page.

## Assistant projections
Use isolated turns with no tools. Mask addresses, phones, links and team names before clipping.
The coach receives the Manager's request (4,000 characters), numbered criteria and exclusions (20 each,
800 characters each), flag state, and only an explicitly selected Training document (60,000 characters).
Practice uses one company's masked name (160), up to three verified website DNA quotes (300 each)
and up to six exchanges (1,000 characters per message) from that practice only. Mask known company contacts.
Answer selection receives the request (4,000) and up to 20 Approved candidate IDs, questions (300),
brand names (120) and tags (200). Only the server retrieves and quotes the selected current answer.
Never replay these turns in ordinary chat.

## Tests
Coach finds planted duplicates and split rules (fake provider), draft only (never published), role checks, View as, archived,
practice call uses no other company's data, answers citations only for Approved.

## Finish
`npm run lint`, `tests/assistant-*.test.ts`, `npm run build`. Update AGENTS.md. Report to the launch note's file.
