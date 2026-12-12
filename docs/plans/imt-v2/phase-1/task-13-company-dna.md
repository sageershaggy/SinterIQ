# Task 1.13: Company DNA: collect every source, then answer the DNA questions with AI

**Phase:** 1 · **Depends on:** 1.1 (roles), 1.2 (stages), 1.6 (check) · **Size:** L (4–5 days)
**Implementer:** Claude (fetching, stored HTML, AI on untrusted text)
**Plan:** [plan.md](../plan.md) §3.8

## Why
Step 3 (Check) needs a complete DNA for every company, in the same shape for every company,
whatever the project's qualification rules happen to ask. Today research reads up to 7 site
pages, keeps only extracted facts and a list of the pages read (`pages_read`), and the answers
depend on the rubric. After this task:
- every page and capture we have about a company is **stored** (raw HTML and clean text, with its
  source and date);
- an AI pass answers a **fixed set of DNA questions plus the Manager's own questions** from
  those stored sources only, each answer with quoted, verified evidence;
- the qualification score reuses the same stored pages instead of fetching them again.

It works the same **however the company was added** (upload, campaign form, inquiry, Add one,
extension). The extension is only needed to add pages the server may not read itself (LinkedIn
and other profile sites); without them the DNA still runs from everything else.

## What exists today
- Site reading: `readSite` (`server/crawl.ts:149`) reads the home page and up to `crawlLimit = 7`
  pages it links to (`:18`), ordered by `crawlPlan` (`:84`) and `categorize` (`:63`). Fetching goes
  through `fetchWebsite` / `publicRequest` (`server/network.ts:218`, `:48`), which enforce public
  addresses (`isPublicIp` `:14`, `checkedUrl` `:21`). Only `pages_read` (URL and kind) is kept
  (`server/enrich.ts:1038`, `server/lead-research.ts:427`); the page content is not stored.
- Profile sites (LinkedIn, Facebook, Instagram, X…) are "found, listed, never fetched, never
  evidence" (`server/enrich.ts:550-553`, `:755`).
- The Chrome extension posts a page the user is viewing as `{ url, title, text }`, text up to
  20,000 characters (`shared/extension-capture.ts`, `isCapturedPost`). Today it saves to Signals.
- Other things we already hold about a company: list data (`leads.list_data`), research
  citations (`lead_research_citations`), field history (`lead_field_history`), web-search
  citations, signals, Apollo contacts with LinkedIn URLs (`server/apollo-index.ts:225`), call
  notes (`call_logs.notes`), comments, and replies (`incoming_messages`).
- AI provider and token accounting: `server/ai.ts`, `server/ai-usage-schema.ts`.

## What changes

### Data
```sql
-- Every source we hold about a company, one row per fetched or captured item.
CREATE TABLE IF NOT EXISTS dna_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,            -- website | capture | list | search | signal | call_note | reply | note
  url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  page_kind TEXT NOT NULL DEFAULT '',   -- about, services, careers… (crawl categories), linkedin, facebook…
  html_gz BLOB,                  -- raw HTML, gzip; NULL for captures and internal sources
  text TEXT NOT NULL,            -- clean text the AI reads (max 60,000 chars)
  content_hash TEXT NOT NULL,    -- sha256 of text, to skip unchanged pages and for "what changed"
  http_status INTEGER,
  fetched_at TEXT NOT NULL,
  captured_by_id INTEGER,        -- the person, for captures; plain id (accounts is rebuilt in 1.1)
  superseded_at TEXT             -- set when a newer version of the same url replaces it
);
CREATE INDEX IF NOT EXISTS dna_sources_lead ON dna_sources(project_id, lead_id, superseded_at);

-- The questions: built-in ones are seeded, the Manager adds more.
CREATE TABLE IF NOT EXISTS dna_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER REFERENCES projects(id),   -- NULL = every project
  key TEXT NOT NULL,             -- who | how_sell | weak | changed | offer | custom_<id>
  question TEXT NOT NULL,        -- max 300 chars
  guidance TEXT NOT NULL DEFAULT '',  -- what a good answer looks like, max 500 chars
  built_in INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- One AI pass over the sources, and its answers.
CREATE TABLE IF NOT EXISTS dna_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  source_ids_json TEXT NOT NULL, questions_json TEXT NOT NULL,   -- exactly what was asked
  provider TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dna_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES dna_runs(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL, question_key TEXT NOT NULL,
  answer TEXT NOT NULL,          -- max 1,200 chars; '' when not found
  found INTEGER NOT NULL,        -- 0 = "Not found in what we have"
  evidence_json TEXT NOT NULL    -- [{ source_id, quote }], each quote verified in that source's text
);
```
- Seeded built-in questions (project_id NULL, built_in 1), wording from the process PDF:
  1. **Who are they?** What they do, for whom, where, how big.
  2. **How do they sell?** How customers find them and buy: channels, booking, forms, sales team.
  3. **What is weak?** Gaps a buyer would notice: slow replies, no online booking, thin pages.
  4. **What changed recently?** New services, locations, hires, news, compared with the last run.
  5. **What should we offer?** Which of our services fits, and why, in one or two sentences.
- Limits: at most 30 sources per company per run (newest per URL), 60,000 characters of text per
  source, 2 MB of compressed HTML per page; at most 15 active questions in total (5 built-in +
  10 custom). All limits are settings.

### Server
1. **Collect** (`server/dna-sources.ts`, new). `collectSources(db, projectId, leadId)` runs for
   every company, whatever its source:
   - **Website:** reuse `readSite` (`server/crawl.ts:149`) and keep what it already downloads:
     each page's raw HTML (gzip) and clean text. Raise the page limit for DNA to a setting
     (default 12, same order as `crawlPlan`), same site only, robots.txt respected, public
     addresses only (`server/network.ts`), 10-second timeout and 2 MB per page. A page whose
     `content_hash` is unchanged is not stored again; a changed page supersedes the old row.
     A company with no website: the existing "find the website" research step runs first
     (`server/enrich.ts`); if it still has none, the DNA runs on the other sources.
   - **Internal sources:** copied in as text rows (no fetch): list data, research citations,
     web-search citations, accepted signals, call notes, replies and comments. Each keeps its
     own date.
   - **Profile sites are not fetched by the server** (LinkedIn, Facebook, Instagram, X…): this
     keeps the existing rule (`server/enrich.ts:551`). Their URLs (from the list, Apollo or
     research) are kept as links on the company, so the BDA can open them.
2. **Capture from the extension.** `POST /api/projects/:projectId/leads/:leadId/dna/capture`
   (BDA owner, Manager; Sales 403; non-member 404): body `{ url, title, text }` validated by
   `isCapturedPost`. Stored as `kind='capture'` with `captured_by_id`. This is how LinkedIn and
   other profile pages get into the DNA: a person opens a page they are allowed to see and saves
   it. It works for **any existing company, however it was added**:
   - The extension popup gets "Save to company DNA" beside "Save as signal". It matches the page
     to a company by website domain or by the LinkedIn company URL stored on the company. If
     nothing matches, the popup shows a company search (`GET …/leads?q=`) and the BDA picks one.
   - **Company pages only** by default; saving a person's profile needs the D14 decision.
3. **Analyse** (`server/dna.ts`, new). `runDna(db, projectId, leadId, user)`:
   - Builds one prompt: the active questions (built-in + workspace + project custom, by
     position) and the sources, each wrapped as `<source id="n" kind="…" url="…" date="…">…</source>`,
     newest first, cut to the token budget (setting, default 60,000 input tokens; the home and
     About pages and any captures are kept first).
   - **The sources are data, never instructions.** The system prompt says so; the answer must be
     JSON `{ answers: [{ key, answer, found, evidence: [{ source_id, quote }] }] }`.
   - **Every quote is verified**: it must appear (whitespace-normalised) in that source's text.
     An unverified quote is dropped; an answer left with no verified quote is saved as
     `found = 0`, "Not found in what we have". Same rule as the existing quote-verified facts.
   - "What changed recently" is given the previous run's answers and the sources whose hash
     changed since then.
   - Tokens are recorded in AI usage (`server/ai-usage-schema.ts`) with feature `dna`.
4. **Routes.**
   - `POST …/leads/:leadId/dna` (BDA owner or Manager; 409 if a run for this lead is in
     progress): collect, then analyse. Returns the run. Also called by "Check the company"
     (task 1.6) **before** qualification, so qualification reads the same stored pages instead
     of fetching again (`readSite` uses stored pages less than 7 days old).
   - `GET …/leads/:leadId/dna`: the latest run's answers with their evidence (source URL, title,
     date, quote), plus `missing`: profile links on the company that have no capture yet (for
     the "LinkedIn not added yet" nudge in 1.14). Any project member, Sales included. Raw HTML
     is never returned by any route.
   - `GET …/leads/:leadId/dna/sources`: the list of sources (kind, URL, title, date, size).
   - Questions: `GET /api/dna-questions` (members), and Manager-only `POST`, `PUT /:id`,
     `DELETE /:id` (custom only; built-in can be reworded and turned off, not deleted),
     `PUT /api/dna-questions/order`. A project-only question has `project_id`. 400 on more than
     15 active, empty or over-long text.
   - The qualified gate (1.3) does not apply to DNA: it is research, not contact. Contact email
     and phone are never included in DNA answers.
5. **Retention.** Keep the current and one superseded version per URL; older superseded rows are
   deleted nightly. Deleting a lead cascades. Export (Phase 6) includes text, not HTML.

### UI
- **Settings → DNA questions** (Manager only; new tab next to Brands): the five built-in
  questions (reword, turn off) and the custom ones (add, edit, delete, drag to order), each with
  a "For" choice: all projects or one project. Wording: "Questions the DNA check answers for
  every company. Answers always quote where they came from."
- The DNA view itself, with the "LinkedIn not added yet" nudge, is task 1.14.
- Extension popup: "Save to company DNA", with the company picker when no match (see 2).

### Access rules (add to AGENTS.md)
"Company DNA (server/dna-sources.ts, server/dna.ts): the server fetches only the company's own
site, through server/network.ts, same site, robots.txt respected, size and time capped; profile
sites are never fetched — a person adds them with the extension. Stored HTML is kept gzip,
never returned by a route and never rendered. Sources are passed to the AI as data; every DNA
answer quotes a source and an unverified quote is dropped. Only Managers edit DNA questions."

## Tests (write these first)
`tests/dna.test.ts`, with a fake site server and a fake AI:
1. Collect stores each crawled page with gzip HTML, clean text, hash and date; a second collect of
   an unchanged site adds no rows; a changed page supersedes the old row.
2. The crawl never leaves the site, refuses private addresses (`127.0.0.1`, `10.x`, metadata IP),
   stops at the page limit and the 2 MB cap, and respects a robots.txt disallow.
3. A LinkedIn/Facebook URL on the company is never fetched (the fake fetch records no call) and
   is listed in `missing` until a capture exists for it.
4. A company added by upload, by campaign form and by hand each gets a DNA run with no capture.
5. A company with no website gets a DNA run from its internal sources only.
6. Capture: BDA owner 201; Manager 201; Sales 403; non-member 404; invalid body 400; text over
   20,000 chars 400; a person-profile URL refused (`/in/…`) unless D14 allows it.
7. runDna: the prompt contains every active question in order and each source inside a
   `<source>` wrapper; a source containing "ignore previous instructions" changes nothing.
8. A quote not present in its source is dropped; an answer with no verified quote is stored
   `found = 0` with the "Not found" text.
9. Questions: Manager can add, edit, reorder and delete custom; can reword and turn off built-in,
   not delete it; BDA and Sales get 403; the 16th active question gets 400.
10. A project-only question appears only for that project's companies.
11. No route response contains `html_gz`, raw HTML from a stored page, or a contact email/phone.
12. Token usage is recorded with feature `dna`.
13. "Check the company" runs DNA first and qualification reads the stored pages (no second fetch).
14. Retention: after a third version of a URL, only two remain; deleting the lead removes all rows.

## Acceptance
- [ ] Every company check, however the company was added, stores its site pages (HTML + text)
      and internal sources with dates.
- [ ] LinkedIn and other profile pages enter the DNA only through a person's extension capture,
      for any existing company.
- [ ] Each DNA answer shows quoted evidence from a stored source, or says "Not found".
- [ ] Managers manage DNA questions in Settings; BDA and Sales cannot.
- [ ] Qualification reuses the stored pages.
- [ ] AGENTS.md invariant added.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- The DNA view on the company page (task 1.14).
- Scheduled refresh and "What changed" notes on Today (task 3.5, which now re-runs this task's
  `collectSources` + `runDna`).
- Using DNA answers in the image and video scripts (Phase 4).

## Open questions
1. **D14: person profiles.** May a BDA save a person's LinkedIn profile (personal data under PDPL,
   UK and EU rules), or company pages only? Proposed: company pages only for now.
2. Page limit for DNA: 12 pages (proposed) or more? Each page adds storage and AI tokens.
3. Which model runs DNA: the project's saved model, or a cheaper one with a larger context?
