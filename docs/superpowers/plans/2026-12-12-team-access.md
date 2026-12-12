# Team Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the team use the app on their own accounts. This means one sign-in, self sign-up
on admin-managed domains with an emailed set-password link, admin control of users and
projects, lead ownership with All / Mine / Unassigned views, assigning imported lists, and a
per-person activity view.

**Architecture:** Reuse the existing `accounts` / `project_members` / `leads.assigned_to`
model. Add an email to accounts, a link-token table, a sign-up domain table and a separate
System email (SMTP) used only for account mail. New server code lives in focused modules
(`server/account-schema.ts`, `server/system-email.ts`, `server/account-links.ts`,
`server/team-activity.ts`) installed from `createApp`. UI changes are in `src/Login.tsx`,
`src/Settings.tsx` and new small components.

**Tech Stack:** Express 5, better-sqlite3, Zod, nodemailer (via `sendMail` in
`server/email.ts`), React 19, node:test + supertest.

**Spec:** `docs/superpowers/specs/2026-12-12-team-access-design.md`

## Global Constraints

- Every new route except signup/forgot/set-password/me requires a session; every state change requires CSRF (existing `/api` middleware). New public auth routes sit **before** that middleware in `installAuth` and use the existing `limiter`.
- Administrator-only routes use `adminOnly`; project data stays scoped through `getProject` (unreachable project → 404).
- Passwords: min 15, max 128 (existing `credentialsSchema` rule). Hash with `passwordHash`. No default or seeded passwords anywhere.
- Link tokens: 32 random bytes, base64url, store only SHA-256 hex; invite 72 h, reset 60 min; single use; a newer link, a password change, revoke or remove voids open links.
- Link URL format: `<origin>/#set-password=<token>` (hash, so the token never reaches server logs). Origin is `options.origin`; outside production, fall back to `req.protocol + '://' + req.get('host')`.
- Signup and forgot answer `202 { ok: true }` with identical body for every input that passes schema validation.
- System email password: encrypted with `secrets.encrypt`, never returned (API returns `password_set: boolean`), never in `.env`, seeds or tests other than disposable fixtures. Never return or log a raw transport error. Store a short `last_error` instead.
- Seed sign-up domains: `zengineering.in`, `innovista.com`. Default System email from name: `Innovista Research`.
- UI copy: plain sentences, no exclamation marks, matching existing Settings tone.
- `npm run check` (lint + test + build) must pass at the end of every task.
- Tests: disposable `fs.mkdtempSync` data dirs, `createApp({ dataDir, generate: noAi, sendMail: fake })`. No test reaches a real SMTP server.

## Review Focus

- Email casing and whitespace: `" Ali@ZEngineering.IN "` must match the existing account `ali@zengineering.in` for signup, forgot and login. Test in Task 5.
- Look-alike domains: `a@evil-zengineering.in`, `a@zengineering.in.evil.com` and `a@sub.zengineering.in` must not be allowed. Test in Task 4.
- Stale links: a link used once, a link replaced by a newer one, or a link for a revoked or removed account must answer the same "This link has expired" 400. Test in Task 5.
- Locking everyone out: the last active administrator cannot demote, revoke or remove themselves, and no one can do it to them either. Test in Task 6.
- Losing access mid-session: a researcher whose last project is removed sees the no-project screen on the next focus, and gets 404 (not 403) on the old project's routes. Test in Task 7.

---

### Task 1: Account schema migration

**Files:**
- Create: `server/account-schema.ts`
- Modify: `server/app.ts` (call `installAccountSchema(db)` next to the other `install*Schema` calls)
- Test: `tests/team-access.test.ts` (new suite; later tasks add to it)

**Interfaces:**
- Produces: `installAccountSchema(db: DB): void`. It is idempotent. It adds `accounts.email TEXT`, `accounts.removed_at TEXT`, `accounts.last_seen_at TEXT` and `accounts.password_set INTEGER NOT NULL DEFAULT 1`, plus the unique index `accounts_email ON accounts(email) WHERE email IS NOT NULL`. It creates three tables: `account_tokens(token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), purpose TEXT NOT NULL CHECK(purpose IN ('invite','reset')), expires_at INTEGER NOT NULL, used_at INTEGER, created_at TEXT NOT NULL)`, `signup_domains(domain TEXT PRIMARY KEY, added_by TEXT NOT NULL, added_at TEXT NOT NULL)` and `system_email(id INTEGER PRIMARY KEY CHECK(id=1), smtp_host, smtp_port, smtp_secure, smtp_username, smtp_password, from_email, from_name, last_error, updated_at)`. It seeds the two domains once, guarded by meta key `signup_domains_v1`, so an admin who deletes them doesn't get them back.
- Produces: `leads.created_by INTEGER REFERENCES accounts(id)` and `leads.created_via TEXT`. They are added here, so later tasks don't need another migration.

- [ ] **Step 1: Write failing tests.** `account schema installs once and seeds domains once`: run createApp, delete `innovista.com` from `signup_domains`, run `installAccountSchema(db)` again, and assert the domains are `['zengineering.in']`. Also assert that `PRAGMA table_info(accounts)` includes `email`, `removed_at`, `last_seen_at` and `password_set`, and that `leads` includes `created_by` and `created_via`.
- [ ] **Step 2:** Run `npx tsx --import ./tests/env.ts --test tests/team-access.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement it, following the `PRAGMA table_info` + `ALTER TABLE` pattern in `server/extension-usage.ts`.
- [ ] **Step 4:** Rerun. Expected: PASS. Then run `npm run check`.
- [ ] **Step 5:** Commit `feat(accounts): add email, link token, sign-up domain and system email schema`.

### Task 2: One sign-in screen

**Files:**
- Modify: `server/auth.ts` (`/api/auth/login`), `src/Login.tsx`, `AGENTS.md` line 29, `tests/sign-in.test.ts`

**Interfaces:**
- Consumes: `accounts.email`, `accounts.removed_at`, `accounts.password_set` (Task 1).
- Produces: login body `{ username: string /* username or email */, password, remember }`. `portal` stays optional in the schema and is ignored.

- [ ] **Step 1: Update tests in `tests/sign-in.test.ts`.** Replace the portal-mismatch assertions with these:
  - `an administrator signs in without choosing a portal`
  - `a stale client still sending portal: 'guest' for an admin account is signed in`, with status 200
  - `email sign-in is case and space insensitive`: set an account's email to `qa@zengineering.in` directly in the db, then log in with `' QA@ZEngineering.in '` and expect 200
  - `a removed account or one with password_set=0 answers the same 401 as a wrong password`
- [ ] **Step 2:** Run the suite. Expected: FAIL.
- [ ] **Step 3:** In the login route, change the lookup to `SELECT * FROM accounts WHERE (username=? OR email=?) AND active=1 AND removed_at IS NULL AND password_set=1`, and drop the portal check. Rewrite `Login.tsx` as one form with an "Email or username" field, Password, "Keep me signed in", and the links "Forgot password?" and "Create an account". Those links switch an internal `mode` state, `'signin' | 'signup' | 'forgot'`; Task 5 fills in the last two. Remove `PORTAL_KEY` and its `localStorage` use.
- [ ] **Step 4:** In AGENTS.md line 29, replace the portal sentence with: "Sign-in is one screen. An unknown user, a wrong password, an invited account that has not set a password and a removed account all answer the same. The stored role is the access boundary." Keep the "Keep me signed in" sentence.
- [ ] **Step 5:** Run `npm run check`. Expected: PASS. Commit `feat(auth): single sign-in screen, sign in by email or username`.

### Task 3: System email settings

**Files:**
- Create: `server/system-email.ts`, `src/SystemEmailSettings.tsx`
- Modify: `server/app.ts` (install routes, passing `deliver` and `secrets`), `src/Settings.tsx` (render for admins), `shared/types.ts`
- Test: `tests/team-access.test.ts`

**Interfaces:**
- Produces in `shared/types.ts`: `interface SystemEmailSettings { host: string; port: number; secure: boolean; username: string; from_email: string; from_name: string; password_set: boolean; last_error: string; configured: boolean }`.
- Produces: `getSystemEmail(db, secrets): SmtpConfig | null` (null when not configured), and `sendSystemEmail(db, secrets, deliver: Send, to: string, subject: string, text: string, html: string): Promise<boolean>`. `sendSystemEmail` returns false and stores a short `last_error` on failure, and never throws a transport error.
- Produces routes: `GET /api/settings/system-email` and `PUT /api/settings/system-email`, where an empty `password` keeps the saved one. Also `POST /api/settings/system-email/test {to}`. All three are `adminOnly`.

- [ ] **Step 1: Write failing tests.**
  - `system email is admin-only`: a researcher gets 403 on all three routes.
  - `saving keeps the password secret`: PUT with password `'Disposable-smtp-2026'`. The GET body has no `password` key and has `password_set: true`. The stored `system_email.smtp_password` starts with `'enc:v1:'`.
  - `empty password keeps the saved one`.
  - `test send uses the system sender and hides transport errors`: a fake `sendMail` records the config and then throws `new Error('535 auth failed at 10.0.0.1')`. The response is 502 and its body doesn't contain `10.0.0.1`. GET then shows a non-empty `last_error` without the address.
  - `a private SMTP host is refused`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it. Validate the host with `assertMailHost`, addresses with `assertAddress`, and the port with an enum of `[465, 587]`. `secure` is true for port 465. Strip CR/LF from `from_name`.
- [ ] **Step 4:** UI: a Settings panel titled "System email", described as "Sends sign-up and password links. Not used for lead outreach." It has the form fields, Save and "Send test email". The placeholders are host `zengineering.in`, port 465, user `admin@zengineering.in` and from name `Innovista Research`.
- [ ] **Step 5:** Run `npm run check`. Commit `feat(settings): system email for account links`.

### Task 4: Sign-up domains

**Files:**
- Create: `server/account-links.ts` (domain helpers now; Task 5 adds the link functions), `src/SignupDomains.tsx`
- Modify: `server/app.ts`, `src/Settings.tsx`
- Test: `tests/team-access.test.ts`

**Interfaces:**
- Produces: `normalizeDomain(value: string): string`, which lower-cases, trims and validates against `/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/` and throws `HttpError(400, 'Enter a domain like example.com.')` otherwise. Also `emailDomainAllowed(db, email: string): boolean`, an exact match of the text after the last `@` against `signup_domains`.
- Produces routes: `GET /api/settings/signup-domains` returns `Array<{domain, added_by, added_at}>`. `POST {domain}` gives 201, or 409 for a duplicate. `PUT /:domain {domain}` renames. `DELETE /:domain`. All four are `adminOnly` and each change is audited (`signup_domain.added|changed|removed`).

- [ ] **Step 1: Write failing tests.**
  - `admin manages sign-up domains`: add `Example.COM ` and get `example.com`; rename it to `example.org`; delete it; a duplicate gives 409; a researcher gets 403.
  - `domain matching is exact`: with the seeds in place, `emailDomainAllowed` is true for `a@zengineering.in` and false for `a@evil-zengineering.in`, `a@zengineering.in.evil.com` and `a@sub.zengineering.in`.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** UI: a Settings panel titled "Sign-up domains", with a list, an add input and inline edit/remove. Its note reads: "Removing a domain stops new sign-ups only. Existing accounts keep working."
- [ ] **Step 5:** Run `npm run check`. Commit `feat(settings): admin-managed sign-up domains`.

### Task 5: Sign-up, forgot password and set-password links

**Files:**
- Modify: `server/account-links.ts`, `server/auth.ts` (mount the public routes before the session gate), `src/Login.tsx`, `src/main.tsx`
- Create: `src/SetPassword.tsx`
- Test: `tests/team-access.test.ts`

**Interfaces:**
- Consumes: `sendSystemEmail` (Task 3), `emailDomainAllowed` (Task 4).
- Produces: `issueLink(db, accountId: number, purpose: 'invite'|'reset'): string`, which voids that account's open tokens and returns the raw token. `linkUrl(origin: string, token: string): string`. `redeemLink(db, token: string, password: string): Promise<User>`, which throws `HttpError(400, 'This link has expired. Ask for a new one.')` when the token is unknown, used, expired, or belongs to an inactive or removed account. `sendAccountLink(ctx, account, purpose): Promise<boolean>`.
- Produces routes: `POST /api/auth/signup {name, email}`, `POST /api/auth/forgot {email}` and `POST /api/auth/set-password {token, password, remember?}`. The last one creates a session, using `createSession` as login does.
- Signup behaviour: normalise the email (trim, lower-case) and look it up.
  - Unknown + allowed domain: insert an account with `username=email`, `role='researcher'`, `password_set=0` and `password_hash=await passwordHash(crypto.randomBytes(32).toString('hex'))`, then send an invite.
  - Existing, active, not removed: send a reset (invite if `password_set=0`).
  - Anything else: send nothing.
  - Always answer `202 {ok:true}`. Audit `account.signed_up` with the email.
- Email copy. Subject: "Set your Innovista password". Text: "Hello <name>,\n\nUse this link to set your password and open Innovista Research. It works once and expires in 72 hours.\n\n<link>\n\nIf you did not ask for this, ignore this email." For reset, the subject is "Reset your Innovista password" and the expiry is 60 minutes. The HTML is the same text, escaped, with the link as an anchor.
- set-password: sets `password_hash` and `password_set=1`, marks the token used, voids the account's other tokens and deletes all its sessions, in one transaction.

- [ ] **Step 1: Write failing tests.** Each uses a fake `sendMail` that captures messages and pulls the token out with `/#set-password=([A-Za-z0-9_-]+)/`.
  - `signup on an allowed domain emails a working invite`: the new account lands on the no-project state (`GET /api/projects` returns `[]`).
  - `signup answers identically`: new email, existing email, off-domain, removed account and `' NEW@ZEngineering.IN '` all give a 202 with deep-equal bodies. Off-domain and removed accounts capture no mail.
  - `links are single-use and replaced by newer ones`: after one use, reuse gives 400. Link A followed by link B makes A give 400. A revoked account's link gives 400.
  - `links expire`: set `expires_at` in the past in the db, then expect 400.
  - `set-password ends other sessions`: an existing signed-in agent gets 401 afterwards.
  - `forgot sends a reset only to active accounts`.
  - `the token is never stored raw`: `account_tokens.token_hash` differs from the token and has length 64.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the server side.
- [ ] **Step 4:** UI. `Login.tsx` gets two more modes. Sign up takes Name and Work email and then shows "Check your inbox. If that address can sign up, a link is on its way." Forgot takes Email and shows the same message. In `main.tsx`, when `location.hash` starts with `#set-password=`, render `SetPassword` (New password, Confirm, Keep me signed in) whether or not a session exists. On success it clears the hash and calls `loaded`.
- [ ] **Step 5:** Run `npm run check`. Commit `feat(auth): self sign-up and password links by email`.

### Task 6: Team page — invite, role, revoke, remove, links, last active

**Files:**
- Modify: `server/auth.ts` (user routes, `GET /api/users` shape, session middleware), `src/Settings.tsx` (team table, `NewUser` → Invite dialog)
- Test: `tests/accounts.test.ts`

**Interfaces:**
- Consumes: `issueLink`, `linkUrl`, `sendAccountLink` (Task 5).
- Produces: `GET /api/users` items `{ id, username, name, email, role, status: 'invited'|'active'|'revoked'|'removed', project_ids, last_seen_at, link_pending: boolean }`. Removed accounts are left out unless `?include_removed=1`.
- Produces routes, all `adminOnly`:
  - `POST /api/users/invite {name, email, role, project_ids}` → 201 `{id, emailed: boolean}`. Any domain is allowed here, because an admin is choosing.
  - `POST /api/users/:id/link {deliver: boolean}` → `{emailed}`, or `{link}` when `deliver=false` (the Copy link path; audited without the link).
  - `PATCH /api/users/:id` now accepts `{active?, role?, email?, name?}`.
  - `DELETE /api/users/:id`, a soft remove: sets `removed_at`, `active=0`, deletes sessions, voids tokens and calls `releaseAssignments`.
- Produces: `lastAdminGuard(db, targetId)`. It throws `HttpError(400, 'Keep at least one active administrator.')` when demoting, revoking or removing the only active non-removed admin. Self-demote, self-revoke and self-remove are refused too.
- Session middleware: update `accounts.last_seen_at` when it is null or more than 5 minutes old.
- `POST /api/users` (the old create-with-password route) is kept for accounts without email. `POST /api/users/:id/password` is unchanged.

- [ ] **Step 1: Write failing tests.**
  - `invite emails a link and assigns projects`
  - `copy link returns a working link once and is audited without it`: search `audit_events.detail` for the token and expect no match.
  - `role change: a researcher made admin reaches every project; demoting releases calling assignments on non-member projects`
  - `last admin cannot be demoted, revoked or removed`, including by themselves.
  - `remove hides the account, ends sessions, voids links and keeps names on history`: after the remove, the call log still shows the name and a re-signup with that email sends nothing.
  - `last_seen_at is set on an authenticated request`
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement.
- [ ] **Step 4:** UI. The team table columns are Name, Email, Role, Status, Projects, Last active and Leads (30 days); the Leads column stays blank until Task 10. The row actions are Projects, Make admin / Make member, Revoke / Restore, Send link / Copy link (when invited, or as "Send reset link" when active with an email), Edit email and Remove (confirm by typing the name). A "Waiting for a project" group sits at the top, listing active researchers with no projects. It stands in for the spec's admin notification, because notifications are project-scoped and this person has none. The Settings nav shows its count.
- [ ] **Step 5:** Update the spec's §5 notification sentence to say "Waiting for a project" group. Run `npm run check`. Commit `feat(team): invite, roles, remove and link controls`.

### Task 7: No-project screen

**Files:**
- Create: `src/NoProject.tsx`, `src/NoProject.css`
- Modify: `src/App.tsx`, `server/auth.ts` (`GET /api/account/admins` → `Array<{name}>` of active, non-removed admins, open to any session)
- Test: `tests/team-access.test.ts`

**Interfaces:**
- Consumes: the existing project list load in `App.tsx`.
- Produces: `<NoProject user={user} onLogout={...} />`, a full page with the brand, "You're signed in as <email or username>.", "No project has been assigned to you yet. Ask <admin names joined by ', '> to give you access.", and a Sign out button. It has nothing else: no nav, header, notifications or extension card. App re-fetches projects on `window` `focus` and switches to the normal shell once one exists.

- [ ] **Step 1: Write failing tests.**
  - `admins list is names only`: the keys are exactly `['name']`.
  - `a researcher losing their last project gets 404 on its routes`: `GET /api/projects/:id` and `/leads` are 404 and `/api/projects` is `[]`.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. In App, if `user.role !== 'admin' && !loading && projects.length === 0`, return `<NoProject>` before rendering the shell.
- [ ] **Step 4:** Start the app with `npm run dev`, sign up a researcher and check the screen by eye, then assign a project and refocus the tab.
- [ ] **Step 5:** Run `npm run check`. Commit `feat(app): no-project screen for unassigned members`.

### Task 8: Lead owner — attribution, Owner column, All / Mine / Unassigned, Take

**Files:**
- Modify: `server/lead-import.ts` (`insertLead` options), `server/app.ts` (manual create, the `assign` function and its two routes), `server/signals.ts` (signal → lead path: set `created_via='extension'` when the signal came from a capture and `'discovery'` otherwise), `server/lead-filters.ts` + `shared/lead-filters.ts` (`creator` filter), `src/Leads.tsx`
- Test: `tests/team-access.test.ts`, `tests/lead-filters.test.ts`

**Interfaces:**
- Produces: the `insertLead(db, projectId, input, options: { origin, actor, actorId?: number, via?: 'manual'|'import'|'extension'|'discovery' })` call writes `created_by=actorId ?? null` and `created_via=via ?? null`.
- Produces: the lead filter field `creator: string[]` (account ids as strings), like `assignee`, with `URL` round-trip in the shared filter codec.
- Assignment rule in `assign`: an admin may set any owner. A non-admin may only (a) take unassigned leads for themselves (`account_id === req.user.id` and every lead's `assigned_to IS NULL`) or (b) release their own (`account_id === null` where `assigned_to === req.user.id`). Anything else gives 403 "Only an administrator can reassign a lead someone else owns." Pass `req.user` into `assign` in place of `actor`.

- [ ] **Step 1: Write failing tests.**
  - `manual and imported leads record creator and source`
  - `a member takes an unassigned lead but cannot take or reassign an owned one`
  - `a member releases only their own lead`
  - `creator filter narrows the list`
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement the server side.
- [ ] **Step 4:** UI in `Leads.tsx`. Add an **Owner** column showing `assigned_to_name`, or "Unassigned" in muted text. Above the list, add tabs **All** / **Mine** / **Unassigned** that set `assignee` to `[]`, `['me']` or `['none']`. Mine is the default for researchers and All for admins. Add a row action **Take** on unassigned leads. The bulk "Assign to…" picker is admin-only, and members get "Take selected".
- [ ] **Step 5:** Run `npm run check`. Commit `feat(leads): owner column, ownership tabs and take`.

### Task 9: Assign an imported list to a person

**Files:**
- Modify: `server/lead-import.ts` (`importLeads` options), the import routes in `server/app.ts` (file import, chosen rows, quick screen), the import dialog under `src/` (find it with `grep -l "import" src/*Import*.tsx`)
- Test: `tests/team-access.test.ts`

**Interfaces:**
- Consumes: the `assign` rules (Task 8) and `canReach`.
- Produces: the import request fields `assign_to?: number | null` and `reassign_existing?: boolean` (default false), both admin-only (a researcher sending them gets 403). New rows and duplicate-updated rows get the owner inside the import transaction. Duplicates owned by someone else keep their owner unless `reassign_existing` is set. The preview response adds `owned_by_others: number`. A single lead notification goes to the assignee on the first assigned lead: "<admin> assigned you <n> leads in <project>." The per-lead notifications are not sent for imports.

- [ ] **Step 1: Write failing tests.**
  - `admin imports a CSV assigned to a member`: every new lead's `assigned_to` is the member, and exactly one notification is created.
  - `duplicates owned by others stay unless reassign_existing`
  - `assigning to a non-member is refused with 400 and imports nothing`
  - `a researcher cannot use assign_to`
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** UI: "Assign imported leads to" (project members, default "Nobody"), plus the "Reassign leads someone else owns (<n>)" checkbox, which shows only when the count is above 0.
- [ ] **Step 5:** Run `npm run check`. Commit `feat(import): assign an imported list to a team member`.

### Task 10: Team activity view

**Files:**
- Create: `server/team-activity.ts`, `src/TeamActivity.tsx`, `shared/team-activity.ts`
- Modify: `server/app.ts`, `src/Settings.tsx` (fill the Leads column and add the panel)
- Test: `tests/team-activity.test.ts`

**Interfaces:**
- Produces in `shared/team-activity.ts`: `interface TeamActivityRow { account_id: number; name: string; created: { manual: number; import: number; extension: number; discovery: number }; captures: { saved: number; duplicate: number; refused: number }; owned: number; owned_by_status: Record<string, number> /* pipeline status → count */; qualification: { QUALIFIED: number; NEEDS_REVIEW: number; NOT_TARGET: number; UNREVIEWED: number }; calls: number; emails_sent: number; status_changes: number; last_seen_at: string | null }`.
- Produces the route `GET /api/admin/team-activity?from=YYYY-MM-DD&to=YYYY-MM-DD&project_id=` → `TeamActivityRow[]`, `adminOnly`. The range applies to created, captures, calls, emails and status changes. Owned counts are current, not ranged. The default range is the last 30 days. Read status and qualification through the existing shared mappings (`callOutcomeStage`, `qualificationStates`) and don't copy those lists.
- Produces `GET /api/admin/team-activity.csv` (same params) through the existing formula-safe CSV helper in `shared/csv.ts`.

- [ ] **Step 1: Write failing tests.**
  - `counts leads by creator and source within range`
  - `captures come from extension_capture_events`
  - `owned and status breakdown reflect current owner`
  - `project filter narrows every number`
  - `researcher gets 403`
  - `csv neutralises formulas`: a name like `=HYPERLINK(...)` comes out prefixed.
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement with one grouped query per metric; there are no per-person loops of queries.
- [ ] **Step 4:** UI. A Team activity panel with a range (7 / 30 / 90 days / custom), a project picker and a table. Each number links to the project's lead list with `creator=<id>` or `assignee=<id>`, plus the status filter. Add an Export CSV button. The Team table's "Leads (30 days)" column reads from the same endpoint.
- [ ] **Step 5:** Run `npm run check`. Commit `feat(team): per-person activity with drill-down and CSV`.

### Task 11: Extension card for members, docs, final check

**Files:**
- Modify: `src/Settings.tsx` or the researcher's landing view (check the default view in `App.tsx`), `AGENTS.md`, `README.md`, `docs/DEPLOYMENT.md`

- [ ] **Step 1:** Show `ExtensionSettings` as a "Get the Chrome extension" card on the researcher's landing view. It is not on the no-project screen.
- [ ] **Step 2:** Add these to the AGENTS.md invariants:
  - Accounts and links: sign-up only on `signup_domains`; uniform answers; hashed single-use tokens; System email is account mail only and never an outreach fallback; the last-admin guard; remove is a soft delete.
  - Ownership: members take unassigned leads, and only admins reassign.
  - Update the "Calling assignment" line to say that ownership is the same `assigned_to` field.
- [ ] **Step 3:** README and DEPLOYMENT: a first-run checklist. Configure System email; check the sign-up domains; set emails on existing accounts; demote the accounts that shouldn't be admin; invite the team.
- [ ] **Step 4:** Run `npm run check` and `npm audit`. Expected: PASS, no new advisories.
- [ ] **Step 5:** Commit `docs: team access invariants and rollout checklist`.
