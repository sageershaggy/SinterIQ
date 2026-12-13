# Task 3.1: Campaigns table and page

**Phase:** 3 · **Depends on:** 1.2 (stages), 1.5 (assign), 1.7 (brands) · **Size:** M (2–3 days)
**Implementer:** Claude (it holds a migration and the token that guards a public endpoint)
**Plan:** [plan.md](../plan.md) §5 Phase 3 row 3.1, decision D12 (Manager creates campaigns)

## Why
Step 1 of the process has a third way in: an online campaign. The Manager sets up a campaign
(name, where it runs, brand, service, lane), starts it, and sees how many companies it brought.
This task also puts a **lane** and a **channel** on every company, because the scorecard (3.6)
cannot split by either without them.

## What exists today
- No campaigns concept. The word "campaign" in the code means an email funnel:
  `src/Leads.tsx:1778` (tab "Campaigns"), `src/CampaignPicker.tsx`, `src/ContactCampaigns.tsx`,
  `server/funnels.ts`. The gap plan (§3) names this a naming problem; it says "Sequences" is the
  one name for funnels. This task uses **Campaign** only for the online form.
- Nothing on a lead says which lane or channel it belongs to. Only `leads.created_via`
  (`server/account-schema.ts:16`: manual, import, extension, discovery) and service fit exist.
- Admin check: `adminOnly` (`server/auth.ts:127`). Project scoping: `getProject`
  (`server/app.ts:195`) answers 404 to a non-member (`AGENTS.md`, project invariant).
- Settings are a key/value table: `settings(key,value)` (`server/database.ts:66`).
- Schema installers are called in a list (`server/database.ts:170-195`), each idempotent. Adding a
  column uses the guard in `server/account-schema.ts:10-19`.
- Project deletion finds every table with a `project_id` column on its own
  (`server/project-delete.ts:22`, `:117`), so a new table with `project_id` is covered.
- Views are listed in `shared/project-nav.ts:1-12` and rendered in `src/App.tsx:706-762`.
- Mock-up: `renderCampaigns` (`IMT-prototype.html:9162`), `openNewCampaignDialog` (`:9232`).
  Table columns: Campaign, Brand and service, Leads, Qualified, Interested, Status, then
  "Open the form" and Pause/Start. A second panel lists "New from campaigns".

## What changes

### Data
New file `server/campaign-schema.ts`, called from `server/database.ts` after the schema list
(after line 195). All statements idempotent.

```sql
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  channel TEXT NOT NULL,                       -- where the ad runs, from imt_channels (ad kinds)
  brand_id INTEGER NOT NULL REFERENCES brands(id),   -- brands table: task 1.7
  service TEXT NOT NULL,                       -- one of the brand's services (task 1.7)
  lane TEXT NOT NULL,                          -- from imt_lanes
  headline TEXT NOT NULL DEFAULT '',           -- public page title; empty = campaign name
  intro TEXT NOT NULL DEFAULT '',              -- public page one-liner, max 300
  consent_text TEXT NOT NULL,                  -- shown beside the tick box, copied to each submission
  privacy_url TEXT NOT NULL DEFAULT '',        -- optional https link
  assign_to INTEGER REFERENCES accounts(id),   -- NULL = "No person yet"
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','LIVE','PAUSED')),
  daily_cap INTEGER NOT NULL DEFAULT 200 CHECK(daily_cap BETWEEN 1 AND 2000),
  token_hash TEXT NOT NULL UNIQUE,             -- SHA-256 of the form token (lookup)
  token_enc TEXT NOT NULL,                     -- secrets.encrypt(token): lets the Manager copy the link again
  revision INTEGER NOT NULL DEFAULT 1,         -- bumped on every edit; stored with each submission
  created_by_id INTEGER NOT NULL REFERENCES accounts(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS campaigns_project_name
  ON campaigns(project_id, lower(name));
CREATE INDEX IF NOT EXISTS campaigns_project ON campaigns(project_id, id DESC);
```

Company columns (guarded `ADD COLUMN`, same pattern as `account-schema.ts:10-19`):

```sql
ALTER TABLE leads ADD COLUMN campaign_id INTEGER REFERENCES campaigns(id);
ALTER TABLE leads ADD COLUMN lane TEXT;      -- NULL = "No lane"
ALTER TABLE leads ADD COLUMN channel TEXT;   -- NULL = "Not set"
CREATE INDEX IF NOT EXISTS leads_project_lane ON leads(project_id, lane);
CREATE INDEX IF NOT EXISTS leads_project_channel ON leads(project_id, channel);
CREATE INDEX IF NOT EXISTS leads_campaign ON leads(campaign_id) WHERE campaign_id IS NOT NULL;
```

Settings keys (read through one helper `readList(db, key, fallback)` in the new
`server/workspace-lists.ts`; stored as a JSON array of strings, 1 to 20 items, each 1 to 40
characters, unique ignoring case):

- `imt_lanes`, default `["Partner Tech","UAE SMEs","US/UK agencies"]`.
- `imt_channels`, default `["Database","LinkedIn ad","Instagram and Facebook ad","Google Search ad","Phone inquiry","Email inquiry","Referral","Upwork","Event","Online search","Other"]`.
  Only names ending in "ad" are offered as a campaign's channel.
- `campaign_consent_default`, default wording below.

Default consent text (to be approved, P3-4):
"I agree that {brand} may contact me about {service} by email and phone, using the details I
have given here. I can ask to stop at any time."

**Backfill (once, meta key `lane_channel_v1`, dry-run counts first):**

| Today | `channel` after |
|---|---|
| `created_via = 'import'` | Database |
| `created_via = 'discovery'` | Online search |
| everything else, and `lane` for all | NULL (shown as "Not set" / "No lane") |

The migration prints counts per row, then applies in one transaction. It never guesses a lane.

### Server
New file `server/campaigns.ts`, `installCampaigns(app, { db, secrets, getProject, origin })`,
installed in `server/app.ts` after `installCrm` (line 567). Every route resolves the project with
`getProject(db, id, req.user)` first (404 for a non-member) and then the campaign **by
`(project_id, id)`**, never by id alone.

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/campaigns` | any member of the project (Manager, BDA, Sales) | 200 list; 404 non-member |
| `POST /api/projects/:projectId/campaigns` | Manager (`admin`) only | 201 campaign; 400 invalid; 403 not Manager; 404 project; 409 name used |
| `PUT /api/projects/:projectId/campaigns/:id` | Manager | 200; 400; 403; 404; 409 name used |
| `POST /api/projects/:projectId/campaigns/:id/status` body `{status:'LIVE'\|'PAUSED'}` | Manager | 200; 400; 403; 404; 409 "Add a brand service and consent text first" or "Check the consent wording first" |
| `GET /api/projects/:projectId/campaigns/:id/link` | Manager | 200 `{url}`; 403; 404 |
| `POST /api/projects/:projectId/campaigns/:id/rotate-link` | Manager | 200 `{url}`; the old link stops working at once; 403; 404 |
| `GET /api/projects/:projectId/campaigns/:id/leads` | any member | 200 the companies it brought (paged); 404 |
| `GET /api/settings/imt-lists` | any signed-in account | 200 `{lanes, channels, consent_default}` |
| `PUT /api/settings/imt-lists` | Manager | 200; 400 |
| `PUT /api/projects/:projectId/leads/:leadId/lane-channel` body `{lane, channel}` (each may be `null`) | Manager, or the BDA who owns the company; **not Sales** | 200; 400 name not in the list; 403; 404 |

List response per campaign (one grouped query, no per-row loops):

```sql
SELECT c.*,
  COUNT(l.id)                                                   AS leads,
  SUM(CASE WHEN l.status = 'QUALIFIED' THEN 1 ELSE 0 END)       AS qualified,
  SUM(CASE WHEN EXISTS (SELECT 1 FROM lead_status_events e
        WHERE e.project_id = l.project_id AND e.lead_id = l.id
          AND e.to_status IN (:replied, :call_booked, :audit_sent, :proposal, :won))
      THEN 1 ELSE 0 END)                                        AS interested
FROM campaigns c
LEFT JOIN leads l ON l.project_id = c.project_id AND l.campaign_id = c.id
WHERE c.project_id = ?
GROUP BY c.id
ORDER BY c.id DESC;
```
`:replied …` are the stage codes task 1.2 stores in `lead_status_events.to_status`
(`server/crm-schema.ts:19-26`; that column has no CHECK, so no table rebuild). "Interested" means
"ever reached Replied or later", the same meaning 3.6 uses. `qualified` reads `leads.status`
(qualification), kept as is by plan §3.1.

Rules:
- Create and edit validate with Zod `.strict()`. `name` 1–120; `channel` must be in `imt_channels`
  and end in "ad"; `brand_id` must exist; `service` must be one of that brand's services
  (read with the 1.7 helper); `lane` must be in `imt_lanes`; `headline` ≤ 120; `intro` ≤ 300;
  `consent_text` 20–600 characters, no HTML (it is rendered escaped); `privacy_url` empty or an
  `https:` URL through the `webUrl` validator (`server/validation.ts:14`); `assign_to` null or an
  account that can reach the project (reuse `assertAssignee`, `server/app.ts:1500`);
  `daily_cap` 1–2000.
- The token is made once: `crypto.randomBytes(32).toString('hex')`; `token_hash = hash(token)`
  (`server/database.ts:35`); `token_enc = secrets.encrypt(token)`. The plain token is never
  returned in a list, never logged, never put in the audit text. Only `/link` and `/rotate-link`
  return the URL: `origin + '/c/' + token`, or `http://<Host>/c/…` when `INNOVISTA_ORIGIN` is
  unset (development).
- A campaign is created as DRAFT. Starting needs: a consent text, a live brand and service, and a
  lane. Pausing is always allowed. Nothing is deleted (`AGENTS.md`: nothing is deleted
  automatically); a finished campaign stays PAUSED.
- Edits bump `revision`. The public form reads the live row on every request, and each
  submission stores the revision and the consent text it saw (task 3.2).
- Every create, edit, start, pause and rotate writes `audit(db, projectId, actor, 'campaign.*', name)`
  (`server/database.ts` `audit`). The audit text carries the campaign name only.
- `PUT …/lane-channel` records a `lead_field_history`-style audit line (`lead.lane_changed`); it
  is team bookkeeping and never touches qualification, score, decision or revision (`AGENTS.md`,
  CRM invariant).
- Importing and discovery default `channel` as in the backfill table, via the existing
  `insertLead` (`server/lead-import.ts:458`): add optional `lane` and `channel` to its options
  object. The upload dialog (task 1.4) gets two optional selects: "Lane" and "Channel".

### UI
Files: new `src/Campaigns.tsx` and `src/Campaigns.css`; edit `shared/project-nav.ts` (add
`'campaigns'` to `View`, an item `{ id: 'campaigns', label: 'Campaigns' }` in the Prospecting
group), `src/navigation.ts:17-30` (add to `views`), `src/App.tsx` (render after line 730).
Mock-up screen: `renderCampaigns` and `openNewCampaignDialog`.

- Page "Campaigns". Table columns as in the mock-up. Wording: button "New campaign"; row buttons
  "Open the form" (opens the public page in a new tab, Manager only) and "Pause" / "Start"
  (Manager only); status chips Draft, Live, Paused.
- Below the table, "New from campaigns": the latest companies with `campaign_id`, each row
  showing the campaign name and the company's own words (the `ask`, from task 3.3's intake).
- BDA and Sales see the page read-only: no "New campaign", no "Open the form", no
  "Pause/Start". They still see counts and the companies.
- New campaign dialog, fields and wording from the mock-up: Name, Brand, Service, "Where it runs",
  "For which companies" (lane), "Who checks the leads?" (a person, or "Share evenly later" which
  stores `assign_to = NULL`), plus "Consent wording" (pre-filled from the default) and "Page
  title". Save says "Campaign saved as a draft". Starting a campaign asks "Start this campaign?
  The form becomes public to anyone with the link."
- On the company page header (task 1.11), lane and channel show as two small chips with an edit
  menu for those who may edit.
- Settings page (Manager): one new panel "Lanes, channels and consent wording" for the three lists.

### Access rules
- Manager only: create, edit, start, pause, link, rotate, lists. Any member of the project: read
  campaigns and their companies. Sales may read, never change. Non-member: 404.
- Invariant to add to `AGENTS.md`: "Campaigns (server/campaigns.ts) belong to one project. Only a
  Manager creates, edits, starts, pauses or rotates one; any member of the project reads them.
  The form token is 32 random bytes, stored as a SHA-256 hash for lookup and encrypted for the
  Manager to copy; it never appears in a list, a log or the audit trail. Lane and channel are
  team bookkeeping and never touch qualification."

## Tests (write these first)
`tests/campaigns.test.ts`, using the `createApp` pattern of `tests/team-access.test.ts:18-27`
(admin, researcher, sales accounts; `noAi` generator).
1. Schema: tables and columns exist; running the installer twice changes nothing; indexes exist.
2. Backfill dry run prints counts and writes nothing; applying sets `channel` for import and
   discovery leads only, leaves `lane` NULL everywhere, and is a no-op the second time.
3. Create as Manager: 201, status DRAFT, `token_hash` is 64 hex, `token_enc` decrypts to a token
   whose hash equals `token_hash`; the plain token appears in no column of any table.
4. Create as researcher: 403. As sales: 403. No session: 401. Non-member project: 404. Another
   project's campaign id under this project's path: 404 (for every route).
5. Validation: name empty, 121 characters, duplicate ignoring case (409); channel not in the list,
   or a non-ad channel; unknown brand; service not belonging to the brand; lane not in the list;
   consent under 20 or over 600 characters or containing `<`; `privacy_url` `http:`/`javascript:`;
   `assign_to` an account outside the project (400); `daily_cap` 0 and 2001; unknown extra field.
6. Start: DRAFT to LIVE works with valid data; refused (409) without consent text; PAUSED to LIVE
   works; LIVE to PAUSED works; any other value 400.
7. List as researcher and as sales: 200, same rows, no `token_enc`, no `token_hash`, no link.
   `GET …/link` as researcher: 403.
8. Counts: leads, qualified and interested are right for a fixture of five companies (one with
   a `Replied` stage event, one `Won`, one qualified, two plain) and do not count another
   campaign's companies or another project's.
9. Rotate: old `token_hash` gone, new link differs, `token_enc` decrypts to the new token, audit
   line written without the token.
10. Lane/channel edit: Manager 200; owning BDA 200; non-owner BDA 403; Sales 403; value not in the
    list 400; `null` clears; revision and qualification untouched; history line written.
11. Lists setting: Manager can add a lane; 21st item 400; duplicate ignoring case 400; a removed
    lane already used on a company keeps showing on that company.
12. Project deletion removes the project's campaigns (and leaves no row with a foreign key
    failure), following `tests/project-delete.test.ts`.
13. Audit: every write above produced an `audit_events` row and none contains the token.

## Acceptance
- [ ] A Manager can create, start, pause and re-link a campaign; others can only read.
- [ ] Every company can carry a lane and a channel, set by import, by campaign, or by hand.
- [ ] The migration reports counts first and is additive.
- [ ] Tests 1 to 13 pass; `npm test` and `npm run build` pass.
- [ ] The `AGENTS.md` invariant above is added.

## Out of scope
The public form itself, its rate limits and consent storage (task 3.2). The "They came to us"
priority (3.3). The scorecard (3.6). Sales-side "lanes and offers" configuration (Phase 6.1).

## Open questions
1. Lane names: the gap plan says "UAE SMEs / RAKEZ" (§2 line 86), the mock-up says "UAE SMEs"
   (`IMT-prototype.html:3901`). Which spelling does Sageer want as the default?
2. Task 1.7's brand storage is assumed to be `brands(id INTEGER PRIMARY KEY, …)` with a readable
   list of services. If it stores services differently, only the `service` check changes.
3. Is a campaign allowed to span two projects later (a workspace-level campaign)? This task says
   no (P3-1).
