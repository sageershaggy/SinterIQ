# Task 2.1: Several mailboxes per project, each with a brand

**Phase:** 2 · **Depends on:** 1.1 (roles), 1.3 (gate), 1.7 (`brands`, `leads.brand_id`) · **Size:** L (4–5 days)
**Implementer:** Claude (a migration, and the one place that decides which address a message leaves from)
**Plan:** [plan.md](../plan.md) §3.5 Mailboxes, §3.4 Brands, D7, D8, D9

## Why
Step 5 (Contact) needs 2 to 3 warmed mailboxes per BDA per brand. After this task a Manager can
connect many mailboxes to a project, tag each with a brand and an owner, and every send picks the
right one: the BDA's own mailbox of the company's brand first.

## What exists today
- **One row per project.** `project_mailboxes` has `project_id INTEGER PRIMARY KEY`
  (`server/mailbox-schema.ts:13-36`). It holds SMTP, sender, copy address, signature, booking link,
  outreach proof and the IMAP settings together. One cursor per project:
  `project_mailbox_cursors(project_id PK)` (`:37-40`).
- **Adoption precedent.** `adoptWorkspaceMailbox` runs once under meta key `project_mailboxes_v1`,
  copies ciphertext verbatim and leaves the legacy rows unread (`server/mailbox-schema.ts:81-161`,
  `AGENTS.md:91`). This task follows the same pattern.
- **Sender resolution** is `getEmailConfig(db, secrets, projectId)` (`server/email.ts:34-59`). It
  has no way to name a mailbox. Callers:
  - composer: `server/compose.ts:280` (draft offer), `:323` (send), `:500` (preview), `:625` (batch drafts)
  - funnels: `server/funnels.ts:1264` (list, `delivery_ready`), `:1348` (activation check),
    `:1414` (enrol), `:1530` (preview), `:1663` (worker)
  - settings: `server/app.ts:3049`, `:3056`, `:3099`, `:3108`
- **Send guard.** `outreach.send` refuses a mailbox whose `project_id` differs from the send's
  (`server/outreach.ts:181-182`) and writes `email_messages.from_email` so history survives a
  mailbox change (`:126-128`, `:160`).
- **Project-level values read from the mailbox row:** `booking_link` and `outreach_proof` at
  `server/compose.ts:150`, `server/email-blocks.ts:209`, `server/funnels.ts:1115`, and in
  `getEmailConfig` (`server/email.ts:38`).
- **Inbox polling is per project.** `stored()`/`save()` read and write the project row
  (`server/mailbox.ts:84-131`); `syncAll` lists `project_mailboxes WHERE imap_enabled=1`
  (`:420-435`); the account key hashes `[projectId, host, username, folder]` (`:291-293`);
  `incoming_messages.mailbox_project_id` says which project's inbox received a message
  (`server/mailbox-schema.ts:47`). Workspace loop: `server.ts:55-78`.
- **Worker pause rule.** A project whose enabled inbox has `last_error<>''` sends nothing
  (`server/funnels.ts:1583-1589`, `AGENTS.md:54`).
- **Routes today (all `adminOnly`):** `GET/PUT /api/projects/:projectId/mailbox/email`,
  `POST .../mailbox/email/test` (`server/app.ts:3048-3122`);
  `GET/PUT .../mailbox/settings`, `POST .../mailbox/sync`, `GET .../mailbox`,
  `POST .../mailbox/incoming/:id/read|link` (`server/mailbox.ts:439-653`).
- **Project delete** finds tables by `project_id` and foreign keys to `projects`
  (`server/project-delete.ts:111-117`) and reports `mailbox:` from `project_mailboxes`
  (`:167`).
- **UI:** `src/MailboxSettings.tsx`, `src/IncomingSettings.tsx`, `src/Mailbox.tsx`;
  the Mailbox view is admin only (`src/App.tsx:706-715`); the composer shows one sender
  (`src/EmailComposer.tsx:45`, `:482-486`, `:627`, `:982`).

## What changes

### Data
All additive. A new installer `installMailboxesSchema(db)` in `server/mailbox-schema.ts`, called
after the brands table exists (Phase 1.7).

```sql
CREATE TABLE IF NOT EXISTS mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  brand_id INTEGER NOT NULL REFERENCES brands(id),
  owner_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,   -- NULL = shared desk mailbox
  active INTEGER NOT NULL DEFAULT 1,
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '',
  reply_to TEXT NOT NULL DEFAULT '', copy_to TEXT NOT NULL DEFAULT '', signature TEXT NOT NULL DEFAULT '',
  smtp_host TEXT NOT NULL DEFAULT '', smtp_port INTEGER NOT NULL DEFAULT 587,
  smtp_secure INTEGER NOT NULL DEFAULT 0, smtp_username TEXT NOT NULL DEFAULT '',
  smtp_password TEXT NOT NULL DEFAULT '',                         -- ciphertext, same workspace key
  imap_host TEXT NOT NULL DEFAULT '', imap_username TEXT NOT NULL DEFAULT '',
  imap_password TEXT NOT NULL DEFAULT '', imap_folder TEXT NOT NULL DEFAULT 'INBOX',
  imap_enabled INTEGER NOT NULL DEFAULT 0, imap_enabled_by INTEGER NOT NULL DEFAULT 0,
  imap_last_sync TEXT NOT NULL DEFAULT '', imap_last_error TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS mailboxes_project_address
  ON mailboxes(project_id, lower(from_email)) WHERE from_email<>'';
CREATE INDEX IF NOT EXISTS mailboxes_project_brand ON mailboxes(project_id, brand_id, active);

-- project_id is here on purpose: project deletion finds tables by that column (server/project-delete.ts:111-117).
CREATE TABLE IF NOT EXISTS mailbox_imap_cursors (
  mailbox_id INTEGER PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  uid_validity TEXT NOT NULL, last_uid INTEGER NOT NULL
);
```

Columns added with the existing `ALTER TABLE ... ADD COLUMN` helper pattern
(`server/mailbox-schema.ts:44-58`):

| Table | Column | Why |
|---|---|---|
| `email_messages` | `mailbox_id INTEGER REFERENCES mailboxes(id)` | which mailbox sent it; a reply goes out from the same one |
| `email_messages` | `sent_by_account_id INTEGER` | who sent it. `email_messages` keeps only the display name today (`server/team-activity.ts:64-67`); 2.7 counts by it |
| `email_messages` | `kind TEXT NOT NULL DEFAULT 'outreach'` (`'outreach'`/`'reply'`) | 2.7 does not count replies toward the target |
| `email_deliveries` | `mailbox_id INTEGER` | 2.2 counts sends per mailbox from this ledger |
| `incoming_messages` | `mailbox_id INTEGER REFERENCES mailboxes(id)` | which mailbox received it; `mailbox_project_id` stays |
| `funnel_enrollments` | `mailbox_id INTEGER` (no foreign key: `funnel_enrollments` is rebuilt by other migrations) | pinned at the first send so the thread keeps one sender (used in 2.2 and 2.5) |

Indexes: `CREATE INDEX IF NOT EXISTS deliveries_mailbox_day ON email_deliveries(mailbox_id, started_at)`
and `CREATE INDEX IF NOT EXISTS incoming_mailbox_id ON incoming_messages(mailbox_id, id DESC)`.

**Migration** `migrateToMailboxes(db)`, guarded by meta key `mailboxes_v1`, in one transaction, run
at boot after `adoptWorkspaceMailbox`. A throw stops the boot (plan §4).

```sql
-- 1. Mailbox #1 of every project that has any mailbox configuration. Brand: the workspace's first brand (D7).
INSERT INTO mailboxes (project_id, brand_id, owner_id, active, from_name, from_email, reply_to, copy_to, signature,
  smtp_host, smtp_port, smtp_secure, smtp_username, smtp_password,
  imap_host, imap_username, imap_password, imap_folder, imap_enabled, imap_enabled_by,
  imap_last_sync, imap_last_error, revision, created_at, created_by)
SELECT pm.project_id, (SELECT id FROM brands ORDER BY sort_order, id LIMIT 1), NULL, 1,
  pm.from_name, pm.from_email, pm.reply_to, pm.copy_to, pm.signature,
  pm.smtp_host, pm.smtp_port, pm.smtp_secure, pm.smtp_username, pm.smtp_password,
  pm.imap_host, pm.imap_username, pm.imap_password, pm.imap_folder, pm.imap_enabled, pm.imap_enabled_by,
  pm.last_sync, pm.last_error, pm.revision, :now, 'Migration'
FROM project_mailboxes pm
WHERE pm.smtp_host<>'' OR pm.from_email<>'' OR pm.imap_host<>''
ORDER BY pm.project_id;
-- 2. IMAP resume points follow the mailbox.
INSERT INTO mailbox_imap_cursors (mailbox_id, project_id, uid_validity, last_uid)
SELECT m.id, c.project_id, c.uid_validity, c.last_uid
FROM project_mailbox_cursors c JOIN mailboxes m ON m.project_id=c.project_id;
-- 3. Mail already received and sent belongs to mailbox #1 (the only one that existed).
UPDATE incoming_messages SET mailbox_id=(SELECT MIN(id) FROM mailboxes WHERE project_id=incoming_messages.mailbox_project_id)
WHERE mailbox_id IS NULL AND mailbox_project_id IS NOT NULL;
UPDATE email_messages SET mailbox_id=COALESCE(
  (SELECT m.id FROM mailboxes m WHERE m.project_id=email_messages.project_id AND lower(m.from_email)=lower(email_messages.from_email)),
  (SELECT MIN(id) FROM mailboxes WHERE project_id=email_messages.project_id))
WHERE mailbox_id IS NULL;
UPDATE email_deliveries SET mailbox_id=(SELECT mailbox_id FROM email_messages WHERE id=email_deliveries.message_id)
WHERE mailbox_id IS NULL AND message_id IS NOT NULL;
-- 4. Brand on companies already contacted (D7): the brand of the mailbox that sent their first email.
--    Phase 1's migration set the default brand; this refines it only where brand_id is still the default
--    AND a different-brand mailbox exists (none exist yet, so it is a no-op today). Kept for re-runs on restored data.
```
The migration prints counts first (projects, mailboxes created, cursors, messages and deliveries
stamped) and writes `mailboxes_v1` last. `project_mailboxes` keeps its row and every legacy column,
unread for SMTP and IMAP (rollback precedent: `AGENTS.md:91`). Booking link and outreach proof stay
in `project_mailboxes` as project-level values.

### Server
**New file `server/mailbox-pick.ts`: the only place that decides the sender.**
```ts
pickMailbox(db, secrets, input: {
  projectId: number; brandId: number; accountId: number; accountRole: Role;
  kind: 'outreach' | 'reply'; pinnedMailboxId?: number; nowMs: number;
}): { mailbox_id: number; config: SmtpConfig }   // throws HttpError(409, ...)
```
Rules, in order:
1. A mailbox is **usable** when `active=1`, SMTP is configured (host, sender, password), and it is
   not `imap_enabled=1 AND imap_last_error<>''` (the pause rule of `server/funnels.ts:1583-1589`,
   now per mailbox).
2. `pinnedMailboxId` (an enrolled sequence, or a reply) means exactly that mailbox, or 409. Never a
   silent switch: a thread keeps one sender and one brand.
3. Otherwise candidates are the project's usable mailboxes with `brand_id = brandId`. **No
   cross-brand fallback**: the brand is fixed after the first email (plan §3.4), so a missing brand
   mailbox is a 409, not a different brand's address. This differs from the mock-up's
   `brandMailboxes` fallback (`IMT-prototype.html`, `own.length ? own : healthy`).
4. Order: (a) `owner_id = accountId`, (b) shared (`owner_id IS NULL`), (c) other people's, only
   when `accountRole='admin'`. Within a tier, lowest `id` for now (2.2 replaces this with rotation).
5. 409 texts: `No mailbox for <Brand> is ready to send. An administrator can add or resume one under Settings, Mailboxes.`

`getEmailConfig` splits:
- `getMailboxConfig(db, secrets, projectId, mailboxId)` returns `SmtpConfig` plus `mailbox_id`,
  `brand_id`; the query is `WHERE id=? AND project_id=?` (a mailbox of another project is "not found").
- `getProjectMailSettings(db, projectId)` returns `{booking_link, outreach_proof}` from
  `project_mailboxes`. Update `compose.ts:150`, `email-blocks.ts:209`, `funnels.ts:1115`.
- `getEmailConfig(db, secrets, projectId)` stays only as "the project's primary mailbox" (lowest id)
  for the settings and test routes. **No send path may call it**: the compiler finds them because
  the send paths switch to `pickMailbox` (compose `:323`, funnels `:1414`, `:1663`).

`outreach.send` (`server/outreach.ts`) changes:
- `options.config.mailbox_id` is required; reserve it on the delivery row
  (`INSERT INTO email_deliveries (..., mailbox_id)`) and on `email_messages`
  (`mailbox_id`, `sent_by_account_id`, `kind`).
- It re-checks that the mailbox belongs to the project (extends `:181-182`):
  `SELECT 1 FROM mailboxes WHERE id=? AND project_id=? AND active=1`, else 500 as today.
- On success, in the same transaction as `outreach_status` (`:311-325`), sets the brand once:
  `UPDATE leads SET brand_id=? WHERE id=? AND project_id=? AND brand_id IS NULL` with the mailbox's brand.
  The brand never changes after it is set (1.7 owns the 409 on a manual change).
- The footer, opt-out, copy address and three-email limit are untouched.

`server/mailbox.ts` becomes per mailbox. The inbox loop keeps its single-flight map keyed by
**mailbox id**, `stored(mailboxId)`/`save(mailboxId, ...)` read the `mailboxes` row, the cursor is
`mailbox_imap_cursors`, the account key is `hash(JSON.stringify([mailboxId, host, username, folder]))`,
and `incoming_messages` rows get `mailbox_id` and keep `mailbox_project_id`. `sharedWith` compares
across **all** mailboxes (`WHERE m.id!=? AND m.imap_enabled=1 AND lower(m.imap_host)=? AND lower(m.imap_username)=?`)
so two mailboxes on one inbox are still named. Reply matching is unchanged: it only considers mail sent by the receiving project (`server/mailbox.ts:358-367`) and stays a project-level match, not a mailbox-level one, because a reply can reach another inbox of the same project through a forward.

Funnel worker (`server/funnels.ts:1583-1589`): the `NOT EXISTS (SELECT 1 FROM project_mailboxes ...)` clause
becomes "the project has at least one usable mailbox", using the same usable test in SQL:
```sql
AND EXISTS (SELECT 1 FROM mailboxes m WHERE m.project_id=e.project_id AND m.active=1
  AND m.smtp_host<>'' AND m.from_email<>'' AND m.smtp_password<>''
  AND NOT (m.imap_enabled=1 AND m.imap_last_error<>''))
```
Full per-job selection by mailbox is task 2.2. The activation check (`funnels.ts:1348`) and
`delivery_ready` (`:1264`) require at least one usable mailbox **with a copy address**.

**Routes** (new file `server/mailboxes.ts`, installed from `server/app.ts` next to
`mailbox.install(app)`). All are project-scoped: an unreachable project answers 404 before the role
check (`server/funnels.ts:1087-1090` shows the pattern); a non-administrator answers 403.

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/mailboxes` | admin | 200 `{items: MailboxPublic[]}` ordered by id |
| `POST /api/projects/:projectId/mailboxes` | admin | 201 `MailboxPublic`; 400 validation, bad host or address (`assertMailHost`, `assertAddress`); 409 same sender address already on the project; 404 unknown `brand_id` or `owner_id` not a member of the project |
| `PUT /api/projects/:projectId/mailboxes/:mailboxId` | admin | 200; 400 as above, and "Enter a new password when changing the host or account." (the rule of `server/app.ts:3056-3065`); 404 mailbox not in this project; 409 stale `revision` |
| `DELETE /api/projects/:projectId/mailboxes/:mailboxId` | admin | 200; 409 if any `email_messages.mailbox_id` references it ("Switch it off instead; its history stays."); otherwise deletes it and its cursor |
| `POST /api/projects/:projectId/mailboxes/:mailboxId/test` | admin, `mailLimit` | 200 `{ok, sent_to}`; 409 not configured (same as `server/app.ts:3105-3110`) |
| `PUT /api/projects/:projectId/mailboxes/:mailboxId/incoming` | admin | the logic of today's `PUT .../mailbox/settings` (`server/mailbox.ts:440-500`) for one mailbox |
| `POST /api/projects/:projectId/mailboxes/:mailboxId/sync` | admin | the logic of `server/mailbox.ts:501-513` |
| `GET /api/mailboxes` | admin | 200 every mailbox of every project, with the project name (feeds Settings, Mailboxes) |
| `PUT /api/projects/:projectId/mailbox/project` | admin | 200 `{booking_link, outreach_proof}`; the https booking-link rule of `server/app.ts:3067-3073` |

`MailboxPublic` never carries a password: `{id, project_id, brand_id, brand_name, owner: {id,name}|null,
active, from_name, from_email, reply_to, copy_to, signature, host, port, secure, username,
has_password, configured, incoming: {host, username, folder, enabled, has_password, last_sync,
last_error, shared_with[]}, revision}`. Validation reuses `emailSettingsSchema`
(`server/validation.ts:96`) and `settingsSchema` (`server/mailbox.ts:29-52`), with
`brand_id` and `owner_id` added. `copy_to` stays required to activate funnels (`AGENTS.md:44`).

**Old routes stay as aliases** for the project's primary mailbox (lowest id), so
`tests/mailbox.test.ts` and the current UI keep working while the UI moves:
`GET/PUT .../mailbox/email`, `POST .../mailbox/email/test` (`server/app.ts:3048-3122`),
`GET/PUT .../mailbox/settings`, `POST .../mailbox/sync` (`server/mailbox.ts:439-513`). `PUT .../mailbox/email`
on a project with no mailbox creates #1 with the default brand. Mark them deprecated in a comment;
remove in Phase 6.

`GET /api/projects/:projectId/mailbox?folder=` (`server/mailbox.ts:514`) gains an optional
`mailbox_id` filter (inbox, sent, outbox). Still admin only here; 2.8 opens a separate owner view.

Callers to move off the single config, with the reason for each:
`server/compose.ts:280` (draft offer: show the mailbox that **will** send, by `pickMailbox` with
`kind:'outreach'`, without reserving), `:323` (send), `:500` (preview), `:625` (batch drafts: from-name
only), `server/funnels.ts:1264`, `:1348`, `:1414`, `:1530`, `:1663`, and `server/project-delete.ts:167`
(count `mailboxes`). `server/compose.ts:332-345` (a reply) uses
`pinnedMailboxId = <mailbox that received that incoming message>`.

### UI
- `src/MailboxSettings.tsx` and `src/IncomingSettings.tsx` take a `mailboxId`; the project Mailbox
  screen (`src/Mailbox.tsx`) lists mailboxes (address, brand chip, owner, status) with Add, Edit,
  Switch off. Match **Settings, Mailboxes** in the mock-up (`#/settings/mailboxes`,
  `IMT-prototype.html` section `activeSection === 'mailboxes'`): address, brand under the address,
  owner, then the health columns that 2.2 and 2.3 add. Wording: "Add mailbox", "Brand", "Owner (leave
  empty for a shared mailbox)", "Switch off".
- The workspace list (`GET /api/mailboxes`) is the Settings, Mailboxes page, Manager only.
- `src/EmailComposer.tsx:45,482`: the offer's `mailbox` becomes `{mailbox_id, from_email, from_name,
  brand_name} | null`; the line reads "Sending as Shahmin <...> (Innovista Digital)". Empty state:
  "No mailbox for Innovista Digital is ready. Ask a Manager."

### Access rules
- Managers (`admin`) create, edit, test and switch off mailboxes. BDAs and Sales never read mailbox
  settings (403), and a password is never returned or logged (`AGENTS.md:43`).
- A BDA's send resolves a sender through `pickMailbox`; the BDA never names one.
- **Rewrite `AGENTS.md:43`:** "A mailbox belongs to exactly one project and one brand (`mailboxes`,
  `project_id`, `brand_id`). Reading, saving, testing and browsing is administrator-only and
  project-scoped under `/api/projects/:projectId/mailboxes`: 403 without the administrator role,
  404 for a project the caller cannot reach. ... Resolve the sender with `pickMailbox` from the
  project that owns the lead and the company's brand; there is no workspace sender and no cross-brand
  fallback." Rewrite `AGENTS.md:53` (one cursor per project) to "per mailbox", and `AGENTS.md:91`
  to mention `mailboxes_v1`. Also change the Product scope line "One mailbox per project".

## Tests (write these first)
`tests/mailboxes.test.ts` (new), plus edits to `tests/mailbox.test.ts`.
1. Migration: a database with two projects, one fully configured and one blank, gains exactly one
   `mailboxes` row, `brand_id` = first brand, ciphertext byte-identical, `imap_enabled` preserved
   only on the project that had it; `project_mailboxes` rows unchanged; running it twice adds
   nothing (meta key).
2. Migration stamps: every old `email_messages`, `email_deliveries` and `incoming_messages` row has
   the right `mailbox_id`; the IMAP cursor follows; counts equal the dry-run print.
3. A failing migration (force a throw) leaves no `mailboxes_v1` key and the boot throws.
4. `GET /mailboxes` as researcher answers 403, as admin of an unreachable project 404, and the body
   never contains a password or its ciphertext (assert on the serialized JSON).
5. `POST /mailboxes` twice with the same sender address answers 409; a private SMTP host answers 400.
6. `PUT` with a stale `revision` answers 409; changing host without a new password answers 400.
7. `pickMailbox`: own mailbox of the brand beats a shared one; a shared one beats another person's;
   another person's is used only for an administrator; a pinned mailbox is used or 409, never
   swapped; no mailbox of the brand answers 409 even when another brand has a ready one.
8. A mailbox with `imap_enabled=1` and an `imap_last_error` is not picked, and a project whose only
   mailbox is in that state sends nothing from the funnel worker (the old test, kept).
9. `outreach.send` sets `leads.brand_id` once at the first send and never overwrites it.
10. A reply to an incoming message goes out from the mailbox that received it.
11. Two mailboxes on one project poll independently: separate cursors, separate account keys, one
    failing does not stop the other.
12. Project delete removes `mailboxes` and `mailbox_imap_cursors` and `foreign_key_check` stays clean.
13. All of `tests/mailbox.test.ts` still passes through the alias routes.

## Acceptance
- [ ] Every test above passes; `npm test` and `npm run build` pass.
- [ ] `grep -n "getEmailConfig(" server` shows no send path (compose send, funnels worker, outreach).
- [ ] No response, log line or audit text contains an SMTP or IMAP password.
- [ ] A researcher cannot reach any `/mailboxes` route (403) and a foreign project answers 404.
- [ ] `AGENTS.md` lines 43, 53, 91 and the scope line are updated in the same merge.
- [ ] The migration ran on a copy of production data and its counts were reviewed.

## Out of scope
Daily cap, rotation and warm-up (2.2); DNS and bounce health (2.3); brand suggestion (2.4); the
owner Inbox (2.8). Per-brand booking links are not built (see Open questions).

## Open questions
1. **Other people's mailboxes.** Plan §3.5 says "a BDA's own mailboxes first". This task also lets a
   BDA fall back to **shared** mailboxes (`owner_id IS NULL`) but never to another BDA's personal
   one. Confirm, or say that a BDA may only ever use their own.
2. **Replies and the brand mailbox.** A reply to a company is sent from the mailbox that sent the
   first email. If that mailbox is paused or switched off, the reply is refused (409). Should a
   Manager be able to override and send from another mailbox of the same brand?
3. **Booking link per brand.** `booking_link` and `outreach_proof` stay project-level. Two brands
   probably need two booking links. Move them to `brands` in Phase 2 or later?
4. **IMAP load.** `syncAll` polls every enabled mailbox in turn before the worker runs
   (`server.ts:55-78`). With 10 mailboxes at a few seconds each the one-minute cycle may be
   skipped by the `delivering` guard. Poll every second cycle, or in parallel with a limit of 3?
