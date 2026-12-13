# Task 6.2: The onboarding wizard

**Phase:** 6 · **Depends on:** 6.1, 6.3, 1.7 (brands), 2.1 and 2.3 (mailboxes and health) · **Size:** M (2–3 days)
**Implementer:** agy; Claude reviews the first-run access rule
**Plan:** [plan.md](../plan.md) §5 Phase 6, task 6.2; gap plan §5 Phase 6 item 2

## Why
A customer's first Manager signs in once with the setup link and is walked through five steps: the
company and its offers, a first project with an ideal-customer description, a working mailbox, a first
list, and the team. Afterwards the install is ready for the daily work and the Today page has data.

## What exists today
- **First sign-in**: `POST /api/auth/setup` creates the first administrator (`server/auth.ts:287-312`);
  `GET /api/auth/me` returns `setup_required` (`:280-285`). After setup the shell opens on the project
  list or `NoProject` (`src/NoProject.tsx`, used at `src/App.tsx:311`), which says there is no project.
- **Everything the steps need already exists as routes**: create a project `POST /api/projects`
  (admin, `server/app.ts:1000`); add a training note `POST /api/projects/:projectId/sources`
  (`:1134`); capture the website source; Train AI `POST .../training/analyze` (`:1311`); criteria
  templates `GET /api/criteria-templates` (`:1156`, files in `docs/qualification-criteria/`:
  `ai-app-development.md`, `event-participants.md`, `funded-companies.md`, `marketing-assistant.md`);
  mailbox create, test and health (2.1, 2.3); import `src/LeadImport.tsx`; invite
  `POST /api/users/invite` (`server/auth.ts:547`); brands (1.7).
- **Publishing** requires a website source that matches the project domain and a document or note
  (`server/app.ts:1349-1362`).
- `workspace_profile.onboarded_at` exists after 6.1.
- Mock-up: no onboarding screen.

## What changes

### Data
```sql
ALTER TABLE workspace_profile ADD COLUMN onboarding_json TEXT NOT NULL DEFAULT '{}';
-- {"skipped":["import"],"dismissed_at":null}
```
Only what a person chose to skip is stored. **Whether a step is done is never stored**; it is computed
from real data each time, so it cannot go stale:

| Step | Done when |
|---|---|
| 1 Company and offers | `company_name` is set and at least one non-archived brand has a name and a service (1.7) |
| 2 First project | a project exists with a website and at least one note or document source, and `active_version` is set (published) |
| 3 Mailbox | a mailbox exists whose latest health check has no `fail` (2.3) |
| 4 First list | the project has at least one lead (import, discover or add) |
| 5 Team | at least one more active account besides the Manager |

### Server
New `server/onboarding.ts`:
- `GET /api/workspace/onboarding` (`adminOnly`): 200 `{ steps:[{ key, title, done, skipped, detail }],
  complete, dismissed, next_key }`. `detail` is plain facts ("2 brands", "Mailbox ok, SPF pass").
- `POST /api/workspace/onboarding/skip` (`adminOnly`) body `{ key }` among `mailbox|import|team` only
  (steps 1 and 2 cannot be skipped because nothing works without them): 200; 400 for any other key.
- `POST /api/workspace/onboarding/dismiss` (`adminOnly`): hides the wizard and sets `dismissed_at`; 200.
- `POST /api/workspace/onboarding/complete` (`adminOnly`): 409 unless steps 1 and 2 are done; sets
  `workspace_profile.onboarded_at`; 200. Audited `workspace.onboarded`.
- **Template step.** `POST /api/workspace/onboarding/project` (`adminOnly`) body `{ name, website,
  description, template?: <id from /api/criteria-templates> }`: in one transaction creates the project
  (same code path as `POST /api/projects`, so its validation and audit apply), adds the description as a
  note source, adds the chosen criteria template as a document source if given, and returns the project.
  It does **not** fetch the website or call the AI; those stay explicit buttons that call the existing
  routes (website capture, Train AI, publish), so a customer's AI key and caps are used on purpose.
  400 for an invalid website; 409 if the project count limit (6.3) is reached.
- **Access rule for the first run.** The wizard is reachable only by an `admin`; `researcher` and `sales`
  accounts never see it and the routes answer 403. A customer install that has not completed setup serves
  only the setup screen (`setup_required`), as today.
- The wizard never stores a password, key or token. A mailbox is created through the 2.1 route and the
  AI provider through the existing settings route, each with their own validation.

### UI
`src/Onboarding.tsx` and `src/Onboarding.css` (new): a full-page checklist at `/welcome` with the five
steps as cards, the current one open. After first sign-in the Manager lands on it while
`onboarded_at` is empty and `dismissed_at` is empty; the sidebar keeps a "Finish setup (3 of 5)" link
until complete. Each step embeds the existing component rather than rebuilding it:
1. Company: the 6.1 identity fields and the 1.7 brand editor.
2. Project: the form above with a "Start from" choice (blank, "Partner Tech", "Local businesses",
   "Agencies", plus the criteria templates the server lists), then three buttons in order: "Capture the
   website", "Draft rules with AI" (disabled with the reason when no AI key exists), "Review and publish"
   (opens the Training page).
3. Mailbox: `src/MailboxSettings.tsx` and the health result, with "Skip for now".
4. First list: links to Import, Discover and Add one.
5. Team: the invite form, with the role picker (Manager, BDA, Sales).
Wording is plain ("Add your first mailbox so emails can go out. You can do this later."). No step blocks
leaving the page.

Templates "Partner Tech, local SMEs, agencies" are built from what works for Innovista (gap plan): that
is **content**, written by Sageer's team as criteria documents in `docs/qualification-criteria/` (the
Dockerfile already copies the folder). This task ships the wiring and three placeholder documents in the
same format as `criteria-template.md`, marked "draft, replace".

### Access rules
- Manager only. No data is shown that the Manager cannot already see elsewhere.
- Invariant: none new beyond "the wizard only calls existing routes."

## Tests (write these first)
In `tests/onboarding.test.ts` (fake `generate` that throws, fake website fetch):
1. A fresh install after setup: `GET onboarding` shows all five steps not done, `next_key='company'`.
2. Each "done" rule flips with the data: set the company name and a brand → step 1 done; create and publish
   a project → 2; a mailbox with a failing health state keeps 3 undone; a lead → 4; a second account → 5.
3. `skip` accepts `mailbox`, `import`, `team`; `company` and `project` → 400; a skipped step is reported
   skipped and `done=false`.
4. `complete` before steps 1 and 2 → 409; after → 200 and `onboarded_at` is set; a second call is 200.
5. Researcher and sales get 403 on every onboarding route; an unsigned request gets 401.
6. `POST .../onboarding/project`: invalid website 400; with a template id, the project has one note and one
   document source; the fake fetch and the fake `generate` are never called; the audit row `project.created`
   exists; at the project limit (6.3) → 409.
7. The wizard creates exactly what `POST /api/projects` would (compare the rows).
8. Dismiss hides the wizard but does not set `onboarded_at`.
9. An existing Innovista install (projects, users and mailboxes present, `onboarded_at` empty) reports every
   step done and `complete=true` without writing anything on read (so the production install is not nagged).
10. `GET` is idempotent: two calls leave the database unchanged.

## Acceptance
- [ ] A new Manager gets from setup link to a published first project and a tested mailbox using only the wizard.
- [ ] Nothing is stored about step completion; the checklist is always correct.
- [ ] Existing installs see no wizard.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Writing the real template content. Billing or plan choice. Importing data for the customer.

## Open questions
1. Do the three templates exist yet? They are content work for Sageer's team, and the wizard is weaker
   without them (this task ships placeholders).
2. Should the Manager be able to reopen the wizard after dismissing it? This task lists it under Settings,
   Workspace, "Setup checklist".
