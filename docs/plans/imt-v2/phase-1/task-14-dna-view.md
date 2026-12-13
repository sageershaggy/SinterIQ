# Task 1.14: The DNA view on the company page

**Phase:** 1 · **Depends on:** 1.13 (DNA data and routes), 1.11 (company header) · **Size:** M (2–3 days)
**Implementer:** agy, reviewed by Claude
**Plan:** [plan.md](../plan.md) §3.8 · moved here from task 3.4 (Profile tab)

## Why
The BDA decides "qualified or not a fit" by reading the DNA. Sales reads it before the call.
This puts the DNA on the company page in Phase 1, as one card per question, each answer with its
quoted source and date. Task 3.4 later only rearranges the remaining tabs around it.

## What exists today
- The lead page's tabs: `src/Leads.tsx:1773-1814`, rendered `:1815-2154`; tab type `LeadTab`
  (`src/navigation.ts:5-16`), default `overview` (`src/Leads.tsx:200`).
- Overview content: `CompanyOverview` (`src/CompanyOverview.tsx:328-787`).
- Mock-up: `renderCompanyProfileTab` and the five DNA cards with the footnote "Refreshes weekly
  while the score is 80 or more" (`docs/design/imt-prototype/IMT-prototype.html`, search
  `renderCompanyProfileTab`), the check gate `renderDnaGate`.
- Data: `GET …/leads/:leadId/dna` and `…/dna/sources` from task 1.13.

## What changes

### Data
None.

### Server
None (uses task 1.13's routes).

### UI
- A new **DNA** tab, first in the tab bar, default for every role (`src/Leads.tsx`,
  `src/navigation.ts`: add `dna` to `LeadTab`; old links keep working). New
  `src/CompanyDna.tsx` and `.css`.
- **Before any DNA run:** the mock-up's gate card: "Check this company before contacting it. The
  DNA check reads their website and everything we have saved about them, and answers the DNA
  questions with quotes." Button "Run the DNA check" (BDA owner, Manager); Sales sees the text
  only. While running: "Reading the website and saved pages…".
- **After a run:** one card per question, in the Manager's order. Each card:
  - the question as the title, the answer as text;
  - under it, the sources: a chip per quote, "<page title or kind> · <date>"; pressing it shows
    the quote and a link to the URL (opened in a new tab, `rel="noopener noreferrer"`);
  - "Not found in what we have" in muted text when `found = 0`.
  All text is rendered as text, never as HTML.
- **Sources strip** at the top: "Based on 9 pages and 4 notes · checked 13 Dec" with a link
  "See sources" (a drawer listing `…/dna/sources`: kind, title, URL, date).
- **Missing profiles nudge** (from `missing`): for each profile link with no capture,
  "LinkedIn not added yet" with "Open LinkedIn page" (the stored URL, new tab) and the hint
  "Open it, then use Save to company DNA in the IMT extension. Then run the check again."
  Shown to the BDA owner and the Manager. If the company has no profile link, show nothing.
- **"Run again"** (BDA owner, Manager) re-collects and re-analyses; the cards show the newest
  run and "What changed recently" compares with the last one.
- Contact email and phone never appear in this view (they stay in the contact card, under the
  1.3 gate).
- Manager "View as" (1.12): the view is read-only, the buttons are disabled.

### Access rules
Every project member, Sales included, can read the DNA. Only the BDA owner and the Manager can
run it or see the "Run" buttons. No new invariant.

## Tests (write these first)
`tests/company-dna-view.test.tsx` (React Testing Library) and one e2e in the existing browser
suite:
1. No run: the gate card shows; BDA owner and Manager see "Run the DNA check"; Sales does not.
2. A run with 5 built-in and 2 custom questions shows 7 cards in the configured order.
3. An answer with `found = 0` shows "Not found in what we have".
4. Each evidence chip shows the source title and date; the link has `rel="noopener noreferrer"`.
5. An answer or quote containing `<script>` or `<img onerror>` renders as plain text.
6. `missing` with a LinkedIn URL shows the nudge with the link; with no profile links shows
   nothing.
7. In "View as", Run buttons are disabled.
8. Old `#…/overview` links still open the company (DNA becomes the default tab).

## Acceptance
- [ ] The company page opens on DNA, one card per active question, with quoted sources and dates.
- [ ] Missing LinkedIn or other profile pages are pointed out with a direct link.
- [ ] Sales can read the DNA; only the BDA owner and the Manager can run it.
- [ ] Nothing from a source is ever rendered as HTML.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Moving the other tabs into Outreach, Qualification and Activity (task 3.4).
- Scheduled refresh (task 3.5).

## Open questions
None.
