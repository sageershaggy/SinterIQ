# Track 1 — Evidence-Led Outreach, Smart Scheduling & Reply Intelligence

Date: 2026-12-07  
Status: Approved for autonomous execution (Wave 2)  
Delivery wave: Wave 2 (dedicated git worktree `feat/track1-outreach-intelligence`, merged into `main`, then cleaned up)

## Intent & Why

Even after leads are researched and qualified, conversion into replies and booked calls is held back by four concrete gaps in the current outreach stack:

1. **Outreach ignores the best research evidence:** `mergeContext` (`server/email-blocks.ts`) only exposes basic firmographics and `signal_title/source/date` — not `why_qualified`, matched `service_fit`, `site_health` issues, `signal_quote`, or a reusable `booking_link`. `draftFor()` (`server/email.ts`) emits a generic boilerplate paragraph, and `/email/improve` (`server/compose.ts`) only sends `{ industry, country, city, contact_role }` to the AI.
2. **Funnel sends land on weekends and at wrong local hours:** `scheduleNextSend` (`server/funnels.ts`) uses the server's local clock (UTC on the VPS) with no weekend skipping and no recipient-country business-hours adjustment.
3. **Out-of-Office auto-replies permanently kill sequences:** `linkedReply` (`server/mailbox.ts`) treats every matched inbound message as a human reply, stopping active funnels permanently even when the recipient is simply away for 3 days.
4. **Slow manual reply handling:** Inbound replies in `IncomingReplies.tsx` have no intent classification (*Interested / Question / Referral / Not now / Out of office*) and no one-click AI reply draft grounded in the project context and booking link.

## Goals

- Make every outreach email and AI draft hyper-relevant by grounding it in verified qualification evidence, service fit, site-health observations, accepted buying signals, and the project's booking link.
- Ensure scheduled funnel follow-ups land on business days during recipient-country working hours.
- Detect Out-of-Office auto-replies deterministically and snooze sequences until return instead of terminating them.
- Help reps respond rapidly to warm replies with intent classification badges and human-reviewed AI reply drafts.

## Non-Goals & Anti-Goals

- **No auto-sending AI emails or AI replies.** Every AI draft/rewrite/reply suggestion stays in the composer for human review and deliberate click-to-send.
- **No relaxing the 3-email workspace limit or opt-out suppression.** All sends still go through `outreach.send` unchanged.
- **No sending contact PII (email/phone) to AI models** when drafting/improving emails or classifying replies (strip personal contact details where appropriate).
- **No changing qualification scores, decisions, or revisions.** Outreach remains strictly decoupled from qualification.

## Constraints & Invariants

- All `AGENTS.md` invariants hold: project scoping (`404` on unassigned projects), admin-only mailbox settings (`403` for researchers), CSRF + same-origin writes, allowlisted server-side HTML sanitization (`shared/email-html.ts`), no raw provider errors or secrets logged, offline deterministic tests (injected `generate` and `readInbox`).
- Zero new npm dependencies.

## Detailed Design

### 1. Project Booking Link & Rich Evidence Merge Fields

- **Schema (`server/mailbox-schema.ts`, `shared/types.ts`):**
  - Add `booking_link TEXT NOT NULL DEFAULT ''` column to `project_mailboxes`.
  - Expose `booking_link` in `EmailSettings`, `getEmailConfig`, `saveEmailConfig`, and `PUT /api/projects/:projectId/mailbox/smtp` (validated with `webUrl` + `checkedUrl` when non-empty, `https:` only).
  - Add a **Booking link (optional)** input in `src/MailboxSettings.tsx`.
- **Merge fields (`server/email-blocks.ts`):**
  - Extend `mergeFields` with:
    - `website` (`lead.website`)
    - `why_qualified` (current non-stale qualification run's `outreach.why_qualified` or `opportunity.summary`)
    - `best_service` (first `GOOD`, else first `POSSIBLE`, category from current `leads.service_fit`)
    - `site_health_issue` (first finding line from current run's `site_health` evidence, when present)
    - `signal_quote` (quoted need from latest accepted signal)
    - `booking_link` (from `project_mailboxes.booking_link`)
  - Keep `mergeContext(db, lead, senderName)` signature backwards-compatible (reads `project_mailboxes.booking_link` and latest current `qualification_runs` directly from `db` for `lead.project_id`).
- **Smarter default draft (`server/email.ts`):**
  - Upgrade `draftFor` to accept optional extras (`{ bestService?, siteHealthIssue?, signalQuote?, bookingLink? }`) and craft a crisp, evidence-grounded opener when available while preserving clean fallback wording when fields are absent.

### 2. Evidence-Backed AI Drafting & Enhanced `/improve` (`server/compose.ts`, `src/EmailComposer.tsx`)

- **Shared evidence builder (`leadEmailEvidence(db, project, lead)`):** Gathers strictly non-PII context: `company` (`name`, `industry`, `city`, `country`, `website`), `contact_role`, `project` (`name`, `description`, published rubric `summary` + `categories`), current qualification (`why_qualified`, `opportunity`, `service_fit`, `site_health` findings), latest accepted signal (`title`, `source`, `quote`, `matched_category`), and `booking_link`. Never includes `contact_email` or `contact_phone`.
- **Upgrade `POST /api/projects/:projectId/leads/:leadId/email/improve`:** Passes `leadEmailEvidence` alongside the existing subject/html draft so rewrites sharpen relevance using real verified facts without inventing anything.
- **New `POST /api/projects/:projectId/leads/:leadId/email/draft-ai` (under `aiLimit`):**
  - Optional `{ angle?: 'intro' | 'follow_up' | 'meeting' | 'weak_website' }` body.
  - Generates a complete concise subject + sanitized allowlisted HTML email + `notes` grounded strictly in `leadEmailEvidence` (using `{{contact_first_name}}` / `{{company}}` merge fields when appropriate, never inventing metrics/guarantees/signatures).
- **UI (`src/EmailComposer.tsx`):** Add **"Draft with AI"** button beside **"Improve with AI"** in the editor toolbar (populating the same reviewable suggestion banner so the user chooses Apply or Dismiss).

### 3. Smart Business-Hours & Weekend-Skipping Scheduling (`shared/schedule.ts`, `server/email-schema.ts`, `server/funnels.ts`)

- **Schema (`server/email-schema.ts`, `shared/funnels.ts`):**
  - Add `skip_weekends INTEGER NOT NULL DEFAULT 1` to `funnels` (`Funnel.skip_weekends: boolean`, accepted in `funnelSchema` defaulting to `true`).
- **Shared scheduler (`shared/schedule.ts`):**
  - `countryTimezoneOffsetHours(country: string): number | null` — maps major B2B country names & ISO-2 codes (UAE/AE +4, UK/GB 0, DE/FR/NL/IT/ES/CH/AT/BE/SE/PL +1, US/USA -5, CA -5, IN +5.5, SG/MY/HK +8, AU +10, SA/QA/KW/BH +3, JP +9, etc.) to standard UTC hour offset; returns `null` when unknown.
  - `scheduleNextSend(fromMs: number, delayDays: number, sendTime = '', options?: { skipWeekends?: boolean; country?: string }): number`:
    - Computes target day `fromMs + max(0, delayDays) * 86_400_000`.
    - When `sendTime` (`HH:mm`) is provided and `country` maps to an offset, computes that `HH:mm` in the recipient country's local wall-clock time (UTC minus offset); otherwise uses local clock as before.
    - When `skipWeekends` is true and the target day falls on Saturday or Sunday (in recipient offset if known, else UTC/local), advances to Monday at the target clock time (`sendTime || '09:00'`).
    - Guarantees returned timestamp is `>= fromMs`.
- **Funnel integration (`server/funnels.ts`, `src/Funnels.tsx`, `src/EmailComposer.tsx`):**
  - Pass `{ skipWeekends: funnel.skip_weekends, country: lead.country }` everywhere `scheduleNextSend` is called (enrollment, composer campaign planning, and advancing to the next step after delivery).
  - Add **"Skip weekends (send Mon–Fri in recipient business hours)"** checkbox in `src/Funnels.tsx` (on by default).

### 4. Reply Intelligence, Smart OOO Snoozing & AI Suggested Replies (`server/reply-intelligence.ts`, `server/mailbox-schema.ts`, `server/mailbox.ts`, `src/IncomingReplies.tsx`)

- **Schema (`server/mailbox-schema.ts`, `shared/mailbox.ts`):**
  - Add columns to `incoming_messages`:
    - `reply_category TEXT NOT NULL DEFAULT ''` (`'' | 'INTERESTED' | 'QUESTION' | 'REFERRAL' | 'NOT_NOW' | 'NOT_INTERESTED' | 'OUT_OF_OFFICE' | 'UNSUBSCRIBE'`)
    - `reply_summary TEXT NOT NULL DEFAULT ''`
    - `ooo_return_date TEXT` (`YYYY-MM-DD` or `NULL`)
- **Deterministic detector (`server/reply-intelligence.ts`):**
  - `detectReplyHeuristic(subject, body, receivedAt)`:
    - Detects `OUT_OF_OFFICE` (common OOO subject/body markers: `"out of office"`, `"automatic reply"`, `"auto-reply"`, `"autoreply"`, `"away from the office"`, `"on vacation"`, `"annual leave"`, `"limited access to email"`, `"abwesenheitsnotiz"`) and extracts an optional return date (ISO or natural dates like `"back on Dec 15"`, `"until 18 Dec 2026"`, `"return on 12/15/2026"`), clamped between +1 and +30 days from `receivedAt`, defaulting to +4 business days.
    - Detects explicit `UNSUBSCRIBE` requests (`/\b(unsubscribe|remove me|stop emailing|take me off)\b/i`).
- **Smart OOO snoozing in `server/mailbox.ts` (`linkedReply`):**
  - Runs `detectReplyHeuristic(mail.subject, mail.body, mail.received_at)` when a message is matched or manually linked to a lead.
  - If `OUT_OF_OFFICE`:
    - Persists `reply_category = 'OUT_OF_OFFICE'`, `reply_summary`, `ooo_return_date` on `incoming_messages`.
    - Does **NOT** stop `QUEUED` enrollments and does **NOT** change `leads.outreach_status` to `'REPLIED'`.
    - Snoozes matching `QUEUED` enrollments (`next_send_at = max(next_send_at, snoozeTargetMs)` at `09:00` business day via `scheduleNextSend`, updating `reason = 'Out-of-office reply detected; follow-up snoozed until YYYY-MM-DD.'`).
    - Records an append-only `outreach_events` entry (`outcome='REPLIED'`, note naming the snooze date) and notifies the lead owner.
  - Otherwise (real human reply): preserves existing `stop_on_reply` behavior unchanged, and persists deterministic `UNSUBSCRIBE` tag if detected (leaving explicit suppression/outcome still deliberate unless unsubscribed via link, or flagged clearly for the rep).
- **AI classification & suggested reply endpoints (`server/mailbox.ts` + `server/reply-intelligence.ts`):**
  - `POST /api/projects/:projectId/leads/:leadId/incoming/:messageId/analyze` (project-scoped, rate-limited): runs AI classification into the closed 7-value category enum + 1-sentence `summary` + optional `ooo_return_date`, saves to `incoming_messages`, and returns updated message.
  - `POST /api/projects/:projectId/leads/:leadId/incoming/:messageId/suggest-reply` (project-scoped, rate-limited): generates a concise plain-text reply draft grounded in the inbound message, project context, lead qualification, and `booking_link` (never sends automatically).
- **UI (`src/IncomingReplies.tsx`):**
  - Shows color-coded intent badge (`Interested`, `Question`, `Referral`, `Not now`, `Not interested`, `Out of office · snoozed until …`, `Unsubscribe request`) and summary line on each thread.
  - Adds **Classify (AI)** button on unclassified messages and **Draft reply (AI)** button inside `ReplyForm` to pre-fill the reply box for review/editing before clicking Send.

## Testing Strategy

- `tests/track1-schedule.test.ts`: weekend skipping (Sat/Sun → Mon), country timezone offsets (Dubai +4, US-East -5, unknown fallback), `delay_days: 0` floor `>= fromMs`, and funnel `skip_weekends: false` preserving weekend sends.
- `tests/track1-outreach-ai.test.ts`: `booking_link` validation (`400` on private/non-https, `403` for researcher, persisted on `project_mailboxes`), all 6 new merge fields resolving in `mergeContext` / preview / send, upgraded `draftFor`, `POST .../email/draft-ai` and upgraded `/improve` sending non-PII qualification/site-health/signal evidence (never `contact_email`/`contact_phone`) and returning sanitized HTML.
- `tests/track1-reply-intelligence.test.ts`: `detectReplyHeuristic` (OOO with ISO/natural return dates, clamping, default +4 business days, non-OOO human replies), IMAP sync auto-matching an OOO reply snoozes `QUEUED` enrollment instead of stopping it and preserves `CONTACTED` outreach status, human reply still stops `stop_on_reply` funnels, AI `analyze` persists category/summary (`404` on unassigned project), and `suggest-reply` returns draft grounded in booking link without sending.
