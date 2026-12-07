# Track 3 — Real-Time External Alerts & Email↔Calls Multi-Channel Bridge

Date: 2026-12-07  
Status: Approved for autonomous execution (Wave 3)  
Delivery wave: Wave 3 (parallel with Track 4 in its own git worktree `feat/track3-alerts-multichannel`, then merged into `main`)

## Intent & Why

Two leaky buckets currently cost the team warm deals:
1. **Delayed response to hot intent:** Replies, repeat email opens (2+), and high-winability Upwork jobs only appear inside the app — reps only notice them hours later when they check the dashboard.
2. **Siloed Email & Calls workflows:** A prospect who opens an email 2+ times without replying (or finishes a 3-email sequence silently) never surfaces on the Calls page; logging a decisive call outcome (`INTERESTED`, `MEETING_BOOKED`, `NOT_INTERESTED`) leaves active email sequences running and sending awkward follow-ups; and qualified leads with a blank primary `contact_email` look blocked even when researched contacts (`lead_contacts`) have verified emails.

## Goals

- Deliver non-blocking real-time webhook alerts (Slack/Discord/generic JSON) per project on: matched non-OOO replies, repeat email opens (crossing `open_count = 2`), and fresh high-winability Upwork signals.
- Bridge Email engagement into the Calls page (**"Warm email leads to call"** strip with one-click assignment) and coordinate decisive call outcomes (`INTERESTED`, `MEETING_BOOKED`, `NOT_INTERESTED`) to automatically stop queued email sequences for that lead.
- Make switching to researched `lead_contacts` effortless when a lead's primary `contact_email` is blank.

## Constraints & Invariants

- All `AGENTS.md` invariants hold: project-scoped (`404` on unassigned projects), admin-only alert webhook configuration (`403` for researchers), webhook URL strictly validated via `checkedUrl` (`https:` public host with dotted hostname, `followRedirects: false`), encrypted at rest (`secrets.encrypt`), never returned in full, never logged, and never sends personal contact emails/phones in webhook payloads (company name, event summary, score/counts, and app link only!).
- Logging a call still NEVER modifies qualification status, fit score, decision, review, or lead revision; stopping queued funnel enrollments on decisive call outcomes records `stop_cause = 'CALL_OUTCOME'` cleanly.
- Open tracking (`GET /e/o/<token>.gif`) still stores NO IP address or user agent and still returns the identical GIF immediately (webhook fires asynchronously after response).
- Zero new npm dependencies; injectable `sendWebhook` seam in `createApp` for deterministic offline tests.
- Worktree isolation: do NOT touch Track 4 files (`server/analytics.ts`, `shared/analytics.ts`, `server/funnels.ts`, `shared/funnels.ts`, `server/funnel-tracking-schema.ts`, `src/ConversionDashboard.*`, `src/Funnels.*`, `src/App.tsx`).

## Detailed Design

### 1. Per-Project Alert Webhooks (`server/alerts-schema.ts`, `server/alerts.ts`, `shared/alerts.ts`)
- Table `project_alert_webhooks`: `project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE`, `webhook_url TEXT NOT NULL DEFAULT ''` (encrypted), `enabled INTEGER NOT NULL DEFAULT 0`, `on_reply INTEGER NOT NULL DEFAULT 1`, `on_hot_open INTEGER NOT NULL DEFAULT 1`, `on_high_upwork INTEGER NOT NULL DEFAULT 1`, `min_upwork_score INTEGER NOT NULL DEFAULT 75`, `last_sent_at TEXT`, `last_error TEXT NOT NULL DEFAULT ''`, `updated_at TEXT NOT NULL DEFAULT ''`.
- Admin-only routes (checking `getProject` first so unassigned projects return `404`, then `adminOnly` returning `403`):
  - `GET /api/projects/:projectId/alerts` (returns masked preview `has_webhook_url`, `webhook_preview` showing host only, never the secret path/token)
  - `PUT /api/projects/:projectId/alerts` (validates `webhook_url` with `checkedUrl` + `https:` + dotted hostname; keeps existing encrypted URL when omitted, clears when `clear_webhook_url: true`)
  - `POST /api/projects/:projectId/alerts/test` (sends a test Slack-compatible JSON payload `{ text, event: 'test', project, ... }` via `publicRequest` with `followRedirects: false`, 8s timeout)
- `dispatchProjectAlert(db, secrets, projectId, event, payload, sendWebhook)`:
  - Reads `project_alert_webhooks` for `projectId`; no-ops if disabled or event toggle is off.
  - Sends Slack-compatible JSON (`{ text, event, project_id, project_name, lead_id?, lead_name?, signal_id?, link?, details }`) without contact PII, updates `last_sent_at` / `last_error`, never throws to break the caller.
- Wired into:
  - `server/mailbox.ts` (`linkedReply`): fires `'reply'` when a non-OOO reply is matched/linked.
  - `server/funnel-opens.ts`: fires `'hot_open'` when `open_count` transitions from `1` to `2` (once per message token, asynchronously via `void dispatchProjectAlert(...)`).
  - `server/signal-pulls.ts`: fires `'high_upwork'` when a newly created Upwork signal has `upworkWinabilityScore >= min_upwork_score`.

### 2. Email↔Calls Multi-Channel Bridge (`server/calls.ts`, `src/Calls.tsx`, `src/ContactCampaigns.tsx`)
- **Warm Email Leads Endpoint (`GET /api/projects/:projectId/calls/warm-leads`):**
  - Returns up to 25 non-archived, non-assigned leads in the project that either:
    - Have `SUM(funnel_message_opens.open_count) >= 2` and no incoming reply (`outreach_status` NOT IN `'REPLIED','INTERESTED','CONVERTED','UNSUBSCRIBED','BOUNCED'`), OR
    - Have a `COMPLETED` funnel enrollment and no reply.
  - Includes `lead_id`, `name`, `city`, `country`, `contact_name`, `contact_phone`, `researched_phone` (from `lead_contacts` if primary phone is blank), `open_count`, `reason` (`'Opened 3× without replying'` or `'Email sequence completed'`), and `score`.
  - Ordered by `open_count DESC, score DESC`.
- **Call Outcome ↔ Funnel Coordination (`server/calls.ts`):**
  - Inside `recordCall`'s transaction: when `input.outcome` is `'INTERESTED'`, `'MEETING_BOOKED'`, or `'NOT_INTERESTED'`, stop any `QUEUED` or `BLOCKED` `funnel_enrollments` for `(project.id, lead.id)` (`status='STOPPED'`, `stop_cause='CALL_OUTCOME'`, `reason='Stopped automatically after call outcome: <label>.'`, `updated_at=now()`). Does NOT touch qualification fields or `leads.revision`.
- **UI:**
  - `src/AlertSettings.tsx` rendered inside `src/Settings.tsx` (admin-only project alert webhook configuration + Send test button).
  - `src/Calls.tsx` + `src/Calls.css`: **"Warm email leads to call"** card/strip listing warm unassigned email leads with open/sequence badges and a one-click **"Assign to me"** button (calls existing `POST /api/projects/:projectId/leads/:leadId/assign` with `account_id: user.id` and refreshes the Calls queue).
  - `src/ContactCampaigns.tsx`: when the lead's primary `contact_email` is blank and researched `lead_contacts` have emails, display a clear light callout highlighting how many researched contacts are ready to enroll right here.
