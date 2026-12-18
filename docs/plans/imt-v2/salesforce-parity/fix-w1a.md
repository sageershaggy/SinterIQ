# W1-A second pass: required changes from the plan review

You already did a first pass on this branch. Keep what is right and change it to meet every point below.
Same rules as before. Give the report as your final message.

1. **Right files for the company header:** the real header is `LeadHeader` in `src/LeadInsight.tsx`, used by the detail part of
   `src/Leads.tsx`, with `LeadStatus` and `FlowLine` for status and guidance. You own those (`src/LeadInsight.tsx`,
   `src/LeadStatus.tsx`, the FlowLine component, and the detail part of `src/Leads.tsx`). Rebuild the RecordHeader and Path there.
   Keep every action's existing callback, role check, View-as read-only state, qualification lock and stage-specific form: a
   button that is hidden or disabled today for a role or stage stays hidden or disabled. The Path offers only moves allowed by
   `shared/stages.ts`.
2. **One component library:** `src/ui.tsx` already exists (Modal, Spinner, Badge…). Move it into `src/ui/` so there is a single
   import path; keep `src/ui.tsx` as a thin re-export for one release so other streams' files still compile. Add Toast.
3. **Kanban data:** add a small board endpoint in a new file `server/pipeline-board.ts` (register it in `server/app.ts`):
   per stage, the count with the same filters as the page (owner filter included), and the first 25 cards with the time the
   company entered its current stage (from stage history, with one query, not one per company), plus per-column "load more".
   Hidden stages stay hidden. Tests: more than 100 companies, a company that entered the same stage twice, unrelated edits not
   resetting the time, owner-filtered counts, the old history format after migration.
4. Do not change `shared/lead-filters.ts`, `server/lead-filters.ts` or `server/lead-query.ts`; the assistant stream owns them now.
5. Claude will check keyboard use, menus, modals, phone layout and every role in a real browser after your pass; make it right
   first time: focus returns to the trigger after a menu or modal closes, Escape closes, Tab order follows the screen.
