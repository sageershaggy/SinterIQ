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

- The Manifest V3 popup reads the URL, title and bounded visible text of the active tab when the user
  clicks **Send to Innovista**. Chrome grants access for that click through `activeTab` and
  `scripting`. The extension opens a review tab at the one app origin set at build time.
- Pending capture data stays in Chrome's extension session storage while the user signs in if
  necessary. The top-level review tab at the configured origin can claim its own capture once
  within 15 minutes. Closing the tab clears its pending capture.
- In **Review captured post**, the user chooses a project they can reach, edits the post if
  necessary and selects **Save post**. The app submits through the ordinary same-origin Signals
  route using its authenticated session and CSRF check. The saved post is new in the Signals inbox.
- **Chrome capture usage** gives administrators a read-only view of signed-in save attempts by
  person and project over 7, 30 or 90 days. It counts saved, duplicate and refused attempts, and
  the current accepted and qualified state of posts originally saved by those attempts. The event
  stores account, project, outcome, timestamp and a signal reference where available.
- **Settings → Chrome extension** links to the unlisted Chrome Web Store listing after publishing,
  or offers the generic ZIP and **Load unpacked** steps. The packaged manifest and app bridge agree
  on the extension ID. `INNOVISTA_ORIGIN` fixes the app origin at build time, and the optional
  `INNOVISTA_EXTENSION_STORE_URL` points to the published listing.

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
