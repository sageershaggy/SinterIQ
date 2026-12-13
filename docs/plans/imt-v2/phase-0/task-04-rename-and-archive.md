# Task 0.4: Rename to IMT and archive Sintertechnik

**Phase:** 0 · **Depends on:** 0.3 (AGENTS.md scope); team-access merged (it is: `e9d8323`) · **Size:** M (2–3 days)
**Implementer:** agy for part A (rename, mechanical) and part C (build files); Claude for part B (project archive: it blocks writes on every project route)
**Plan:** [plan.md](../plan.md) §5 Phase 0; gap plan `docs/strategy/2026-12-12-growth-strategy-gap-plan.md:222-240`

## Why
IMT will be sold to other companies (memory: product direction). The app still calls itself
"Innovista Research AI", seeds Sintertechnik on every fresh install, and the only way to put
the old project away is Delete. After this task a fresh install starts empty, the product is
called IMT, and a Manager can archive a project without losing it.

## What exists today
Verified in the code (the gap plan's line numbers were slightly off; these are current):

**Product name**
- `index.html:7`: `<title>Innovista Research AI</title>`.
- `src/ui.tsx:19`: `<small>RESEARCH AI</small>` in the brand mark.
- `src/Login.tsx:9` ("Welcome to Innovista Research AI.") and `src/Login.tsx:186`
  ("INNOVISTA RESEARCH AI").
- `server/account-links.ts:98` and `:103`: invite and reset subjects and body ("Set your
  Innovista password", "open Innovista Research").
- `server/system-email.ts:160`: test subject "Innovista Research — system email test".
- `server/alerts.ts:346`: "Test alert from Innovista Research AI".
- `extension/manifest.json:3,5` and `extension/popup.html:5,17,18`: "Send to Innovista".
- `Dockerfile:4`, `docker-compose.prod.yml:2`, `docker-compose.prod.yml:33`
  (`container_name: innovista-research-ai-app`), `Jenkinsfile:2`, `Jenkinsfile:151,200`
  (image label `com.zengineering.app=innovista-research-ai`).
- `README.md:1-3`, `AGENTS.md:1-3`, `CLAUDE.md:1`.

**Sintertechnik**
- `server/database.ts:196-197` calls `initialize()` once (meta key `initialized`);
  `server/database.ts:224-270` inserts the Sintertechnik project, its rubric and the
  handbook source read from `docs/sintertechnik-training.md` (`:247`).
- `server.ts:6,18` and `server/bootstrap.ts:9-33` fetch the Sintertechnik website at boot.
- `Dockerfile:87-88` copies `docs/sintertechnik-training.md` into the image because seeding
  reads it.
- `Jenkinsfile:142` and `docker-compose.prod.yml:87-99`: notes about `sintertechnik.db`.
- `src/Settings.tsx:488`: "Create a research project for each business, such as
  Sintertechnik." (the gap plan says `:82`; it is `:488`).
- `server/legacy.ts`: the one-time import from `sintertechnik.db`. It stays, read-only
  (`AGENTS.md:89-90`).

**Archiving**
- Leads can be archived (`server/archive.ts`), projects cannot. The only option is Delete
  with a snapshot (`server/project-delete.ts:192-224`, `:398`).
- `GET /api/projects` (`server/app.ts:985-999`) lists every project for a Manager and the
  member's projects for others. There is no `archived_at` on `projects`.

## What changes

### Part A: the name (agy)
- Product name in the UI: "IMT", long form "Innovista Marketing Tool". Change the strings in
  `index.html`, `src/ui.tsx`, `src/Login.tsx`.
- Email copy: `server/account-links.ts:98,103`, `server/system-email.ts:160`,
  `server/alerts.ts:346`. Use "IMT" (for example "Set your IMT password"). Update any test
  that asserts the old subject (grep `tests/` for "Innovista password" and "Innovista
  Research").
- Extension: name "Send to IMT" in `extension/manifest.json` and `extension/popup.html`.
  Bump the manifest version. Rebuild with `npm run build:extension`.
- `README.md`, `AGENTS.md` and `CLAUDE.md` titles.
- Keep: the company name "Innovista" where it means the company, the data file names
  (`data/innovista.db`, `.innovista-encryption-key`), the `X-Innovista-Capture` header, the
  `INNOVISTA_*` environment variables and the production URL. Renaming those breaks running
  installs and links already sent (unsubscribe links, the extension's origin).

### Part B: project archive (Claude)

#### Data
```sql
ALTER TABLE projects ADD COLUMN archived_at TEXT;      -- NULL = active
ALTER TABLE projects ADD COLUMN archived_by TEXT NOT NULL DEFAULT '';
```
Added in a new `installProjectArchiveSchema(db)` (pattern: `server/site-health-schema.ts:8`),
called from `server/database.ts` after the other installers. Existing rows stay active.

#### Server
- `POST /api/projects/:projectId/archive` and `POST /api/projects/:projectId/restore`:
  Manager only (`adminOnly`, 403 otherwise), CSRF as usual. 404 for a missing project. 409 if
  already in that state. Audited as `project.archived` / `project.restored`.
- `GET /api/projects` hides archived projects unless `?include_archived=1` (Manager only;
  a member asking for it gets the same list as without it).
- **Read-only:** one middleware on `/api/projects/:projectId/*` refuses every method other
  than GET and HEAD with 409 "This project is archived. Restore it first." when the project
  is archived. Allowed through: `POST …/restore`, and the project delete route
  (`DELETE /api/projects/:projectId`, so an archived project can still be deleted).
  Exports (`GET …/leads/export`) keep working.
- Background work skips archived projects:
  - the funnel tick's `due` query (`server/funnels.ts:1583-1592`) adds
    `AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=e.project_id AND p.archived_at IS NOT NULL)`;
  - IMAP polling skips them;
  - qualification jobs do not start, and a running job stops itself (like a training change).
- Archiving pauses nothing permanently: restoring the project lets queued sequences continue
  under the usual rechecks.

#### UI
- Project settings (`src/App.tsx`, the edit-project dialog near `:811`): a Manager sees
  "Archive project" next to Delete, with the text "It is hidden from lists and becomes
  read-only. You can restore it at any time."
- The project switcher (`src/ProjectSwitcher.tsx`) hides archived projects. Settings →
  Projects lists them under "Archived" with "Restore".

### Part C: Sintertechnik out of fresh installs (agy, Claude reviews)
- `server/database.ts:224-270`: a fresh install no longer creates Sintertechnik. Keep the
  `initialized` meta key so existing installs are untouched. A fresh install starts with no
  project; the existing "no project" screen (`src/NoProject.tsx`) shows "Create your first
  project" to a Manager.
- `server/bootstrap.ts` and `server.ts:18`: remove the boot-time website fetch.
- `Dockerfile:87-88`: stop copying `docs/sintertechnik-training.md` (keep the file in the
  repository as history).
- `Jenkinsfile:142`, `docker-compose.prod.yml:87-99`: remove the `sintertechnik.db` notes, or
  mark them "legacy import, old installs only".
- `src/Settings.tsx:488`: change the example to a neutral one.
- `server/legacy.ts` stays as is (read-only import for old data).
- In production, after deploy: a Manager archives the Sintertechnik project with the new
  action. That is an operation step, not code.

### Access rules
- Only a Manager archives or restores a project (403 for BDA and Sales).
- An archived project answers 404 to a member who is not assigned, exactly like today
  (`server/app.ts:194-213`); archive state is never revealed to them.
- Add to `AGENTS.md`: "An archived project is hidden and read-only: every non-GET project
  route answers 409 except restore and delete; no delivery, polling or job runs for it."

## Tests (write these first)
In `tests/project-archive.test.ts` (new):
1. Manager archives a project: 200; `GET /api/projects` no longer lists it; with
   `include_archived=1` it is listed with `archived_at`.
2. BDA (researcher) and Sales (after task 1.1) get 403 on archive and restore.
3. A BDA assigned to the project gets 404 on archive for a project they are not assigned to.
4. On an archived project: `POST …/leads`, `PUT …/leads/:id`, `POST …/leads/:id/email`,
   `POST …/leads/:id/calls`, `POST …/funnels/:id/enrollments` all answer 409 with the
   archived message; `GET …/leads` and `GET …/leads/export` answer 200.
5. Restore: 200, the project is listed again, and writes work.
6. Delete still works on an archived project (snapshot first, as today).
7. The funnel tick sends nothing for a queued enrollment in an archived project, and sends it
   after restore (use the tick stepping in `tests/funnels.test.ts`).
8. A fresh install (`createApp` on an empty dir) has zero projects and no fetch at boot.
9. An install with `meta.initialized` already set and a Sintertechnik project keeps it
   unchanged after upgrade.

In existing tests: update the subjects asserted for invite and reset mail
(`tests/team-access.test.ts`, `tests/sign-in.test.ts`) and any test that assumes the
seeded Sintertechnik project exists (grep `tests/` for `Sintertechnik` and for project id 1
created implicitly).

## Acceptance
- [ ] No user-visible "Research AI" remains (`grep -rn "Research AI" src server index.html extension`
      is empty).
- [ ] Invite and reset emails say IMT.
- [ ] The extension is called "Send to IMT".
- [ ] A fresh install starts with no project and does not fetch any website at boot.
- [ ] A Manager can archive and restore a project; archived projects are hidden and
      read-only; nothing sends or polls for them.
- [ ] `Dockerfile`, `Jenkinsfile` and `docker-compose.prod.yml` no longer depend on
      Sintertechnik files.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Renaming the Docker image repository, the Jenkins job (`sinteriq` → `imt`) and the GitHub
  repository. Those are done by hand in the registry, Jenkins and GitHub; do them after this
  task merges, and update `IMAGE_REPO` and the job name together.
- The production URL. It changes only with a redirect (gap plan line 240), in a later task.
- Data files, environment variable names, the capture header.

## Open questions
- The new product name for the browser tab and emails: "IMT" or "Innovista Marketing Tool"?
  This file assumes "IMT" short and the long form on the sign-in page.
- Should an archived project still count in Team activity (`/api/admin/team-activity`)?
  This file assumes yes (history stays), but the project filter list hides it.
