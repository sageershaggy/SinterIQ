# Innovista Marketing Tool (IMT)

A project-based workspace for lead generation, company DNA and evidence-led qualification, branded outreach, Sales hand-offs and deals across three roles (Manager, BDA, Sales).

Every screen has a collapsed **How this page works** panel. Expand it for guidance and role notes where available. Hover over, focus or tap an action’s info icon for a short tip.

## Start locally

Requires Node.js 22.16+ and npm. Node.js 24 is also supported.

```sh
npm install
npm run dev
```

Open [the sign-in page](http://localhost:3000). The public screen always shows username and password login. The app listens only on `127.0.0.1` by default. Default passwords and sessions from the previous system no longer work.

For a fresh installation, start the app once, then run `npm run admin:init` in another terminal on the server computer. This creates the initial `admin` account with a unique random password displayed once in that terminal. It refuses to replace existing accounts. Optional username and display name: `npm run admin:init -- your-username "Your Name"`. Account provisioning is separate from the login screen; additional accounts are created by an administrator inside **Workspace settings**.

Configure Gemini or a public HTTPS OpenAI-compatible provider in **Workspace settings**, or copy `.env.example` to `.env.local` and configure the server environment. AI keys are never included in the browser bundle.

### First run with team access

After signing in as an administrator, open **Workspace settings** and complete these steps:

1. **System email** — Enter the **SMTP host**, **Port**, **Username**, **Password**, **From name** and **From address**, click **Save**, then use **Send test email** to verify delivery. System email sends account links, Monday summaries and bulk AI verification codes. Lead outreach uses each project's own **Mailbox**.
2. **Sign-up domains** — Review the allowed self-sign-up domains (`signup_domains`, seeded with `zengineering.in` and `innovista.com`). Add or remove domains so only your organisation's addresses can create their own accounts. Self-sign-up creates a new account only once a Manager can sign in and System email is configured. Anyone who tried earlier can sign up again after setup.
3. **Research team → Edit email** — Set an email address on any existing account that does not have one so password reset links and email sign-in work for it.
4. **Research team → Make member** — Demote any existing **Administrator** account that should be a **Researcher**, then use **Projects** to assign only the projects they should reach.
5. **Research team → Invite member** — Invite the rest of the team and assign their projects (or use **Copy link** if **System email** is not ready yet). People who self-sign up appear under **Waiting for a project** until an administrator assigns them via **Projects**.

## Research workflow

1. As an administrator, open **Workspace settings → Workspace administration → Create research project** and enter its business website and research objective.
2. **Build the training library** using PDF, DOCX, Markdown, text, written notes and captured public website pages. Open a source to inspect the extracted text or download the original document.
3. **Analyze training** to generate a proposed rubric. Review the business context, positive criteria, exclusions, service categories and open questions. Save the draft, resolve open questions and choose **Approve & publish**.
4. **Add or import leads** into that project. CSV, TSV, JSON and XLSX support company, website, location, industry, contact and notes fields. Any other column — an event, a booth, a funding round — is kept with the lead as **your list data** (see below). Import up to 5,000 rows / 4 MB; only the name is required. The file is checked before anything is saved: invalid rows and unusable websites are reported, and companies already in the project are matched (within the project only) so you can skip or update them. Optionally quick-screen the rows first (see below), then import the groups you choose.
5. **Qualify leads** individually or review the estimated tokens, price and remaining budget before starting a batch. For two or more companies, enter the six-digit code sent to your account email within ten minutes. Managers can change this default in **Settings → Qualification**. The server continues after you close the tab. Use **Analysis running** to follow progress or stop after the current company. The app captures the lead website and up to two relevant internal links, evaluates every training rule, and stores the evidence and result. **Research missing details** carries on into qualification when the lead has no current result, reusing that research rather than repeating it.
6. **Review the reasoning** and source excerpts. Record a human decision with written reasoning. Export the project's qualification results as CSV when needed.

**Quick screen on import.** When the project's current training is published and an AI provider is configured, **Quick-screen rows against the training before importing** is on by default. It is a cheap skim of each row's own data (name, website address, industry, location, size, contact role, notes and the list's other columns) against the published rules, 40 rows per request with progress and a **Stop** button; it opens no websites and leaves the contact's name, email and phone out. Rows land in **Passes**, **Not enough information**, **Rejected** (each with a one-line reason) and **Already in this project** (never sent to the AI). Passes are imported by default; tick **Not enough information**, **Not screened** (rows a stop left behind) or **Also import rejected rows** to include them. Rejected rows are never stored: **Download rejected rows (CSV)** returns them with their original columns, the verdict and the reason, so they can be fixed and uploaded in the next batch. The screen is advisory; **Qualify imported leads** then starts the detailed, evidence-backed qualification on exactly the new leads. Screening has its own limit of 150 requests per 15 minutes per person, one full 5,000-row file, so it never uses up the qualification budget. API callers can still import a file in one step with `POST /api/projects/:projectId/leads/import`.

**Your list data.** The import keeps the columns that are not lead fields — an exhibitor list's event and stand, a funding export's round and date — with each lead, labelled from the header (`funding_round` and "Funding Round" are both **Funding round**): up to 25 columns, 300 characters each and 4,000 in all. It never keeps personal details: a column whose header names a person or a way to reach one (email, phone, mobile, fax, LinkedIn, contact, first or last name…) is left out, and so is any value holding an email address, a phone-like run of digits or a LinkedIn profile link (a bare long number such as `12500000` reads like a phone number, so write amounts with separators or a currency, as in `$12,500,000`). The lead page shows it in the Company card under **From your lead list — Provided by you, not checked on the web**. Only an import writes it: the lead form neither shows nor clears it, and updating a duplicate merges it (a new value replaces the same column, and the lead is marked for requalification). Qualification cites it as **Your lead list**, a source of its own: it can show a rule about exactly the facts it states, such as exhibiting at an event or having raised a round, but it is never mistaken for a page read on the web.

Fit scores are computed from the proportion of positive criteria that match with a retrieved web source or your list data. Confirmed exclusions set the fit score to zero. Qualified starts at 70. Scores of 50–69 need client review and lower scores mean Not a fit. Missing or disputed evidence can require review. Managers can mark criteria required in Training. A failed or unverified required rule prevents a Qualified recommendation. A conflicting new check pauses outreach and keeps the current stage. A Manager or the owning BDA can keep the company qualified or move it back for review or to Not a fit. Research searches the web for a missing website through OpenRouter's web plugin when an OpenRouter key is set up (Settings → Fast decisions → Use web search in research), and reads up to seven of the company's about, services, products, industries, careers, news, case-study and contact pages besides the home page. Changing training or lead context marks earlier results for requalification; previous analyses and human reviews remain available.

**Service categories.** A project that sells several services (website development, app development, AI engineering, marketing support…) lists them in the training's **Service categories**, one per line as `Name: what a good fit looks like`. Train AI proposes them from the library — a criteria document usually describes one — and none when the library describes a single offer; they are published with the version like the rules. Beside the fit score, qualification then rates the lead a **good fit**, **possible fit** or **no need shown** for every category, each with a one-line reason and its sources. A good or possible fit needs website evidence or your list data, exactly as a met rule does; a category the AI skipped reads "Not assessed", and a lead that meets an exclusion keeps no service fit. The lead list shows the good (solid) and possible (outline) services in a **Service fit** column, the Filters panel offers a **Service fit** filter over current results, and the CSV export carries a `service_fit` column. The fit score and decision do not change.

**Conflicting details.** When the company's own website states a different city, country, industry or company size than the lead record, the analysis says so in its summary ("The record says Arverne; the company's website gives Brooklyn, NY") and the lead page shows **Website says: …** beside that detail, with the page and the sentence. A conflict is only shown when that sentence really is on the page the analysis read and contains the value. Nothing changes on its own: **Use website value** saves it as an ordinary edit — refused if someone has changed the lead or that detail since — keeps the sentence and page as the value's source, and marks the earlier result for requalification ("Saved. Requalify to use it."). Research still only ever fills blank fields.

While some leads carry results from earlier training, Lead research and the Training page say how many and offer **Requalify N leads** to administrators. The job runs on the server, one lead at a time, on the live training version: the leads needing requalification, those plus leads never analysed, or every lead in the project (for after the rules themselves change). Everyone on the project sees its progress; the person who started it or an administrator can **Stop qualification** at any time. It skips leads that are already current, stops by itself if the training changes, and posts a summary of qualified, not-a-target and needs-review results to the project updates. A restart resumes it. Project members can also queue an explicit list of their leads (`POST /api/projects/:projectId/qualification-jobs` with `scope: "ids"`), up to 500, subject to the BDA limit.

**Settings > Qualification** lets Managers set the BDA batch size (10 by default), the rolling hourly limit on single-company checks (30 per BDA by default) and an optional monthly USD limit for the workspace. One-company jobs count as single checks. The UTC month follows **AI cost** for qualification, including failed checks with recorded usage. Companies in progress can finish even if that takes spending over the limit. Unpriced usage counts tokens only. Set model prices under **Settings > AI cost**.

Training here means approved project context and qualification rules supplied to the AI, not model fine-tuning. No fabricated demo results are used in the live app. Calling assignments, append-only call logs, email outreach and Sales deals accompany qualification; commissions, orders and payments remain outside the product.

## Email funnels and responses

1. Every project has its own mailbox; there is no workspace mailbox. An administrator opens the project's **Mailbox**, chooses **Configure email** and sets the outgoing SMTP submission host, username, password/app password, sender name and address, optional Reply-to and **Copy every outreach email to**. Copies use BCC. Passwords remain encrypted on the server and are never returned to the browser. **Mailbox** appears in a project's navigation for administrators only; **Send a test** delivers to that project's own sender address, proving the setup before any lead is mailed. A project without a configured mailbox cannot send at all.
2. Open a project's **Email funnels**, create a named audience and edit up to three messages. Choose the first delay after enrollment and subsequent delays after the previous accepted message (for example 0, 3 and 7 days). Merge fields are checked before enrollment and sending.
3. Add current qualified leads in the funnel or select them in Lead research and choose **Add to funnel**. Enrollment is atomic, duplicate enrollment is skipped and a recipient can have only one active sequence.
4. Review the sequence and explicitly start it. Starting requires `INNOVISTA_ORIGIN` set to the public HTTPS app origin, plus that project's own configured mailbox and copy address. Keep the app server running and that origin reachable for unsubscribe links. Local drafts can be prepared without delivery setup.
5. The server processes at most one due message per minute per project, persists progress across restarts, and supports pause/resume. Each project paces its own queue, so a busy project never delays another's next message. There is no catch-up burst. Pausing cannot recall messages already handed to SMTP.
   Each funnel shows how many of its leads were **Enrolled → Sent → Opened → Replied → Follow-up → Bounced**, counted once per lead's sequence, with the open and reply rates of those sent. **Count opens** (on by default, switchable at any time by an administrator) adds a 1×1 image to the HTML of funnel messages; other formatted mail, and link clicks in all formatted mail, follow the project's **Email tracking** settings; the image address must reach the public `INNOVISTA_ORIGIN`, like unsubscribe links. Opens are approximate: some mail apps load images automatically, others block them, and opening your own copy with images shown counts too. The funnel list can be searched (name, audience, message subjects), filtered (status including Completed, fit-score type, audience, created date, performance) and sorted (newest, oldest, recently updated, highest reply or open rate, most enrolled).
6. Open the project's **Mailbox** for its Inbox, Outbox, Sent and your own drafts; each folder shows only that project's mail. Incoming IMAP is optional and lives under the same **Configure email**; click **Verify & sync** to verify the saved connection without sending an email. Matched replies appear on their lead and stop applicable follow-ups; unmatched mail is linked to a company in the same project before replying, never to a lead in another project. Record interest, conversion and unsubscribe requests deliberately in the lead's **Email** tab. Qualification remains unchanged. Unsubscribe links suppress further emails automatically after confirmation or an email client's one-click POST.

Every lead's **Email** button opens its saved draft or the **Support email** template. Edit it, choose another project/starter template or use the block designer, then click **Send**. Connecting email never sends saved drafts automatically. See [mailbox setup](docs/mailbox-setup.md) for incoming authentication, sync limits and provider requirements; its connection steps still describe the former workspace screen, which now lives in each project.

A reply is matched only against mail the same project sent, so a project's mailbox can never surface a reply on another project's lead. Two projects may point at one inbox, but each polls it separately and ingests its own copy of every message: both teams then see the same reply, and the incoming settings name the other projects already polling that inbox so the choice is deliberate. Prefer one address per project. If a project's IMAP connection fails, that mailbox records the error and is skipped; polling and scheduled delivery continue for every other project.

Upgrading an existing installation copies the previous workspace mailbox onto every project that already exists, so sending keeps working unchanged. If incoming mail was enabled, polling stays on for only the oldest project, which also inherits the IMAP resume point and the messages already received; the other projects get the same settings, disabled, for an administrator to confirm or repoint to their own address. The old workspace settings stay in the database untouched and unread. Review each project's mailbox after upgrading, because every project now sends under its own sender address.

Individual outreach and funnels share a maximum of three accepted or uncertain sends per recipient across the workspace, no matter which project's mailbox sends them. Opt-outs and send counts survive lead deletion and reimport. A changed lead, training version or project assignment blocks scheduled delivery pending review. Failed or interrupted SMTP attempts are never automatically retried when delivery may already have happened; inspect the mailbox before contacting again.

See [the meeting review](docs/meeting-updates.md) for the mapped requests and unresolved form/ticket integration references.

## Existing data from the previous system

First startup reads `sintertechnik.db` without modifying it and imports every company into Sintertechnik. The original company row and previous reasoning are retained as historical context. Contacts, activities, notes and research sessions are copied into immutable, project-scoped reference records. Their original fields and dates remain visible in each lead's **Existing research** section, and earlier activity appears in Research history. Orders and every original record remain in the old database.

Existing Innovista installations receive this reference restoration once on restart. It preserves current company edits, source documents, training versions and decisions. Lead revisions advance once so earlier qualifications can be refreshed with the additional context. Subsequent restarts do not duplicate the records or keep invalidating research.

Sintertechnik's overview retains its brand, product families and target applications. Its company details, product opportunities and technical observations are available as explicitly historical, unverified evidence in new qualification runs. Contact name, email and phone fields stay out of AI requests. Previous decisions never become current decisions automatically; approved training and current website evidence remain required. Other projects retain their own context.

The original qualification handbook is attached to Sintertechnik. Its official website is captured on first startup when reachable. The migrated rubric requires review and publication before qualification; old qualification statuses are not treated as results of the new training.

The active database is `data/innovista.db`. API keys use AES-256-GCM encryption with `data/.innovista-encryption-key`, unless a master key is configured in the environment. **Back up the database and its encryption key together.** Losing the key makes stored provider credentials unreadable. Use `scripts/backup.ts` below; do not copy just a live WAL-mode database file.

Legacy provider settings are migrated when possible. An encrypted legacy key needs the previous system’s own key, which is still named `.sinteriq-encryption-key` / `SINTERIQ_ENCRYPTION_KEY` because that is what exists on disk and in existing environments. If it cannot be decrypted, re-enter the provider key in settings. The original database remains unchanged.

`GET /api/health` queries the active database's initialization record. It returns HTTP 200 with `database: "connected"` when readable, or HTTP 503 with `database: "unavailable"` if that check fails. It does not expose file paths, records or raw database errors.

## Backups and restore

`data/innovista.db` and `data/.innovista-encryption-key` are the only copy of every project's research, uploaded documents, mailbox passwords and provider key. Back them up together, off this host:

```sh
npx tsx scripts/backup.ts /srv/backups/innovista             # keeps the newest 7 backups
npx tsx scripts/backup.ts /srv/backups/innovista --keep=30
```

No downtime is needed. The script asks SQLite itself for a consistent copy with `VACUUM INTO`, so that copy already contains everything sitting in `innovista.db-wal`; in WAL mode the recent commits live in that file, which is why copying `innovista.db` alone gives you a stale or entirely empty database. It then runs `PRAGMA integrity_check` on the copy and refuses to report success unless the answer is `ok`, adds the encryption key, applies the retention limit, prints exactly what it wrote and removed, and exits non-zero on any failure so a scheduler notices. Each run writes `innovista-backup-<UTC stamp>/` containing `innovista.db`, the local `.innovista-encryption-key` when present and every MP4 referenced by that snapshot under `intro-videos/`. A missing MP4 prints a warning and the rest is still backed up; after a restore IMT marks that video as failed. Retention only ever deletes directories with that name, so anything else you keep in the destination is left alone.

**Every backup set contains the key that decrypts each project's SMTP/IMAP password and the AI provider key.** Treat it as a secret: encrypt it before it leaves the host, and keep it off the volume it was taken from — a backup beside the live data does not survive losing that volume. A master key supplied through `INNOVISTA_ENCRYPTION_KEY` is deliberately not written into the backup; keep it with the deployment, because a restore cannot read a single stored password without it.

### Schedule it

This host runs Alpine, so use busybox `crond` rather than a systemd timer:

```sh
cat > /etc/periodic/daily/innovista-backup <<'SH'
#!/bin/sh
cd /app && exec npx tsx scripts/backup.ts /srv/backups/innovista --keep=14
SH
chmod +x /etc/periodic/daily/innovista-backup
rc-update add crond default && rc-service crond start
run-parts --test /etc/periodic/daily     # confirm the job is picked up
```

`/srv/backups/innovista` must be a mount that is not the app's own data volume. `crond` reports the output of anything it runs, so the non-zero exit and its message are visible; read that report after the first night instead of assuming the job works. When the app runs in a container, either run the same command inside it (`docker exec innovista npx tsx scripts/backup.ts /backups --keep=14`) or run it on the host with `INNOVISTA_DATA_DIR` pointing at the mounted volume.

### Restore

Restore into a copy, verify the copy, and only then point the app at it.

1. Stop the app, so nothing writes to the data directory while you work.
2. Take the set you want aside and decrypt it if you encrypted it: `cp -r /srv/backups/innovista/innovista-backup-20260917T010203Z /tmp/restore`.
3. Verify it before trusting it — `INNOVISTA_DATA_DIR=/tmp/restore npx tsx scripts/backup.ts /tmp/restore-check` reads the whole file, copies it and runs `integrity_check`, and fails loudly if any of that does not hold. With the `sqlite3` CLI available, `sqlite3 /tmp/restore/innovista.db 'PRAGMA integrity_check; SELECT COUNT(*) FROM leads;'` also shows you that the rows are really there.
4. Move the old data directory aside rather than writing over it: `mv data data.broken`. Keep it until the restore is proven — it may still hold newer rows in its `-wal` file.
5. Restore the `intro-videos/` folder when present with `mkdir -p data && cp -R /tmp/restore/intro-videos data/`. Restore the database and local key with `mkdir -p data && cp /tmp/restore/innovista.db /tmp/restore/.innovista-encryption-key data/`, then `chmod 700 data && chmod 600 data/.innovista-encryption-key`. Never copy a `-wal` or `-shm` file from the old directory next to a restored database: SQLite would try to replay a log belonging to a different file.
6. Start the app and check `GET /api/health` reports `database: "connected"`, then sign in and confirm a project's leads and training sources are present.
7. Prove the key matches the database: open a project's **Mailbox** and use **Send a test**. A database restored with the wrong key looks healthy but cannot decrypt a single mailbox password or provider key, and this is the only check that says so. If it fails, the research data is still fine — re-enter each project's mailbox password and the provider key in settings.

## One-time stage migration for existing installations

1. Before upgrading a workspace with leads, stop writes and make a verified backup of the database and encryption key. Run `npm run stages:dry-run -- <path-to-database-copy>` with the new code and review the stage, hand-off and brand counts.
2. Rehearse the upgrade on an isolated copy in sandbox. For each approved upgrade, set `IMT_STAGE_MIGRATION=apply` in the environment of that one Compose deployment (production or sandbox). The default is empty and startup refuses unmigrated leads.
3. Verify health, compare the migration log with the reviewed counts and check the snapshots. Remove the variable and recreate the app container. Confirm a healthy restart. If the upgrade fails after migration begins, restore the verified backup before starting the previous release.

## Operations

### Roll back intro videos

For a release before intro videos, stop IMT and run `node scripts/intro-video-rollback.mjs <data-folder>` with the newer code before starting the old release. It saves the intro videos, sender settings and rules in a private `intro-video-rollback-*.json`, retires replies using intro links and drops the three tables. MP4 files stay in place. Keep the JSON private with the backup. Running it again is safe.

### Roll back Bulk import

Stop IMT before starting an older version. Run `node scripts/bulk-import-rollback.mjs <data-folder>` with this version.
It stops open bulk jobs, saves both tables in a private `bulk-import-rollback-*.json` beside `innovista.db` and drops them.
Start the older version only after success. A repeat reports zero counts.

### Read-only smoke check

After deployment, set `SMOKE_ORIGIN` to the site origin and supply a Manager’s `SMOKE_USERNAME` and `SMOKE_PASSWORD` through the environment. Run `npm run smoke`.
The check verifies the page and security headers, signs in once and reads settings, the first active project and Assistant status. A successful run exits with 0. It exits with 1 if a check fails or no active project exists.
Assistant lock reasons and mailbox configuration counts are informational. The check never contacts providers or sends mail.

## Security and deployment

All business APIs require an authenticated server session. Passwords use salted scrypt hashes. Sessions expire after 12 hours and are revoked on logout, password changes or account deactivation. Writes require CSRF and request-verification headers. Administrator privileges are explicit roles, not inferred from names.

Researchers can access only assigned projects. Administrators manage project creation, settings and team assignments. Project-scoped queries separate research context within one organization; this is not a multi-tenant client portal. Every member can change their own password from Workspace settings.

For production:

```sh
npm run build
npm start
```

Set `INNOVISTA_ORIGIN` to the exact HTTPS origin, configure TLS at the reverse proxy, and supply `INNOVISTA_SETUP_TOKEN` for initial remote account creation. Set `HOST` explicitly if binding beyond localhost. Set `INNOVISTA_TRUST_PROXY=1` only behind one trusted reverse proxy. Production cookies require HTTPS. The app refuses production startup without an HTTPS origin.

Use OS permissions and encrypted storage/backups for company data and documents. File modes are restrictive on POSIX; on Windows, apply an ACL limiting the data directory to the server account. Only provider API keys and mailbox passwords are encrypted by the application itself. Keep data and secrets out of source control.

Website requests reject private/reserved networks, validate redirects and pin validated DNS addresses. Provider endpoints must use public HTTPS and cannot redirect requests containing credentials. AI requests have timeouts and concurrency/rate limits. Public pages only are supported; paste text when a page is blocked, requires JavaScript or needs authentication.

[The deployment runbook](docs/DEPLOYMENT.md) covers the containerized deployment: the Docker image, the isolated Compose stack, the host nginx vhost and TLS, the Jenkins pipeline, first-administrator setup and volume backups.

See [the upgrade review](docs/upgrade-review.md) for findings, remediation, migration details and operating limits. Removing the old database from tracking does not erase previous Git history or distributed copies.

## Buying signals

Open **Signals** in a project to review posts that suggest a company needs a service in the published training. Use **Add a post** to paste a public job post. Review the company, service category, date and quoted need before accepting it. **Accept** links the post to an existing lead for the company or creates one. **Accept and qualify** also runs the lead through the project's current published rules. Qualification can cite an accepted post for the need it describes and flags posts older than 90 days. Email drafts and funnels can reference a lead's newest accepted signal with `{{signal_title}}`, `{{signal_source}}` and `{{signal_date}}`.

### Capture a job post in Chrome

1. Open **Settings → Chrome extension**. Select **Open Chrome Web Store** if configured, or **Download Chrome extension** and extract the ZIP. To load the folder containing `manifest.json`, open `chrome://extensions`, enable **Developer mode** and select **Load unpacked**.
2. Open a public job post, click the extension in the Chrome toolbar and select **Send to IMT**. If prompted, sign in to IMT.
3. In **Review captured post**, choose a project, review the URL, title and text, then select **Save post**. Select **Open Signals** to see the project's inbox.

Administrators can see **Chrome capture usage** by member and project. The [Chrome Web Store guide](docs/chrome-web-store.md) covers the build and distribution.

### Pull signals automatically

Project administrators can add sources from **Signals → Sources**. Hacker News searches the latest “Who is hiring?” thread using your terms. Greenhouse, Lever and Ashby use a public job-board slug and an optional filter. Web search uses a published service category and the configured Jev/OpenRouter key. Enabled sources pull at most daily per project and source. Results enter the inbox as new signals for review.

### Qualify on website health

For web design or marketing projects, an administrator can enable **A missing or weak website is an opportunity** in **Project settings**, then republish training. A qualification can cite website-health checks for criteria in that training. The checks use the home page fetched by the server and report conditions such as HTTP, a missing mobile viewport, an older copyright date, a slow or large response, or missing social links. If a website cannot be verified or read, the check describes that run's result.

The sidebar displays the running build's version and short commit. `GET /api/health` includes the full commit and the build number and time when supplied. See the [buying signals design](docs/superpowers/specs/2026-12-06-buying-signals-design.md) for the feature and delivery details.

## Development and validation

```sh
npm run lint     # Strict TypeScript checks
npm test         # API, security, migration and document-extraction tests
npm run build    # Production frontend
npm run check    # Type check, tests and build
npm audit        # Dependency advisories
```

Tests use temporary databases and mocked AI responses, with real PDF and DOCX extraction. They never read `.env.local` or call a paid AI provider. For a disposable browser test environment, build and run `node --import tsx tests/browser-preview.ts`; its source documents clearly labeled test credentials and fixtures. This server is separate from the real data directory and uses port 3100.

A CI workflow runs checks and the dependency audit on pushes and pull requests. Runtime secrets and databases are ignored by Git. The legacy database deletion in this change is a removal from version control; its working copy is preserved.

## Code map

| Location                                     | Responsibility                                                    |
| -------------------------------------------- | ----------------------------------------------------------------- |
| `server.ts`                                  | Startup, development frontend and production static serving       |
| `server/app.ts`                              | Project, training, source, lead and review API                    |
| `server/auth.ts`                             | Accounts, passwords, sessions, CSRF and roles                     |
| `server/database.ts`                         | Schema, transactional legacy migration and audit events           |
| `server/bootstrap.ts`                        | One-time starter website capture                                  |
| `server/ai.ts`                               | Provider requests, training analysis and qualification validation |
| `server/import.ts` / `list-data-schema.ts`   | Reading lead files, column mapping and the list data rule         |
| `server/lead-import.ts` / `import-screen.ts` | Lead import checks and write, preview and the quick screen        |
| `server/training-library.ts`                 | Upload log, duplicate copies, graph view; Train AI once a project |
| `server/screen-cache.ts`                     | Quick-screen verdicts remembered per training version             |
| `server/dedupe-schema.ts`                    | Tables and columns for the two above                              |
| `server/qualification-jobs.ts`               | Server-side requalification jobs, one lead at a time per project  |
| `server/detail-conflicts.ts`                 | "Use website value" for a detail the website states differently   |
| `server/network.ts`                          | Safe public website access and source-link discovery              |
| `server/documents.ts` / `document-worker.ts` | Isolated document extraction                                      |
| `server/secrets.ts`                          | Encrypted provider-key storage                                    |
| `shared/types.ts`                            | Shared project, source, training and qualification types          |
| `src/App.tsx`                                | Project library, project overview and navigation                  |
| `src/Training.tsx`                           | Sources, training analysis, rubric editor and versions            |
| `src/Leads.tsx`                              | Lead research, import/export, evidence and review                 |
| `src/LeadImport.tsx`                         | Import dialog: preview, quick screen, chosen groups               |
| `src/Settings.tsx`                           | Provider, account and team settings                               |
| `tests/`                                     | Regression tests and disposable browser fixture                   |
| `docs/legacy/`                               | Archived documentation for the old CRM                            |
