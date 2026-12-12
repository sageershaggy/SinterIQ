# Team access: one sign-in, self sign-up, user control and team activity

Status: draft for approval (2026-12-12)

## Goal

Hand the app to the team. Today everyone shares administrator access. After this change:

- There is one sign-in screen. The Administrator / Guest tabs go away.
- People sign up with their company email and set their own password from a time-limited link.
- Administrators decide which projects each person sees. Someone with no project sees only a
  "No project assigned yet — contact your administrator" screen.
- Administrators can make someone an admin, revoke access, remove an account and resend links.
- Administrators can hand a CSV/Excel list of cold leads to a person.
- Anyone can download the Chrome extension. Administrators see per-person activity: leads
  created (by source), leads assigned, status breakdown, calls, emails and last active.

## What already exists (reuse, do not rebuild)

| Need | Already in the code |
|---|---|
| Admin flag | `accounts.role` is `admin` or `researcher`; every admin check uses the stored role |
| Per-user project visibility | `project_members`; an unassigned project answers 404 to a researcher |
| Assign projects | `PUT /api/users/:id/projects` and `AssignProjects` in `src/Settings.tsx` |
| Revoke | `PATCH /api/users/:id {active:false}` deactivates, kills sessions and releases assignments |
| Admin password reset | `POST /api/users/:id/password` (server-generated password shown once) |
| Lead given to a person | `leads.assigned_to` (calling assignment), shown on the lead list and Calls page |
| Extension download | `GET /api/account/extension`, `ExtensionSettings` (all signed-in users) |
| Extension usage | `extension_capture_events` (account, project, signal, lead, outcome), admin-only report |
| Lead creation choke point | `insertLead` in `server/lead-import.ts` (manual form and every import) |

What is missing: email addresses on accounts, any way to send an account email, sign-up, a link
token, the no-project screen, remove/role change, recording who created a lead, and a per-person
activity view.

## Design

### 1. Accounts get an email (migration, additive)

- `accounts.email TEXT` (unique when not null, lower-cased), `accounts.removed_at`,
  `accounts.last_seen_at`. Status shown as `invited` (no password set yet), `active`,
  `revoked` (`active=0`) or `removed`.
- New accounts use the email as the username. Existing accounts keep their username. Sign-in
  accepts either the username or the email.
- An administrator adds emails to existing accounts on the Team page. Until then those accounts
  work as before but cannot use "Forgot password".
- `password_hash` stays NOT NULL. An invited account stores an unusable random hash, so no
  default password ever exists.

### 2. One sign-in screen

- `src/Login.tsx`: one form with Email, Password, "Keep me signed in", a "Forgot password?" link
  and a "Create an account" link. The portal tabs and the `innovista:sign-in-portal` key go.
- `POST /api/auth/login` drops `portal` (old clients that still send it are ignored, not
  refused). The stored role stays the only access boundary, so nothing about authorization
  changes. AGENTS.md line 29 is rewritten to match.

### 3. Sign-up and set-password link

- Allowed domains are an administrator-managed list (`signup_domains` table: domain, added_by,
  added_at), seeded with `zengineering.in` and `innovista.com`. Settings → Sign-up domains lets
  an administrator add, edit and remove entries. Domains are lower-cased and validated as a
  hostname, and the server checks for an exact match after `@` (no subdomains). Removing a
  domain only stops new sign-ups; existing accounts on it keep working until revoked. Every
  change is audited. An empty list means sign-up is closed and only admin invites work.
- `POST /api/auth/signup {name, email}`: always answers the same "If that address can sign up,
  we've emailed a link" whether the email is new, existing, revoked or off-domain, so it can't be
  used to discover accounts. A new in-domain email creates an `invited` researcher with no
  projects and sends the link. An existing active account gets a reset link instead. A revoked
  or removed account gets nothing.
- `POST /api/auth/forgot {email}`: same uniform answer; sends a reset link to an active account.
- `account_tokens` table: `token_hash` (SHA-256 of 32 random bytes), `account_id`,
  `purpose` (`invite` | `reset`), `expires_at`, `used_at`. Invite links last 72 hours and reset
  links 60 minutes; both are single-use. Issuing a new link voids the earlier ones, and so does a
  password change. Only the hash is stored, and the link is never logged.
- `/set-password?token=…` page → `POST /api/auth/set-password {token, password}` (15+ chars as
  today). It marks the token used, activates an invited account, deletes all sessions for that
  account and signs the person in. Rate-limited like login.
- Administrators can also **Invite** an email from the Team page (choosing role and projects up
  front), and **Resend link** / **Copy link** for an invited person. Copy link is the fallback
  when email is not configured: the link is shown once, just like today's generated password.

### 4. How account emails are sent (decided: System email)

There is no workspace mailbox, by design (each project has its own). Account emails use a
separate **System email**:

- Settings → System email is administrator-only and holds host, port, TLS, username, password,
  from address and from name. The password is encrypted at rest and never returned, like
  project mailboxes. It is used only for sign-up and reset links, never for lead outreach, and
  lead outreach never falls back to it. It reuses the SMTP validation, public-host checks and
  header stripping in `server/email.ts`, and has a "Send test email" button.
- First setup: host `zengineering.in`, port 465, implicit TLS, user and from
  `admin@zengineering.in`, from name "Innovista Research". An administrator types the password
  in the UI; it never goes in `.env`, the repo or a seed.
- If it isn't configured or sending fails, sign-up still answers the same way. The person
  appears on the Team page as Invited with a "link not delivered" marker, and an administrator
  uses Copy link. The system email records its own last error, and a raw transport error is
  never shown.

### 5. "No project assigned" screen

- `App.tsx`: a signed-in researcher with zero assigned projects sees a single full-page card:
  "You're signed in as <email>. No project has been assigned to you yet. Ask your administrator
  (names of active admins) to give you access." The page has Sign out and nothing else: no
  navigation, settings or extension panel. It refreshes on window focus so access shows up
  without signing in again.
- The server is already safe (unassigned projects answer 404). This screen is presentation only.
- Administrators see active researchers with no projects in a "Waiting for a project" group at
  the top of the Team page (with its count in the Settings nav), because notifications are
  project-scoped and this person has none.

### 6. Team page (admin) — controlling users

The table lists Name, Email, Role, Status, Projects, Last active and Leads (30 days). Actions:

- **Projects**: the existing assign dialog.
- **Make admin / Make member**: a new `PATCH /api/users/:id {role}`. You cannot demote yourself
  or the last active admin. Demoting releases assignments on projects the person is not a
  member of, as revoking does.
- **Revoke / Restore**: the existing `active` toggle. Revoke also voids open links.
- **Remove**: a soft delete (`removed_at`). It revokes access, hides the person from lists and
  pickers, and keeps their name on history (audit, calls, reviews) because those rows keep the
  actor's name. It is not a hard DELETE: sessions, memberships, extension events and lead
  assignments all reference `accounts`, and history must survive. The email stays reserved, so
  removing someone does not let a new account take over their history.
- **Resend link / Copy link** for invited people. **Reset password** becomes "Send reset link"
  once the person has an email. The generated-password path stays only for accounts without an
  email.

### 7. Admin shares a cold-lead list with a person

- The import flow (file, preview, quick screen) gains an optional **"Assign imported leads to"**
  picker for administrators. It lists only members of that project, because assignment never
  widens access. Imported and duplicate-updated rows get `assigned_to` in the same transaction.
  A duplicate already assigned to someone else is not reassigned unless "Reassign existing" is
  ticked, and the preview shows how many would move.
- Bulk select on the lead list gains **Assign to…** for existing leads.
- Everyone in a project sees all of its leads (decided). The lead list gets an **Owner** column
  (the `assigned_to` person, shown as "Unassigned" when empty) and tabs: **All**, **Mine**
  (default for researchers) and **Unassigned**. The tabs are filters on the existing list query,
  not separate access rules.
- A member can **Take** an unassigned lead, which makes them the owner. Only an administrator
  can reassign a lead someone else already owns.
- The person gets a notification: "Furquan assigned you 120 leads in <project>".

### 8. Who generated what (attribution + activity view)

- `leads.created_by` (account id, nullable) and `leads.created_via` (`manual` | `import` |
  `extension` | `discovery` | `legacy`), written in `insertLead` and the signal-to-lead path.
  Existing leads stay null and show as "Before tracking".
- Admin **Team activity** view (on the Team page, with project filter and a 7/30/90-day or
  custom range). For each person it shows:
  - leads created, split by source (extension captures saved/duplicate/refused come from
    `extension_capture_events`)
  - leads currently assigned, and the manual CRM status breakdown of those leads (from the
    lead status / `callOutcomeStage` mapping)
  - qualification breakdown (Qualified / Needs review / Not a target / Unreviewed)
  - calls logged, emails sent and status changes made
  - last active and extension version (once the extension refresh plan lands)
- Clicking a number opens the lead list pre-filtered (`created_by` or `assigned_to` + status).
  A CSV export of the activity table goes through the existing formula-safe CSV helper.

### 9. Extension download for everyone

`ExtensionSettings` is already open to signed-in users. Move it into a visible **Get the Chrome
extension** card on a researcher's Home/Settings, so it's not buried. Researchers with no
project don't see it.

## Security notes

- No enumeration: signup and forgot give identical answers and similar timing (always hash).
- Link tokens are 256-bit random, only their hash is stored, single-use and short-lived, and
  any password set ends every session for the account.
- The domain allow-list is enforced on the server. Email ownership is proven by the link, so an
  off-domain or unverified address can never sign in.
- Role changes, revoke, remove and assignment are all audited and administrator-only, with
  CSRF as today. The last active administrator cannot be demoted, revoked or removed.
- Nothing grants project access except `project_members` or the admin role.

## Build order

1. **Rollout blocker:** emails on accounts, single sign-in, token table, set-password page,
   signup/forgot, System email (or Copy link), no-project screen, role change, remove, resend.
   Update AGENTS.md and README, and add tests for enumeration, expiry, reuse, the domain check,
   the last-admin guard and the no-project 404s.
2. **Attribution and Team activity:** `created_by`/`created_via`, the activity view, drill-down
   and CSV export.
3. **Lead handoff:** assign on import, bulk Assign to…, the Assigned to me filter and
   notifications.
4. **Rollout:** add emails to current accounts, demote everyone who shouldn't be admin, invite
   the team.

## Decisions (2026-12-12)

1. Sign-up domains: `zengineering.in` and `innovista.com` to start; administrators add, edit
   and remove domains in Settings.
2. Link emails go out from a System email on `admin@zengineering.in` (zengineering.in:465, TLS).
   The password is entered in the UI only.
3. Members see all leads in their projects, with an Owner column and All / Mine / Unassigned
   tabs.
4. Sign-up is open on allowed domains and the link goes out immediately. Assigning a project is
   the approval that lets someone start work.
