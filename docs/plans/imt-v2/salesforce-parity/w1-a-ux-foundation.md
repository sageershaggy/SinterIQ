# W1-A: UX foundation ("IMT Lightning")

Coder: Codex. Worktree `SinterIQ-assistant-a`, branch `feat/imt-assistant-a`.
Read [rules-for-coders.md](rules-for-coders.md) and the look-and-feel standard in [README.md](README.md) first.
Report file: given in the start message.

## Goal
Make IMT look and feel like a professional CRM in the style of Salesforce Lightning: dense, calm, consistent.
Build the shared components and rebuild four places with them. Behaviour does not change: every control,
route, permission and message that exists today must still exist and work.

## Files you own
- New: `src/ui/` (each component in its own `.tsx` with its own `.css`, plus `src/ui/index.ts`).
- Rework: `src/Leads.tsx` (the Companies list part only) and its CSS, `src/CompanyProfile.tsx` header and Path area
  and its CSS, `src/Pipeline.tsx` and CSS, the app shell in `src/App.tsx` (rail, top bar, page frame), `src/index.css`
  tokens (add, do not remove tokens other files use).
- The Assistant toggle may move into the `UtilityBar`; keep `#assistant-toggle` and `#assistant-panel` ids working.
- Tests: new `tests/ui-*.test.ts`; update existing tests only where they assert old wording or markup you replaced.

## What to build
1. `src/ui/` components from the README table: PageHeader, ListViewPicker (presentational only for now; saved views
   come in Wave 2, so it shows the current tabs All / Mine / Unassigned as views), DataTable, RecordHeader, Path,
   RecordLayout, RelatedList, Kanban, ActivityTimeline, UtilityBar, Modal, Menu, Tabs, Badge, Avatar, EmptyState,
   FormField, Spinner. Keyboard accessible (menus with arrow keys and Escape, focus trap in Modal), ARIA roles.
2. **Companies list:** replace the marketing hero ("Find the right fit.") with PageHeader: object icon, "Companies",
   the view picker, "20 items · Sorted by Fit score", buttons Add companies, Archive ▾ and an overflow menu.
   The scorecard band and stage summary become one compact, collapsible "Summary" strip. The table uses DataTable with
   40 px rows, row action menu instead of loose icons (Open, Assign, Archive, Delete as allowed today).
3. **Company record page:** RecordHeader with the key fields in one row (Stage, Owner, Brand, Fit score, Lane, Service)
   and an action group: Schedule call, Create email, Run AI qualification visible; Research missing details, Edit,
   Export, Archive, Delete in `▾`. Path under the header with the existing stages, the current stage highlighted, and a
   "Guidance" panel that shows today's step text ("Step 7 of 7 ..."). Keep existing tabs.
4. **Pipeline:** a Kanban board (one column per stage, count per column, compact cards: name, owner initials, days in
   stage from the stage history, link to the record). Keep the owner filter and the list below as a "Table" toggle
   (Kanban | Table). Moving a card is out of scope for this stream: show a menu "Open" only.
5. **Shell:** slimmer left rail (icons + labels, 56 px collapsed / 224 px open), a top bar with global search
   (opens the existing Ctrl+K), notifications, View as and the account menu; UtilityBar docked bottom right.

## Done when
- The four places use the new components, and look consistent at 1440, 1024 and 390 px (stacked rows on phones).
- Every existing test passes or was updated only for changed wording or markup (list each in the report).
- New tests render each component with `renderToStaticMarkup` and check roles, labels and keyboard handlers.
- Lint, all tests you touched and the build pass. Commit on your branch.
