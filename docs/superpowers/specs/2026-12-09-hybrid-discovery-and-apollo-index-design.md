# Hybrid Discovery, Monthly API Usage Tracker & Local Apollo Contact Index Design

**Date:** 2026-12-09
**Status:** Approved (Option 1 — Full Combined Hybrid)

## 1. Intent & Goals
Eliminate paid discovery/enrichment spend while automating both **Website Design (no-website SMBs)** and **Digital Marketing / SEO / AI Automation (B2B firms with websites)**:

1. **Monthly API Usage Tracker & Hard Caps (`server/api-usage.ts`, `shared/api-usage.ts`):**
   - Track every outbound credit/request for `tavily` and `google_places` (and optionally `openrouter_web`) per UTC calendar month (`YYYY-MM`), per project, and per action (`discovery`, `lead_research`, `signals`, `test`).
   - Enforce admin-configurable hard monthly stop caps (defaults: **Tavily = 950 credits/month**, **Google Places = 950 requests/month** — editable to `6,500` for India billing or `0` for unlimited) so Innovista hard-stops before crossing free tiers.
   - Expose usage summary + cap management under **Workspace settings → API usage & monthly caps**.

2. **Tavily Integration (`server/tavily.ts`, `shared/tavily.ts`):**
   - Admin-configured Tavily API key (`tvly-...`), encrypted at rest (`tavily_api_key`), never returned to the browser, sent strictly via POST to `https://api.tavily.com/search` (`followRedirects: false`, `search_depth: 'basic'` = 1 credit/search, never auto-upgraded).
   - Endpoints: `GET /api/settings/tavily`, `PUT /api/settings/tavily`, `POST /api/settings/tavily/test`.

3. **Service-Routed Hybrid Discovery (`server/discovery.ts`, `shared/discovery.ts`, `src/LeadDiscovery.tsx`):**
   - Two explicit discovery modes inside **Discover companies**:
     - **`web_services` (Default — Tavily):** For Digital Marketing, SEO, AI Automation, Custom Software, and general B2B research. Uses **Tavily** (up to 6 zones, `max_results: 10 | 20`, 1 credit/zone), filters out directories & social sites, deduplicates by domain/name across zones and against existing project leads, optionally runs free `fetchWebsite` + `siteHealth` + company-phone/title extraction.
     - **`website_design` (Google Places — No-Website Only):** Strictly for Website Design & Redesign outreach. Uses **Google Places API (New)** and **automatically filters candidates to businesses with NO website presence** (`!c.website`), with an optional checkbox (`include_weak_websites`) to also keep broken/HTTP-only sites. Marks imported no-website leads with `list_data['Website presence'] = 'Confirmed no website (Google Places)'` so Qualification skips redundant web-search calls when the project has `weak_site_opportunity` enabled.
   - Backwards-compatible: existing API callers sending `{ query, location }` without `mode` keep working cleanly (defaulting to `google_places` if `provider: 'google_places'` or when no Tavily key is set and Google Places key IS set, so all existing `track2-discovery.test.ts` tests remain 100% green!).

4. **Tavily-First Search Waterfall for Lead Research & Buying Signals (`server/research-settings.ts`, `server/app.ts`):**
   - When Lead Research or Buying Signals needs a web search:
     1. If Tavily key is configured AND monthly Tavily usage is below the configured cap → call Tavily (1 free credit, recorded in `api_usage_events`).
     2. Otherwise, fall back to OpenRouter Web Search (if configured).
     3. Record clearly in research notes when Tavily hit its monthly cap.

5. **Workspace Local Apollo Contact Auto-Matcher (`server/apollo-index.ts`, `shared/apollo-index.ts`, `src/ApolloIndexSettings.tsx`):**
   - Admin uploads purchased offline Apollo CSVs (up to 50 MB) once into a local SQLite table `workspace_apollo_contacts` (indexed on `website_key` and `name_key`, storing `company_name`, `website`, `contact_name`, `contact_role`, `role_category`, `email`, `phone`, `profile_url`, `source_file`).
   - Strictly local: never sent to any AI model or external API; admin can inspect stats (total companies, total decision-makers, uploaded files) and clear the index at any time.
   - Automatically cross-matches newly imported/discovered leads (from **Discover companies** or **Lead import**) by `website_key` or `name_key` and attaches matching decision-makers into `lead_contacts` (`source_kind='import'`, `evidence='Matched from workspace Apollo contact database.'`) — plus an on-demand **"Match from Apollo database"** action on any project's leads or existing leads!

6. **Skip Redundant Web Searches on Confirmed No-Website Google Places Leads (`server/lead-research.ts`):**
   - When `beforeQualification` sees a lead with blank `website` whose `list_data['Website presence']` is `'Confirmed no website (Google Places)'` (and `project.weak_site_opportunity` is enabled), skip the redundant website-discovery search pass so Qualification immediately evaluates the site-design opportunity using Google Places data (`rating`, `review_count`, `phone`, `no_website`).

7. **Updated PDF Playbook (`docs/Innovista-Workflow-Automation-Guide.pdf`):**
   - Update the PDF guide to cover Tavily setup (no credit card), Service-Routed Hybrid Discovery (Tavily vs. Google Places No-Website mode), the Monthly API Usage Tracker & Hard Caps, Tavily-First Research Waterfall, and the Workspace Local Apollo Auto-Matcher.
