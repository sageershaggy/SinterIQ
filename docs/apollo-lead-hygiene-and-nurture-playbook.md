# Innovista Research — Apollo Lead Hygiene & Service-Led Nurture Playbook

Date: 2026-12-07  
Scope: Project #2 (`Innovista Research`) on live VPS (`https://innovista-research-ai.zengineeringapp.com`, deployed at `4e14d7551f476da3bb0a66c45f7717df86421598`)  
Note: Aggregate metrics and anonymized patterns only — no personal contact data stored in this document.

---

## 1. Live Database Diagnostic Snapshot (Project #2 — 1,367 Apollo Leads)

Imported in batches between 2026-10-08 and 2026-10-19:

- **Status breakdown:** `124` Qualified (`13` high-fit `80+`, `111` mid-fit `50–79`) · `337` Unreviewed (`already_run = 0`) · `821` Not a target · `84` Disqualified · `1` Needs review.
- **Outreach status:** `1,367 / 1,367` are `NOT_CONTACTED` (only 1 draft funnel named `"test"` with `0` enrolled).
- **Contact & reachability across the 124 Qualified leads:**
  - `24` have a business email matching the company's own domain (still require name↔email verification and role-inbox filtering).
  - `31` have a business email on a different domain (often a former employer or parent/subsidiary — bounce risk).
  - `32` have personal freemail (`@gmail`, `@hotmail`, `@yahoo`, etc.) — frequently mismatched to a different person than the researched executive.
  - `37` have no primary email (`10` have researched website emails; `64` of the 124 Qualified leads have phone numbers).
- **Researched contacts saved in Project #2:** `641` website contacts across leads (`39` leads with a researched website email).
- **Untapped `UNREVIEWED` pool (337 leads):** `179` have websites and `67` have business-domain emails — never qualified yet.

### Four Data-Quality Traps Found in the Apollo Import

1. **Mismatched `contact_name` ↔ `contact_email`:** Research populated a senior executive's name while the original Apollo row retained an unrelated employee's email or personal freemail, plus role inboxes like `jobs@`.
2. **Enterprise whales mixed into Qualified:** Large Fortune-500 / 1,000+ employee enterprises scored 67–89 on the rubric, crowding out winnable 10–500 employee SMB/mid-market buyers.
3. **Excel date-serial bug on `employee_count` (`18568`):** `17` Qualified rows (and others) hold `18568` — Excel's serial date for `1950-11-01` (auto-converted from `"11-50"` before CSV export).
4. **Blank `country` column:** Almost all rows have `country = ""` even though `list_data` holds `"Countries": "united states"` / `"Company location country": "united states"`. Backfilling `country` unlocks Track 1's recipient-timezone business-hours scheduling.
5. **Person names as company names:** Some rows still store an individual's name in `leads.name` even when the employer website is populated.

---

## 2. Four-Step Healthy Lead Extraction Filter

1. **Refine Training exclusions:** Add an enterprise size exclusion (e.g., >1,000 employees / Fortune-500 institutions) in **Training library** so qualification prioritizes winnable SMB & mid-market buyers (10–500 staff).
2. **Qualify the cleanest `UNREVIEWED` slice first:** Target the `67` `UNREVIEWED` leads that already have a website + business-domain email (skipping freemail and >1,000 staff) to surface ~15–25 fresh Qualified leads at low token cost.
3. **Sanitize contacts into 3 tiers before outreach:**
   - **Tier 1 (Email-ready):** Own-domain business email, not a role inbox (`jobs@`, `careers@`, `noreply@`), name matches email (or enroll a verified person from **Researched contacts**).
   - **Tier 2 (Call-first):** Qualified SMBs with a phone number (`64` leads) and no clean business email → route directly to **Calls**.
   - **Tier 3 (Quarantine / Archive):** Mismatched freemail-only rows or person-as-company rows with no verified contact → archive or re-research.
4. **Normalize Apollo fields:** Convert Excel serial `18568` → `11-50` and backfill blank `country` from `list_data`.

---

## 3. Service-Led Segmentation (Innovista's 6 Published Services)

Qualified `GOOD` / `POSSIBLE` distribution in Project #2:
- **AI Workflow Automation & Integration:** `49 GOOD` / `43 POSSIBLE`
- **Web Design & Development:** `30 GOOD` / `53 POSSIBLE`
- **Solution Engineering & UI/UX:** `30 GOOD` / `68 POSSIBLE`
- **Digital Marketing & SEO:** `18 GOOD` / `70 POSSIBLE`
- **AI Agents & Custom AI Workflows:** `18 GOOD` / `48 POSSIBLE`
- **Project Management:** `15 GOOD` / `22 POSSIBLE`

Split healthy leads into **3 focused funnels** (never 1 generic agency blast):

1. **Funnel A — AI Workflow Automation & Custom AI Agents (`49 + 18 GOOD`):** 25–500 employee ops-heavy firms (healthcare, real estate, construction, legal, logistics, pharma). Open with one concrete manual workflow (`{{why_qualified}}`) and offer a 15-min workflow teardown.
2. **Funnel B — Web Design & Solution Engineering / UI-UX (`30 + 30 GOOD`):** 10–200 employee SMBs with outdated/slow/non-mobile sites (combine Apollo SMBs + **Google Places Discovery**). Enable *"A missing or weak website is an opportunity"* in Project settings and open with `{{site_health_issue}}` + a quick Loom/mockup offer.
3. **Funnel C — Digital Marketing, SEO & Project Management (`18 + 15 GOOD`):** Growing SMBs with active buying signals (Signals inbox: Upwork, HN, RSS, Chrome-captured LinkedIn job posts). Open anchored to timing (`{{signal_title}}` / `{{signal_quote}}`).

---

## 4. Recommended 3-Touch Nurture Cadence (Using Deployed Tracks 1–5)

- **Pre-flight setup:**
  - Configure **Booking link** in Project Mailbox settings (`{{booking_link}}`).
  - Enable **Skip weekends & recipient business hours** on every funnel.
  - Configure **Alert webhooks** (Slack/Discord) under **Workspace settings** for instant pings on replies, 2+ opens, and high-score Upwork jobs.
  - Enable **A/B testing** on Step 1 (Variant A: direct question subject vs Variant B: specific observation subject).
- **Touch 1 (Day 0, <90 words):** Evidence-led opener using `{{why_qualified}}` / `{{site_health_issue}}` + `{{best_service}}`, ending with a low-friction binary question. Use **Draft with AI** manually for the top High-Fit (`80+`) leads.
- **Touch 2 (Day 3):** Concrete 2-sentence outcome for their `{{industry}}` + soft `{{booking_link}}`.
- **Touch 3 (Day 7):** Polite loop-close breakup email.
- **Multi-channel call handoff:** Review **Calls → Warm email leads** daily — leads with 2+ opens or completed sequences surface there automatically; call same day (logging `Interested` / `Meeting booked` / `Not interested` stops queued emails automatically).
- **Reply handling:** Out-of-Office replies auto-snooze automatically; for human replies, respond within 15 minutes using **Classify (AI)** + **Draft reply (AI)** and monitor **Project Overview → Needs action today**.

---

## 5. Planned Next Options (Pick Up After Restart)

1. **Build an Apollo Lead Hygiene & Healthy-Lead Extractor tool** inside Lead Research (fixes `18568` → `11-50`, backfills blank `country` from `list_data`, flags mismatched `contact_name ↔ contact_email` and `jobs@`/freemail addresses, and adds a *"Healthy & Email-Ready"* filter).
2. **Audit and export the clean, ready-to-contact SMB list** from Project #2 so outreach can start immediately.
