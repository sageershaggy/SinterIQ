# W3-A: C4 campaigns, templates and email

Coder: agy. Worktree `SinterIQ-assistant-f`, branch `feat/imt-assistant-f`, started after W1-B is merged.
Read [rules-for-coders.md](rules-for-coders.md) and the "IMT Lightning" standard in [README.md](README.md); use `src/ui/`.

## Files you own
`server/email-templates.ts`, `server/compose.ts`, `server/funnels.ts` (sequence steps and pause only), `server/campaigns.ts`,
`server/campaign-schema.ts`, `server/brands.ts` and `server/brand-schema.ts` (voice kit only), new schema files you need,
`src/EmailComposer.tsx`, `src/Funnels.tsx`, `src/Campaigns.tsx`, `src/BrandSettings.tsx` (+ CSS), new screens, tests `tests/c4-*.test.ts`.
Do not change the sending gates in `server/outreach.ts`, `server/gate.ts`, `server/first-email-guards.ts`, `server/sending-policy.ts`:
call them.

## 1. Template library
Templates get: brand, purpose (first email, follow-up, reply, meeting), service, owner, status (Draft, Approved, Retired), revision
number (each save of an Approved template creates a new revision; old revisions stay readable), "available to" (me / project).
Only Approved templates appear in the composer for BDAs and Sales; Managers approve and retire. Snippets: short reusable blocks
(`/` in the composer inserts one). Preview with a chosen company's merge fields. First-email rules (plain text, length, no links)
still win over template content: the composer shows which rule blocks a template.

## 2. Brand voice and proof kit
Per brand: tone rules (max 5 lines), approved proof points (max 8, each with a source note), banned phrases. Every AI draft path
(`server/compose.ts`, sequence drafting in `server/funnels.ts`, reply suggestions) adds the kit to the prompt and code removes any
banned phrase from the draft (and flags it). A draft may only use numbers that appear in the kit or the company's verified facts;
other numbers are flagged for the person.

## 3. Send later
Composer: Send now / Send later (date and time in the recipient's working hours, default next working day 09:00) / Save draft.
Scheduled emails show in an Outbox with Edit, Cancel and Reschedule. At send time every existing gate is checked again (qualified,
brand, mailbox healthy, suppression, daily limit, recipient still valid, company not archived); a blocked send becomes a draft with
the reason and a bell notice to the sender. An AI draft can only be scheduled after a person opened and approved it.

## 4. Sequences: pause one company, simple branches
- Pause one company's sequence until a date (or indefinitely) without touching other companies; resume early.
- Step options: "If no reply after N days then: send this email / create a call task / create a task / stop". Out-of-office pushes
  the next step to the return date (existing behaviour). Unsubscribe or hard bounce stops (existing behaviour).

## 5. Campaigns
Campaign types: Ad, Event, Outbound list, Webinar, Other. Start and end date, actual cost and currency. A company can belong to
several campaigns (join table; keep the existing single `campaign_id` as "first campaign" for old data and the public forms).
Campaign page: members related list with member status (Added, Contacted, Replied, Positive, Won), and a "Payback" card: cost,
companies, qualified, replies, wins, revenue won per currency (first-touch and even-split attribution, both shown).

## 6. Results by template and step, best send times
Reports (Manager and BDA): for each template revision and sequence step: sent, human replies, positive replies, calls booked,
hand-offs, bounces, unsubscribes; opens shown as secondary. Best send times: reply rate by weekday and hour in the recipient's time
zone, only cells with at least 20 sends, others "too few".

## Done when
Tests for every part (roles, View as, archived, gates re-checked at send time, revisions, attribution maths, sample-size rule).
Lint, your tests, existing compose, funnel, campaign, outreach and gate tests, and the build pass. Commit on your branch.
