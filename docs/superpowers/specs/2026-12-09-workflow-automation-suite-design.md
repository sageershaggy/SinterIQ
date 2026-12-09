# Workflow Automation Suite Design (Approach A)

**Date:** 2026-12-09
**Status:** Approved (Approach A selected)

## 1. Intent & Why

Two manual team workflows are currently slow and spreadsheet-heavy:

1. **Process 1 (App + Excel + ChatGPT + Manual Sending):** Operators manually slice 463k-row UAE directory workbooks into small `.xlsx` files, import and qualify leads, export qualified leads, paste details into ChatGPT to write personalized templates, and manually send emails one-by-one from Shahmin di's Innovista inbox.
2. **Process 2 (Manual Google → Decision Makers → Verification → Excel → Outreach):** Operators manually search Google for Dubai SMB trading companies, profile each company, hunt for management-level decision-makers (MD, CEO, Founder, GM, Directors, Procurement Head), cross-check details, fill an Excel sheet, and send tailored emails. The team already owns offline **Apollo UAE & NY CSV** databases and explicitly wants **no paid enrichment or verification APIs**.

This suite automates both workflows end-to-end inside Innovista Research AI with **zero new external npm dependencies** (preserving `npm audit` with 0 vulnerabilities) and full adherence to project-scoping, CSRF, PII-protection, and audit invariants in `AGENTS.md`.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Apollo-native & large-directory import:** Seamlessly ingest offline Apollo CSV exports (including `First Name` + `Last Name`, `Title`/`Designation`, `Category`, `Person Linkedin Url`, `# Employees`, mobile/direct/corporate phones) and multi-sheet `.xlsx` directories up to 50 MB via server-side sheet selection and pre-import filtering (city, industry/category, role/title, row range) capped at 5,000 matching rows per batch.
- **Multi-contact company grouping:** When a CSV contains multiple decision-makers for the same company, keep the highest-seniority contact as the lead's primary contact and store every additional decision-maker in `lead_contacts` (with `source_kind='import'`, erasable, eligible for campaigns and export). When updating existing leads on import (`on_duplicate='update'`), append new CSV decision-makers to `lead_contacts` without overwriting qualification results or person-typed fields.
- **UAE / SMB website discovery reliability:** Strip legal suffixes (`L.L.C`, `LLC`, `EST.`, `FZE`, `FZCO`, `PJSC`, `W.L.L`, `LTD`, `INC`) before web search and run a fallback query without the literal `"official website"` suffix when the primary search returns zero hits.
- **Batch AI Email Draft & Approval Queue + Merge Fallbacks:** Generate personalized, evidence-backed AI drafts for up to 50 selected leads using a chosen Project Email Template (or angle) grounded in verified qualification evidence (no PII sent to the AI), save drafts to `email_drafts`, and provide an in-app **Review & Send Queue** (choosing primary or any `lead_contacts` recipient, sending immediately or starting a follow-up funnel via the project mailbox). Support merge fallbacks (`{{contact_first_name|there}}`) in templates, composer, and funnels.
- **One-Row-Per-Contact Export:** Export mode (`?mode=contacts`) outputting one row per decision-maker with Process 2 columns (company + contact + LinkedIn + fit score + service fit + outreach status).
- **Multi-Zone Google Places Discovery:** Search multiple locations/zones in a single Discover Companies run (e.g., `Deira, Dubai`, `Al Quoz, Dubai`, `Jebel Ali, Dubai`) with cross-zone deduplication, project duplicate checks, and optional site health checks.
- **Chrome Extension Contact Clipper:** Extend the existing Chrome extension review flow (`ExtensionCapture`) with a **Save as Contact** tab (auto-selected for LinkedIn `/in/` pages) that parses visible Name, Designation, Company, Email, Phone, and LinkedIn URL and attaches the contact to an existing or newly created lead via `POST /api/projects/:projectId/leads/:leadId/contacts`.
- **Operational PDF Playbook:** Deliver a clear, structured PDF guide (`docs/Innovista-Workflow-Automation-Guide.pdf`) mapping every manual step in Process 1 and Process 2 to existing + newly built Innovista features.

### Non-Goals & Anti-Goals
- No paid B2B enrichment APIs (Apollo API, Lusha, Hunter, RocketReach) and no paid email verification APIs (ZeroBounce, NeverBounce).
- No automated LinkedIn scraping, no unverified email-pattern guessing, and no direct SMTP `VRFY`/`RCPT TO` probing from the app server.
- No vulnerable third-party `.xls` libraries (operators do a one-time `Save As .xlsx/.csv` for legacy 1997 `.xls` files rather than slicing 19 rows at a time).
- Never send PII (`contact_name`, `contact_email`, `contact_phone`) to AI models during batch email drafting or screening.
- Never send emails automatically without explicit human confirmation in the Review Queue or an explicitly activated funnel.

## 3. Approaches Considered

- **Approach A — Full In-App Pipeline (Selected):** Add streaming CSV / multi-sheet XLSX pre-import filtering (up to 50 MB), Apollo column + multi-contact grouping into `lead_contacts`, UAE web-search cleanup, Batch AI Draft + Review Queue + merge fallbacks, one-row-per-contact export, multi-zone Google Places discovery, and Chrome Extension Contact Clipper all inside Innovista with zero new npm dependencies.
- **Approach B — Lightweight App + Local CLI Slicer:** Keep the importer at 4 MB / single-sheet and use a local CLI script to split large Apollo/UAE files outside the browser. Rejected because non-technical operators need a 100% browser-based workflow.

## 4. Technical Design by Subsystem

### 4.1 Schema & Contact Provenance (`server/intel-schema.ts`, `shared/research.ts`)
- Add additive column `source_kind TEXT NOT NULL DEFAULT 'website' CHECK(source_kind IN ('website','import','manual','extension'))` to `lead_contacts`.
- Expose `source_kind` on `LeadContact` in `shared/research.ts`.
- Add `POST /api/projects/:projectId/leads/:leadId/contacts` in `server/lead-research.ts` (authenticated, project-scoped, CSRF-protected) for adding verified contacts manually or via Chrome Extension (`source_kind: 'manual' | 'extension'`), validated with `checkEmail`, `checkPhone`, and `http(s)` `profile_url`, deduplicated on `(project_id, lead_id, name_key)` with update-blank-fields-only behavior. Existing `DELETE` endpoints continue to erase contacts and stop active sequences.

### 4.2 Apollo-Native Import, Multi-Contact Grouping & Pre-Import Slicer (`server/import.ts`, `server/lead-import.ts`, `shared/lead-import.ts`, `src/LeadImport.tsx`, `server/app.ts`)
- **Expanded Column Aliases (`server/import.ts`):**
  - `industry`: add `category`, `business_activity`, `activity`, `company_category`, `sub_industry`.
  - `contact_role`: add `designation`, `contact_title`, `person_title`, `seniority`.
  - `employee_count`: add `_employees`, `employees_count`, `num_employees`, `company_employees`.
  - `contact_phone`: prioritize `mobile_phone`, `work_direct_phone`, `direct_phone`, `direct_mobile`, `contact_phone`, `phone`, `corporate_phone`, `company_phone`, `phones`, `phone_numbers`, `mobile`, `telephone`.
  - `contact_email`: add `corporate_email`, `personal_email`, `direct_email`, `business_email`.
  - `contact_name`: if empty, synthesize from `first_name` + `last_name` (also `contact_first_name` + `contact_last_name`).
  - `contact_linkedin` (contact-only, never put into `list_data`): read from `person_linkedin_url`, `linkedin_url`, `linkedin`, `contact_linkedin`, `profile_url`, validated as `http(s)` URL.
  - **UAE City→Country Inference:** When `country` is blank and `city` matches UAE emirates (`dubai`, `abu dhabi`, `sharjah`, `ajman`, `ras al khaimah`, `fujairah`, `umm al quwain`, `al ain`), auto-fill `country = 'United Arab Emirates'`.
- **Large File Upload & Pre-Import Slicer:**
  - Dedicated `importUpload` multer instance in `server/app.ts` with `fileSize: 50_000_000` (50 MB) for lead import endpoints only; document uploads remain 5 MB.
  - `parseImportFile(filename, buffer, options?: ImportReadOptions)`:
    - Supports `sheet` (XLSX worksheet name), `row_start` / `row_end` (1-based data row slice), `filter_city`, `filter_industry`, `filter_role`, `filter_query` (case-insensitive substring filters applied *before* the 5,000-row import cap).
    - For `.xlsx`, reads `xl/workbook.xml` to return `sheets: string[]` and parses the requested sheet (defaulting to first).
    - For `.csv` / `.tsv` / `.txt`, parses with `csv-parse` and filters rows before slicing to `importLimits.rows` (5,000) so a 50 MB Apollo CSV (100k+ rows) filtered to `City = Dubai` and `Industry = trading` returns cleanly within the 5,000-row limit.
    - Returns metadata `{ rows, totalInFile, matchedCount, truncated, sheets, activeSheet }`.
  - `POST /api/projects/:projectId/leads/import/inspect` (fast metadata check returning `sheets`, `columns`, `total_rows`, and sample distinct cities/categories so the UI can populate filter controls before previewing a huge file) — or integrated directly into `/preview` with optional form fields (`sheet`, `row_start`, `row_end`, `filter_city`, `filter_industry`, `filter_role`). Integrating optional form fields into `/preview` + returning `sheets`, `total_in_file`, `matched_count`, `truncated` keeps the API surface small and clean!
- **Multi-Contact Grouping (`server/lead-import.ts`):**
  - Extend `ImportLead` with optional `contact_linkedin?: string` and `extra_contacts?: ImportedContact[]` (`{ name, role, email, phone, profile_url }`).
  - When a file contains multiple rows matching the same company (`nameKey` or `websiteKey`), instead of losing rows 2..N:
    - Rank contacts by decision-maker seniority (`CEO`/`Founder`/`MD` > `GM`/`Director`/`VP`/`Head` > `Manager` > other) when picking the primary contact for a new company, and attach every other distinct person (by `name_key`) into `extra_contacts` on the primary row.
    - Keep `repeat_of` semantics intact for existing tests/counting, while surfacing `extra_contacts_count` on the preview row and saving all `extra_contacts` (plus primary contact if it has a `contact_linkedin` URL) into `lead_contacts` with `source_kind='import'`, `source_url=''`, `evidence='Imported from lead list.'` inside `importLeads()`.
    - When `onDuplicate === 'update'`, also upsert any new people from the imported row (`contact_name` + `extra_contacts`) into `lead_contacts` (using `INSERT OR IGNORE` + filling blank fields on existing `import` contacts) **without** modifying qualification status, score, or person-typed lead fields!

### 4.3 UAE / SMB Website Discovery Improvement (`server/enrich.ts`)
- Add `cleanSearchName(name: string)` that strips trailing/parenthesized legal entity suffixes (`L.L.C`, `LLC`, `EST`, `EST.`, `FZE`, `FZCO`, `FZ-LLC`, `PJSC`, `W.L.L`, `WLL`, `CO.`, `LTD`, `LIMITED`, `INC`, `CORP`, `GMBH`, `PVT`, `PTE`) and collapses extra punctuation/spaces.
- Query 1: `<cleanName> <city/country> official website`.
- If Query 1 yields 0 usable company hosts (or all candidates fail verification) and `options.search` is enabled, run Fallback Query 2: `"<cleanName>" <city/country>` (without `official website`), recording both searches in `outcome.searches` for full audit transparency.

### 4.4 Merge Fallbacks & Batch AI Email Draft Queue (`server/email-blocks.ts`, `shared/email-html.ts`, `server/compose.ts`, `src/BulkEmailDrafts.tsx`, `src/Leads.tsx`)
- **Merge Field Fallbacks:**
  - Update `applyMerge` in `server/email-blocks.ts` and `mergeFieldsIn` in `shared/email-html.ts` to support `{{field|fallback text}}` (e.g. `{{contact_first_name|there}}`, `{{company|your team}}`).
  - If `field` is a valid merge field and resolves to empty string, use the trimmed fallback text (and do **not** mark it missing). Unknown field names still fail as missing even if a fallback is written.
- **Batch AI Email Draft Generation (`server/compose.ts`):**
  - `POST /api/projects/:projectId/email/draft-ai/batch` (rate-limited, project-scoped, CSRF-protected):
    - Input: `{ lead_ids: number[] (1..50), angle?: 'intro'|'follow_up'|'meeting'|'weak_website', template_id?: string | number, custom_instruction?: string (max 400), overwrite_existing?: boolean }`.
    - For each lead in `project`: skips archived leads; loads optional project/starter template as structural guidance; calls `generate` with **strictly non-PII** `leadEmailEvidence(db, project, lead)` + template skeleton; sanitizes returned HTML via `sanitizeEmailHtml`; saves into `email_drafts` for `(project.id, lead.id, req.user.id)` (skipping leads that already have a draft unless `overwrite_existing: true`).
    - Returns `{ drafts: Array<{ lead_id, lead_name, to, contacts, subject, html, notes, status: 'generated'|'skipped'|'failed', error? }> }`.
- **In-App Review & Send Queue (`src/BulkEmailDrafts.tsx`, wired from `src/Leads.tsx` selection bar):**
  - Bulk selection bar gets **"Draft emails with AI"** button.
  - Step 1: Choose base Project Template (optional), angle, and whether to overwrite existing drafts → click **Generate drafts**.
  - Step 2: Interactive Review Queue showing leads on the left and the active lead's subject, recipient selector (primary email + any `lead_contacts` with email), preview/editable HTML body, optional follow-up funnel picker, and **Send email** / **Save draft** / **Skip** buttons. Sending goes through the exact existing `POST /api/projects/:projectId/leads/:leadId/email` endpoint (preserving all SMTP, suppression, 3-email limit, and funnel checks).

### 4.5 One-Row-Per-Contact Export (`server/app.ts`, `src/Leads.tsx`)
- Extend `GET /api/projects/:projectId/leads/export` with optional `mode=leads|contacts` (default `leads`, preserving 100% backwards compatibility).
- When `mode=contacts`:
  - Emits one row per contact across the filtered leads: combines the primary contact (if `contact_name` or `contact_email` is present) and every distinct row from `lead_contacts` (deduped by email or name_key). If a lead has no contacts at all, emits 1 company row with blank contact columns so no qualified company is silently dropped.
  - Columns: `company_name, company_website, industry, city, country, company_phone, full_name, designation, role_category, email, direct_phone, linkedin_url, contact_source, decision, score, service_fit, outreach_status, why_qualified`.
  - Formula-neutralized via `csvCell`.
- Add **"Current filter (1 row per contact)"** and **"Qualified contacts (1 row per contact)"** entries to the Export dropdown in `src/Leads.tsx`.

### 4.6 Multi-Zone Google Places Discovery (`server/discovery.ts`, `shared/discovery.ts`, `src/LeadDiscovery.tsx`)
- Extend `discoverSchema` to accept either `location: string` (backwards-compatible) or `locations: string[]` (up to 6 zones, e.g., `Deira, Dubai`, `Al Quoz, Dubai`, `Jebel Ali, Dubai`, `Business Bay, Dubai`, `Bur Dubai`).
- Sequentially query `searchPlaces` per zone, merge & deduplicate by `place_id` (and normalized name/website), run project duplicate lookup, and run bounded site-health checks (up to 25 websites) across the merged candidates.
- Update `src/LeadDiscovery.tsx` to accept comma- or newline-separated locations (with a quick hint like `"e.g. Deira, Dubai; Al Quoz, Dubai; Jebel Ali, Dubai"`) and show per-zone result summary + allow importing up to 150 selected leads in one click.

### 4.7 Chrome Extension Contact Clipper (`src/ExtensionCapture.tsx`, `src/extensionCaptureForm.tsx`, `server/lead-research.ts`, `extension/popup.html`)
- Add a 3rd capture mode tab: **`Save as Contact`** alongside `Save as Signal` and `Save as Lead`.
- Auto-select `contact` mode when the captured URL is a personal profile (`linkedin.com/in/...`).
- Client-side heuristic pre-fill from captured `title`, `url`, and `text` (strictly reviewed & editable by the human before save): extracts full name, designation/headline, company name, email address (regex), phone number (regex), and profile URL (`linkedin.com/in/...`).
- Lets the user search/select an existing lead in the chosen project (or auto-matches by company name via `check-duplicate`, or creates the company lead on the fly if it doesn't exist yet) and saves the decision-maker via `POST /api/projects/:projectId/leads/:leadId/contacts` with `source_kind: 'extension'` and `X-Innovista-Capture: chrome`.
- Update `extension/popup.html` copy to mention capturing buying signals, companies, or decision-maker contacts, and rebuild the extension via `npm run build:extension`.

### 4.8 Operational PDF Playbook (`docs/Innovista-Workflow-Automation-Guide.pdf`)
- Generate a clean, professionally styled multi-page PDF playbook covering:
  - One-time setup checklist (Project Mailbox for Shahmin di's Innovista ID, Project Email Templates, Google Places API key, OpenRouter Web Search, Chrome Extension installation, Website-health toggle).
  - **Process 1 Playbook:** Old manual step → New automated step inside Innovista (Large directory/Apollo import with sheet & filter slicer → Quick-screen & Background Qualification Job → Batch AI Draft & Approval Queue → Automated 3-step Funnels & Reply Tracking).
  - **Process 2 Playbook:** Every single SOP step (1–7) mapped to Discover Companies (Multi-Zone), Offline Apollo CSV contact enrichment, Chrome Extension Contact Clipper, MX/Domain & Bounce checks, One-Row-Per-Contact Export, and Merge-Fallback Templates.
  - Troubleshooting tips (UAE company search, Quick-screen rejections, 3-email safety cap, bounce/reply auto-stops).

## 5. Verification Plan
- Unit & integration tests (Node `node:test` + `supertest`, using disposable DBs and stubbed AI/network):
  - `tests/apollo-import.test.ts`: Apollo column mapping (`First Name`+`Last Name`, `Category`, `Designation`, `Person Linkedin Url`, UAE city→country), multi-contact grouping into `lead_contacts`, duplicate update enriching `lead_contacts` without touching qualification, pre-import CSV filtering & multi-sheet XLSX selection.
  - `tests/uae-discovery-and-search.test.ts`: UAE suffix stripping & fallback search query in `enrich.ts`, Multi-Zone Google Places deduplication in `discovery.ts`.
  - `tests/batch-drafts-and-export.test.ts`: Merge field fallbacks (`{{contact_first_name|there}}`), `POST .../email/draft-ai/batch` (non-PII verification, template guidance, draft saving), `GET .../leads/export?mode=contacts` (one row per contact + formula neutralization), and `POST .../leads/:leadId/contacts` (`source_kind='extension'|'manual'`, validation, deduplication, erasure).
- Full regression verification: `npm run lint`, `npm test`, `npm run build`, `npm run build:extension`, and `npm audit --omit=dev`.
