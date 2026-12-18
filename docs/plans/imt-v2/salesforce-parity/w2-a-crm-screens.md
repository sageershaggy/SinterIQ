# W2-A: C1 and C2 screens

Coder: Codex. Worktree `SinterIQ-assistant-a`, branch `feat/imt-assistant-a`, started after Wave 1 is merged into
`feat/imt-assistant` (your branch is updated to it first). Read [rules-for-coders.md](rules-for-coders.md) and the
"IMT Lightning" standard in [README.md](README.md). Use the `src/ui/` components everywhere.
In this wave you own `shared/lead-filters.ts`, `server/lead-filters.ts` and `server/lead-query.ts`.
The deal-data contract is the comment block in `server/deal-fields.ts`; follow it exactly.

## 1. Saved list views (Companies, Pipeline, Sales leads)
- Table `saved_views` (new schema file): project, page (`companies`, `pipeline`, `sales`), name (max 60), filters (JSON of the
  real filter object, validated with the same schema the list API uses), columns and sort, owner, `shared` flag, `pinned` per person
  (separate small table), timestamps.
- Routes: list (mine + shared in the project), create, rename, update filters, share/unshare (owner or Manager), delete (owner or
  Manager), pin/unpin (anyone for themselves). Not in View as for writes. Archived project read only.
- ListViewPicker: built-in views (All, Mine, Unassigned, and for Pipeline "Stalled"), then Pinned, My views, Shared views;
  "Save as new view", "Save", "Rename", "Share with project", "Delete" in the header menu.
  Filters show as removable chips under the header; changing them marks the view "Unsaved changes".

## 2. Days in stage and inactivity
- Every company row and card shows days in current stage (from stage history; the board endpoint already has it).
- New filter "No activity for 7 / 14 / 30 days". Activity = email sent or received, call logged, note, stage change, task completed,
  hand-off. Computed in SQL; add to the filter object, chips, URL and CSV export. Tests return the right company ids.

## 3. Company record page: deal, next step, reasons, contacts, tasks, activity
- RecordHeader shows Expected value and Close date when a hand-off exists. A "Deal" card in Details edits expected value, currency,
  close date, confidence and sales next step inline (pencil → field → Save/Cancel), with the 409 "changed by someone else, reload"
  message. "Next step" (sales next step) also shows and edits on companies before hand-off for the owner, Sales and Manager.
- Won and Lost dialogs get the reason list, competitor (shown for "Chose a competitor") and the note.
- Contacts related list: name, title, buying role, email, phone, source badge (Website, Manual, Extension, Import); New and Edit in a
  Modal; respect every existing contact rule and lock.
- Tasks related list and an Activity column (RecordLayout right side): composer tabs Task and Note (Email and Call open the existing
  flows), then ActivityTimeline with "Upcoming & overdue" first, then by month.

## 4. Pipeline
- Kanban column header shows count and summed expected value per currency (weighted value in the title). Cards show expected value,
  close date (red when past), days in stage and a "Stalled" badge (Call booked or Proposal, no activity 7 days).
- Drag a card to another column only when `shared/stages.ts` allows the move for this role; dropping calls the existing stage-change
  route; disallowed columns are dimmed while dragging; keyboard alternative: card menu "Move to…".
- "What moved since Monday" strip: new offers, close dates pushed, won, lost (counts link to filtered views).
- Forecast panel: this month and next: target, won, expected (weighted and unweighted) per currency.

## 5. My tasks
- UtilityBar button "My tasks" opens a docked panel: Overdue, Today, Upcoming, No date; tick to complete; add a task; link to company.
- A full "My tasks" page under the rail for the same list with filters.

## 6. Targets, revenue for BDAs, Monday email
- Settings → project → Targets: monthly revenue target per currency (Manager edits; others read).
- Scorecard and revenue screens show revenue to BDAs (server already allows it after W1-D).
- Monday summary email (decision 7 in README): account setting "Monday summary email" (on by default), sent 08:00 workspace time on
  Mondays by the system sender, once per person per week (durable record), counts and links only. Tests with a fake clock and fake sender.

## Done when
Tests for every route (roles, View as, archived), filters returning the right ids, drag permission rules, the email job, and
`renderToStaticMarkup` checks for the new components. Lint, your tests, all existing Leads, Pipeline, sales and scorecard tests,
and the build pass. Do not commit (Claude commits). Give the report as your final message.
