# Lead Library import: build plan

Status: v3, 19 Dec 2026. Reviewed by Codex (against the code) and agy (Google Drive side and product gaps); section 13 lists what the reviews changed. v3 adds the owner's answers (section 12): per-service continuation, the daily-cap field, company contact fields, and the Find contact lane. No code written yet.

## 1. Goal

A Manager or BDA picks companies from the purchased Lead Library, filtered by service, country and lead quality, and adds up to 5,000 of them to a project in one go. The app never adds a company to the same project twice. It warns when a company is already in another project. The new leads then go through the existing qualification (training, AI check, review) and on to sales, with no new AI path.

### Decisions already made

| Topic | Decision |
|---|---|
| Source | The cleaned export at `D:\Downloads\lead-db\library\by_service` (1,872 CSV files, 12.9 GB, 29.65M companies, one best contact per company) |
| Storage | The owner's personal Google Drive. The app reads it through a Google service account, because the VPS has only 27 GB free |
| Scope | The library belongs to the workspace (one IMT deployment = one workspace) |
| Size | Up to 5,000 companies per import, run as a background job |
| Who | Managers (`admin`) and BDAs (`researcher`). Sales accounts cannot import |
| Overlap with other projects | Warn, exclude by default, the person can choose to include them |
| Weak leads (`_Weak - no company`, 55.5M people with no company) | Not part of v1. They have no company to import as a lead. Uploaded to Drive anyway |
| One service per import | Picked from a dropdown, one at a time |
| Next import continues | Importing the same service into the same project again (tomorrow, say) skips everything done before and takes the next X, without re-reading what was already read (5.2, cursor) |
| BDA daily limit | A number field in Settings → Lead Library, default 5,000 companies per day |
| Companies without a contact | With a website: imported into a **Find contact** lane that reads their website and pulls email and phone with patterns, no AI; not found → flagged for AI research. Without a website: not imported in v1 (5.6) |
| Company email, phone, LinkedIn, address | Imported into new lead fields that are hidden on locked leads and cleared by contact erasure, like the person's contact |
| Extra contacts (the 123M beyond the best one) | Owner uploads everything to Drive; the app reads them in a later phase (phase 8) |
| Sandbox and production | Same Drive folder, separate service account keys |

## 2. What the library looks like

- 9 service folders: AI Automation, AI Chatbots & Agents, Mobile App Development, Others, SEO & Digital Marketing, Social Media Management, UI UX Design, Website Development, White-label Partnerships. A company can be in several folders: they are views, not partitions.
- Files per folder: `<country>.csv` (has a contact) and `<country>_nocontact.csv`. Big countries are split into `_part1`, `_part2`... of 1,000,000 rows. Also `unknown_country` and `other_countries`.
- Columns (26): `country, lead_quality, priority, company_id, company_name, category, industry, region, city, address, domain, website, company_email, company_phone, size, revenue, founded, contact_name, contact_title, contact_email, contact_phone, contact_mobile, contact_linkedin, contacts_in_library, company_linkedin, sources`.
- `company_id` (for example `C89724624064202207`) is stable across every folder. It is the dedupe key.
- `lead_quality` has 5 levels, from `1 - decision maker, email matches website, has phone` to `5 - personal email or phone only`. `priority` has A/B/C (for example `A - no website found`, `B - has a website, check it for a redesign`, `C - outside the usual fit`).
- Today the files are **not** sorted by quality: in the UAE Website Development file, 90% of rows are level 5. The prep step (3.1) fixes that.
- Largest file: 388 MB (`Website Development/usa_part1.csv`).

## 3. Storage: Google Drive and a service account

### 3.1 Prep on the owner's PC (one script, no app change)

`scripts/lead-library-prep.py` makes an upload copy of `by_service` (the `_Weak` folder left out):

1. **Sorts every file** by `lead_quality` (1 first), then `priority` (A first), then company name. Reading the top of a file then gives the best companies first, so an import that stops at its target picks the best ones.
2. Writes `manifest.json`: for every file, service, file name, country, has_contact, part, row count, byte size, sha256, the header line, and joint counts by quality × priority (so "quality 1–2 and priority A" can be estimated exactly). Counts only, never a row.
3. Checks every file's header is the expected 26 columns and every row parses.

### 3.2 Layout in Drive

```
Lead Library/                 (one folder, shared with the service account as Viewer)
  manifest.json               (uploaded LAST, after every CSV has finished syncing)
  AI Automation/*.csv
  ...
  Website Development/*.csv
```

**Space:** the import files are 12.9 GB. The owner will upload everything (weak leads 5.6 GB, `lead_library.sqlite` 49.75 GB, and the extra-contact files of phase 8), which is about 70 GB or more. A free personal Google account has 15 GB shared by Drive, Gmail and Photos, so this needs a Google One plan of 100 GB or more (or 200 GB to leave room). The app needs only the `Lead Library` folder shared with it; everything else can sit in other folders it cannot see.

### 3.3 How the app reads Drive

- One service account in a Google Cloud project the owner creates. Scope `https://www.googleapis.com/auth/drive.readonly`, nothing else. The owner shares only the `Lead Library` folder with it as **Viewer**.
- The JSON key is pasted once in **Settings → Lead Library** (Manager only). It is stored encrypted with the existing secret store (`server/secrets.ts`), never returned by any API and never logged. Only the service account email and the folder ID are shown back. Replacing or removing the key drops the cached token at once.
- No new npm package. The server signs the OAuth JWT (RS256) with `node:crypto`. Clock skew: `iat` is set 60 seconds in the past, and the token is refreshed 5 minutes before it expires (and once more on a 401).
- **Fixed endpoints only.** `https://oauth2.googleapis.com/token` and `https://www.googleapis.com/drive/v3/...` are hard-coded (both are already allowed for calendar sync in `server/calendar-sync.ts`). The `token_uri` inside the pasted key is ignored. Redirects are refused.
- **Network rules.** All calls go through `server/network.ts` with DNS pinning, as AGENTS.md requires. Its current helpers buffer text with a 1 MB cap and 12-second deadline, so a new helper is added: a pinned, cancellable byte stream with backpressure, a size cap (the file size from the manifest), and an overall deadline. Metadata responses stay small and bounded.
- **Connect / Refresh** (Manager): lists the folder tree with `files.list` (`q="'<id>' in parents and trashed = false"`, `pageSize=1000`, `fields=nextPageToken,files(id,name,mimeType,size,sha256Checksum,modifiedTime)`, `supportsAllDrives=true`, `includeItemsFromAllDrives=true`), downloads `manifest.json`, and saves a catalog. Refresh refuses: a file not in the manifest or the other way round, two files with the same name in one folder (Drive allows it; sync conflicts make `(1)` copies), or a size or sha256 in Drive that does not match the manifest.
- **Before reading a file**, a job calls `files.get?fields=size,sha256Checksum,modifiedTime,trashed` and checks it against the catalog. If it changed, the job stops and asks a Manager to refresh. Drive's own sha256 means the app does not hash the stream itself.
- **Errors and retries.** Drive answers 403 for several reasons; the client reads `error.errors[0].reason`: `userRateLimitExceeded`, `rateLimitExceeded`, 429 and 5xx retry with exponential backoff and jitter; `downloadQuotaExceeded` and `cannotDownloadAbusiveFile` fail with their own plain message (the app never sets `acknowledgeAbuse`); `notFound` / `forbidden` say the folder is no longer shared. A broken download resumes with `Range: bytes=<offset of the last full line>-` if `modifiedTime` has not changed.
- The stream is aborted (`AbortController`) the moment the job has what it needs, so most imports read only the top of each file.
- Nothing is written to the VPS disk except the candidates and the leads that end up imported.

## 4. Data model (additive, new tables only)

```
lead_library_config      one row: drive_folder_id, service_account_email, key_secret (encrypted),
                         connected_at, connected_by, last_refresh_at, last_error
lead_library_files       one row per CSV: drive_file_id, service, file_name, country, has_contact,
                         part, rows, bytes, sha256, counts_json (quality x priority), drive_modified_at
lead_library_jobs        one row per import: project_id (FK), started_by (account id), status
                         (FINDING, READY, ADDING, DONE, FAILED, CANCELLED, EXPIRED), filters_json,
                         target, include_overlaps, counters (scanned, matched, already_in_project,
                         in_other_projects, blocked_contacts, added, skipped, ambiguous, failed),
                         last_error, timestamps.
                         Partial unique indexes: one active (FINDING/READY/ADDING) job per project,
                         and one per starter.
lead_library_candidates  job_id (FK, ON DELETE CASCADE), seq, company_id, kind (fresh | overlap),
                         overlap_project_ids, row_json (mapped fields only). Deleted when the job ends.
lead_library_ledger      project_id (FK), company_id, lead_id (FK, ON DELETE SET NULL), job_id,
                         added_at. UNIQUE(project_id, company_id). Index on company_id.
lead_library_usage       account_id, day (workspace time zone), companies_added. The daily cap counts
                         from here, so deleting leads does not give a BDA more quota.
lead_library_cursors     project_id (FK), service, drive_file_id, filter_sig, byte_offset, rows_read,
                         drive_modified_at, updated_at. UNIQUE(project_id, service, drive_file_id,
                         filter_sig). Where the last import of this service into this project
                         stopped in each file (5.2).
contact_find_tasks       project_id (FK), lead_id (FK, ON DELETE CASCADE), status (QUEUED, READING,
                         FOUND, NOT_FOUND, NEEDS_AI, FAILED), pages_read, found_json (value + page URL
                         per item), attempts, timestamps. The Find contact lane (5.6).
```

New columns on `leads` (additive): `company_email`, `company_phone`, `company_linkedin`, `address`, `contact_status` ('' | 'FINDING' | 'NOT_FOUND' | 'NEEDS_AI'). The four contact columns get the same treatment as `contact_email` / `contact_phone`: hidden by `server/gate.ts` while the stage is locked (with "on file" flags), cleared by contact erasure, checked by `checkEmail` / `checkPhone`, shown in the lead's contact panel, and covered by field history and the workspace export projection.

All tables are ordinary rowid tables with a project foreign key where they belong to a project, so `server/project-delete.ts` finds and removes them the way it already finds descendants.

- **Workspace export:** all six tables are registered in `server/export-projections.ts`. `lead_library_config` (credentials), `lead_library_candidates` and `lead_library_usage` are omitted. `lead_library_files` and `lead_library_jobs` are omitted in v1. `lead_library_ledger` is exported (company IDs and lead IDs only). Without this, `assertExportCoverage` stops every export.
- **Lead deleted:** the ledger row stays with `lead_id` NULL. The company is then skipped as "deleted from this project before" and counted. A Manager can tick "include companies deleted before" to bring them back.
- **Leads merged:** the merge (`server/duplicates.ts`) moves ledger rows to the surviving lead, so both company IDs stay known.

## 5. The import flow

### 5.1 Lead Library page

A new page under Leads, **Lead Library**, open to Managers and BDAs. It has the standard collapsed "How this page works" panel, and each action has an info icon.

1. **Project**: only projects the person is a member of (Managers: all active projects).
2. **Service**: a dropdown with the 9 services; one per import. Next to it: "Imported into this project so far: 3,000, last on 19 Dec. This import continues from there."
3. **Countries**: one or more, from the catalog, each with its count and how many are left for this project.
4. **Contact**: "With a contact" (default), "No contact, but has a website (goes to Find contact)", or both. Companies with neither a contact nor a website are not offered in v1.
5. **Lead quality**: checkboxes for levels 1–5 (default: 1–4).
6. **Priority**: A/B/C checkboxes (default: all).
7. Optional text filters: city, industry or category contains.
8. **How many**: 1–5,000 (default 1,000).
9. **Companies already in another project**: "Leave them out" (default) or "Include them". This can still be changed on the result screen.
10. **Lane / channel / assign to**: as the file import, through `resolveImportAssign`. BDAs do not get the assign choices (including "assign evenly"), the same as the file import today; their imports follow the project's automatic assignment rules.

The page shows "about N companies match" from the manifest counts. Text filters can only be judged by reading the files, so the page says so.

### 5.2 Find step (background job, no AI)

- **Spread across countries.** The target is shared out between the chosen countries (smallest first). If a country has fewer matches than its share, the rest moves to the next country. Each file is read from the top, which after sorting is its best rows, so no file is read twice.
- **Continue where the last import stopped.** For each file, the job looks up `lead_library_cursors` for this project, service and filter set. If one exists and the file has not changed in Drive (`modifiedTime`), the download starts at that byte offset with a `Range` request, so rows already read are not downloaded again. When the import ends, the cursor moves to the last row it used. So importing 1,000 today and 1,000 tomorrow gives the next 1,000, in quality order. The ledger still guards against repeats.
  - A different filter set (for example adding quality 5) has its own cursor and starts from the top, because rows passed over earlier may match now. The ledger skips the ones already imported.
  - If a file changed in Drive (re-uploaded), its cursors are dropped and it starts from the top; the ledger again skips what is already in.
- Each file is streamed and parsed with `csv-parse` in streaming mode, with a cap on record size. A broken line is skipped and counted; a file that cannot be parsed at all fails the job.
- Each matching row is checked against:
  1. this job's company IDs, names and domains (no repeats inside one import),
  2. `lead_library_ledger` for this project (already imported, or deleted before),
  3. the existing `findDuplicate()` rules: same name key, website domain or import alias already in the project, archived leads included. A row that matches more than one lead is counted as **ambiguous** and left out, rather than throwing,
  4. other projects: `lead_library_ledger` by company ID plus `findCrossProjectDomains()` by website, in batches of 300. Both use the same visibility rule: a BDA only learns about projects they belong to. Projects they cannot see are counted, never named.
- Fresh rows and overlap rows are kept **separately**, each up to the target. So switching "Include them" on the result screen needs no new search.
- Rows whose contact email is on the bounce or opt-out list are imported as companies, but counted as "contact on the do-not-email list". The existing outreach guards keep blocking them; the import never clears a block.
- Progress (files read, rows scanned, matches) is saved every 5,000 rows. The scan yields to the event loop every 2,000 rows.

### 5.3 Result screen (READY)

- A summary, for example: "Found 1,000 new companies (quality 1: 120, 2: 340, 3: 540). 240 were already in this project. 3 matched more than one lead and were left out. 85 are in other projects: Project A 60, 25 in projects you are not part of. 12 contacts are on the do-not-email list."
- **Overlap detail:** for overlaps in projects the person can see, the stage is shown, and companies that are Won, in active sales, or opted out are marked and left out even if "Include them" is on, unless a Manager ticks them one by one.
- A **preview** of the first 20 companies (name, country, city, industry, quality, priority, contact title), so a wrong text filter is caught before 5,000 rows are added.
- The **qualification cost** estimate for these leads at the project's current qualification model (see section 6).
- **Add** or **Cancel**. A READY job not added within 24 hours becomes EXPIRED and its candidates are deleted.

### 5.4 Add step

- `importLeads()` gets one small change: it returns an outcome per input row (input index → created lead ID, matched lead ID, or skipped and why). Today it returns only the created IDs, so a skipped middle row cannot be tied to its company reliably.
- Add runs in chunks of 500. Each chunk is **one outer transaction**: the `importLeads()` call (its own transaction becomes a savepoint), the ledger rows, the usage counter and the job counters. A crash leaves only whole chunks; starting again skips them through the ledger.
- Before each chunk the server checks again: the starter's account is active and still has the role, still a member of the project, the project is not archived, the assignee is still valid, and the ledger and strict duplicate checks (another import or a person may have added the same company meanwhile).
- Apollo index matching (`matchApolloForLead`) is **off** for library imports: the library row already carries its best contact, and the Apollo index could attach up to 25 more contacts unasked.
- Field mapping (only fields the lead and contact already have):

| Library column | Lead field |
|---|---|
| company_name | name |
| website, or domain if website is empty (normalized to a URL before the checks) | website |
| country, city | country, city |
| industry, or category if industry is empty | industry |
| size | employee_count (text is accepted) |
| contact_name | contact_name |
| contact_title | contact_role |
| contact_email | contact_email, through `checkEmail` |
| contact_phone, or contact_mobile if empty | contact_phone, through `checkPhone` |
| contact_linkedin | the named contact's `profile_url` |
| lead_quality, priority, sources, region, revenue, founded | the lead's list data (business facts only, shown and filterable) |
| company_email, company_phone, company_linkedin, address | the new lead columns of the same names (section 4), hidden on locked leads |

- **Why new columns and not notes:** `server/gate.ts` hides contact email and phone when a lead's stage is locked, and contact erasure clears those fields. Text in notes or list data is neither hidden nor erased, so contact data never goes there.
- `lead_quality` and `priority` go into list data as short codes (`Q2`, `B`), so the leads list can filter "quality 1 only" before anyone spends money on qualification.
- Intake is recorded as channel `database`, list name `Lead Library · <service>`. Field history, the Assigned stage step and automatic assignment rules work as for a file import.
- **One notice per job, not per chunk.** The project notice, the assignment notices (one per assignee with their count) and the audit line are sent once when the job ends, including when it ends early. The audit line holds counts only: "furqan added 1,000 companies from Lead Library (Website Development: UAE, India; quality 1–4) to Project X; 240 already in project; 85 in other projects left out." Never a company, person, email or phone.

### 5.5 Limits

- One active library job per project and one per person (database indexes, so two clicks cannot race).
- A BDA daily cap: a number field in Settings → Lead Library ("Companies a BDA can import per day"), default 5,000, Managers only can change it, counted in `lead_library_usage`, day in the workspace time zone. The import page shows a BDA "2,000 of 5,000 left today" and stops the target at what is left. Managers have no cap.
- The Find step has its own rate limit (for example 10 starts per person per hour), separate from the file-import limits.
- On app start, any job left in FINDING or ADDING is marked FAILED with the totals committed so far ("The app restarted. Start the import again; companies already added will be skipped."). Library jobs are never resumed automatically, unlike qualification jobs.

### 5.6 Find contact lane (companies with a website but no contact)

What the data looks like: in the UK Website Development "no contact" file, 89% of companies have no website, no email and no phone (only a name), and 11% have a website. Only that second group can be helped cheaply, so only they are imported.

Steps, cheapest first:

1. **Import.** They are added like any other library company, with `contact_status = FINDING` and a `contact_find_tasks` row. They show in a **Find contact** tab of the project's leads, not in the normal "ready to qualify" view.
2. **Read the website (no AI, no cost beyond bandwidth).** A background worker uses the existing `readSite()` from `server/crawl.ts` (robots.txt respected, existing page limits and pinned network rules). It reads the home page and the pages the crawler already classes as contact, about, team and imprint/legal, at most 6 pages per site.
3. **Pull contacts with patterns.**
   - Emails: `mailto:` links, plain addresses, and common hiding like `name [at] domain [dot] com`. An email is kept only if its domain is the company's own domain or a known mail provider listed next to it; image-file names, `example.com`, and addresses inside scripts are dropped.
   - Phones: `tel:` links first, then numbers near words like phone, tel, call, mobile, WhatsApp, checked with `checkPhone` against the company's country.
   - LinkedIn: links to `linkedin.com/company/...` and `linkedin.com/in/...`.
   - Named people: on team/about pages, a name next to a title like CEO, founder, director, owner, manager. Only kept when the name and the title are in the same block; otherwise just the company email and phone are filled.
   - Every value is stored with the page it came from, and shown as "from website: /contact".
4. **Result.**
   - Found an email or phone → filled into the company contact fields (or the named contact), `contact_status` cleared; the lead moves to the normal view and can be qualified.
   - Nothing found, or the site is down, parked, or blocks robots → `contact_status = NEEDS_AI`, with the reason ("no email or phone on 5 pages", "site not reachable").
5. **AI research, only when asked.** A Manager or BDA can select NEEDS_AI leads and run the existing website enrichment (`server/enrich.ts`), which only keeps a value if the model quotes the page sentence that contains it. This costs money, so it goes through the same estimate, emailed code and monthly limit as qualification. **Before building this step, its cost per lead will be measured and brought for approval**, per the AI cost rule.

Limits: the worker reads a set number of sites at a time (for example 4) and a set number per hour, so it neither floods sites nor slows the app. A site is never read twice within 30 days (existing crawl cache).

Other ideas, for later, each with a cost to approve first:
- **Google Places lookup** for companies with no website and no contact: `server/google-places.ts` already exists and can return a phone and website for a business name plus city. Google charges per lookup, so it would be an opt-in, priced step. This is the only cheap way to reach the 89% with only a name.
- **Common mailbox guess**: for a domain with no email found, offer `info@` / `contact@` / `sales@` only after an MX check shows the domain takes mail, marked clearly as "guessed, not seen on the site". Off by default, because guessed addresses bounce and hurt the sending reputation.
- **The other 123M library contacts** (phase 8) may already hold a person for some of these companies; that lookup comes before any paid step.

## 6. Qualification and sales (existing, no new AI)

- The import itself makes **no AI call**. The file import's AI quick screen and Apollo matching are not used.
- Each import gets a filter in the leads list: "Lead Library import of 19 Dec (1,000)", from the ledger's job ID. (The existing "lists" picker groups by list name, so two imports of the same service would mix there.)
- From that filter the person uses the existing **Run analysis** with the emailed code, the monthly cost limit and the per-task model. A bulk run is capped at the existing limits: at most 500 leads per run, and BDAs at their lower batch and hourly limits (`shared/qualification-jobs.ts`, `server/qualification-limits.ts`). So 5,000 leads is several runs. Filtering to quality 1–2 first is the cheap way.
- Cost to know: sandbox runs on 19 Dec used about 15,300 input and 3,200 output tokens per lead. On gpt-6-luna ($0.10 / $0.50 per 1M) that is about $0.003 per lead: **about $3 per 1,000 leads, about $15 for 5,000**. The sandbox monthly limit is $20.
- Qualified leads move to sales through the existing stages and handoff. Nothing changes there.

## 7. Security and privacy

- Drive scope is read-only; the service account sees only the shared folder. Fixed Google endpoints, pinned DNS, no redirects.
- The key is encrypted at rest, never returned by any API and never exported. Only Managers can set or remove it.
- Logs and the audit log hold counts, file names and job IDs, never a company, person, email or phone.
- Candidates are deleted when the job ends or expires. A daily sweep deletes any left over after 24 hours.
- Project privacy: a BDA never sees the name, stage or contents of a project they are not in, in counts, overlaps or previews.
- Contact privacy: only fields that obey the stage lock and erasure are filled (5.4).
- Rows only reach AI providers through the existing qualification, the same as any other lead.
- BDAs can only import into projects they belong to. The server checks membership on start and before every chunk.

## 8. Performance and disk

- Streaming keeps memory flat: one row at a time plus the candidates (at most 2 × 5,000 rows of mapped fields, a few MB).
- Because files are sorted and the stream stops at the target, a typical import reads only the top part of a few files. A worst case (rare text filter across all 8 USA files of one service, about 2.5 GB) takes a few minutes. Speeds to measure in testing: Drive download from the VPS, CSV parsing rate in Node, event-loop delay during a scan, and SQLite growth from candidates.
- Repeat imports with the same filters read from the top again and skip what is in the ledger. At this size that is fine; if it gets slow, a later version can remember where each file was left.
- VPS disk: candidates are temporary; imported leads are about 1–2 KB each (5,000 leads is under 10 MB).

## 9. Failure handling

| Situation | What happens |
|---|---|
| Key revoked, folder unshared | FAILED: "The Lead Library can no longer be read: the folder is not shared with the service account." Nothing was added in the find step |
| Drive rate limit, 429, 5xx, dropped connection | Retried with backoff; a dropped download resumes from the last full line |
| Drive download quota reached | FAILED with that reason: "Google has limited downloads of this file for now. Try again later." |
| A file changed in Drive since the last refresh | The job stops before reading it and asks a Manager to refresh |
| App restart during FINDING or ADDING | FAILED with what was committed; starting again skips added companies |
| A broken line | Skipped and counted. A file that cannot be parsed fails the job |
| Starter loses access mid-job | The job stops before the next chunk: "You no longer have access to this project." |

## 10. Build order

| Phase | Work | Tests |
|---|---|---|
| 1 | `scripts/lead-library-prep.py` (sort, manifest, header check) and the upload guide. Local only | Counts equal the README; sorted order; header check fails on a bad file |
| 2 | Pinned streaming helper in `server/network.ts`; Drive client (JWT, token cache, list, metadata, stream, retries, Range resume); Settings → Lead Library (key, folder ID, Connect, Refresh, catalog) | Fake Drive server: retries, 403 reasons, resume, changed file, duplicate names, trashed files; key never in responses, logs or exports |
| 3 | Schema and export registration; Find job with filters, country spread, dedupe, overlap visibility, do-not-email count | Synthetic CSVs: filters, spread, target stop, ambiguous match, collisions across chunk edges (rows 500/501), inaccessible project matched only by company ID, fresh and upgraded database exports |
| 4 | `importLeads` per-row outcomes; Add step with outer transaction, rechecks, usage counter, one notice per job; ledger on delete and merge; project delete | Skipped middle row maps right; forced ledger failure rolls back the chunk; re-run idempotent; revoked access mid-job; delete during Find; merge keeps both company IDs; opt-out and bounce survive re-import; locked stage and erasure leave nothing behind |
| 5 | Lead Library page (service dropdown, "continues from" line, daily-left line), progress, result screen with preview and cost, leads filter per import; cursors | UI tests; Sales refused; BDA only own projects, no assign choices, daily cap from the number field; same service twice gives the next rows; changed file resets cursors; different filters use their own cursor |
| 6 | New lead contact columns (company email, phone, LinkedIn, address) with lock, erase, history, export | Locked stage hides all four with "on file" flags; erasure clears them; export projection |
| 7 | Find contact lane: worker, pattern extraction, NEEDS_AI flag, Find contact tab. AI research button only after its cost is approved | Synthetic HTML pages: mailto, hidden emails, tel links, phones by country, false positives dropped (image names, scripts, example.com); robots.txt respected; site down marks NEEDS_AI |
| 8 | Extra contacts from the other 123M (design to be confirmed once the files are on Drive: companion files per company file, in the same sorted order, so they can be read in step) | - |
| 9 | Guide book (team user guide and sandbox test guide) and the page help text | - |

Each phase is reviewed by Claude and Codex separately. No real library rows are used in tests or sent to agents: tests use synthetic CSVs with the same header.

## 11. Google Cloud setup (for the owner)

About 15 minutes of clicks, plus the upload, which takes several hours for 12.9 GB.

1. Check Google Drive free space (drive.google.com → Storage). Uploading everything is about 70 GB or more, so you need a Google One plan of 100 GB, or 200 GB to leave room.
2. Go to `console.cloud.google.com` with that Google account. Create a project, for example "IMT Lead Library". A personal account needs **no billing** and **no OAuth consent screen** for this.
3. **APIs & Services → Library**: enable **Google Drive API**.
4. **IAM & Admin → Service Accounts → Create service account**. Name it `imt-lead-library`. Skip the optional role and user steps.
5. Open the new account → **Keys → Add key → Create new key → JSON**. A `.json` file downloads. Keep it private: anyone with it can read the shared folder.
6. Copy the service account's email (`imt-lead-library@<project>.iam.gserviceaccount.com`).
7. Upload the prepared copy (section 3.1, I will run the prep script) into one Drive folder named `Lead Library`, with **Google Drive for desktop**. In Drive settings, make sure "Convert uploads to Google Docs format" is **off**. Upload `manifest.json` **last**, after every CSV has finished syncing.
8. Right-click `Lead Library` → **Share** → paste the service account email → **Viewer** → untick "Notify people" → Share.
9. Open the folder and copy its ID from the address bar (the part after `/folders/`).
10. In IMT: **Settings → Lead Library** → paste the JSON key and the folder ID → **Connect**. The page shows the file count and total companies when it works.
11. Delete the downloaded `.json` from Downloads and empty the Recycle Bin once it is saved in IMT.

If the company later moves to Google Workspace: new Workspace organizations block service account key creation by default (`iam.disableServiceAccountKeyCreation`). An admin must allow it for this project, and a Shared Drive can replace the personal folder (the client already sends the Shared Drive flags).

## 12. Owner's answers (19 Dec)

1. BDA daily cap: 5,000 a day, as a number field with 5,000 as the default. One service per import from a dropdown; importing the same service again continues with the next rows (5.1, 5.2, 5.5).
2. Companies without a contact: those with a website go to the Find contact lane (website read and patterns first, AI only for what is not found); the others are not imported in v1 (5.6).
3. Company email, phone, LinkedIn and address: imported, hidden on locked leads (4, 5.4).
4. More contacts: everything goes to Drive; the app reads the extra contacts in phase 8.
5. Same folder for sandbox and production, separate service account keys.

Still open: whether to add the Google Places lookup and the guessed-mailbox option (5.6) later, once their cost is known.

## 13. What the reviews changed (v1 → v2)

| Found by | Issue | Change |
|---|---|---|
| Codex | `importLeads` returns only created IDs, so skipped rows cannot be tied to company IDs | Per-row outcomes, one outer transaction per chunk (5.4) |
| Codex | Company email and phone in notes would escape the stage lock and erasure | Not imported in v1 (5.4) |
| Codex | New tables would stop every workspace export | Register all tables, omit credentials and candidates (4) |
| Codex | Raw `fetch` breaks the DNS-pinning rule; the network helpers buffer only 1 MB | New pinned streaming helper, fixed endpoints (3.3) |
| Codex + agy | Overlap counts named projects a BDA cannot see; turning on "Include them" after Find could not restore discarded rows | Same visibility rule for all overlap checks; fresh and overlap kept apart (5.2) |
| Codex | Ambiguous duplicates throw; collisions across chunk edges | Counted as ambiguous; rechecked per chunk; tests at rows 500/501 (5.2, 5.4) |
| Codex | BDAs cannot use assign choices; access can be lost mid-job | No assign choices for BDAs; rechecks before each chunk (5.1, 5.4) |
| Codex | Restart, expiry, per-person limit and quota from deletable ledger rows | FAILED on start, EXPIRED after 24 h, per-starter index, usage table (4, 5.5) |
| Codex | 10 chunks would send 10 notices | One notice per job (5.4) |
| Codex | Apollo index would attach up to 25 contacts | Off for library imports (5.4) |
| Codex | Bounces and opt-outs | Counted, never cleared (5.2) |
| Codex | The lists picker mixes imports of the same service; qualification is capped at 500 per run | Per-import filter; several runs (6) |
| agy | 15 GB free Drive storage | Check space first (3.2, 11) |
| agy | Unsorted files: stopping at the target picks low-quality rows; the first country takes everything | Sort in prep; spread the target across countries (3.1, 5.2) |
| agy | Trashed files, duplicate names, Shared Drive flags, metadata before reading | Exact `files.list` query and checks (3.3) |
| agy | Drive 403 reasons, backoff, token refresh, clock skew, resume | Section 3.3 and 9 |
| agy | No preview; Won and active-sales overlaps; quality only in notes | Preview of 20, Won/sales marked, quality in list data (5.3, 5.4) |
| agy | Workspace org policy blocks key creation | Note in 11 |
