# Task 1.7: Step 4, brands in Settings, and the brand on the company

**Phase:** 1 · **Depends on:** 1.1 (Sales role), 1.2 (stages; its migration command runs the D7 step), 1.6 (check done) · **Size:** M (2–3 days)
**Implementer:** Claude for the migration and the send-path hook; agy for Settings and the panel
**Plan:** [plan.md](../plan.md) §1 step 4, §2 D4 and D7, §3.4, §3.6, §4 ("Configurable, not hard-coded")

## Why
Step 4: a company can be contacted by either brand. After the check the app suggests one; the
BDA can choose the other. The brand is fixed after the first email, so replies stay in one
thread. The Manager names the brands and their services in Settings.

## What exists today
- No brand anywhere in the code (`grep -ri brand server shared src` finds nothing relevant).
- Service fit per lead: `leads.service_fit`, a JSON array of `{category, fit}` with GOOD first,
  only GOOD or POSSIBLE (`server/service-fit-schema.ts:4-18`, type `LeadServiceFit` in
  `shared/types.ts:72-73`). Category names come from the project's published training
  (`Rubric.categories`, `shared/types.ts:47-62`).
- Every email, composer or funnel, goes through `send()` in `server/outreach.ts:101`. It
  reserves the delivery inside one transaction (`server/outreach.ts:166-212`) after
  `assertCanContact` (`server/outreach.ts:172`), and records the message in `email_messages`
  with the sender's `from_email` (`server/outreach.ts:125-160`). Callers:
  `server/compose.ts:446` and `server/funnels.ts:1703`.
- One mailbox per project, `project_mailboxes` keyed by `project_id`
  (`server/mailbox-schema.ts:13`); no brand on it until 2.1.
- Workspace settings pattern: admin-only route, upsert, audit (`server/research-settings.ts:105-125`).
  Settings page: one long page of admin sections (`src/Settings.tsx:476-520`).
- Mock-up: brand seed (`IMT-prototype.html:5586-5589`: "Innovista Digital" with AI Lead Desk,
  Growth Desk, Build Desk, Launch Kit + Care; "Second brand" with Partner Desk, IMT Lead Engine),
  `suggestedBrand` (`3959-3961`), `effectiveBrand` (`8486-8488`), `renderBrandChip`
  (`8515-8519`), `renderBrandPanel` and `chooseBrand` (`8528-8564`), `PRE_CONTACT` (`3917`),
  Settings → Brands `renderBrandSettings` (`9678-9697`), Brands admin-only in the settings nav
  (`14484`).

## What changes

### Data
New file `server/brand-schema.ts`, installed at boot after `installServiceFitSchema`:

```sql
CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
  services_json TEXT NOT NULL DEFAULT '[]',   -- JSON array of 0..12 strings, each 1..80 chars, unique ignoring case
  colour TEXT NOT NULL DEFAULT '#2f6f4e' CHECK(colour GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS brands_name_active ON brands(lower(trim(name))) WHERE archived_at IS NULL;
```

Additive lead columns (with the `pragma_table_info` check):
```sql
ALTER TABLE leads ADD COLUMN brand_id INTEGER REFERENCES brands(id);
ALTER TABLE leads ADD COLUMN brand_fixed_at TEXT;   -- set once, at the first email attempt
```

- **The default brand** is the active brand with the lowest `sort_order`, then `id`.
- Brands are never deleted (additive rule, §4); they are archived. An archived brand stays on
  the companies that have it.
- `brands` is workspace-level (no `project_id`), so `server/project-delete.ts` leaves it alone;
  `leads.brand_id` goes with the lead.

**Seed** (guarded by meta key `brands_v1`, one transaction, only when `brands` is empty):
`Innovista Digital` (sort 0, services AI Lead Desk, Growth Desk, Build Desk, Launch Kit + Care)
and `Second brand` (sort 1, services Partner Desk, IMT Lead Engine) per D4. The name of the
second brand is edited in Settings once D4 gives it.

**D7 migration** (`planBrandAdoption(db)` returns counts, `applyBrandAdoption(db)` writes; both in
`server/brand-schema.ts`, run by 1.2's migration command **after** the stage mapping, dry run
first, guarded by meta key `brand_adoption_v1`):
1. A lead with at least one `email_messages` row with `status='SENT'`:
   `brand_id` = the brand of the mailbox that sent its first email. Every existing mailbox sends
   as Innovista Digital (no mailbox has a brand before 2.1), so this is the default brand.
   `brand_fixed_at` = `MIN(created_at)` of those rows.
   ```sql
   UPDATE leads SET brand_id=:default,
     brand_fixed_at=(SELECT MIN(m.created_at) FROM email_messages m
                     WHERE m.project_id=leads.project_id AND m.lead_id=leads.id AND m.status='SENT')
   WHERE brand_id IS NULL AND EXISTS (SELECT 1 FROM email_messages m
     WHERE m.project_id=leads.project_id AND m.lead_id=leads.id AND m.status='SENT');
   ```
2. A lead with no SENT email whose stage (1.2's `stageSql`) is CONTACTED or later
   (`stageRank[stage] >= stageRank.CONTACTED`, plus LATER, which has no rank; NOT_A_FIT is
   excluded): `brand_id` = the default brand, **not** fixed ("Otherwise Innovista Digital", D7).
3. Every other lead: unchanged (`NULL`, the suggestion shows).
4. The dry run prints, per project: the mailbox `from_email`, the count for rows 1, 2, 3. Sageer
   confirms that each listed mailbox is an Innovista Digital mailbox before the apply.

### Server
New file `server/brands.ts`, installed from `server/app.ts`; pure logic in `shared/brands.ts`.

**Suggestion (Phase 1 rule, `shared/brands.ts`):**
```ts
export function brandScores(serviceFit: LeadServiceFit, brands: Brand[]): Array<{ brand_id: number; score: number; matched: string[] }>;
export function suggestedBrand(serviceFit: LeadServiceFit, brands: Brand[]): number | null; // brand id
```
- For each active brand, `matched` = the lead's service-fit categories whose name equals one of
  the brand's services, compared trimmed and case-insensitively.
- `score` = **100** if any matched category is GOOD, **60** if only POSSIBLE ones match, **0**
  otherwise.
- Suggested = highest score; ties (including all 0) go to the brand with the lower
  `sort_order`, then `id`, so with nothing to go on the default brand is suggested.
- Brand in use (`effectiveBrand`) = `leads.brand_id` if set, else the suggestion.
- 2.4 replaces this rule with a scored suggestion and its reason; the function signature stays.

**Routes:**

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/brands` | any signed-in account | 200 active brands in order `[{ id, name, services, colour, sort_order }]`; `?archived=1` adds archived ones (Manager only, else 403). |
| `POST /api/brands` | Manager | Body `{ name, services: string[0..12], colour? }` strict. 201 the brand (sort_order = last + 1). 400 invalid. 409 "A brand called <name> already exists." |
| `PUT /api/brands/:brandId` | Manager | Same body, all fields. 200. 404 unknown. 409 duplicate name. Audit `brand.updated` "Brand renamed: Second brand → <new>" or "Brand services changed: <name>". |
| `POST /api/brands/reorder` | Manager | Body `{ ids }`: exactly the active brand ids, in the new order. 200. 400 when the list is not exactly the active set. (A POST under its own name, so it can never be read as `PUT /api/brands/:brandId`.) |
| `POST /api/brands/:brandId/archive` | Manager | 200. 409 "Keep at least one brand." when it is the last active one. Companies keep it. |
| `PUT /api/projects/:projectId/leads/:leadId/brand` | Manager; the BDA who owns the lead | Body `{ brand_id }` strict. 200 the lead. 403 Sales (1.1's `salesGuard`; not on its allowlist) or a non-owner BDA ("Only the person who has this company, or a Manager, can choose the brand."). 404 brand unknown or archived, lead or project not reachable. 409 **"The brand is fixed after the first email, so replies stay in one thread."** when `brand_fixed_at` is set. Audit `lead.brand_chosen` "<company>: emails go out as <brand>". |

- The lead detail and list row gain `brand_id`, `brand_fixed_at`, and
  `brand: { in_use, suggested, scores: [{ brand_id, score, matched }] }` computed by
  `brandScores` on the server (the UI never recomputes it).
- **Fixing at the first email**: in `send()` (`server/outreach.ts`), inside the reservation
  transaction right after `assertCanContact` (`server/outreach.ts:172`), call
  `fixBrand(db, projectId, leadId)`:
  ```sql
  UPDATE leads SET brand_id=COALESCE(brand_id, :inUse), brand_fixed_at=:now
  WHERE id=? AND project_id=? AND brand_fixed_at IS NULL
  ```
  where `:inUse` is the effective brand. It fixes at the **attempt**, not at confirmed delivery,
  for the same reason ambiguous SMTP acceptance is never retried: a message may have reached
  them. A send refused before the reservation (gate, suppression, three-email limit) does not
  fix the brand.
- Phase 1 sends every brand from the project's one mailbox (2.1 adds brand mailboxes). The
  composer shows the brand in use and the address it goes from; see Open questions.

### UI
- **Settings → Brands** (Manager only), new `src/BrandSettings.tsx`, placed after the AI provider
  section in `src/Settings.tsx`. As `renderBrandSettings`:
  - heading "Brands", text "One company can be contacted by either brand. The check compares
    both and suggests one.";
  - one panel per brand: the brand chip, "Brand name" field with "Save name", "Services" as
    chips with "Add a service" (suggestions from the published service categories of the
    projects the Manager can see) and remove ×, "Colour", up / down to reorder, "Archive brand";
  - "Add a brand" at the bottom;
  - toasts "Brand name saved", "Write the brand name first" (empty name).
  - "Sends from" (mock-up) is left out until 2.1.
- **Brand panel on the company page**, new `src/BrandPanel.tsx`, shown from stage Qualified
  (before the check: "Both brands can work with this company. The check shows which one fits
  better."). As `renderBrandPanel`:
  - header "Brand", "Match out of 100";
  - one row per brand: chip, score, the matched services ("AI Lead Desk, Build Desk" or
    "No matching service"), a "Suggested" chip on the suggestion, "In use" on the brand in use,
    and "Use this brand" on the others while not fixed;
  - when fixed: "Fixed after the first email, so replies stay in one thread." and no buttons;
  - toast after choosing: "Emails go out as <brand>".
  - Sales and non-owner BDAs see the panel read-only.
- **Brand chip** in the lead list and on the company header (`src/Leads.tsx`, company header):
  "Suggested: <brand>" until chosen, "<brand>" once chosen or fixed, "Brand not chosen" before
  the check. Chip colour from `brands.colour`.

### Access rules
- Brands are read by anyone signed in and changed by the Manager only.
- A company's brand is chosen by its owning BDA or a Manager, never Sales, and never after the
  first email attempt.
- AGENTS.md: add "Brands (server/brands.ts) are workspace settings changed only by a Manager and
  archived, never deleted. A lead's brand (leads.brand_id) is fixed at its first email attempt,
  inside the send reservation (leads.brand_fixed_at), and refused (409) after that."

## Tests (write these first)
In `tests/brands.test.ts` unless noted:
1. Boot seeds exactly two brands once (`brands_v1`); deleting one and rebooting does not seed
   again.
2. `brandScores`: GOOD match → 100, POSSIBLE only → 60, none → 0; names match trimmed and
   ignoring case; ties and all-zero go to the lower `sort_order`.
3. Manager: create, rename, change services, reorder, archive → 2xx with audit events;
   duplicate active name → 409; 13 services or an 81-char name → 400; archiving the last active
   brand → 409.
4. BDA and Sales: every write route → 403; `GET /api/brands` → 200.
5. Owning BDA chooses a brand → 200 and `brand.in_use` changes; non-owner BDA → 403; Sales →
   403; archived brand → 404; another project's lead → 404.
6. A composer send fixes the brand: `brand_fixed_at` set, `brand_id` = the effective brand; a
   later `PUT …/brand` → 409 with the message above. Same for a funnel send (`tests/funnels.test.ts`).
7. A send refused before reservation (suppressed recipient; 1.3's gate) leaves
   `brand_fixed_at` NULL.
8. A send whose SMTP call fails after reservation still fixes the brand.
9. D7 dry run on a fixture DB: three leads with SENT email (one with two messages), two at
   stage Contacted without email, four untouched → counts {fixed: 3, default_not_fixed: 2,
   untouched: 4}; the apply writes exactly those; `brand_fixed_at` is the earliest SENT
   `created_at`; running it again changes nothing.
10. Project delete leaves `brands` intact (`tests/project-delete.test.ts`).
11. The brand routes under a project answer 404 for a project the caller cannot reach
    (`tests/team-access.test.ts`).

## Acceptance
- [ ] Settings → Brands lists both brands; the Manager can rename, edit services, colour, order,
      add and archive.
- [ ] After the check the company shows a suggested brand with a score per brand.
- [ ] The owning BDA or a Manager can choose the other brand until the first email.
- [ ] The first email attempt fixes the brand; changing it afterwards answers 409.
- [ ] The D7 dry run prints counts per project; the apply matches them.
- [ ] AGENTS.md updated.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Mailboxes per brand, and sending from the brand's own mailbox (2.1).
- The scored suggestion with its reason (2.4).
- Campaigns with a brand (3.1), and the brand in the weekly scorecard (3.6).
- The workspace profile and seeding brands for another customer (6.1).

## Open questions
1. **Sending as the second brand before 2.1.** In Phase 1 all mail goes from the project's one
   mailbox (an Innovista Digital address). A company whose brand is "Second brand" would get its
   first email from the wrong brand, and its brand is then fixed to a brand it never saw.
   Options: (a) refuse the send with 409 "There is no mailbox for <brand> yet." when the brand
   in use is not the default; (b) allow it and show a warning. Recommend (a).
2. **Brand services vs service categories.** The suggestion matches brand service names to the
   project's training category names. If they are spelled differently the score is 0. Should
   Settings only offer published category names, or keep free text with suggestions (this
   task)?
3. **Seeding Innovista's brand names in code** goes against "configurable, not hard-coded" (§4)
   for other customers. Proposed: seed only in this install (when the database already has
   leads), and leave a fresh install with one brand named after the workspace until 6.1.
4. **A brand mailbox mismatch in D7**: if any project's current mailbox actually sends for the
   second brand, step 1 is wrong for that project. The dry run lists mailboxes so Sageer can say.
