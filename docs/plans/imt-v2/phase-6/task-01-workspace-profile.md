# Task 6.1: The workspace profile and one typed settings registry

**Phase:** 6 · **Depends on:** 0.4, 0.5, 1.2, 1.6, 1.7, 1.9, 4.3 (their settings keys) · **Size:** M (2–3 days)
**Implementer:** agy; Claude reviews the footer change in `server/outreach.ts` and the validation
**Plan:** [plan.md](../plan.md) §5 Phase 6, task 6.1; §4 "Configurable, not hard-coded"

## Why
A second company must be able to set its own name, logo, address, time zone, stage names, targets
and footer without code. Afterwards a Manager opens Settings, Workspace, and every workspace value
the earlier phases made is in one place, validated, instead of scattered or hard-coded.

## What exists today
- **Settings** are key and value rows (`settings`, `server/database.ts:66`). Earlier phases add rows
  (inventory below). Each is read by its own helper.
- **Single-row table pattern**: `system_email (id INTEGER PRIMARY KEY CHECK(id=1), ...)`
  (`server/account-schema.ts:32-35`).
- **The name "Innovista Research AI"** shows in: `index.html`, `src/Login.tsx`, health
  (`server/app.ts:978,982`), alert test (`server/alerts.ts:346`), mailbox test subject
  (`server/app.ts:3113`), AI headers and prompts (`server/ai.ts:176,357`, `server/decisions.ts:77`,
  `server/import-screen.ts:15`, `server/jev.ts`, `server/web-search.ts`). Task 0.4 renames the product to
  IMT in the UI and emails once; it does not make the name a setting.
- **The footer** is built in `outreach.send` (`server/outreach.ts:231-255`): signature, sender name and
  address, unsubscribe link. There is **no company postal address** except what a Manager types into
  the mailbox signature; 0.5 adds only a warning (`hasPostalAddress`, `phase-0/task-05`).
- **Stage names** are fixed in `shared/stages.ts` (`stageLabels`, task 1.2, which says "stage labels as
  a workspace setting, and turning Audit sent off: task 6.1").
- **Image check** for logos: `detectFileType(filename, data, imagesOnly)` and `imageSize`
  (`server/email-files.ts:96-126`) read the bytes, not the name.
- **Settings screen**: `src/Settings.tsx` (one long page); gap plan §4 wants tabs (Team, Mailboxes,
  Data & AI, Integrations, My account). This task adds the **Workspace** tab only.

**Settings inventory** (keys the earlier phases create; defaults live with their owner):
`qualify_threshold` (1.6), `today_interested_target` (1.10), `sales_working_hours` and
`deal_currencies` (1.9), `sending_policy` (2.2), `contact_rhythm` (2.5), `imt_lanes`, `imt_channels`,
`campaign_consent_default` (3.1), `dna_refresh_*` (3.5), `scorecard_targets` (3.6), `audit_weekly_cap`,
`workspace_time_zone`, `stage_audit_sent_enabled` (4.3), `video_hosts`, `video_min_score` (4.2),
`image_template_map` (4.1), `whatsapp_enabled` (4.4), `ai_price_table` (4.5).

## What changes

### Data
```sql
CREATE TABLE IF NOT EXISTS workspace_profile (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  company_name TEXT NOT NULL DEFAULT '',          -- 0..120
  product_name TEXT NOT NULL DEFAULT 'IMT',       -- what the app calls itself in the UI and system emails, 1..40
  support_email TEXT NOT NULL DEFAULT '',         -- shown in the UI footer; no mail is sent to it
  footer_address TEXT NOT NULL DEFAULT '',        -- postal address, 0..300, plain text
  footer_note TEXT NOT NULL DEFAULT '',           -- 0..300, plain text
  logo BLOB, logo_type TEXT,                      -- png or jpeg, at most 200 KB
  stage_labels_json TEXT NOT NULL DEFAULT '{}',   -- {"NEW":"Fresh",...}; only known stage keys
  onboarded_at TEXT,                              -- set by 6.2
  updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO workspace_profile (id) VALUES (1);
```
New `server/workspace-profile-schema.ts`, installer after `installAccountSchema`
(`server/database.ts:195`). Additive; Innovista's existing install gets an empty row, which means
"use the defaults" everywhere, so nothing visible changes there.

### Server
New `server/workspace-profile.ts`:
- `getProfile(db)`, `profileForViewer(db)` (public subset), `stageLabel(db, key)` (override or the
  default from `shared/stages.ts`).
- **Settings registry** `workspaceSettings: SettingDef[]`, one entry per key in the inventory:
  `{ key, label, group, schema: ZodType, default, ownerTask }`. Each `schema` **imports the owner's
  existing parser** where one is exported (for example the audit cap 0 to 100), and otherwise defines
  bounds here. Values are stored as the owner stored them (text integer or JSON), so the owner's reader
  keeps working unchanged.
- **Routes**:

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/workspace` | any signed-in role | 200 `{ company_name, product_name, support_email, has_logo, time_zone, stage_labels, stages_enabled }`; the sign-in page also needs `product_name` and `has_logo`, so `GET /api/workspace/public` returns only those two without a session (no other field) |
| `PUT /api/workspace` | `adminOnly` | body `.strict()`: the profile fields except logo; 400 for control characters, a footer over 300, an unknown stage key, a label over 30 characters or duplicate labels (case-insensitive), a time zone `parseTimeZone` rejects (`shared/lead-filters.ts:322`); 200 returns the profile; audited `workspace.profile_updated` listing field names, not values |
| `PUT /api/workspace/logo` | `adminOnly`, multer memory storage, one file, 200 KB | 200; 400 not PNG or JPEG by bytes (`detectFileType(..., true)`), wrong size or over 200 KB (413), more than 1,200 px wide |
| `GET /api/workspace/logo` | any signed-in role (and the public sign-in page) | the image with `nosniff` and the sandbox CSP used at `server/email-files.ts:304-306`; 404 when none |
| `GET /api/workspace/settings` | `adminOnly` | 200 `[{ key, label, group, value, default, source: 'saved'\|'default' }]` |
| `PUT /api/workspace/settings/:key` | `adminOnly` | body `{ value }` validated by that key's schema; 404 unknown key (the registry is the allow-list, so this route cannot write API keys or other secrets); 400; 200; audited `workspace.setting_updated` with key only |

  A `PUT /api/workspace/settings/:key` never takes effect on a mid-flight job: readers already read per
  call (no caching) so the next call sees it.
- **Footer.** In `outreach.send` (`server/outreach.ts:231-255`) append, in text and HTML, the
  profile's `company_name`, `footer_address` and `footer_note` (escaped like the existing fields), **only
  when the mailbox signature has no postal address** (`hasPostalAddress` from 0.5), so an address is
  never printed twice. The values are read at send time.
- **Names in system text**: the alert test (`server/alerts.ts:346`), the mailbox test subject
  (`server/app.ts:3113`) and system-email subjects use `product_name`. Health output, AI prompts and AI
  provider headers keep their text (they are not shown to customers' staff and changing a prompt changes
  results; out of scope).
- **Stage labels**: `stageLabel` replaces direct reads of `stageLabels` in the stage API payloads (1.2)
  so the UI receives the workspace's labels. Keys, ordering and the automatic moves never change.
  `stage_audit_sent_enabled=0` is already honoured by 4.3.
- **Time zone**: `workspace_time_zone` is the one zone for weeks and "today" (4.3, 5.3, 3.6);
  `sales_working_hours.time_zone` keeps meaning the hours' own zone.

### UI
`src/WorkspaceSettings.tsx` (new, in the Workspace tab of `src/Settings.tsx`): sections Identity (name,
product name, logo upload with preview), Footer (address, note, with the line "Printed under every
email unless the mailbox signature already has an address"), Pipeline (stage names, one text input per
stage, "Use the Audit sent stage"), Targets (threshold, interested per day, audits per week, scorecard
targets), Lists (lanes, channels, currencies, video hosts) and Time (zone picker). Every field shows
its default and "Saved" or "Default". The page title in the header and the browser tab (`index.html`
title is static; the shell sets `document.title` from `product_name`). Plain wording; no emoji.
Mock-up: `docs/design/imt-prototype/IMT-prototype.html`, the Settings screens.

### Access rules
- Manager only for every write; any signed-in user reads names, labels and logo.
- Invariant for `AGENTS.md`: "Workspace values live in `workspace_profile` and the settings
  registry; the registry is the allow-list for settings writes, and no secret is ever in it."

## Tests (write these first)
In `tests/workspace-profile.test.ts`:
1. A fresh and an existing database both end with exactly one `workspace_profile` row (run the installer
   twice); defaults equal today's behaviour (the footer output is byte-for-byte unchanged when empty).
2. `PUT /api/workspace`: researcher and sales 403; admin 200; unknown stage key, duplicate labels, a
   31-character label, a 301-character footer, `\n` in the company name and `time_zone: "Mars/Base"` → 400.
3. Logo: a PNG under 200 KB → 200; a `.png` that is really an executable → 400 (bytes check); an SVG
   → 400; 201 KB → 413; `GET` returns `X-Content-Type-Options: nosniff`.
4. `GET /api/workspace/public` returns only `product_name` and `has_logo` without a session; every other
   `/api/workspace*` route answers 401 without a session.
5. Registry: `PUT .../settings/audit_weekly_cap` with 101 → 400; with 5 → 200 and the 4.3 reader returns
   5; `PUT .../settings/api_key` and `.../provider` → 404 (not in the registry); researcher 403.
6. Registry values written for a key are stored in the owner's format (compare the stored text with what
   the owner's own setter writes).
7. Footer: with an address in the profile and none in the signature, the sent message text and HTML
   contain the escaped address and company name once; with an address in the signature, the profile
   address is not added; an address containing `<script>` is escaped.
8. Stage labels: renaming `NEW` to "Fresh" shows "Fresh" in the stage payload, filters and the CSV by
   the same key; stage moves still use `NEW`.
9. Audit rows list field names and no values.
10. Project deletion leaves `workspace_profile` alone (it has no project column).

## Acceptance
- [ ] A Manager changes the company name, address, logo, a stage name and the audit cap without code.
- [ ] Emails carry the address when the signature lacks one, and never twice.
- [ ] The registry cannot be used to write secrets.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Moving every key's UI out of the screens that own it today (they keep working). Custom stage keys or
  new automatic moves. Theme and colours. Translating the UI.

## Open questions
1. Should the logo appear in emails? This task keeps it out of messages (remote or inline images in cold
   email hurt deliverability, 2.6) and shows it only in the app.
2. Is the stage list really configurable beyond names and the Audit sent switch? The code moves stages
   by key, so adding a stage means a code change; confirm names-only is enough for the first customers.
