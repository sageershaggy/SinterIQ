# Task 6.4: Platform administration: create, suspend, resume, export, list

**Phase:** 6 · **Depends on:** 6.3, 6.5 (the export) · **Size:** M (2–3 days)
**Implementer:** Claude (it holds the power to stop and read other companies' installs)
**Plan:** [plan.md](../plan.md) §5 Phase 6, task 6.4; gap plan §5 Phase 6 item 4

## Why
Innovista, and only Innovista, can create a customer install, stop one that has not paid or has
misused it, bring it back, see which are healthy and how much they use, and hand a customer their data.
Afterwards this is one command on the host with a record of who did what, and **no tool that reads a
customer's leads**.

## What exists today
- Nothing platform-level. Everything is per install: the single administrator role
  (`server/auth.ts:127-130`), one `settings` table, one set of accounts.
- Host tooling is shell: `deploy/host/periodic-daily-innovista` (POSIX `sh`, Alpine, `logger`), the
  Jenkins pipeline and `docs/DEPLOYMENT.md`. Node is not assumed on the host; it is inside the container
  (`Dockerfile:109`, `node --import tsx`).
- `scripts/backup.ts` and `scripts/init-admin.ts` already run inside the container against
  `INNOVISTA_DATA_DIR` (`scripts/backup.ts:1-12`, `scripts/init-admin.ts:12-19`).
- `GET /api/health` returns `{ ok, application, database, build }` (`server/app.ts:978-983`), public.
- AGENTS.md rule to keep: no tool or route reads company data without the owner (line 26 scoping, line 55
  "a contact is personal data").

## Design decision: no network endpoint, no data access
A platform API inside every install would be a second door into customer data and a second place to get
authentication wrong. So the platform has **no route in the app**. The host script runs a small summary
script inside each container with `docker exec`, which reads the install's own database and prints
**counts only**. The platform's power is exactly what a host operator already has (start, stop, back up,
export on request) and it is written down and logged.

## What changes

### Data
- Host files only. `/srv/imt-platform/customers/<slug>/instance.json` (6.3) gains `state`
  (`active|suspended|deleted`), `suspended_at`, `suspended_reason`.
- `/srv/imt-platform/audit.log`: append-only, one line per action:
  `2026-12-20T09:14:02Z root@vps create acme "request: sales ticket 41"`. The script opens it with
  `>>`, never truncates, and fails the command if the line cannot be written. Mode 0600, root.

### Server (inside the app, one new script, no route)
- `scripts/platform-summary.ts`: opens `data/innovista.db` read-only (`fileMustExist`, `readonly: true`),
  prints one JSON object **with counts and dates only**:
  ```json
  { "build_sha":"...", "accounts_active":4, "accounts_by_role":{"admin":1,"researcher":2,"sales":1},
    "projects":2, "leads":1840, "qualification_runs_month":412, "emails_sent_month":690,
    "ai_tokens_month":{"input":1210000,"output":240000}, "mailboxes":4, "bounce_rate_30d":0.011,
    "last_sign_in_at":"2026-12-19T15:02:00Z", "db_bytes":52428800, "last_backup":"2026-12-20T02:10:00Z" }
  ```
  No names, emails, company names, notes or message text. A test asserts the output keys against an
  allow-list so a new field cannot slip in unreviewed.
  Bounce rate and tokens read the 2.3 and 4.5 tables when present, and are `null` otherwise.

### Host command `imt-customer` (POSIX `sh`, from 6.3; this task adds the lifecycle commands)
| Command | What it does |
|---|---|
| `list` | one row per customer: slug, domain, state, port, image tag, health (`/api/health` ok and sha), last backup, accounts, leads (from the summary) |
| `status <slug>` | the same for one customer plus container uptime, memory, disk of the volume, and the last 5 log lines of `audit.log` for that slug |
| `create ...` | 6.3 |
| `suspend <slug> --reason "<text>"` | requires `--reason`; sets state `suspended`; **stops the container** (so no scheduled funnel or inbox poll runs, which matters because those send mail), swaps the vhost for the suspended one (static 503 page with the customer's name and the support address), reloads nginx, logs the action. Data and volume are kept |
| `resume <slug>` | starts the container, restores the vhost, waits for health, logs. Overdue funnel messages are paced at one a minute per project by the existing worker (`AGENTS.md` line 44), so there is no burst |
| `export <slug> --request <ref> --reason "<text>"` | needs both; runs the 6.5 export inside the container (`scripts/export-all.ts`), copies the zip to `/srv/imt-platform/exports/<slug>/`, prints its path and sha-256, logs it. Refuses without a written request reference (a ticket or email id the operator types), because this is the one path where customer data leaves the install |
| `delete ...` | 6.5 |
| `upgrade ...` | 6.3 |
- Every command that changes state first prints what it will do and asks `Type the slug to continue:`
  (skipped by `--yes` for scripts). `--dry-run` everywhere prints commands only.
- A command run on a slug whose state does not allow it (resume on an active customer, export on a deleted
  one) exits 2 with a one-line reason.

### UI
- None for the platform (a shell tool on the host). The customer's own screens only gain one thing: a
  suspended install shows the static page from nginx, not the app.

### Access rules
- Only people with root on the host can run it; the audit log records `SUDO_USER` or `whoami`.
- "No access to a customer's leads without a logged support grant" (gap plan): in this phase there is **no
  support-grant tool at all**. Support happens by the customer sharing a screen, or by their Manager creating
  a temporary account in their own install (an ordinary invite, removable, visible in their audit trail).
  A real grant mechanism (a time-boxed read-only view-as, 1.12) is deferred (open question 2).
- Invariant for `AGENTS.md`: see the phase README ("The platform tools never read leads").

## Tests (write these first)
In `tests/platform-summary.test.ts` and `tests/customer-scripts.test.ts` (dry-run; skipped without `sh`):
1. `scripts/platform-summary.ts` on a seeded database prints exactly the allow-listed keys; a database
   seeded with a lead named "SECRET CO" and a contact email never has those strings in the output (assert
   with `includes`).
2. It opens the file read-only: attempting a write inside the script's connection is not possible (assert
   `db.readonly === true`), and it leaves the database file's modification time unchanged.
3. With no 2.3 or 4.5 tables the optional fields are `null`, not an error.
4. `suspend --dry-run` without `--reason` exits non-zero; with it prints stop container, swap vhost, reload
   nginx, write audit line, in that order, and changes no file.
5. `export --dry-run` without `--request` or without `--reason` exits non-zero.
6. `resume` on an active customer and `export` on a deleted one exit 2 with their reason.
7. The audit line is appended, never rewritten: run two commands in a temp dir and check both lines and
   that the first is byte-identical afterwards; an unwritable log makes the command fail before acting.
8. `list` against two fake instance folders (state files only, health stubbed) prints both and marks the
   suspended one.
9. No command accepts a data file path or a lead id (grep the script for `leads`/`contact` queries: the
   only SQL in the platform path is in `scripts/platform-summary.ts`, and it has only `COUNT`/`SUM`/`MAX`).

## Acceptance
- [ ] On a scratch host, `create`, `suspend`, `resume` and `status` work for a test customer; while
      suspended, no mail leaves (container stopped) and the vhost shows the 503 page.
- [ ] `list` shows health, usage and state for every customer without exposing any lead data.
- [ ] Every state change is one line in `audit.log` with who, what and why.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- A web console for the platform; support grants and view-as into a customer; billing; alerts and paging
  (a person looks at `list` each morning for now); fleet upgrades in one command.

## Open questions
1. Is a root-only shell tool acceptable for the first customers, or does Sageer want a small web page?
   This task assumes the shell.
2. Support access: is "the customer invites a temporary account" enough, or do customers expect Innovista
   to be able to look at their data? If so it needs a grant with an expiry, logged on both sides (a later task).
3. When suspending for non-payment, should the customer still be able to export? This task stops the
   container fully; an export then needs `resume` or a platform-run export.
