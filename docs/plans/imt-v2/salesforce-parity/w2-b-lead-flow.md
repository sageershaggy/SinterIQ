# W2-B: C3 lead flow and clean data

Coder: agy. Worktree `SinterIQ-assistant-f`, branch `feat/imt-assistant-f`.
Read [rules-for-coders.md](rules-for-coders.md) first. Report file: given in the start message.
Started early, beside Wave 1. Do not touch `server/notifications.ts`, `server/alerts.ts`, `server/sales*.ts`,
`server/handoff*.ts`, `server/assistant/**`, `src/Leads.tsx`, `src/CompanyProfile.tsx`, `src/Pipeline.tsx`, `src/App.tsx` shell
(other streams own them). Put screens in new files; Claude wires them into navigation when merging.

## Files you own
New `server/assign-rules.ts` + `server/assign-rules-schema.ts`, `server/assign-even.ts` (read; small additive export only),
new `server/duplicates.ts` + `server/duplicates-schema.ts`, `server/dedupe-schema.ts`, `server/lead-import.ts` (duplicate check
hook only), `server/campaign-form.ts` and `server/intake.ts` (form endpoint and UTM), new `server/check-outcomes.ts`,
new screens `src/AssignRules.tsx`, `src/Duplicates.tsx`, `src/CheckOutcomes.tsx`, `src/WebsiteForms.tsx` (+ CSS each),
tests `tests/c3-*.test.ts`. Additive edits to `server/app.ts`, `server/export-projections.ts`.

## 1. Assignment rules
A Manager keeps an ordered list of rules per project. Each rule: name, conditions (any of: country, industry, lane, channel,
campaign, service fit, brand, source "they came to us"), and a target: a named BDA, "fewest open companies among" a chosen set of
BDAs, or "leave unassigned". First matching rule wins; no match means today's behaviour. Rules run when a company is created
(import, discovery, form, extension, manual) and when a Manager presses "Apply rules to unassigned" (shows a preview table:
company, rule, person; Confirm applies; nothing changes before Confirm). A person who lost access or is inactive is skipped and
the rule falls through. Every assignment goes through the existing `applyAssignment` so audit, notifications and stage rules stay
the same. Screen: Settings → project → Assignment rules (ordered table, drag or up/down, enable switch, "Test with a company").

## 2. Possible duplicates and merge
Find possible duplicates inside a project: same website domain, same normalised name, similar name (same country,
token similarity ≥ 0.85 ignoring legal suffixes), same business email domain, same phone. Show pairs with the reason, newest
first; actions: "Same company — merge", "Different companies" (remembered, never shown again), "Decide later". Also show a
warning badge when the same domain exists in another project the person can reach (no data from that project beyond its name).
Merge preview: which record survives (older by default), field by field choice where both have values, and a list of what moves
(contacts, emails, calls, comments, research, DNA sources, stage history, hand-off, deals, tasks if present). Merge is one
transaction, keeps the suppression records, writes an audit entry and field history, and is Manager only. Never automatic.

## 3. Website forms with ad source
A Manager can create a "website form" endpoint for a campaign: a signed token URL that accepts a POST from the customer's own
site (fields: company, website, name, email, phone, message, consent wording, and `utm_source`, `utm_medium`, `utm_campaign`,
`utm_content`, `utm_term`). Rate limit per token and IP, honeypot field, size limits, consent required, the same rules as the
existing public campaign form, and the lead lands in "They came to us" with its source and UTM saved. Show a copy-paste HTML
snippet. UTM is also captured on the existing `/c/:token` pages.

## 4. "Do our checks find good customers?"
A Manager report: for each training version, score band (0–49, 50–59, 60–79, 80–100), service, source and month: companies
checked, qualified by a person, replied, positive reply, call booked, won, revenue won. Show the count behind each percentage and
mark samples under 10 as "too few to tell". Companies younger than 30 days are counted separately as "too new".

## Done when
All four parts have tests (access by role, View as, archived project, confirm-before-change, merge moves everything once, form
abuse limits). Lint, your tests, existing intake, campaign-form, assign and import tests, and the build pass. Commit on your branch.
