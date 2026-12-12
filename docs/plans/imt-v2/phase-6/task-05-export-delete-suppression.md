# Task 6.5: Data export and delete, suppression per customer

**Phase:** 6 · **Depends on:** 6.3, 4.4 (WhatsApp suppression), 1.9 (deals) · **Size:** L (4–5 days)
**Implementer:** Claude (personal data, irreversible deletion)
**Plan:** [plan.md](../plan.md) §5 Phase 6, task 6.5; gap plan §5 Phase 6 item 5

## Why
A customer owns their data. Their Manager can download everything in a form a spreadsheet opens; when
they leave, Innovista deletes the install completely and can prove it; and their opt-outs and unsubscribes
belong to them alone, so one company's "do not contact" never leaks into, or is lost from, another's.

## What exists today
- **Per-lead and per-project handling only.** Lead CSV export neutralises formulas (`shared/csv.ts:9-13`,
  `csvCell`). A project can be deleted by an administrator after typing its name, with a `VACUUM INTO`
  snapshot first, every project row removed in one transaction found from the schema, and
  `foreign_key_check` clean (`server/project-delete.ts:1-60`, snapshot at `:202`). **There is no
  workspace-wide export and no workspace delete.**
- **Suppression is workspace-wide inside one database**: `email_suppressions (recipient PRIMARY KEY, reason,
  created_at)` and `unsubscribe_tokens` (`server/outreach-schema.ts:27-32`), kept when a lead or a project is
  deleted (`server/project-delete.ts:28-35`, `AGENTS.md` lines 51-52). 4.4 adds `whatsapp_suppressions`.
  Because one install is one company, this is already per customer **by construction**; what is missing is
  proof (a test), a way to bring a customer's existing list in, and an export that includes it.
- **Personal data rules**: a contact is personal data and erasable (`AGENTS.md` line 55); research citations
  and `lead_contacts` cascade or are deleted with the lead (`AGENTS.md` lines 62, 67).
- **Backups**: `scripts/backup.ts` copies the database with `VACUUM INTO` and the key; archives contain the
  key and therefore every stored password (`deploy/host/periodic-daily-innovista:~22-28`). Nightly backups
  per customer are added in 6.3.
- **No zip writer** is in `package.json` (`yauzl` only reads). Zip creation needs one dependency.
- **Accounts**: soft delete keeps history (`accounts.removed_at`, `AGENTS.md` line 31).

## What changes

### Data
```sql
CREATE TABLE IF NOT EXISTS workspace_exports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requested_by_id INTEGER NOT NULL REFERENCES accounts(id),
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL,                 -- RUNNING | READY | FAILED | EXPIRED (validated by the API)
  file_name TEXT NOT NULL DEFAULT '',   -- under <data>/exports/, never user-chosen
  bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',       -- a short fixed phrase, never a raw error
  created_at TEXT NOT NULL, ready_at TEXT, expires_at TEXT, downloaded_at TEXT
);
```
New `server/export-schema.ts`, after the 6.1 installer. No foreign key to any rebuilt table. Dependency:
**`fflate`** (pure JavaScript, no native build, about 30 KB) for the zip. Alternative with no dependency: one
CSV download per table; rejected because "export everything" should be one file. Pin it and run `npm audit`.

### Server
New `server/workspace-export.ts`, used by the route and by `scripts/export-all.ts` (the same function, so
the customer's export and the platform's are byte-identical):
- `exportAll(db, dir)` writes one CSV per table into a zip in `<data dir>/exports/` (mode 0700 dir, 0600 file,
  random file name). Every cell goes through `csvCell` (`shared/csv.ts:9`). A table is read in chunks of
  1,000 rows (`LIMIT/OFFSET` on the primary key) so a large install does not load into memory.
  Files: `accounts.csv` (id, name, username, email, role, status, created: **no password hash, no session**),
  `projects.csv`, `leads.csv` (all columns except `legacy_json`), `lead_contacts.csv`,
  `lead_research_citations.csv`, `qualification_runs.csv` (decision, score, summary, created; evidence as JSON text),
  `call_logs.csv`, `sales_calls.csv`, `lead_status_events.csv`, `lead_comments.csv`, `deals.csv`,
  `lead_audits.csv`, `lead_videos.csv`, `whatsapp_consents.csv`, `email_messages.csv` (with body),
  `incoming_messages.csv`, `funnels.csv`, `funnel_enrollments.csv`, `brands.csv`, `campaigns.csv`,
  `email_suppressions.csv`, `whatsapp_suppressions.csv`, `settings.csv` (key and value **only for the
  registry keys of 6.1**, so no provider key, password or token is in it), `audit_events.csv`, and a
  `README.txt` listing every file, its row count and the export time. **Never included**: encrypted
  columns (mailbox, system-email and AI passwords), `account_tokens`, `sessions`, `unsubscribe_tokens`,
  `email_files` bytes (a `email_files.csv` lists file names and sizes; the images and attachments are in
  `files/` up to 200 MB in all, then a note in the README).
  The table list is **checked against the live schema** by a test: any table the schema has that is neither
  exported nor on an explicit "not exported, with reason" list fails the test, so a table added later cannot
  be forgotten.
- **Routes** (all `adminOnly`, mounted with the other `/api/workspace` routes):

| Method and path | Answers |
|---|---|
| `POST /api/workspace/export` | 202 `{ id, status:'RUNNING' }`; 409 when one is already running or one was requested in the last hour; rate limit 3 per day per install; audited `workspace.export_requested` (who) |
| `GET /api/workspace/exports` | 200 the last 10 rows (no file paths) |
| `GET /api/workspace/exports/:id/download` | 200 the zip (`Content-Disposition: attachment`, `nosniff`); 404 unknown, expired or not READY; 410 after 24 hours (file deleted, row `EXPIRED`); sets `downloaded_at`; audited `workspace.export_downloaded` |

  The job runs after the response on the same process (one at a time); a server restart marks a `RUNNING`
  row `FAILED` ("Interrupted") on boot. Expired files are deleted on boot and daily by the existing
  maintenance tick.
- **Suppression import** `POST /api/workspace/suppressions/import` (`adminOnly`, multer memory, CSV or text,
  one address per line or an `email` column, at most 50,000 rows, 2 MB): validates each address with the
  mailbox validator (`assertAddress`), inserts into `email_suppressions` with reason
  `Imported by <actor> on <date>` (insert or ignore), returns `{ added, already, invalid }`; 400 for no
  valid rows. Audited with counts only. The customer brings their own unsubscribe list; ours is never
  copied (nothing seeds `email_suppressions`).
- **Delete is not an app route.** A route that deletes a whole company's database from inside the
  application is too easy to trigger and impossible to take back. It is a platform command.

### Host command: `imt-customer delete <slug> --request <ref> --confirm <slug> [--retain-days N]`
Added to the 6.3/6.4 script:
1. Requires state `suspended` (so no mail is leaving), the written request reference, and `--confirm` equal
   to the slug typed again.
2. **Final export**: runs `scripts/export-all.ts` and a `VACUUM INTO` snapshot with the key (`scripts/backup.ts`),
   packs both into `/srv/imt-platform/final/<slug>-<date>.tar`, encrypts with
   `openssl enc -aes-256-cbc -pbkdf2 -salt -pass file:/srv/imt-platform/final.pass`, records its sha-256.
3. Kept for `--retain-days` (default 30; `0` means delete it now and ask the operator to confirm that the
   customer has their own export), then the host's nightly job removes it and logs the removal.
4. Stops and removes the container, network and **volume** (`docker volume rm imt-<slug>_data`), removes the
   vhost, the env file, and the customer's backup directory `/srv/imt-platform/backups/<slug>/`.
5. **Verifies**: `docker ps -a`, `docker volume ls`, `docker network ls` show nothing named `imt-<slug>`;
   no file under `/srv/imt-platform/customers/<slug>/` other than `instance.json` with `state:"deleted"`;
   nginx has no vhost for the domain. Any leftover → exit non-zero and list it.
6. One audit line: who, request reference, retention, sha-256 of the final archive.
`--dry-run` prints all of it and touches nothing.

### UI
- Settings, Workspace tab, "Your data": "Download all my data" (starts the export, shows status, then a
  download button for 24 hours), the list of past exports, and "Import my unsubscribe list". Text: "The
  download holds your companies, contacts, emails, calls, deals and unsubscribe lists as spreadsheets. It does
  not hold passwords or keys." No delete button; a line "To close your workspace and delete its data, ask
  your account manager."

### Access rules
- Manager only. The platform path needs the host and a written request.
- Invariant: see the phase README. Add: "A workspace export never contains a credential, password hash,
  session or token; every cell is formula-safe."

## Tests (write these first)
In `tests/workspace-export.test.ts` and `tests/customer-scripts.test.ts`:
1. Export of a seeded install produces a zip whose entries match the list; `README.txt` row counts equal the
   database counts for each table.
2. **Schema coverage**: every table in `sqlite_master` is either exported or in the explicit exclusions list;
   adding a table in the test and not listing it fails.
3. **No secrets**: search every file in the zip for the seeded SMTP password, the AI key, a session token, a
   password hash and an unsubscribe token; none present. `settings.csv` has only registry keys.
4. A company named `=HYPERLINK("http://x","y")` and one starting with `@` come out prefixed with `'`.
5. A 5,000-lead install exports with memory staying bounded (assert chunked reads by counting `prepare`
   calls, not by timing).
6. Roles: researcher and sales 403 on all export routes and the suppression import; admin 202; a second
   request within the hour 409; the fourth request in a day 429.
7. Download: 404 for another install's id (not possible, but an unknown id) and for a `RUNNING` row; 410 after
   24 hours with the file removed; the file mode is 0600; the file name has no user input.
8. A restart with a `RUNNING` row marks it `FAILED` and removes the partial file.
9. **Suppression per customer**: two apps on two data directories; suppress `a@x.example` in A; sending to it
   in B succeeds and in A is refused; the export of A lists it and B's does not.
10. Suppression import: valid, duplicate and invalid lines counted; 50,001 rows → 400; a suppressed address
    cannot be mailed afterwards (the composer refuses it, `AGENTS.md` line 52).
11. A fresh install has empty `email_suppressions` and `whatsapp_suppressions` (nothing seeded).
12. Export includes `whatsapp_suppressions` phones and `whatsapp_consents`, and excludes nothing else
    personal that the schema holds without saying so in the README.
13. Script `delete --dry-run`: refuses when state is not `suspended`, without `--request`, or with a
    mismatched `--confirm`; prints final export, encrypt, remove container, volume, vhost, env, backups, then
    the verification commands, in that order; the final archive step precedes every removal step.
14. `delete --dry-run --retain-days 0` prints the "customer has their own export" confirmation.

## Acceptance
- [ ] A Manager downloads one zip of everything they own, with no credential in it.
- [ ] A test customer is deleted by script; the verification finds no container, volume, network, vhost, env
      file or backup directory, and a final encrypted archive exists for the retention period.
- [ ] One customer's suppression list never affects another's and starts empty.
- [ ] `npm test` and `npm run build` pass; `npm audit` clean for `fflate`.

## Out of scope
- The data processing agreement and privacy notice (documents for the advisor). In-app workspace deletion.
  Per-country retention rules beyond the single `--retain-days` choice. Deleting data from past encrypted
  backups held off the host (the operator's off-host copies, `docs/DEPLOYMENT.md`, must be handled by hand;
  the script prints a reminder).

## Open questions
1. **Retention after deletion.** PDPL, UK and EU rules may require deleting everything at once; a 30-day safety
   copy may need the customer's written agreement. The advisor decides the default; the script supports both.
2. Off-host backups: nightly archives are copied off the box by hand (`docs/DEPLOYMENT.md`). Who removes a
   deleted customer's copies there?
3. Should the export include message bodies of inbound email (personal data of third parties)? This task
   includes them because the customer already holds them; confirm.
4. Is a CSV zip the right format, or does a customer expect their data in a form another tool imports
   (the lead CSV format the importer already reads)? `leads.csv` is written in that shape so it can be re-imported.
