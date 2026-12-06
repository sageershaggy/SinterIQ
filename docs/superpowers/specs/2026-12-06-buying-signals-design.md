# Buying signals, build identity and delivery pipeline — design

Date: 6 Dec 2026. Status: approved direction, pending plan review.

## Why

The Innovista team stopped using the app and now generates leads by hand (meeting recording,
6 Dec 2026; research sheet of 238 UAE leads):

- They ask Claude to find **LinkedIn job posts** for services Innovista sells (AI automation, web
  development, marketing), then email those companies by hand.
- They search Google for **small companies with no or weak websites** and pitch web design.
- They left the app because a bought Apollo export was messy (often no company name),
  qualification cost a lot of tokens, and 20-lead batches stalled midway.

This design turns those manual habits into app features, fixes the reasons they left, and adds the
delivery basics the team asked for: a visible build identity, a Jenkins job and GitHub Actions
that pass, phase-by-phase delivery into `main`, and a "New" marker on every new feature.

## Decisions already made

- **No human-mimicking LinkedIn automation.** LinkedIn's User Agreement forbids bots and scraping
  plug-ins, and imitating a human to avoid detection risks the salesperson's own account. Instead:
  a **one-click, user-driven Chrome extension** that sends the page the person is viewing.
- **A post identifies the company; contacts come from the company's own website**, exactly as
  research works today (AGENTS.md "A contact is personal data"). The poster's personal profile is
  never captured.
- **Contact enrichment providers (Apollo, Hunter, Lusha) are out of scope** until the owner decides
  on the website-only contact rule. Nothing here depends on that decision.
- **Freelance marketplaces (Upwork etc.):** signals can be saved from them, but outreach stays on
  the platform. The app never tries to find out who an anonymous client is.

## Components

### 1. Build identity
Every running instance can say exactly which build it is.
- `server/build-info.ts` reads `INNOVISTA_BUILD_SHA`, `INNOVISTA_BUILD_NUMBER`,
  `INNOVISTA_BUILD_TIME` (set as Docker build args → ENV), and falls back to `git rev-parse` in
  development, then to `"dev"`. Version comes from package.json.
- `GET /api/health` gains `build: { version, sha, number, time }`. No paths, no secrets.
- The UI shows `v2.1.0 · a1b2c3d · #142` at the foot of the sidebar (with full detail in a tooltip),
  so a bug report can name its build.
- Jenkins checks after deploy that `/api/health` reports the commit it just built. A mismatch fails
  the deploy, which rolls back.

### 2. CI/CD
- **GitHub Actions** (`.github/workflows/check.yml`, already active, **every run red since
  October** because `npm audit --audit-level=high` fails): fix the advisories (all have
  non-breaking fixes), move to actions v5 (the Node 20 deprecation warning), add a Docker build
  smoke job on pull requests that checks the image's build identity, and build and upload the
  Chrome extension zip as an artifact.
- **Jenkins** (`Jenkinsfile`): add a Verify stage (`npm ci`, lint, test) before the image build so
  a red commit is never deployed, pass build-identity args, check the deployed identity, and archive
  the extension zip.
- **Delivery by phase:** each phase is one branch `phase-N-<name>` → pull request into `main` →
  green checks → merge → Jenkins deploys `main`. Every phase leaves `main` deployable.
- Branch protection on `main` (require "Project checks") needs a repository **admin**. The
  current GitHub account has push rights only, so the repository owner enables it.

### 3. "New" marker
- `shared/whats-new.ts` is a registry: `{ id, label, since: 'YYYY-MM-DD' }` for each new
  feature. A feature counts as new for **45 days** after `since`.
- `<NewBadge feature="signals" />` in `src/ui.tsx` shows a small sparkle mark plus "New" (Lucide
  `Sparkles`), accessible as "New feature", and nothing once the window has passed. It is used
  next to nav items, buttons and settings sections for every feature in this design.

### 4. Reliability and cost (the reasons the team left)
- **AI usage per run:** `generate` reports token usage through an `onUsage` callback when the
  provider returns it. Each qualification run stores `input_tokens` and `output_tokens`, and the
  project overview shows usage for the last 30 days. This makes "it costs too many tokens" a
  number.
- **Batch stall regression test:** a test with one lead that hangs proves the batch and the server
  job carry on with the others (the October commits gave research its own budget; this pins it).
- **Messy imports:** a row with no company name but a business email takes the email domain's
  site name as a provisional company name (marked as derived), so it can be researched. Free-mail
  rows stay unnamed and are reported as such.

### 5. Buying signals (core)
A **signal** is a public post showing a company needs a service the project sells.
- Table `signals` (project-scoped): source (`linkedin`, `upwork`, `indeed`, `hn`, `greenhouse`,
  `lever`, `ashby`, `web`, `other`), url (unique per project), title, posted_at, captured_at,
  text (bounded to 20,000 characters), company_name, company_website, matched_category, quote,
  status (`NEW`, `ACCEPTED`, `DISMISSED`), lead_id, created_by.
- **Extraction** (server-side AI): from the page text, the company name, an optional website and
  the best matching published **service category**, with a quote that must really appear in the
  text (the same quote check research uses). No quote → no match. Personal details (emails, phones,
  person names) are stripped from the stored text.
- **Signals inbox** page per project: list, filter by status, source and category; **Accept**
  creates or links a lead (`findDuplicate`, then `importLeads`) and queues research and
  qualification; **Dismiss** records who and when.
- **Evidence:** a new evidence kind `job_posting`, labelled "Job posting (date)", citable for what
  the post says the company needs. Qualification can meet a criterion or rate a service category
  with it. A post older than 90 days is described to the model as stale.
- **Outreach:** merge fields `{{signal_title}}`, `{{signal_source}}` and `{{signal_date}}` resolve
  from the lead's most recent accepted signal.

### 6. Chrome extension
- `extension/`: Manifest V3, a popup with a project picker and a **Send to Innovista** button.
  On click it reads the **active tab only** (`activeTab` + `scripting`, no broad host permissions,
  no background browsing): URL, title and visible text. It never reads a profile page on its own
  initiative and never runs on a page the person didn't click on.
- **Each person creates their own token** (Workspace settings → **Chrome extension**, every
  signed-in user). **Connect extension** creates a token for the signed-in person and hands it
  straight to the installed extension: the manifest's `externally_connectable` allows messages
  only from the app's origin, so the page calls `chrome.runtime.sendMessage(<extension id>, ...)`
  and the extension's small background worker stores it. The token never appears on screen, in a
  chat or in a file. A fallback, **Copy token instead**, shows it once for manual paste into the
  extension's options.
- **Extension tokens:** stored only as a SHA-256 hash, tied to one account, scoped to
  `signals:create` and `projects:list`, and expiring after 90 days. The person sees their
  connections (created, last used) and can **Disconnect** (revoke) them. A deactivated account's
  tokens stop working at once. Requests send `Authorization: Bearer <token>` to `/api/ext/*` only.
  This is a deliberate, narrow exception to the cookie-session rule. A token reaches only the
  projects its owner can already reach, and cannot read leads, mail or settings. AGENTS.md is
  updated to record the exception.
- **Usage per member:** every extension call is logged in `extension_events` (account, project,
  outcome `saved` / `duplicate` / `refused`, source, time; no page text). Administrators get a
  read-only table per member and project for 7, 30 or 90 days: signals saved, duplicates, refused,
  accepted into leads, and how many of those leads qualified.
- **Install:** Chrome does not let a website install an extension. The extension is published
  **unlisted** on the Chrome Web Store (an **Install extension** button opens its page). Until
  then, a generic zip with no credentials in it is offered with Load-unpacked instructions. The
  manifest pins a `key` so the extension ID is the same either way.
- CORS for `/api/ext/*` allows only the `chrome-extension://<id>` origins set in
  `INNOVISTA_EXTENSION_IDS`.

### 7. Automated free sources
- Connectors share one interface, `fetch(query) → RawPost[]`: **Hacker News "Who is hiring"**
  (Algolia API), **company job boards** (Greenhouse, Lever and Ashby public APIs, for companies
  already in the project or listed by an admin), and **web search** (the existing OpenRouter
  plug-in) with queries built from the published service categories.
- An admin sets up queries per project. A pull runs at most daily per source per project, with its
  state in the database, like qualification jobs. Results land in the Signals inbox as `NEW` and
  are never auto-accepted.

### 8. Weak-website opportunity
- A project setting, **"A missing or weak website is an opportunity"**, off by default; meant for
  web design and marketing projects.
- `server/site-health.ts` scores the home page already fetched: HTTPS, a mobile viewport tag,
  copyright year age, page size and load time, and links to social profiles. It produces findings
  such as "No mobile viewport", each with the evidence.
- With the setting on: a lead with no website or a weak one is not blocked as "unreadable".
  The findings become `site_health` evidence that can meet a criterion like "needs a better
  website". With it off, behaviour is unchanged.

## Out of scope
LinkedIn automation of any kind; contact enrichment providers; WhatsApp outreach (later, with
consent rules); Reddit (needs OAuth app review); publishing the extension to the Chrome Web Store
(distributed unpacked/zip to the team first).

## Invariants this must keep
All AGENTS.md invariants, in particular: project scoping and 404 on unassigned projects; no
personal data sent to screening or search; quotes verified against fetched text; qualification
history never overwritten; nothing auto-deleted; tests never reach real providers or networks.
