# Task 1.1: The Sales role and role labels (Manager, BDA, Sales)

**Phase:** 1 · **Depends on:** Phase 0 gate (D1, D2 answered; `AGENTS.md` approved) · **Size:** M (2–3 days)
**Implementer:** Claude (roles and a table rebuild)
**Plan:** [plan.md](../plan.md) §3.2, §4

## Why
Step 7 (call and offer) is done by Sales, a third kind of person. Sales must see the companies
handed to them and log calls and deals, but must never send outreach, run checks, assign or
qualify. After this task a Manager can invite a Sales person, and the server, not the UI,
keeps Sales out of everything else.

## What exists today
- **The CHECK.** `server/database.ts:67-71`:
  `role TEXT NOT NULL CHECK(role IN ('admin','researcher'))`. Later columns were added with
  `ALTER TABLE` (`server/account-schema.ts:10-19`: `email`, `removed_at`, `last_seen_at`,
  `password_set`), so the stored `CREATE` statement in `sqlite_master` has them appended.
- **accounts is a parent table.** 16 `REFERENCES accounts(id)` across `server/database.ts`,
  `account-schema.ts`, `activity-schema.ts`, `crm-schema.ts` (`lead_status_events.created_by_id`,
  `lead_comments.author_id`), `extension-usage.ts`, `outreach-schema.ts`,
  `qualification-job-schema.ts`, `signals-schema.ts` (one is `ON DELETE SET NULL`),
  `workspace-schema.ts`. There are no triggers or views (`grep "CREATE TRIGGER|CREATE VIEW"`
  is empty).
- **The type.** `shared/types.ts:32-37`: `role: 'admin' | 'researcher'`.
- **Role is read on every request** from `accounts` (`server/auth.ts:259-270`), so a role
  change takes effect on the next request without ending sessions.
- **Role checks today:**
  - `adminOnly` (`server/auth.ts:127-130`) and about 40 routes that use it.
  - `canReach` (`server/app.ts:201-211`): admin reaches all; anyone else needs a
    `project_members` row, otherwise 404 (`getProject`, `server/app.ts:194-200`).
  - Zod role enums: invite `server/auth.ts:552`, create `:639`, patch `:688`.
  - Last-admin protection: `lastAdminGuard` (`server/auth.ts:146-167`) is only called when
    `input.role === 'researcher'` (`server/auth.ts:734-735`). **A change from admin to any
    new role would skip it.**
  - Assignment release on demotion only for `admin → researcher` (`server/auth.ts:757`).
  - `assertAssignee` (`server/app.ts:1499-1514`) lets any account that can reach the project
    hold `leads.assigned_to`; `GET …/assignees` (`server/app.ts:2697-2706`) lists them.
- **The rebuild pattern.** `widenCallLog` (`server/crm-schema.ts:51-93`) rewrites the stored
  `CREATE` with only the CHECK replaced, copies every row, drops, renames and recreates
  indexes. **It runs with foreign keys ON, which is safe for `call_logs` (a child table) but
  not for `accounts`:** with `foreign_keys=ON`, `DROP TABLE accounts` first runs an implicit
  `DELETE FROM accounts`, which would fail on every child row, or, for
  `signals.assigned_to … ON DELETE SET NULL`, silently clear data. The safe pattern for a
  parent table is the one in `server/signals-schema.ts:54-95` (and
  `server/contact-outreach-schema.ts:61-84`): foreign keys OFF outside the transaction,
  rebuild inside it, back ON in `finally`.
- **UI labels** are hard-coded "Administrator"/"Researcher": `src/AccountMenu.tsx:44`,
  `src/LeadAssign.tsx:151`, `src/Leads.tsx:1216`, `src/Settings.tsx:145,245,538`, and the
  invite picker `src/Settings.tsx:793,855-858`. Role-dependent logic:
  `src/Settings.tsx:109,295,861`, `src/App.tsx:222-240,294,309`, `shared/project-nav.ts:66,129`.
- Mock-up: role names and invite picker, `docs/design/imt-prototype/IMT-prototype.html:3915-3926`
  (`ROLE_BDA`, `ROLE_SALES`, `roleLabel`) and `:14529-14535`; Sales capabilities `canDoSales`
  `:8368-8370`.

## What changes

### Data

**1. Fresh installs.** `server/database.ts:69` becomes
`role TEXT NOT NULL CHECK(role IN ('admin','researcher','sales'))`.

**2. Existing installs: `widenAccountRoles(db, dataDir)`** in `server/account-schema.ts`,
called at the end of `installAccountSchema` (after the `ALTER TABLE … ADD COLUMN` loop, so the
stored SQL already has every column). Steps, in this order:

```ts
const roles = ['admin', 'researcher', 'sales'] as const; // from shared/roles.ts
const table = db
  .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'")
  .get() as { sql: string } | undefined;
if (!table) return;
const check = /CHECK\s*\(\s*role\s+IN\s*\([^)]*\)\s*\)/i;
const current = check.exec(table.sql)?.[0];
if (!current) throw new Error('The accounts table has no role CHECK; not widening it.');
if (roles.every((r) => current.includes("'" + r + "'"))) return;      // already wide: no-op
const widened = table.sql
  .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?accounts["'`\]]?/i, 'CREATE TABLE accounts_widened')
  .replace(check, "CHECK(role IN ('admin','researcher','sales'))");
if (!widened.startsWith('CREATE TABLE accounts_widened'))
  throw new Error('The accounts schema has an unexpected shape; not widening it.');
const indexes = (db.prepare(
  "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='accounts' AND sql IS NOT NULL",
).all() as Array<{ sql: string }>).map((r) => r.sql);   // accounts_email; the UNIQUE(username)
                                                        // autoindex has sql NULL and comes back with the table
snapshotBefore(db, dataDir, 'before-roles-widen');      // VACUUM INTO, see below; throws on failure
const fkWasOn = Boolean(db.pragma('foreign_keys', { simple: true }));
if (fkWasOn) db.pragma('foreign_keys = OFF');          // must be outside the transaction
try {
  db.transaction(() => {
    const before = (db.prepare('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n;
    db.exec('DROP TABLE IF EXISTS accounts_widened');
    db.exec(widened);
    db.exec('INSERT INTO accounts_widened SELECT * FROM accounts');
    db.exec('DROP TABLE accounts');
    db.exec('ALTER TABLE accounts_widened RENAME TO accounts');
    for (const sql of indexes) db.exec(sql);
    const after = (db.prepare('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n;
    if (after !== before) throw new Error('Account count changed while widening roles.');
    if ((db.pragma('foreign_key_check') as unknown[]).length)
      throw new Error('Foreign keys broken while widening roles.');
  })();
} finally {
  if (fkWasOn) db.pragma('foreign_keys = ON');
}
```

Notes for the implementer:
- `SELECT *` is safe because the new table is built from the stored SQL, so the column order
  is identical (the same reason `widenCallLog` uses it).
- `ALTER TABLE … RENAME` on SQLite ≥ 3.26 rewrites references to the *renamed* name
  (`accounts_widened`) only. Child tables keep `REFERENCES accounts`, which is correct.
- Any error throws out of `openDatabase`, so the boot stops rather than half-applying
  (plan.md §4). The transaction rolls back; the snapshot stays.
- **Snapshot:** move the snapshot code from `server/project-delete.ts:192-224` into a shared
  `snapshotDatabase(db, dataDir, label)` in a new `server/snapshot.ts` (file name
  `<label>-<UTC stamp>.db` under `<dataDir>/backups`, mode 0600, `quick_check` read back).
  `project-delete.ts` and task 1.2 use the same helper. Take the snapshot only when a rebuild
  will actually run, so fresh installs and tests do not write one each boot.
- Do not add a meta key: the CHECK itself says whether the rebuild is done.

### Server
1. **`shared/roles.ts` (new):**
   ```ts
   export const roles = ['admin', 'researcher', 'sales'] as const;
   export type Role = (typeof roles)[number];
   export const roleLabels: Record<Role, string> = { admin: 'Manager', researcher: 'BDA', sales: 'Sales' };
   export const roleHints: Record<Role, string> = {
     admin: 'Sees every project and person. Assigns, sets up mailboxes and brands.',
     researcher: 'Checks companies, chooses the brand and contacts them.',
     sales: 'Takes companies that replied, calls them and records the deal.',
   };
   ```
   `shared/types.ts:36` uses `Role`.
2. **`server/auth.ts`:** the three Zod enums (`:552`, `:639`, `:688`) use `z.enum(roles)`.
   - `:734`: `const demoting = input.role !== undefined && input.role !== 'admin' && account.role === 'admin';`
   - `:757`: release on `account.role === 'admin' && input.role !== 'admin'` (any demotion).
   - On a change **to** `sales`: release that account's `leads.assigned_to` in every project
     (`releaseAssignments(db, account, null, …)`), and say how many in `released`. Only if
     open question Q1 is answered "Sales cannot hold a BDA assignment" (proposed).
   - Self-signup (`server/auth.ts:380`) keeps creating `researcher`. Sales is only by invite
     or by a Manager's change.
3. **`salesGuard` middleware (new, `server/roles.ts`): deny by default.** Mounted once in
   `createApp`, after the session middleware and before every project route:
   `app.use('/api/projects/:projectId', salesGuard)`. For `req.user.role === 'sales'` it lets
   through only the requests in the allowlist below and answers **403 "Sales cannot do this."**
   for every other method and path under `/api/projects/:projectId/…`, without reading the
   project (so the answer is the same for a project that exists and one that does not: no
   membership probing). Allowed requests continue to the route, which still calls
   `getProject` and answers 404 for an unassigned project, as today.

   **Sales allowlist (Phase 1).** Paths are relative to `/api/projects/:projectId`.

   | Method | Path | Route today |
   |---|---|---|
   | GET | `` (the project) | `server/app.ts:1020` |
   | GET | `/leads` | `server/app.ts:1402` |
   | GET | `/leads/check-duplicate` | `server/app.ts:1442` |
   | POST | `/leads` (add a company; no `assign_to`) | `server/app.ts:1459` |
   | GET | `/lead-facets` | `server/lead-filters.ts:448` |
   | GET | `/leads/:leadId` | `server/app.ts:1952` |
   | GET | `/leads/:leadId/crm` | `server/crm.ts:101` |
   | PUT | `/leads/:leadId/pipeline-status` (which stages: task 1.2) | `server/crm.ts:105` |
   | POST, PUT, DELETE | `/leads/:leadId/comments[/:commentId]` | `server/crm.ts:136,146,162` |
   | GET | `/calls` | `server/calls.ts:131` |
   | POST | `/leads/:leadId/calls` | `server/app.ts:2708` |
   | POST | `/leads/:leadId/call-status` | `server/calls.ts:227` |
   | GET | `/leads/:leadId/contacts` | `server/lead-research.ts:726` |
   | GET | `/leads/:leadId/research-profile` (read the DNA) | `server/lead-research.ts:709` |
   | GET | `/leads/:leadId/incoming` (read the reply) | `server/mailbox.ts:654` |
   | GET | `/assignees` (names only) | `server/app.ts:2697` |

   Tasks 1.8 to 1.10 add their Sales routes (take, schedule, result, deal, Today) to this
   list, each with tests. **Nothing else is allowed.** In particular Sales gets 403 on, among
   others:
   - sending and drafting: `POST /leads/:leadId/email` (`server/compose.ts:318`), `…/email/preview`
     (`:489`), `…/email/improve` (`:543`), `…/email/draft-ai` (`:589`), `GET/DELETE …/email/draft`
     (`:271`, `:308`), `POST /email/draft-ai/batch` (`:620`), `PUT /leads/:leadId/email/draft`
     (`server/workspace.ts:146`), `GET/POST /email/templates` (`server/workspace.ts:166,192`),
     `/email/files*` (`server/email-files.ts:228-317`),
     `POST /leads/:leadId/incoming/:messageId/analyze` and `/suggest-reply`
     (`server/mailbox.ts:702,747`);
   - funnels: every `/funnels*` route (`server/funnels.ts:1078` base), including enrollments
     (`:1399`); `POST /leads/:leadId/outreach-events` (`:1541`);
     `GET /leads/:leadId/contacts/:contactId/campaigns` (`:1554`);
   - checks: `POST /leads/:leadId/research` (`server/app.ts:2099`), `/qualify` (`:2410`),
     `/review` (`:2480`), `/feedback` (`:2513`), `POST /leads/decision` (`:2649`),
     `/quick-decision` (`server/quick-decision.ts:309`), `/quick-decisions` (`:320`),
     `/qualification-jobs*` (`server/qualification-jobs.ts:790-803`),
     `/conflicts/apply` (`server/detail-conflicts.ts:162`);
   - assigning: `PUT /leads/:leadId/assignment` (`server/app.ts:2615`), `POST /leads/assign` (`:2625`);
   - import and discovery: `/leads/import*` (`server/app.ts:1542`, `server/lead-import.ts:806,896,964`),
     `/leads/discover*` (`server/discovery.ts:229,251,551`), `/leads/match-apollo`
     (`server/apollo-index.ts:454`);
   - editing and erasing: `PUT /leads/:leadId` (`server/app.ts:2013`), `DELETE /leads/:leadId`
     (`:2811`), `POST /leads/delete` (`:2817`), `DELETE /leads/:leadId/contact` (`:2828`),
     `POST/DELETE /leads/:leadId/contacts*` (`server/lead-research.ts:745,851,864`),
     archive and restore (`server/archive.ts:43,74,127`);
   - export: `GET /leads/export` (`server/app.ts:1639`);
   - everything under `/signals*`, `/sources*`, `/training*`, `/alerts*`, `/mailbox*`,
     `/archive*`, `/analytics*`, `/research-log`, `/activity`, `/feedback`, `/usage`,
     `/deletion-summary`, and `PUT`/`DELETE` of the project itself.
4. **Belt and braces on the two send paths** (they do not run under `salesGuard`):
   - the funnel tick's `verify()` (`server/funnels.ts:1618-1625`) re-reads the enrolling
     account; add `if (account.role === 'sales') throw new HttpError(409, 'The person who
     started this sequence can no longer send outreach.')`. The enrollment becomes BLOCKED
     with that reason (existing catch, `server/funnels.ts:1755-1775`);
   - the composer's `beforeSend` (`server/compose.ts:462-467`) adds the same check.
5. **Qualification jobs** (`server/qualification-jobs.ts`): a job whose starter's role is now
   `sales` stops itself, the same way as when the starter loses access.
6. **Assignment** (only if Q1 = "Sales cannot hold a BDA assignment", proposed):
   - `assertAssignee` (`server/app.ts:1499-1514`) answers 400 "Sales people take companies
     from Sales leads, not by assignment." for a Sales account;
   - `GET …/assignees` (`server/app.ts:2702`) adds `AND a.role<>'sales'`;
   - the import assignment (`resolveImportAssign`, `server/app.ts:1516-1528`) goes through
     `assertAssignee`, so it is covered.

### UI
- **Labels everywhere from `roleLabels`:** replace the hard-coded strings at
  `src/AccountMenu.tsx:44`, `src/LeadAssign.tsx:151`, `src/Leads.tsx:1216`,
  `src/Settings.tsx:145,245,538`.
- **Invite and change role** (`src/Settings.tsx:793-861`): the role picker is a select with
  Manager, BDA, Sales (order as in the mock-up `IMT-prototype.html:14531-14535`), each with
  its hint. The project picker shows for BDA **and** Sales (`role !== 'admin'`, today
  `role === 'researcher'` at `:861`). The quick toggle at `:295` becomes the same select.
- `src/Settings.tsx:109` and `src/App.tsx:232` ("waiting for a project") count every
  non-admin with no project, not only researchers.
- Copy at `src/Settings.tsx:161`: "A BDA or a Sales person reaches only the projects assigned
  to them. Managers reach every project."
- **Navigation** (`shared/project-nav.ts`): `visibleNavGroups(role: Role)`. Add
  `roles?: Role[]` to `NavChildItem`. Sales sees **Lead research** (it becomes "Companies" in
  a later UI task) and **Calls**; Review queue, Signals, Email funnels, Mailbox, Training
  library and Research history are hidden for Sales. `switchProjectHash` (`:126-134`) sends
  Sales to `leads` when the current view is hidden for them.
- **The lead page for Sales:** hide every control whose route answers 403 for Sales:
  the composer (`src/EmailComposer.tsx`, `src/BulkEmailDrafts.tsx`), research and qualify
  (`src/LeadInsight.tsx`, `src/QuickDecision.tsx`, `src/QualificationJob.tsx`), assign
  (`src/LeadAssign.tsx`), archive (`src/ArchiveControls.tsx`), campaigns
  (`src/ContactCampaigns.tsx`), edit and delete. Keep calls (`src/LeadCalls.tsx`), comments
  (`src/LeadComments.tsx`) and the stage (`src/LeadStatus.tsx`). The browser must not call a
  denied route on page load: check with the dev harness (`src/dev/harness.ts`) as a Sales
  user that the network panel shows no 403.
- No "View as" here (task 1.12).

### Access rules
- The stored role is the only boundary. `salesGuard` reads `req.user.role`, which comes from
  `accounts` on every request (`server/auth.ts:262-270`), never from a header or the body.
- Sales is deny-by-default on project routes: a new project route is closed to Sales until it
  is added to the allowlist with a test.
- Add to `AGENTS.md` (task 0.3 wrote the outline): "Three roles: admin (Manager),
  researcher (BDA), sales (Sales). Sales reaches only assigned projects and only the routes in
  salesGuard's allowlist (server/roles.ts); every other project route answers 403 for Sales,
  before the project is read. The last active Manager cannot be changed to any other role."

## Tests (write these first)
New file `tests/sales-role.test.ts` (pattern: `tests/team-access.test.ts:20-25` for
`makeApp`, sessions and CSRF):

**Schema**
1. A fresh install accepts `INSERT … role='sales'` and refuses `role='owner'` (CHECK error).
2. **Rebuild of an old database.** Build a data dir by hand with the old CHECK
   (`role IN ('admin','researcher')`), then run the account and other installers so it has
   the added columns; add 1 admin, 2 researchers, a session, `project_members`, a lead with
   `assigned_to`, a `call_logs` row, a `lead_comments` row, a `signals` row with
   `assigned_to`, and an `account_tokens` row. Open it with `createApp`. Assert:
   - the stored SQL now contains `'sales'`;
   - every account row is identical (ids, `password_hash`, `email`, `removed_at`,
     `password_set`, `last_seen_at`);
   - the session still signs in (`GET /api/auth/me` 200);
   - `signals.assigned_to`, `leads.assigned_to`, comments and tokens are unchanged
     (proves no implicit `DELETE`/`SET NULL` happened);
   - `PRAGMA foreign_key_check` is empty and `foreign_keys` is ON again;
   - the `accounts_email` unique index exists, and a duplicate username is refused;
   - one `backups/before-roles-widen-*.db` exists and opens read-only.
3. Opening the same data dir a second time does nothing: no new snapshot, same SQL.
4. An `accounts` table whose stored SQL has no role CHECK makes `createApp` throw, and the
   table is unchanged.

**Account management**
5. Manager invites a Sales person (`POST /api/users/invite` with `role: 'sales'`) → 201; the
   user list shows `role: 'sales'`.
6. Manager changes a BDA to Sales (`PATCH /api/users/:id`) → 200; the next request by that
   person is already treated as Sales (no new sign-in needed).
7. The only active Manager cannot be changed to Sales (400 "Keep at least one active
   administrator."), by another Manager or themselves.
8. A BDA or Sales person calling `POST /api/users/invite`, `PATCH /api/users/:id`,
   `PUT /api/users/:id/projects` → 403.
9. (Q1) Changing a BDA who owns 3 leads to Sales releases them: `released: 3`, and the leads
   have `assigned_to IS NULL`.

**Sales access, table-driven**
10. Set up one project the Sales person is assigned to, one they are not, a qualified lead
    and a funnel. For **every** route in the deny list above (one row per method and path),
    the Sales person gets **403** on the assigned project, and the same 403 with the same
    body on the unassigned project and on project id 999999.
11. For every route in the allowlist, the Sales person gets the normal answer (200/201) on
    the assigned project and **404** on the unassigned one.
12. **Self-updating guard:** walk the Express router stack (`app.router.stack` in Express 5)
    and collect every route under `/api/projects/:projectId`. For each one not in the
    allowlist, assert Sales gets 403. A new route added later without an allowlist entry
    makes this test fail.
13. Workspace routes stay closed: Sales gets 403 on `/api/users`, `/api/admin/team-activity`,
    `/api/settings/llm`, `/api/projects/:projectId/mailbox/settings`.
14. Sales `GET /api/projects` lists only assigned projects.

**Send paths**
15. A BDA enrolls a qualified lead; the Manager changes the BDA to Sales; step the funnel
    tick (as in `tests/funnels.test.ts`): nothing is sent, the enrollment is BLOCKED with
    "The person who started this sequence can no longer send outreach.", and no
    `email_deliveries` row exists.
16. A BDA starts a qualification job; their role changes to Sales; stepping the runner stops
    the job after the lead in progress.

**Assignment (Q1)**
17. `PUT …/leads/:id/assignment` to a Sales account → 400; `GET …/assignees` does not list
    Sales accounts; an import with `assign_to` = a Sales account → 400 and nothing imported.

**No regressions**
18. A BDA (researcher) can still send to a qualified lead, research, qualify and take a lead
    (existing tests in `tests/email-compose.test.ts`, `tests/team-access.test.ts` pass
    unchanged).

## Acceptance
- [ ] Existing databases are widened once, with a snapshot, with no change to any row; a
      failure stops the boot.
- [ ] A Manager can invite a Sales person and change anyone's role; the last Manager is
      protected for every demotion.
- [ ] Sales gets 403 on every project route outside the allowlist, before the project is
      read; the router-walk test (12) passes.
- [ ] Sales cannot send through the composer, a funnel, or a bulk draft, even if their role
      changes after they started something.
- [ ] Labels read Manager, BDA and Sales everywhere; Sales sees only Lead research and Calls
      in the menu and no control that would answer 403.
- [ ] `AGENTS.md` roles invariant updated.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Sales leads, take, schedule, results, deals and Later: task 1.9 (it adds to the allowlist).
- Give to Sales and the hand-off record: task 1.8.
- The qualified gate itself: task 1.3.
- "View as": task 1.12.
- Today pages per role: task 1.10.

## Open questions
- **Q1. Can a Sales account hold `leads.assigned_to`?** Proposed: no. `assigned_to` is the
  BDA owner (step 2); Sales ownership is the hand-off record (task 1.8), so a Sales person and
  a BDA can both be on one company. If the answer is yes, drop the assignment items (server
  6, test 9, test 17) and say in `AGENTS.md` what `assigned_to` means for Sales.
- **Q2. Can Sales add companies by upload, or only one at a time?** Plan.md §1 says "Anyone"
  finds companies; §3.2 says Sales can "add a company". This file allows only `POST /leads`
  (one company, including an inquiry from task 1.4) and denies import, because the import
  quick screen spends AI credits. Task 1.4 follows the answer.
- **Q3. Can Sales edit company details** (`PUT /leads/:leadId`), for example to correct a phone
  number after a call? This file denies it in Phase 1.
- **Q4. The BDA label.** Plan.md says "BDA"; the mock-up's picker says "Business development"
  (`IMT-prototype.html:3915`, `:14532`). This file uses "BDA" with the hint text; confirm.
- **Q5.** Should Sales see the Research history page (`GET /activity`, the audit log)? Denied
  here because it lists outreach details for every lead in the project.
