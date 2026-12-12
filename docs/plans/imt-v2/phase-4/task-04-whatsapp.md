# Task 4.4: WhatsApp opt-in record and click-to-chat

**Phase:** 4 · **Depends on:** 1.1 (roles), 1.3 (gate), 1.2 (stages) · **Size:** M (2–3 days)
**Implementer:** Claude (consent record, gate, new switch, personal data)
**Plan:** [plan.md](../plan.md) §5 Phase 4, task 4.4; §8 (no automatic WhatsApp sending); risk row "UAE calling and data rules" (§7)

## Why
Some companies prefer WhatsApp. A person may use it only after the contact opted in, with proof of
when and how. The app records that and opens a chat from the person's own phone or WhatsApp Web.
The app never sends WhatsApp itself. Afterwards the team can show who agreed, on what words, and
stop at once when someone says no.

## What exists today
- **Nothing in code.** WhatsApp appears only as a column name the import refuses to keep as list
  data: the personal-detail pattern at `server/import.ts:157` includes `whatsapp`, so an imported
  WhatsApp number never reaches a lead.
- **Phones on a lead:** `leads.contact_phone` (`server/database.ts:160`) and `lead_contacts.phone`
  (`server/intel-schema.ts:23`), the latter only when a quoted sentence on the company's own site
  printed it (`AGENTS.md` line 67).
- **Gap plan** (§2, line 91): "an opt-in record (who, when, how), a draft from the DNA, and
  click-to-chat sending first. Replies and the Business API later, after legal advice."
- **Mock-up.** The composer's WhatsApp channel: a contact picker showing "Opted in <date>" or "Not
  opted in" (`IMT-prototype.html:11633`, `whatsappOptIn` / `whatsappOptInDate`), a locked textarea
  with "Only after opt-in. Ask them to message you first; the email and video include a link." and a
  "Opted in 12 Dec" chip (`:12013-12020`). Search for `Only after opt-in`.
- **Durable suppression pattern for email:** `email_suppressions (recipient PRIMARY KEY, reason,
  created_at)` (`server/outreach-schema.ts:27-29`), kept after lead deletion and re-import
  (`AGENTS.md` line 52); project deletion leaves it (`server/project-delete.ts:30-60`).
- **Append-only logs:** `call_logs` (`server/database.ts:137`) is the model: rows are added, never
  edited (`AGENTS.md` line 40).
- **Lead delete** removes per-lead tables by hand (`server/app.ts:2740-2790`); `call_logs` goes at
  `:2764`, `incoming_messages` cascades from the lead.
- **Gate (1.3):** a reveal of a company's email or phone before Qualified is a 409 (plan §3.3).
- **Plan gate:** "the advisor's check on WhatsApp and calling rules (QC flag 3) before any scale-up"
  (`plan.md:253`).

## What changes

### Data
```sql
CREATE TABLE IF NOT EXISTS whatsapp_consents (          -- append-only
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  contact_id INTEGER REFERENCES lead_contacts(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,                                   -- digits only, country code first, 8 to 15 digits
  kind TEXT NOT NULL CHECK(kind IN ('OPT_IN','OPT_OUT')),
  source TEXT NOT NULL CHECK(source IN
    ('THEY_MESSAGED_FIRST','EMAIL_REPLY','CALL','WEB_FORM','MEETING','OTHER')),
  wording TEXT NOT NULL,                                 -- what they said or agreed to, 10 to 500 chars
  evidence_message_id INTEGER REFERENCES incoming_messages(id) ON DELETE SET NULL,
  evidence_call_id INTEGER,                              -- call_logs.id; no FOREIGN KEY, call_logs is rebuilt by drop+rename (checked in the route)
  occurred_at TEXT NOT NULL,                             -- when they agreed; not in the future
  recorded_by_id INTEGER NOT NULL REFERENCES accounts(id),
  recorded_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS whatsapp_consents_lead
  ON whatsapp_consents(project_id, lead_id, phone, id DESC);

CREATE TABLE IF NOT EXISTS whatsapp_chats (             -- one row each time a link was issued
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id),
  consent_id INTEGER NOT NULL REFERENCES whatsapp_consents(id),
  phone TEXT NOT NULL,
  message TEXT NOT NULL,                                 -- up to 1,000 characters, as the person edited it
  opened_by_id INTEGER NOT NULL REFERENCES accounts(id),
  opened_by TEXT NOT NULL,
  opened_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_suppressions (      -- workspace-wide, phone only, survives lead deletion
  phone TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```
- New `server/whatsapp-schema.ts`, installer called after the audit installer. Additive.
- Settings key `whatsapp_enabled`, `'0'` by default.
- **Current consent** for a lead and number = the newest `whatsapp_consents` row for that `(project_id,
  lead_id, phone)`; it is opted in only if its `kind='OPT_IN'` and the phone is not in
  `whatsapp_suppressions`.

### Server
- New `server/whatsapp.ts`:
  - `normalizePhone(raw)`: remove spaces, dots, dashes and brackets; a leading `00` becomes `+`; the
    result must be `+` then 8 to 15 digits. A number with no country code is refused with
    `400 "Enter the number with its country code, for example +971 50 123 4567."` (never guessed).
  - `currentConsent(db, projectId, leadId, phone)`.
  - `chatLink(phone, message)`: returns `'https://wa.me/' + digits + '?text=' + encodeURIComponent(text)`.
    The host is a constant. No input chooses the host or scheme.
  - `draftMessage(db, project, lead, sender)`: a fixed template filled with `applyMerge` /
    `mergeContext` (`server/email-blocks.ts:205-257`, `{{contact_first_name|there}}`, `{{sender_name}}`)
    and the first DNA "What's weak" fact (3.4) that has a verified quote. No AI call, so no cost row.
    Under 500 characters, no link.
- **Routes** (every one starts with `getProject(db, id, req.user)` and reads the lead with
  `project_id`; an unreachable project or foreign lead is 404):

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/leads/:leadId/whatsapp` | any role that can open the company | 200 `{ enabled, numbers: [{ phone_masked, opted_in, since, source, wording }] }`. A phone is masked (`+971 •• ••• 4567`) unless the stage is Qualified or later (gate: no reveal before the check) |
| `POST /api/projects/:projectId/leads/:leadId/whatsapp/opt-in` | Manager, BDA, Sales (project members). Body `{ phone, source, wording, occurred_at, contact_id?, evidence_message_id?, evidence_call_id? }` | 201; 400 bad phone, `wording` under 10 or over 500, `occurred_at` in the future or before 2020; 404 lead/contact/message/call not in this project and lead; 409 the number is in `whatsapp_suppressions` ("This number asked not to be contacted on WhatsApp.") |
| `POST /api/projects/:projectId/leads/:leadId/whatsapp/opt-out` | same | 201; appends `OPT_OUT` and inserts `whatsapp_suppressions` (insert or ignore) in one transaction; 400 as above |
| `POST /api/projects/:projectId/leads/:leadId/whatsapp/draft` | Manager, BDA; Sales when stage is Replied or later | 200 `{ text }`; 409 not qualified or no opt-in for the number |
| `POST /api/projects/:projectId/leads/:leadId/whatsapp/link` | Manager, BDA; Sales when stage is Replied or later. Body `{ phone, message }` (1 to 1,000 characters). Rate limit 60 per 15 minutes per account | 201 `{ url, chat_id }`; 409 switch off ("WhatsApp is not switched on for this workspace."), not qualified (`assertQualified`), lead archived, **no current opt-in**, or suppressed; 400 bad input; 429 |
| `DELETE /api/projects/:projectId/leads/:leadId/whatsapp` | `adminOnly` | 200; erases the lead's `whatsapp_consents` and `whatsapp_chats` (personal data), **keeps** `whatsapp_suppressions`; audited as `whatsapp.erased` |
| `GET/PUT /api/settings/whatsapp` | `adminOnly` | body `{ enabled: boolean }`; audited as `settings.whatsapp_toggled` |

  The server **never calls WhatsApp**. A link row means "a link was issued", not "a message was sent";
  the UI says "Opened in WhatsApp" for that reason.
- Audit events carry the last four digits only (`whatsapp.opt_in_recorded: ending 4567, source CALL`).
  The wording and the message text stay out of `audit_events`.
- **Lead delete** (`server/app.ts:2764`): delete `whatsapp_chats`, then `whatsapp_consents`, before
  `call_logs` and `incoming_messages`. `whatsapp_suppressions` is untouched. Project deletion finds
  the project tables from the schema; `whatsapp_suppressions` has no project column, like
  `email_suppressions`.
- Hooks into other tasks: when a lead's contact is erased (`lead_contacts` erase route), the
  consents' `contact_id` becomes NULL (FK) and the Manager is told in the response if consents for the
  same phone exist ("WhatsApp records for this number remain. Erase them from the WhatsApp panel.").

### UI
- `src/CompanyWhatsApp.tsx` (new, with CSS) on the Outreach tab (3.4), as the mock-up's WhatsApp
  channel:
  - Number list with chip "Opted in 12 Dec · they messaged first" or "Not opted in".
  - "Record opt-in" form: number, source (the six sources in plain words: "They messaged us first",
    "They agreed in an email reply", "They agreed on a call", "Web form", "At a meeting", "Other"),
    the words they used (required), the date.
  - When opted in: "Write a draft" (calls `/draft`), an editable box, and "Open in WhatsApp"
    (calls `/link`, then `window.open(url, '_blank', 'noopener,noreferrer')`). Without an opt-in the box
    is locked with the mock-up wording: "Only after opt-in. Ask them to message you first."
  - "They asked us to stop" button: confirms, then records the opt-out.
  - When the workspace switch is off, the whole send half shows "WhatsApp is not switched on for this
    workspace. A Manager switches it on after the advisor's check."
- Settings (Manager), Integrations tab: a switch "WhatsApp click-to-chat" with that sentence under it.
- Plain wording, no emoji.

### Access rules
- Reading is for anyone who can open the company; recording and opening are for the roles above;
  erasing and the switch are Manager-only. A phone is not shown before the company is qualified.
- Invariant for `AGENTS.md`: "WhatsApp is reached only by a link the person's own device opens,
  only after a recorded opt-in (who, when, source and the words used), only while the Manager has
  switched it on, and never before the company is qualified. Consent rows are append-only; an
  opt-out is also kept as a phone-only suppression that survives lead and project deletion. The
  server never sends WhatsApp."

## Tests (write these first)
In `tests/whatsapp.test.ts` (no network; there is nothing to mock because the server never calls out):
1. `normalizePhone`: `'+971 50 123 4567'`, `'00971501234567'` and `'(+971) 50-123-4567'` all give
   `+971501234567`; `'0501234567'` (no country code), `'12345'`, a 16-digit number and `'abc'` are 400.
2. `chatLink` returns exactly `https://wa.me/971501234567?text=Hi%20there` for `'Hi there'`, and the
   text `"a&b=c#d"` is percent-encoded so it cannot add a parameter or fragment.
3. No opt-in: `/link` answers 409 even when the switch is on and the company is qualified.
4. Opt-in recorded, switch off: `/link` answers 409 "not switched on"; after `PUT /api/settings/whatsapp`
   by admin it answers 201 and writes one `whatsapp_chats` row.
5. Gate: a lead before Qualified gets 409 on `/link` and `/draft`; `GET` shows the number masked; at
   Qualified it shows the full number.
6. Roles: `sales` 404 on a project it is not assigned to; `sales` 409/403 on `/link` at Qualified, 201 at
   Replied; researcher not assigned 404; `PUT /api/settings/whatsapp` and `DELETE .../whatsapp` answer
   403 for researcher and sales.
7. Opt-out after opt-in: `/link` answers 409; `whatsapp_suppressions` holds the phone; a later opt-in
   for that phone answers 409.
8. Append-only: the code has no UPDATE or DELETE on `whatsapp_consents` except the Manager erase route
   (assert by recording twice and reading two rows).
9. Evidence: `evidence_call_id` of another lead's call is 404; of this lead's call is 201.
10. `occurred_at` tomorrow is 400; `wording` of 5 characters is 400.
11. Erase: consents and chats are gone, the suppression row remains, and the audit row says `whatsapp.erased`.
12. Delete the lead, then a project: `foreign_key_check` is clean and `whatsapp_suppressions` still holds
    the phone.
13. Audit rows contain at most four digits of the phone and never the wording or message.
14. The draft contains the first verified weak fact and the sender's name, no link, under 500
    characters; with no verified fact it still returns a short greeting (no 500).
15. A source-only test: `grep`-style assertion in the test that `server/whatsapp.ts` imports no HTTP
    client (`fetch`, `node:https`, `server/network.ts`), so nothing can send.

## Acceptance
- [ ] No route can send a WhatsApp message; the only output is a `https://wa.me/...` link.
- [ ] No link without a current opt-in, a qualified company and the Manager's switch.
- [ ] An opt-out sticks, also after the lead is deleted and re-imported.
- [ ] A phone is masked before Qualified and the audit trail holds only the last four digits.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- WhatsApp Business API, inbound messages, templates, delivery receipts: after the advisor's check, not in this plan (§8).
- A "message us first" link inside emails (needs a brand WhatsApp number): see open question 3.
- Calling hours and call consent: calls are in the Calls page; the UAE 9 am to 6 pm warning is a separate small task in Phase 2.

## Open questions
1. **Who may open a chat.** This task allows Manager, BDA and Sales (Sales only from Replied). Plan §3.2
   does not say whether WhatsApp counts as "outreach" for Sales. Confirm.
2. **Hours.** Should "Open in WhatsApp" warn outside 9 am to 6 pm Dubai time as calls do? Default: a
   warning, not a block.
3. **"Ask them to message you first"** (mock-up) needs a WhatsApp number per brand to put in the email.
   Add a `whatsapp_number` column to `brands` (1.7) and a merge field `{{whatsapp_link}}`, or leave it
   out for now? Default: leave out.
4. **Inbound or early leads** ("They came to us", 3.3) that are not yet qualified: they may have messaged
   us on WhatsApp already. Recording works for them; opening a chat waits for Qualified, as plan §3.3
   says. Confirm that is acceptable.
5. Keep consent rows after a lead is deleted for legal proof? This task erases them (personal data) and
   keeps only the phone-only opt-out. The advisor should confirm.
