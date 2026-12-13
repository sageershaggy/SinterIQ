# Task 1.12: "View as" for the Manager (read-only, logged)

**Phase:** 1 · **Depends on:** 1.1 (roles and labels), 1.10 (Today with `person`), 1.9 (Sales leads), 1.11 (disabled header action) · **Size:** M (2–3 days)
**Implementer:** Claude (it touches the session and the write path of every route)
**Plan:** [plan.md](../plan.md) §2 D2 (Manager only, read-only, logged), §3.2 (every route checks the stored role of the signed-in account)

## Why
The Manager can look at IMT the way a BDA or a Sales person sees it, to check their day and
their lists without asking for a screenshot. Nothing can be changed while doing so, and every
start and end is in the audit log.

## What exists today
- Sessions: table `sessions` (`server/database.ts:72-75`; token hash, account, CSRF token,
  expiry). The session middleware reads the account and its **stored** role on every `/api`
  request and sets `req.user`, `req.csrfToken` and `req.sessionHash`
  (`server/auth.ts:259-279`). `GET /api/auth/me` returns the user and CSRF token
  (`server/auth.ts:280-286`).
- One gate for every write: after sign-in, any method other than GET, HEAD or OPTIONS without
  the session's CSRF token is refused with 403 (`server/auth.ts:406-418`). Sign-out is
  `POST /api/auth/logout` (`server/auth.ts:419-422`).
- `adminOnly` checks `req.user.role` (`server/auth.ts:127-129`); project access is `getProject` /
  `canReach` (`server/app.ts:195-210`). `AGENTS.md` (sign-in invariant): "The stored role is the
  access boundary", and "Never add … identity-header fallbacks".
- Audit: `audit(db, projectId, actor, action, detail)` writes `audit_events`
  (`server/database.ts:120-123`, `:371-381`); `actor` is the display name.
- Accounts with their projects: `GET /api/users` (`adminOnly`, `server/auth.ts:456-503`) returns
  `project_ids` per account (`:494`); the client already reads it (`src/App.tsx:232`).
- Client: `api()` sends every request with the CSRF token (`src/api.ts:11-31`); the account menu is
  `src/AccountMenu.tsx:26` (role label at `:44`); the nav is filtered by role with
  `visibleNavGroups` (`shared/project-nav.ts:68`, used at `src/App.tsx:294`).
- There is no "View as" today.
- Mock-up (line numbers as of 13 Dec 04:47; the file is still being edited, so grep the name):
  - `personas` (`IMT-prototype.html:9825`) and the "View as" switch in the sidebar footer
    (`renderViewAs`, `:9835`, placed at `:9946`) and the account menu (`:8297-8343`);
  - `switchPersona` (`:8279`) with the toasts "You see IMT as <name>, <role>" and
    "Back to your view (<name>, <role>)";
  - the bar `renderViewAsBar` (`:9843`): "Viewing as <name>, <role>. Read-only." with the button
    "Back to my view";
  - `isSignedInManager` (`:4081`), `isViewingAsOther` (`:4088`), `isReadOnlyAllowedButton`
    (`:4094`) and `applyReadOnlyLock`, which disable every button except navigation, tabs,
    filters and the View-as controls, with the tip `READ_ONLY_TIP` = "Read-only while viewing as
    someone else" (`:4047`).
  - In the mock-up "View as" swaps the current user (`s.currentUserId = userId`, `:8285`). The
    real app must **not** do that (see the design below).

## What changes

### Design in one paragraph
The server never acts as the viewed person. Every request is still authorised as the signed-in
Manager, from the stored role, exactly as today. "View as" is a **display mode**: the client
chooses what to show (the person's nav, projects, Today and lists), using read routes the Manager
can already call. The only thing the server stores is a flag on the Manager's own session, and
the only thing the flag does is **refuse writes**. No header, cookie, query or body value can
make the server treat a request as another account, and none is read.

### Data
Additive columns on `sessions`, added in `server/account-schema.ts` with the existing
`ADD COLUMN` helper (`server/account-schema.ts:19`):

```sql
ALTER TABLE sessions ADD COLUMN view_as_account_id INTEGER REFERENCES accounts(id);
ALTER TABLE sessions ADD COLUMN view_as_started_at TEXT;
```

Existing sessions get NULL (not viewing). Nothing else changes.

### Server
**Session middleware** (`server/auth.ts:259-279`): the query also reads
`s.view_as_account_id` and the viewed account
(`LEFT JOIN accounts v ON v.id = s.view_as_account_id AND v.active = 1 AND v.removed_at IS NULL`).
- `req.user` stays the signed-in account. A new `req.viewAs: { id, name, role } | null` is set
  only when the flag is set, the signed-in account's stored role is `admin`, and the viewed
  account still exists and is active.
- If the flag is set but any of those is no longer true (the Manager was demoted, or the person
  was removed or deactivated), the middleware clears both columns for that session and writes
  `view_as.ended` with the reason. The request then runs normally.

**Read-only gate**, placed right after the CSRF check (`server/auth.ts:418`), so it covers every
route registered after it, including routes added later:

```ts
if (req.viewAs && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    && !(req.path === '/auth/logout' && req.method === 'POST')
    && !(req.path === '/admin/view-as' && req.method === 'DELETE'))
  throw new HttpError(403,
    'You are viewing IMT as ' + req.viewAs.name + '. Choose "Back to my view" to make changes.');
```

It sits after the routes that do not need a session (sign-in, setup, signup, forgot,
set-password; `server/auth.ts:287-405`), which a signed-in session does not use. GET routes stay
read-only by convention; the review checks that no GET handler under `/api` writes business data
(the per-request `last_seen_at` update at `:274-275` is the Manager's own and stays).

**Routes** (in `server/auth.ts`, next to the user routes):

| Method and path | Who | Answers |
|---|---|---|
| `POST /api/admin/view-as` `{ account_id }` | Manager (`adminOnly`), CSRF | 200 `{ view_as: { id, name, role, project_ids } }`; 400 self, another Manager, or an invited, revoked or removed account; 403 not a Manager; 404 unknown id |
| `DELETE /api/admin/view-as` | Manager, CSRF; allowed while viewing | 200 `{ view_as: null }` (also when not viewing) |
| `GET /api/auth/me` | signed in | adds `view_as: { id, name, role, project_ids } \| null` |

- Starting while already viewing someone switches to the new person: `view_as.ended` for the
  old one, then `view_as.started`.
- Audit, with `project_id` NULL and the Manager as actor:
  - `view_as.started` "Viewing as Shahmin (BDA)";
  - `view_as.ended` "Stopped viewing as Shahmin (BDA)" plus
    " (signed out)", " (account removed)" or " (role changed)" when not ended by the button.
  Sign-out deletes the session row (`server/auth.ts:420`); the logout handler writes
  `view_as.ended … (signed out)` first when the flag was set.
- Reads the client needs while viewing, all already Manager-callable and authorised as the
  Manager:
  - Today for the person: `GET /api/projects/:id/today?person=<id>` (1.10; only a Manager may pass
    `person`).
  - Calls for the person: `GET /api/projects/:id/calls?assignee=<id>` (exists,
    `server/calls.ts:114-116`, `:135-140`).
  - Sales leads "Mine" for the person: 1.9's list gains `who=<accountId>`, accepted from a
    Manager only (Sales may send only `all` or `mine`; anything else from Sales → 400).
  - Projects the person can reach: `project_ids` above.
- The flag is per session: another browser or device where the same Manager is signed in is not
  read-only. That is intended; the banner shows in the session that is viewing.

### UI
- **Where to start it**: Manager only (hidden for every other role, and absent from the DOM):
  - account menu (`src/AccountMenu.tsx`): heading "View as", then the people grouped by role
    ("Business development", "Sales"), each with name and avatar; the Manager's own line
    "Me (Manager)" ends viewing;
  - sidebar footer: the same three-part switch as the mock-up (Manager · BDA · Sales), where
    BDA and Sales open the person picker when there is more than one.
- **While viewing** (`src/ViewAs.tsx`, a context `ViewAsContext` in `src/App.tsx`):
  - a bar across the top, `role="status"`: "Viewing as Shahmin, BDA.
    Read-only." with the button "Back to my view";
  - toast on start "You see IMT as Shahmin, BDA"; on end "Back to your view
    (Sageer, Manager)";
  - the shell uses the viewed person for what it shows: nav groups
    `visibleNavGroups(viewAs.role)`, the project list filtered to `viewAs.project_ids`, the
    account name and role label, Today with `person`, Calls with `assignee`, Sales leads with
    `who`, and the lead list's "Me" filters with the person's id;
  - writes are disabled in the UI: `api()` (`src/api.ts:11`) refuses any non-GET request other
    than `DELETE /admin/view-as` and `POST /auth/logout` before sending it, with the same message
    as the server; buttons that write read `useViewAs()` and render disabled with the title
    "Read-only while viewing as someone else" (the mock-up's rule `isReadOnlyAllowedButton`:
    navigation, tabs, filters, sorting, opening a company and the View-as controls stay
    enabled). The server gate is the real lock; the UI only avoids showing buttons that would
    fail.
  - on reload the client restores the mode from `GET /api/auth/me`.
- The Manager-only parts of the app (Settings → Team, team activity, mailbox, project settings)
  are hidden while viewing a non-Manager, because that person would not see them.

### Access rules
- Only an account whose stored role is `admin` can start, see or end View as; BDA and Sales never
  see it (D2).
- View as never changes who the server thinks the caller is. Every read is authorised for the
  signed-in Manager; every write is refused while the flag is on.
- Invariant to add to `AGENTS.md`: "View as (server/auth.ts) is a Manager-only, read-only display
  mode stored on the Manager's own session (sessions.view_as_account_id). It never changes
  req.user or any access check: the server authorises every request as the signed-in account
  from its stored role and reads no header, cookie, query or body value naming another identity.
  While it is set, every non-GET request except ending it and signing out answers 403, before any
  route runs. Starting and ending it are audited; it ends on sign-out and when the Manager is
  demoted or the person is removed."

## Tests (write these first)
In `tests/view-as.test.ts`, with one Manager, a second Manager, a BDA, a Sales account and two
projects (the BDA a member of one).

1. BDA and Sales: `POST /api/admin/view-as` → 403; `DELETE` → 403; `/auth/me` has `view_as: null`.
2. Manager starts as the BDA → 200 with the BDA's `project_ids`; one `view_as.started` audit row;
   `/auth/me` returns `view_as`.
3. Without the CSRF token, `POST /api/admin/view-as` → 403 (the existing gate).
4. While viewing, each of these answers 403 with the read-only message and changes nothing in the
   database: `PUT /api/projects/:id/leads/:leadId`, `POST …/leads/:leadId/calls`,
   `PUT …/assignment`, `PUT …/pipeline-status`, `POST …/sales/take` (1.9),
   `PUT /api/settings/working-hours` (1.9), `POST /api/users/invite`, `POST /api/projects`,
   `DELETE /api/projects/:id/leads/:leadId`, and a multipart upload to `…/sources/upload`.
5. While viewing, reads are the Manager's, not the BDA's: `GET /api/projects` lists both
   projects, and `GET /api/projects/<project the BDA is not in>` → 200 (proves the server did not
   switch identity).
6. Header and body values are ignored: with a normal Manager session (not viewing), a request with
   `X-View-As: <BDA id>` and `?view_as=<BDA id>` still writes; with the BDA's session and
   `X-View-As: <Manager id>`, `POST /api/projects` still answers 403.
7. `DELETE /api/admin/view-as` while viewing → 200, `view_as.ended` row, and the write from test 4
   now succeeds.
8. `POST /api/auth/logout` while viewing → 200; the audit has `view_as.ended … (signed out)`.
9. Targets: self → 400; the second Manager → 400; a removed account → 400; an id that does not
   exist → 404.
10. The BDA is removed by the second Manager while the first is viewing: the next request of the
    first Manager clears the flag, audits "(account removed)", and writes work again.
11. The first Manager is demoted to BDA by the second Manager while viewing: the next request
    clears the flag and the account now has BDA rights only.
12. Two sessions of the same Manager: viewing in one does not make the other read-only.
13. `GET /api/projects/:id/today?person=<BDA>` works for the Manager while viewing (1.10), and
    `GET …/sales?who=<Sales id>` works for the Manager and → 400 for a Sales account (1.9).
14. Start as BDA, then start as Sales without ending: audit shows ended (BDA) then started (Sales).

## Acceptance
- [ ] Only the Manager sees and can use "View as"; BDA and Sales get 403 from its routes.
- [ ] While viewing, the app shows the person's nav, projects, Today and lists, with a
      "Read-only" bar and "Back to my view".
- [ ] Every write is refused by the server while viewing, and the UI disables write buttons.
- [ ] The server never treats a request as another account; no identity is read from a header,
      cookie, query or body.
- [ ] Start and end (including sign-out, removal and demotion) are in `audit_events`.
- [ ] `AGENTS.md` has the new invariant.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Acting on someone's behalf (writing as them): never.
- Viewing as another Manager.
- Showing the person's notifications or inbox: Phase 2 (inbox, task 2.8).

## Open questions
1. Should View as end by itself after a time (for example 2 hours), or only by the button,
   sign-out or session expiry (as proposed)?
2. Should the audit also record which pages were opened while viewing, or only start and end (as
   proposed)?
3. Should the Manager be able to view as a person in a project the Manager has filtered out, or
   always across all of that person's projects (as proposed)?
