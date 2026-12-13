# Task 2.4: The brand suggestion, a score per brand with the reason

**Phase:** 2 · **Depends on:** 1.7 (`brands`, `leads.brand_id`, the Phase 1 simple rule) · **Size:** S (≤1 day)
**Implementer:** agy (a pure function, one read route, one panel), reviewed by Claude
**Plan:** [plan.md](../plan.md) §3.4 Brands ("In Phase 2 it becomes a scored suggestion with its reason"), step 4 of §1

## Why
Step 4 (Choose brand): the BDA sees how well each brand fits the company, out of 100, with one plain
sentence of why, takes the suggestion or changes it. The brand then decides which mailboxes send.

## What exists today
- **The inputs already exist per lead.** `currentQualificationContext(db, lead)` returns
  `service_fit` (categories rated GOOD or POSSIBLE), `best_service`, `opportunity_summary` and a
  `current` flag (`server/email-blocks.ts:150-201`, shape at `:86-97`). `leads.service_fit` is the
  list's copy of the latest run's ratings, superseded and not cleared when the lead changes
  (`server/service-fit-schema.ts:3-12`, `AGENTS.md:73`). `leads.score` is the fit score.
- **Categories are the project's published training**, up to 12, names unique ignoring case
  (`AGENTS.md:73`). A brand's services (Phase 1.7) are a list of names such as "AI Lead Desk".
- **No brand code exists yet.** Phase 1.7 adds `brands` and a simple rule, "service fit against the
  brand's services" (plan §3.4). 2.4 replaces the body of that rule behind the same function.
- **Mock-up:** `brandScoresFor`, `suggestedBrand` (second brand only when strictly higher),
  `BRAND_WHY`, `renderBrandPanel` with "Match out of 100", "Suggested" chip and the one-line reason
  (`docs/design/imt-prototype/IMT-prototype.html` near lines 3952-3961, 8462-8545). The mock-up's
  numbers come from a "lane", which the code does not have until Phase 3, so they are not copied.

## What changes

### Data
None. The suggestion is computed on read from the latest qualification, so it can never be stale
against it and needs no migration. (`brand_id` on the lead is Phase 1.7's column.)

### Server
New file `server/brand-suggestion.ts`, one pure function and one read route.

```ts
scoreBrands(input: {
  brands: Array<{ id: number; name: string; sort_order: number; services: string[] }>;
  service_fit: Array<{ category: string; fit: 'GOOD' | 'POSSIBLE' }>;
  best_service: string; opportunity_summary: string; score: number | null; current: boolean;
}): { brands: BrandScore[]; suggested_brand_id: number | null; weak: boolean }
```
Per brand, three components that add to at most 100:
| Component | Points | Rule |
|---|---|---|
| Service fit | 0 to 60 | the best rating among categories whose name equals one of the brand's service names (case-insensitive, trimmed): GOOD 60, POSSIBLE 35, none 0 |
| Evidence | 0 to 25 | one of the brand's service names appears as whole words: in `best_service` 25; else in `opportunity_summary` 15; else 0 |
| Strength | 0 to 15 | `round(15 × score / 100)` when `current`, else 0; the same for every brand, so it lifts the number without changing the ranking |

- `suggested_brand_id` is the highest total; a tie goes to the lower `sort_order` (the mock-up's
  "second only when strictly higher").
- `weak = true` when the highest total is under 30: the UI says "No clear match. Choose the brand you
  want to use." The suggestion is still returned, so the composer has a default.
- Each `BrandScore` is `{brand_id, name, score, reason, services, components: {fit, evidence, strength}}`.
- **The reason is built from the components, not by an AI.** Fixed sentences:
  - GOOD: `<Service> fits well. The check rated it Good.`
  - POSSIBLE: `<Service> could fit. The check rated it Possible.`
  - none: `Nothing this brand offers matches what the check found.`
  - plus ` It is named in the opportunity summary.` when the evidence component is above 0, and
    ` The result is out of date. Check the company again.` when `current` is false.
  No model call, so no cost and no personal data anywhere near it.

`resolveBrand(db, lead)` (used by 2.1's `pickMailbox` callers, the composer and the funnel worker):
`lead.brand_id ?? scoreBrands(...).suggested_brand_id`. When it returns the suggestion, the send
path stores it (2.1 sets `leads.brand_id` at the first send); a preview never stores anything.

**Route**
| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/leads/:leadId/brand-suggestion` | any signed-in role that reaches the project | 200 `{brands, suggested_brand_id, weak, brand_id, fixed}`; 404 unknown project (also for a project the caller cannot reach) or lead in another project |

`brand_id` is the lead's current brand (or `null`). `fixed` is true when the lead has a delivery
with status `SENT`, `SENDING` or `UNKNOWN` (`SELECT 1 FROM email_deliveries WHERE project_id=? AND
lead_id=? AND status IN ('SENT','SENDING','UNKNOWN')`), meaning the brand can no longer change
(plan §3.4). Choosing a brand is Phase 1.7's route; this task adds no write route.

### UI
- `src/CompanyBrand.tsx` (new), the Brand panel of the company page: one row per brand with its
  score (`74`), the services as a short line, the reason sentence, a **Suggested** chip on the
  winner, and **Use this brand** on the other; after the first email a lock line: "Brand is fixed
  after the first email, so replies stay in one thread." Heading "Brand" with sub-label "Match out
  of 100", as in the mock-up.
- `src/EmailComposer.tsx`: the sender line from 2.1 shows the brand, and a small link "Change brand"
  while it is not fixed.
- Wording stays plain: "Suggested", "Weak match", never "algorithm" or "score model".

### Access rules
- Read-only and project-scoped; it reveals nothing beyond what the company page shows. Sales may
  read it (they can open the company) but cannot choose a brand or send.
- The brand a person picks and the brand a mailbox has are the only two inputs to sender choice;
  the suggestion alone never sends anything.

## Tests (write these first)
`tests/brand-suggestion.test.ts` (new).
1. `scoreBrands` with a GOOD category named like one of brand A's services and nothing for B:
   A scores 60 plus strength, B only strength; suggested is A; reason says "fits well".
2. POSSIBLE gives 35; a case difference ("ai lead desk") still matches.
3. Evidence: the service name in `best_service` adds 25, in the summary only 15, as part of another
   word (for example "Build Desks" inside "Rebuild Desks") adds 0.
4. Tie → the brand with the lower `sort_order`; both under 30 → `weak: true` and still a suggestion.
5. `current: false` zeroes strength and adds the "out of date" sentence.
6. A lead with no run at all: every brand scores 0, `weak: true`, suggestion is the first brand.
7. Route: 404 for a lead of another project and for an unreachable project; a researcher and a
   Sales account both get 200; `fixed` flips to true after a `SENT` delivery exists for the lead.
8. `resolveBrand` returns the lead's own `brand_id` over the suggestion.

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] No AI call is made (the tests inject a `generate` that throws).
- [ ] The panel matches the mock-up layout: score, services, reason, Suggested chip, lock line.
- [ ] The suggestion never writes `leads.brand_id` by itself.

## Out of scope
Lane, DNA and campaign signals in the score (Phase 3, 3.4); learned weights (Phase 5); choosing the
brand and locking it after the first email (1.7); sending (2.1).

## Open questions
1. **How a service meets a category.** The match is by name: a brand's service "Build Desk" meets a
   training category called "Build Desk". That means the Manager names the project's service
   categories after the brand's services. If the categories are named differently (for example
   "Custom software"), add an alias list to each brand service in Settings, Brands (Phase 1.7).
   Which is easier for the team?
2. **Weak threshold.** 30 is a guess. After the first two weeks of real companies, compare the
   suggestions with the brands the BDAs actually chose and adjust.
