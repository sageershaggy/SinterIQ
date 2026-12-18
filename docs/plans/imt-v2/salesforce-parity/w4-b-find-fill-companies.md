# W4-B: A5 find and fill in companies (assistant)

Coder: given in the launch note. Starts after W3-B (Confirm card kinds) is merged.
Read [rules-for-coders.md](rules-for-coders.md), README decisions 4 and 9, the roadmap note for Release 5
([assistant-roadmap.md](../assistant-roadmap.md): the confirmation shows the exact company count and estimated AI cost),
AGENTS.md (assistant, discovery, import, enrichment and budget rules), and `server/assistant/actions.ts` after W3-B,
`server/discovery*.ts`, `server/import*.ts`, `server/lead-import.ts`, `server/enrich.ts`, `server/duplicates.ts`.

## Files you own
`server/assistant/**` and `src/assistant/**` (only the new tools, Confirm kinds and cards for this stream), new
`server/assistant/find-companies.ts`, `server/assistant/fill-details.ts`, `tests/assistant-a5-*.test.ts`, `scripts/assistant-eval.ts`
(new questions). Call existing discovery, import and enrichment functions; do not change their rules.

## Build
1. **Find companies like this** (BDA, Manager): on a company or from a description, the assistant proposes a search using the
   existing discovery plan (industry, place, size, services). The proposal card shows: the search, the estimated number of results,
   the estimated AI and API cost from the existing cost tables, and the monthly budget left. Confirm runs the existing discovery,
   then shows results with sources and duplicate flags (existing duplicate check, including other projects the person can access).
   A second Confirm imports the chosen rows through the existing import path (brand, assignment rules and first checks as today).
2. **Fill in missing details** (BDA, Manager): for one company or a selected list (max 50), propose filling empty fields
   (website, industry, country, size, services) from existing enrichment. Card shows old value → new value → source link for each.
   Only fields that are empty or marked unverified; never overwrite a person's edit. Contact details follow the existing contact
   rules; nothing personal goes to the AI.
3. Both need `liveAccess`, the 15-minute expiry, budget checks before and after, and stop at the monthly cap with a plain message.
   Chat stays behind `testVersion` (bump it; add eval questions with a pass threshold).

## Projection
Assistant company discovery and fill (Manager and BDA only) give chat only readiness, counts or fixed errors. Confirm sends one search (industry and size together 120 characters, services 120, place 120) to discovery. No contacts, notes, results or cross-project details in chat. Recompute duplicate flags for the viewer. Confirmed fill uses separate tool-free calls per company, no history, with company name (160), city, country and industry (120 each), requested company fields and up to eight public website excerpts (home 20,000, others 6,000 characters each). Mask known contact and team names, emails, phones and links before clipping. Skip person records. Never write contact fields. Keep verified services as a research citation, separate from qualification. Only a second Confirm imports selected rows or applies reviewed evidence, within the original 15 minutes.

## Tests
Cost shown equals the cost charged (fake provider), budget cap, duplicates flagged, import uses existing rules, fill never
overwrites edited fields, Sales cannot use either, View as, archived project, expired card.

## Finish
`npm run lint`, `tests/assistant-*.test.ts`, `npm run build`. Update AGENTS.md (new projections). Report to the launch note's file.
