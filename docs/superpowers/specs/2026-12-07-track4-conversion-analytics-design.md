# Track 4 — Conversion Funnel Dashboard, Attribution & Funnel A/B Testing

Date: 2026-12-07  
Status: Approved for autonomous execution (Wave 3)  
Delivery wave: Wave 3 (parallel with Track 3 in its own git worktree `feat/track4-conversion-analytics`, then merged into `main`)

## Intent & Why

Right now, Project Overview (`src/App.tsx`) only displays 4 static counters (`Total leads`, `Qualified leads`, `Awaiting research`, `Knowledge sources`). Teams cannot see:
1. Where leads are leaking out of the conversion funnel (`Qualified → Reachable → Contacted → Opened → Replied → Interested → Converted`).
2. Which specific actions need attention *today* (unanswered replies, overdue callbacks, uncontacted high-fit leads, qualified leads missing contact info).
3. Which lead sources (Upwork, HN, RSS, Chrome, Google Places, CSV import) and service categories actually convert into replies and deals.
4. Which email subject line or message angle performs better in funnels (no step-level A/B testing).

## Goals

- Add a project-scoped **Conversion Analytics & Action Queue** API and rich light-theme dashboard inside **Project Overview**.
- Add clean **A/B variant testing** (Variant A vs Variant B subject/body) to email funnels with deterministic 50/50 enrollment assignment and per-variant open/reply rate reporting.

## Constraints & Invariants

- Strictly project-scoped (`404` on unassigned projects); read-only analytics endpoint open to all project members; A/B funnel editing remains admin-only (`403` for researchers) and respects the existing "enrolled/active funnels cannot be edited" invariant.
- Archived leads are excluded from conversion funnel counts and "Needs action today" buckets.
- Deterministic 50/50 A/B assignment (alternating by existing enrollment count on that funnel so tests and reporting are 100% deterministic and evenly split).
- Zero new npm dependencies.
- Worktree isolation: do NOT touch Track 3 files (`server/alerts*`, `shared/alerts.ts`, `server/mailbox.ts`, `server/funnel-opens.ts`, `server/signal-pulls.ts`, `server/calls.ts`, `src/AlertSettings.tsx`, `src/Settings.tsx`, `src/Calls.*`, `src/ContactCampaigns.tsx`).

## Detailed Design

### 1. Conversion Funnel, Action Queue & Attribution API (`shared/analytics.ts`, `server/analytics.ts`)
- Endpoint: `GET /api/projects/:projectId/analytics/conversion` (project members, `404` on unassigned project).
- Response (`ConversionAnalytics`):
  - `funnel`: `{ total, qualified, reachable, contacted, opened, replied, interested, converted }` (all non-archived leads in the project):
    - `reachable`: qualified leads that have `contact_email != ''` OR `contact_phone != ''` OR at least one `lead_contacts` row with email/phone.
    - `contacted`: non-archived leads with `outreach_status != 'NOT_CONTACTED'` OR at least one `call_logs` entry OR at least one `email_deliveries` (`SENT`).
    - `opened`: non-archived leads with `funnel_message_opens.open_count > 0`.
    - `replied`: non-archived leads with `outreach_status IN ('REPLIED','INTERESTED','CONVERTED')` OR a non-OOO linked `incoming_messages` row.
    - `interested`: non-archived leads with `outreach_status IN ('INTERESTED','CONVERTED')` OR latest call outcome IN `('INTERESTED','MEETING_BOOKED')`.
    - `converted`: non-archived leads with `outreach_status = 'CONVERTED'` OR pipeline status = `'WON'`.
  - `actions_today` (each capped at 10 items with total count):
    - `unanswered_replies`: leads whose newest linked non-OOO `incoming_messages` row is newer than their newest `SENT` `email_messages` row.
    - `overdue_callbacks`: leads assigned for calling whose latest `call_logs.next_action_at <= today` (YYYY-MM-DD).
    - `uncontacted_high_fit`: current `QUALIFIED` leads with `score >= 80`, `outreach_status = 'NOT_CONTACTED'`, and at least one email or phone.
    - `missing_contacts`: current `QUALIFIED` leads with blank `contact_email`, blank `contact_phone`, and zero `lead_contacts` with email/phone.
  - `by_source`: attribution rows grouped by origin (`Signals (upwork/hn/rss/linkedin/web/...)`, `Google Places`, `Imported / Manual`) with `{ source, total, qualified, contacted, replied, converted }`.
  - `by_service`: attribution rows grouped by `leads.service_fit` category (`GOOD` or `POSSIBLE` on current runs) with `{ category, qualified, contacted, replied, converted }`.
  - `top_funnels`: summary of funnels with `{ id, name, status, sent, open_rate, reply_rate, converted, variants }`.

### 2. Funnel Step A/B Testing (`server/funnel-tracking-schema.ts`, `shared/funnels.ts`, `server/funnels.ts`)
- Schema (`server/funnel-tracking-schema.ts`):
  - Add `variant TEXT NOT NULL DEFAULT 'A' CHECK (variant IN ('A','B'))` column to `funnel_enrollments`.
- Step model (`shared/funnels.ts`, `server/funnels.ts`):
  - Optional fields on `FunnelStep`: `subject_b?: string`, `body_b?: string`, `html_b?: string`.
  - Validated in `funnelSchema` (same header CR/LF & `sanitizeEmailHtml` rules as primary `subject`/`html`/`body`; merge fields checked for BOTH Variant A and Variant B at enrollment time so Variant B can never fail mid-sequence).
- Assignment & delivery (`server/funnels.ts`):
  - At enrollment time (both bulk lead enroll and `enrollContact`), if any step in the funnel defines a Variant B (`subject_b` or `html_b` or `body_b`), assign `variant = (existingEnrollmentCount % 2 === 0) ? 'A' : 'B'`; otherwise `'A'`.
  - When rendering step `k` for an enrollment with `variant === 'B'`, substitute `step.subject_b || step.subject` and `step.html_b || step.body_b` when present (falling back cleanly to Variant A if step `k` has no B override).
- Per-variant stats (`FunnelCounts.variants`):
  - When a funnel has Variant B enrollments, `counts(projectId)` includes `variants: { A: VariantStats, B: VariantStats }` (`enrolled`, `sent`, `opened`, `replied`, `open_rate`, `reply_rate`).

### 3. Frontend — Conversion Dashboard & Funnel A/B UI
- `src/ConversionDashboard.tsx` + `src/ConversionDashboard.css` mounted inside Project Overview in `src/App.tsx`:
  - Horizontal **Conversion Funnel** visual strip with step-to-step conversion percentages.
  - **"Needs action today"** 4-bucket interactive panel (clicking any lead jumps directly to its Lead page / Email or Calls tab).
  - **Source & Service Attribution** compact tables showing which channels and services actually drive replies and conversions.
- `src/Funnels.tsx` + `src/Funnels.css`:
  - Add optional **"Add A/B test variant B"** toggle per step in the funnel editor (`Subject B` + `Message B`).
  - Display crisp side-by-side **Variant A vs Variant B** sent / open rate / reply rate comparison pills on funnels that use A/B testing (highlighting the current leader when both variants have >= 5 sends).
