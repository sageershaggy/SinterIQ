# Task 3.3: "They came to us" priority in the queues

**Phase:** 3 · **Depends on:** 3.2, 1.4 (inquiries), 1.5 ("No person yet"), 1.6 (the BDA's check queue) · **Size:** S (≤1 day)
**Implementer:** agy, then Claude reviews the SQL and the migration
**Plan:** [plan.md](../plan.md) §5 Phase 3 row 3.3; strategy §5 Phase 3 ("ahead of the queue")

## Why
A company that wrote to us, called us or filled in our form is warm. It must be checked before a
company we found in a database. After this task it is first in the Manager's "No person yet" list
and first in the BDA's "Check these companies" list, and it says so.

## What exists today
- There is no queue concept in the lead list. Orders are the nine in `server/lead-filters.ts:390-403`
  (`updated`, `added_desc`, `score_desc`, …) chosen from `leadSorts` (`shared/lead-filters.ts:208-218`);
  `leadOrder(sort)` (`server/lead-filters.ts:405`) always ends on `l.id` so pages never overlap.
  The default is `updated` (`shared/lead-filters.ts:281`).
- The list returns `SELECT l.*` (`server/app.ts:1419`), so any new `leads` column reaches the
  browser through `serializeLead` (`server/app.ts:241`); the `Lead` type is `shared/types.ts:234`.
- The owner tabs All / Mine / Unassigned are `src/Leads.tsx:167-175`, `:616-640`.
- Inquiries typed in or phoned in are task 1.4; the "No person yet" list and "Assign all" are 1.5;
  the BDA's "Check these companies" is 1.6. Task 3.2 creates form companies.
- Mock-up: `priority: true` on inquiry and form companies (`IMT-prototype.html:4353`, `:5122-5144`,
  `:9137`, `:9219`); the chip "They came to us" shows while the company is locked
  (`:9559`); the lists sort with `Number(b.priority) - Number(a.priority)` (`:9534`, `:9609`);
  the aside panel "Where it came from" is `renderIntakePanel` (`:8568-8577`) with how, time and
  the company's own words.

## What changes

### Data
New in `server/campaign-schema.ts` (or `server/intake-schema.ts`), additive and idempotent:

```sql
ALTER TABLE leads ADD COLUMN came_to_us_at TEXT;      -- NULL = found by us; a timestamp = came to us
CREATE INDEX IF NOT EXISTS leads_project_came_to_us
  ON leads(project_id, came_to_us_at) WHERE came_to_us_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS lead_intake (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  how TEXT NOT NULL CHECK(how IN ('CAMPAIGN_FORM','PHONE','EMAIL','TYPED')),
  campaign_id INTEGER REFERENCES campaigns(id),
  submission_id INTEGER REFERENCES campaign_submissions(id) ON DELETE SET NULL,
  detail TEXT NOT NULL DEFAULT '',          -- what they asked (max 1000); erased with the contact
  created_by_id INTEGER REFERENCES accounts(id),   -- NULL for the public form
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lead_intake_lead ON lead_intake(project_id, lead_id, id DESC);
```
`came_to_us_at` is the time of the **first** inquiry and is never moved later (fairness: whoever
waited longest goes first). It is permanent provenance, also used by 3.6 (inbound channel).

One-time backfill (meta key `came_to_us_v1`, dry-run counts first, one transaction): every
`campaign_submissions` row (task 3.2) gets a `lead_intake` row (`how='CAMPAIGN_FORM'`, `detail`
copied from `ask`, `created_at` kept), and `leads.came_to_us_at` is set to the earliest of them.
Nothing else is touched. Leads created by task 1.4 before this task shipped (if 1.4 recorded no
mark) are not guessed at; the Manager can mark one by hand (below).

### Server
One shared function, `recordIntake(db, { projectId, leadId, how, detail, campaignId?, submissionId?, actorId? })`
in the new `server/intake.ts`:
- inserts a `lead_intake` row;
- `UPDATE leads SET came_to_us_at = COALESCE(came_to_us_at, ?) WHERE id=? AND project_id=?
  AND stage-before-contact` (see below);
- returns nothing about any other company.

"Stage before contact": the company's stage is New or Assigned or Qualified (its stage per task
1.2). A repeat inquiry for a company already Contacted or later **adds a `lead_intake` row but does
not set the mark**, because the company is already being worked.

Callers (each in the same transaction as the company write):
1. Task 3.2's form handler: after the company is created, and for a `DUPLICATE` (the existing
   company gets the mark only if it is still before contact and has none).
2. Task 1.4's inquiry routes (phone, email, typed in) call it with `how` PHONE, EMAIL or TYPED and
   `actorId` = the person who typed it. If 1.4 shipped without a mark, this task adds the call to
   those routes; their request and response shapes do not change.

Routes:

| Method and path | Who | Answers |
|---|---|---|
| `PUT /api/projects/:projectId/leads/:leadId/came-to-us` body `{ came_to_us: boolean }` | Manager, or the BDA who owns the company | 200 company; 400; 403 Sales; 404; 409 company already Contacted or later |
| `GET /api/projects/:projectId/leads/:leadId/intake` | any member | 200 list of intake rows, newest first; 404 |

The first lets a person correct a mistake (a database company that actually phoned, or an
inquiry that was not one). It writes an audit line `lead.came_to_us_changed` and never touches
qualification, score or revision (`AGENTS.md`, CRM invariant).

Sorting: add one value to `leadSorts` (`shared/lead-filters.ts:208`) and one entry to `orders`
(`server/lead-filters.ts:390`):

```sql
-- value 'queue', label 'Waiting longest first (they came to us first)'
l.came_to_us_at IS NULL,          -- inquiries (non-NULL) sort first
l.came_to_us_at ASC,              -- the one that waited longest first
l.created_at ASC,                 -- then companies we found, oldest first
l.id ASC
```
`queue` is the **default sort of two views only**: the Manager's "No person yet" and the BDA's
"Check these companies". It is not made the global default and does not change any other list.
Inside `No person yet` the filter is stage New; in `Check these companies` it is stage Assigned
and `assigned_to = the signed-in account` (both defined by 1.5 and 1.6; this task only passes
`sort=queue`).

Count for the strip on Today (task 1.10): `leadSummary` (`server/lead-filters.ts:410`) is not
changed; the two lists return `total` and a new field `came_to_us` =
`SELECT COUNT(*) … WHERE <view filter> AND l.came_to_us_at IS NOT NULL`.

### UI
Files: `src/Leads.tsx` and the 1.5/1.6 list components (add the chip and pass `sort=queue`),
`src/CompanyOverview.tsx` or its 3.4 replacement (the panel), `src/ui.tsx` (a `CameToUsChip`).
Mock-up: `companyRow` (`:9553-9567`), `renderIntakePanel`.
- Chip "They came to us", warning style, on a list row while the stage is New or Assigned
  (the mock-up shows it only while the company is locked), with the way in as small text:
  "Campaign form · 13:05", "Phone call · 11:40", "Email", "Typed in". Under a row: the company's
  own words, shortened to 120 characters.
- Rows show how long it has waited: "Waiting 3 h" (from `came_to_us_at`, in the viewer's time
  zone), in the warning colour after 4 working hours.
- Company page aside, panel "Where it came from": the way in, the time, the campaign name, and
  the company's own words; empty text hidden when erased. It shows for any role that can see the
  company.
- No chip anywhere once the stage is Contacted or later.
- Manager and owning BDA see a small menu item "It did not come to us" / "It came to us" that
  calls the PUT above.

### Access rules
- Everyone who can see a company sees its mark and intake; only the Manager and the owning BDA
  change the mark; Sales cannot.
- The mark and the queue order never touch qualification, score, decision, review or revision.
- Invariant to add to `AGENTS.md`: "A company that came to us (leads.came_to_us_at, set by
  server/intake.ts) sorts ahead of found companies in the No person yet and Check queues, oldest
  first. The mark is set once, only while the company is before contact, and is bookkeeping: it
  never changes qualification."

## Tests (write these first)
`tests/came-to-us.test.ts`.
1. Schema twice is a no-op; backfill dry run writes nothing; applied backfill gives each past
   submission one intake row and sets the earliest `came_to_us_at`; the second run changes nothing.
2. `queue` order: four New companies (two found, two came to us at different times) list as the
   earlier inquiry, the later inquiry, then found companies oldest first; pages of size 2 never
   repeat or skip a row; ties end on the id.
3. `queue` is accepted by the list route and rejected nowhere else; an unknown sort is still 400;
   the default sort of other lists is unchanged.
4. A form submission (3.2) sets the mark and one intake row with how `CAMPAIGN_FORM`; a duplicate
   form submission for a New company with no mark sets it; for a Contacted company adds an intake
   row and leaves the mark NULL; the first mark time is never moved by a later inquiry.
5. 1.4's phone, email and typed-in inquiries each set the mark with the right `how` and
   `created_by_id`.
6. `PUT …/came-to-us`: Manager 200; owning BDA 200; another BDA 403; Sales 403; non-member 404;
   a Contacted company 409; audit line written; revision and qualification unchanged.
7. `GET …/intake`: members 200; non-member 404; another project's lead 404; erased details come
   back empty after `DELETE …/leads/:id/contact` (3.2).
8. The Manager's `No person yet` and a BDA's `Check these companies` return inquiries first, and
   the BDA sees only their own companies.
9. `came_to_us` count equals the number of marked rows in the view.
10. Deleting a lead deletes its intake rows; deleting the project leaves no orphan.
11. UI (a render test or the browser preview in `tests/browser-preview.ts`): chip present while
    New or Assigned, absent when Contacted; "Waiting" text uses the viewer's time zone.

## Acceptance
- [ ] Inquiry companies appear first in both queues, oldest first, and say "They came to us".
- [ ] The mark is set once and never after the first contact.
- [ ] The Manager and owning BDA can correct it; Sales cannot.
- [ ] Migration reports counts first and is additive.
- [ ] Tests 1 to 11 pass; `npm test` and `npm run build` pass.
- [ ] The `AGENTS.md` invariant above is added.

## Out of scope
Creating inquiries (1.4) and form companies (3.2). Service-level timers for how fast a
BDA must check an inquiry (an owner decision, not in the plan). Priority by score.

## Open questions
1. Should an inquiry also jump the queue **inside** a BDA's list by score (an 85 found company vs a
   40 inquiry)? This task puts every inquiry first, as the mock-up does.
2. Task 1.4 may already store an inquiry marker. If it does, drop `came_to_us_at` here and read
   1.4's column instead; the rest of this task stays the same.
