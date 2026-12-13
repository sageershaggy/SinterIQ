# Task 1.4: Step 1, add companies (upload, inquiry, assign on upload)

**Phase:** 1 · **Depends on:** 1.1 (roles, Sales allowlist), 1.2 (ASSIGNED on owner), 1.3 (redaction) · **Size:** M (2–3 days)
**Implementer:** agy (Claude reviews; the only schema change is two additive columns)
**Plan:** [plan.md](../plan.md) §1 step 1, §3.7 ("Lead import with screening → Step 1 upload")

## Why
Step 1 (Find) brings companies in from a database, an inquiry or (Phase 3) a campaign. After
this task anyone can add one company or an inquiry, a Manager or BDA can upload a list and see
duplicates and missing email or phone before saving, and the list can go to one person on the
way in. Each company remembers how it came in.

## What exists today
- **Upload with preview** already exists: `POST …/leads/import/preview`
  (`server/lead-import.ts:806`), quick screen `…/import/screen` (`:896`), chosen rows
  `…/import/rows` (`:964`), and the one-shot file import (`server/app.ts:1542`). UI:
  `src/LeadImport.tsx` (996 lines).
- **Duplicates** are already found and never create a second lead: `PreviewRow.duplicate`
  (an existing lead) and `PreviewRow.repeat_of` (an earlier row in the same file)
  (`shared/lead-import.ts:59-75`); `findDuplicate` in `server/lead-import.ts`
  (`AGENTS.md:79-80`). A duplicate is **updated** with blank fields and list data, never its
  status or score.
- **Missing fields** are not marked. Problems and warnings exist per row
  (`shared/lead-import.ts:53-58`, `ImportPreview.problems/warnings` `:112-113`) but nothing
  says "no email" or "no phone".
- **Assign on upload** exists (commit `dde094a`): `assign_to` and `reassign_existing`, Manager
  only (`resolveImportAssign`, `server/app.ts:1516-1528`, 403 otherwise), checked by
  `assertAssignee` (`server/app.ts:1499-1514`), written at `server/lead-import.ts:553-555`,
  with `owned_by_others` in the preview (`shared/lead-import.ts:110`).
- **Add one company**: `POST …/leads` (`server/app.ts:1459-1497`), `created_via` = `manual`
  or `extension` (`:1472`). Other values: `import` (`server/lead-import.ts:564`),
  `discovery` (`server/discovery.ts:589`, `server/signals.ts:628`). Column added in
  `server/account-schema.ts:16`. Team activity counts them (`server/team-activity.ts:102-109`).
- **No "how it came in" detail** (which database, phone call or email) is stored. No
  "inquiry" source.
- Mock-up: Add companies menu `IMT-prototype.html:9148-9159` (Upload a database, Online
  campaign, Add an inquiry, Find online); upload dialog `:9019-9099` (database picker
  "Which database is this from?", Missing chips, "Already in IMT, skipped", "N without a phone
  number", "Who checks these companies?"); inquiry dialog `:9101-9146` (phone call / email /
  by hand, company, person, phone, email, city, "What do they want?", "Who checks it?",
  needs a phone or an email); `assignCards` `:8878-8896`.

## What changes

### Data
In a new `installIntakeSchema(db)` (pattern `server/site-health-schema.ts:8`), called from
`server/database.ts`:
```sql
ALTER TABLE leads ADD COLUMN intake_channel TEXT NOT NULL DEFAULT '';  -- 'database' | 'inquiry' | '' (API-validated; 'campaign' in task 3.1)
ALTER TABLE leads ADD COLUMN intake_detail TEXT NOT NULL DEFAULT '';   -- database name, or "phone call"/"email"/"by hand"
```
- `created_via` gets the new value `inquiry` (no CHECK exists; validated in code).
- Existing rows keep `''`. No backfill: `created_via` already says import or manual.
- `intake_detail` is a short label (≤120 characters), never personal data. "What do they
  want?" is **not** stored here: it goes into the lead's first comment (`lead_comments`, so it
  stays erasable and out of the audit log, `AGENTS.md:42`).
- No foreign keys are added.

### Server
1. **Upload preview marks missing fields.** `PreviewRow` gains
   `missing: Array<'contact_name' | 'contact_email' | 'contact_phone'>`, computed in the
   preview from the validated `ImportLead`. `ImportPreview` gains
   `missing_counts: { contact_email: number; contact_phone: number }` over new (non-duplicate,
   non-repeat) rows. Rows are still importable; this is information.
2. **Which database.** `…/import/rows` and the file import accept
   `list_name: string (1–120, trimmed, control characters removed)`, required when importing
   from the upload dialog. Every **created** lead gets `intake_channel='database'`,
   `intake_detail=list_name`. Updated duplicates keep their own intake values.
   `GET …/leads/import/lists` (new, members): the distinct `intake_detail` values with
   `intake_channel='database'` in this project, newest first, at most 50, for the picker.
3. **Assign on upload** keeps today's rules (Manager only; `assertAssignee`, which after task
   1.1 refuses Sales accounts). Each lead that gets an owner moves to ASSIGNED (task 1.2
   trigger at `server/lead-import.ts:553-555`). "Share evenly" is added to the upload by task
   1.5, which owns the even-split rule.
4. **Add one company / an inquiry.** `POST …/leads` (`server/app.ts:1459`) accepts optional:
   ```ts
   intake: z.object({
     channel: z.literal('inquiry'),
     way: z.enum(['phone', 'email', 'hand']),
     ask: text(2000).default(''),          // "What do they want?"
   }).strict().optional(),
   assign_to: z.number().int().positive().nullable().optional(),
   ```
   - With `intake`: `created_via='inquiry'`, `intake_channel='inquiry'`,
     `intake_detail` = "Phone call" / "Email" / "By hand"; at least one of `contact_phone`
     or `contact_email` is required (400 "Write a phone number or an email address."); a
     non-empty `ask` is saved as the first comment by the person who added it.
   - `assign_to`: the existing ownership rules (`AGENTS.md:41`): a Manager may give it to any
     BDA (`assertAssignee`); a BDA may give it only to themselves (403 otherwise); Sales may not
     set it (403 "Sales cannot assign companies."), so a Sales inquiry goes to "No person yet".
     An owner moves the stage to ASSIGNED.
   - Everything stays in one transaction with the insert; a refusal saves nothing.
   - Duplicate: unchanged (409 with `existing_id`).
5. **Who may upload.** Manager and BDA (unchanged routes). Sales: denied by `salesGuard`
   (task 1.1, open question Q2 there). Sales may use `POST …/leads`, which is on the Sales
   allowlist.
6. Team activity (`server/team-activity.ts:102-109`) adds an `inquiry` column.

### UI
- **Add companies** button on the lead list (`src/Leads.tsx` header), for everyone, with a
  menu as in the mock-up (`IMT-prototype.html:9148-9159`):
  - "Upload a database · A list with email and phone" → the existing `src/LeadImport.tsx`
    (hidden for Sales);
  - "Add an inquiry · Phone call, email or by hand" → new `src/InquiryDialog.tsx`;
  - "Add one company" → the existing lead form;
  - "Find online" → existing discovery (hidden for Sales). "Online campaign" comes in task 3.1.
- **Upload (`src/LeadImport.tsx`):**
  - "Which database is this from?" — a text input with the previous names as suggestions;
    required before "Add companies".
  - In the preview table: a "Missing" chip in the Person, Email or Phone cell; duplicates read
    "Already in IMT" (the existing lead's stage is shown, task 1.2); a repeat row reads "Same as
    row N".
  - The summary line: "12 new companies, 3 already here, 2 without a phone number."
  - "Who checks these companies?": cards for each BDA (with "N waiting for a check now", read
    from the list API), and "Decide later · Goes to the 'No person yet' list". Manager only;
    others do not see the cards and their uploads go to "No person yet".
  - The button reads "Add 12 companies"; the toast: "12 companies added. Shahmin: 12" or
    "No person yet: 12".
- **Inquiry (`src/InquiryDialog.tsx`)**, title "Add an inquiry", fields and wording as in the
  mock-up `:9101-9146`: way cards (Phone call "They called us", Email "They wrote to us",
  By hand "A referral, a card, an event"), Company, Person, Phone, Email, City, Website,
  "What do they want?", "Who checks it?" (Manager: every BDA and Decide later; BDA: Me and
  Decide later; Sales: not shown). Errors: "Write the company name.", "Write a phone number or
  an email address." After saving, open the company page.
- The company page shows "Came in: Database · <name>" or "Came in: Inquiry · Phone call" in the
  facts panel (`src/CompanyFacts.tsx`).

### Access rules
- Anyone in the project can add one company or an inquiry; only a Manager assigns on upload or
  to someone else; a BDA may take an inquiry for themselves; Sales never assigns.
- Upload stays Manager and BDA only.
- Typed contact details are personal data, erasable as today (`DELETE …/contact`), and hidden
  until the company is qualified (task 1.3).

## Tests (write these first)
In `tests/lead-import.test.ts` (or a new `tests/add-companies.test.ts`):
1. Preview of a CSV with 5 rows (one without email, one without phone, one existing lead, one
   repeat of row 2) returns `missing` per row and `missing_counts` `{ contact_email: 1,
   contact_phone: 1 }` counting new rows only.
2. Importing chosen rows with `list_name: 'GCC IT Channel Distributors'` sets
   `intake_channel='database'` and `intake_detail` on created leads only; the updated duplicate
   keeps its values; status and score of the duplicate unchanged.
3. Missing `list_name` on `…/import/rows` → 400; nothing imported.
4. `GET …/import/lists` returns distinct names for this project only (another project's names
   never appear).
5. Manager imports with `assign_to` a BDA → each new lead `assigned_to` set and stage ASSIGNED;
   without `assign_to` → stage NEW.
6. BDA importing with `assign_to` → 403 (unchanged); Sales calling any import route → 403.
7. Inquiry by a BDA with only a phone → 201, `created_via='inquiry'`, `intake_detail='Phone
   call'`, the "ask" is the first comment, stage NEW.
8. Inquiry with neither phone nor email → 400, nothing saved, no comment.
9. Inquiry by a BDA with `assign_to` = self → ASSIGNED; = another BDA → 403.
10. Inquiry by the Manager with `assign_to` a BDA → ASSIGNED; with a Sales account → 400 (task 1.1
    Q1).
11. Inquiry by Sales → 201, no owner, stage NEW; with `assign_to` → 403.
12. The new inquiry's phone and email are blank in the 201 response (stage NEW, task 1.3) and
    `has_contact_phone` is true.
13. Duplicate inquiry (same company name) → 409 with `existing_id`; no comment created.
14. Team activity counts the inquiry under `inquiry`.
15. Unassigned project → 404 for a BDA and for Sales on `POST …/leads`.

## Acceptance
- [ ] Upload shows missing email/phone and duplicates before saving, and records which database.
- [ ] The Manager can send an upload to one BDA or to "No person yet"; assigned companies are
      at Assigned.
- [ ] Anyone can add an inquiry; it needs a phone or an email; "What do they want?" is a
      comment.
- [ ] Each company shows how it came in.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Share evenly, the "No person yet" list, Assign all: task 1.5.
- Online campaigns and the public form: tasks 3.1, 3.2. "They came to us" priority: task 3.3.
- Inquiries arriving by email automatically: Phase 3 (gap plan line 276).
- The database licence check before emailing (D10).

## Open questions
- **D10.** Should the upload ask "May we email these contacts?" and store it per database, so a
  later send can refuse companies from a list whose licence does not allow email? This file
  stores only the database name. If yes, it needs a `lead_lists` table (name, may_email,
  added_by) and a check in `server/gate.ts`.
- Should a BDA's upload be able to go to themselves ("assign to me")? Today only the Manager
  assigns on upload. The mock-up shows the upload as Manager-only on Today
  (`IMT-prototype.html:9936`) but open to all on Companies (`:10328-10334`).
- Should an inquiry be marked "They came to us" now (the mock-up sets `priority: true`,
  `:9140`), or only from task 3.3?
- Can Sales upload a list (task 1.1, Q2)? This file says no.
