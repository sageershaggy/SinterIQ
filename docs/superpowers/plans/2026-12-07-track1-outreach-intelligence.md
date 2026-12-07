# Track 1 — Evidence-Led Outreach, Smart Scheduling & Reply Intelligence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Increase email reply and meeting-booking conversion by grounding outreach drafts & merge fields in verified qualification/signal/site-health evidence + a project booking link, scheduling funnel follow-ups in recipient business hours skipping weekends, auto-snoozing Out-of-Office replies instead of killing sequences, and adding AI reply classification + suggested reply drafts.

**Architecture:** Pure business-hours/weekend scheduling lives in `shared/schedule.ts`; additive SQLite columns extend `project_mailboxes` (`booking_link`), `funnels` (`skip_weekends`), and `incoming_messages` (`reply_category`, `reply_summary`, `ooo_return_date`); evidence gathering & AI drafting live in `server/compose.ts` + `server/email-blocks.ts`; OOO detection, AI reply classification, and AI reply drafting live in `server/reply-intelligence.ts` wired into `server/mailbox.ts`.

**Tech Stack:** Node.js 22.16+, TypeScript (strict), Express 5, better-sqlite3, Zod, React 19, Vite 8, Lucide, Node `node:test` + supertest.

**Spec:** `docs/superpowers/specs/2026-12-07-track1-outreach-intelligence-design.md`

## Global Constraints

- Project-scoped access (`404` on unassigned projects on every project/lead/incoming route); admin-only mailbox config (`403` for researchers).
- Never send `contact_email` or `contact_phone` to AI drafting/improve/classify endpoints.
- Never auto-send AI drafts or AI reply suggestions; all outgoing HTML passes `sanitizeEmailHtml` (`shared/email-html.ts`).
- Keep 3-email workspace cap, opt-out suppression, and qualification immutability intact.
- Zero new npm dependencies; all tests deterministic and offline.

## Review Focus

1. **OOO vs human reply boundary:** An Out-of-Office message must snooze `QUEUED` enrollments and NOT stop them or mark `outreach_status='REPLIED'`, whereas a real human reply mentioning "I was out last week, let's talk" must NOT false-positive as OOO and must still stop `stop_on_reply` funnels. (Pinned in Task 4.)
2. **Stale qualification evidence leak into merge fields:** If a lead's latest qualification run is stale (`stale` due to revision or training version mismatch), `why_qualified`, `best_service`, and `site_health_issue` must resolve to `''` rather than injecting outdated claims. (Pinned in Task 2.)
3. **Private/non-HTTPS `booking_link`:** `PUT .../mailbox/smtp` must reject `javascript:`, `http://`, or private-network `booking_link` values with `400`. (Pinned in Task 2.)
4. **Cross-project reply analyze/suggest-reply:** Calling `POST .../leads/:leadId/incoming/:messageId/analyze` or `/suggest-reply` with a `messageId` belonging to another project or another lead must return `404`. (Pinned in Task 5.)
5. **Weekend rollover & timezone edge cases:** A `delay_days: 0` step enrolled on Saturday with `skip_weekends: true` must roll to Monday at the configured `send_time` (never in the past, always `>= fromMs`). (Pinned in Task 1.)

---

### Task 1: Smart Business-Hours & Weekend-Skipping Scheduler

**Files:**
- Create: `shared/schedule.ts`
- Modify: `server/email-schema.ts` (add `funnels.skip_weekends INTEGER NOT NULL DEFAULT 1`)
- Modify: `shared/funnels.ts` (add `skip_weekends: boolean` on `Funnel`)
- Modify: `server/funnels.ts` (use `scheduleNextSend` from `shared/schedule.ts` with `{ skipWeekends, country }`, store/return `skip_weekends`)
- Test: `tests/track1-schedule.test.ts`

**Interfaces:**
- Produces in `shared/schedule.ts`:
  - `export function countryTimezoneOffsetHours(country: string): number | null`
  - `export function scheduleNextSend(fromMs: number, delayDays: number, sendTime?: string, options?: { skipWeekends?: boolean; country?: string }): number`

- [ ] **Step 1: Write failing tests in `tests/track1-schedule.test.ts`**
  - Verify Saturday/Sunday rollover to Monday when `skipWeekends: true`, and weekend preservation when `skipWeekends: false`.
  - Verify `country: 'UAE'` (`+4`) with `sendTime: '09:00'` schedules at `05:00Z` on that day; `country: 'United States'` (`-5`) with `'09:00'` schedules at `14:00Z`.
  - Verify `delayDays: 0` on Saturday rolls to Monday `>= fromMs`.
  - Verify funnel CRUD stores and returns `skip_weekends` (defaulting to `true`).
- [ ] **Step 2: Run test to verify failure**, implement `shared/schedule.ts`, update `server/email-schema.ts`, `shared/funnels.ts`, and `server/funnels.ts`, verify pass, and commit.

---

### Task 2: Project `booking_link` & Rich Evidence Merge Fields

**Files:**
- Modify: `server/mailbox-schema.ts` (add `project_mailboxes.booking_link TEXT NOT NULL DEFAULT ''`)
- Modify: `shared/types.ts` (add `booking_link: string` to `EmailSettings`)
- Modify: `server/email.ts` (`getEmailConfig`, `saveEmailConfig`, upgraded `draftFor`)
- Modify: `server/app.ts` (accept & validate `booking_link` in `PUT /api/projects/:projectId/mailbox/smtp`, pass rich context to `draftFor`)
- Modify: `server/email-blocks.ts` (add `website`, `why_qualified`, `best_service`, `site_health_issue`, `signal_quote`, `booking_link` to `mergeFields` & `mergeContext`)
- Test: `tests/track1-outreach-ai.test.ts`

**Interfaces:**
- Produces in `server/email-blocks.ts`: `mergeFields` with 18 entries; `mergeContext(db, lead, senderName)` populating current non-stale qualification/service-fit/site-health/signal/booking values.
- Produces in `server/email.ts`: `draftFor(lead, whyQualified, callScript, extra?: { bestService?: string; siteHealthIssue?: string; signalQuote?: string; bookingLink?: string })`.

- [ ] **Step 1: Write failing tests in `tests/track1-outreach-ai.test.ts`**
  - Verify `booking_link` saves valid `https://cal.com/innovista/intro`, rejects `http://` / `http://127.0.0.1` / `javascript:` (`400`), returns `403` for researcher.
  - Verify `mergeContext` resolves all 6 new fields for a current qualified lead, returns `''` for `why_qualified`/`best_service`/`site_health_issue` when qualification is stale, and resolves `signal_quote` + `booking_link` cleanly.
  - Verify `draftFor` incorporates `siteHealthIssue` / `signalQuote` / `bookingLink` cleanly.
- [ ] **Step 2: Run test to verify failure**, implement changes, verify pass, and commit.

---

### Task 3: Evidence-Backed AI Email Drafting (`/draft-ai`) & Upgraded `/improve`

**Files:**
- Modify: `server/compose.ts` (add `leadEmailEvidence`, upgrade `POST .../email/improve`, add `POST .../email/draft-ai`)
- Test: `tests/track1-outreach-ai.test.ts` (append tests)

**Interfaces:**
- Produces: `POST /api/projects/:projectId/leads/:leadId/email/draft-ai` accepting `{ angle?: 'intro' | 'follow_up' | 'meeting' | 'weak_website' }` -> `{ subject: string; html: string; notes: string }`.

- [ ] **Step 1: Write failing tests in `tests/track1-outreach-ai.test.ts`**
  - Verify `POST .../email/draft-ai` and `POST .../email/improve` pass `why_qualified`, `best_service`, `site_health_findings`, `signal`, and `booking_link` to `generate`, NEVER pass `contact_email` or `contact_phone`, sanitize returned HTML through `sanitizeEmailHtml`, and return `404` on unassigned project.
- [ ] **Step 2: Run test to verify failure**, implement in `server/compose.ts`, verify pass, and commit.

---

### Task 4: Reply Intelligence Heuristics & Smart OOO Auto-Snoozing

**Files:**
- Modify: `server/mailbox-schema.ts` (add `reply_category`, `reply_summary`, `ooo_return_date` to `incoming_messages`)
- Modify: `shared/mailbox.ts` (export `ReplyCategory`, `replyCategories`, add fields to `IncomingMessage`)
- Create: `server/reply-intelligence.ts` (`detectReplyHeuristic`, `classifyReplyWithAi`, `suggestReplyWithAi`)
- Modify: `server/mailbox.ts` (update `incomingColumns`, update `linkedReply` to auto-snooze `QUEUED` enrollments on `OUT_OF_OFFICE` without stopping them or overwriting `outreach_status`)
- Test: `tests/track1-reply-intelligence.test.ts`

**Interfaces:**
- Produces in `shared/mailbox.ts`: `replyCategories`, `ReplyCategory`, `IncomingMessage.reply_category`, `reply_summary`, `ooo_return_date`.
- Produces in `server/reply-intelligence.ts`:
  - `detectReplyHeuristic(subject: string, body: string, receivedAt: string): { category: 'OUT_OF_OFFICE' | 'UNSUBSCRIBE' | ''; summary: string; ooo_return_date: string | null }`
  - `classifyReplyWithAi(deps, input): Promise<{ category: ReplyCategory; summary: string; ooo_return_date: string | null }>`
  - `suggestReplyWithAi(deps, input): Promise<{ reply: string; notes: string }>`

- [ ] **Step 1: Write failing tests in `tests/track1-reply-intelligence.test.ts`**
  - `detectReplyHeuristic` detects OOO with ISO date, natural date (`"back on Dec 15"`), clamped >30d date, missing date (+4 business days), and does NOT false-positive on `"I was out of office last week, happy to meet Thursday"`.
  - Syncing a matched OOO reply via IMAP snoozes `QUEUED` funnel enrollments forward (`status` stays `'QUEUED'`, `next_send_at` moves to return business day), keeps `leads.outreach_status='CONTACTED'`, and records `reply_category='OUT_OF_OFFICE'` + `ooo_return_date`.
  - Syncing a normal human reply still stops `stop_on_reply` funnels and sets `outreach_status='REPLIED'`.
- [ ] **Step 2: Run test to verify failure**, implement `server/reply-intelligence.ts` + schema + `server/mailbox.ts` OOO handling, verify pass, and commit.

---

### Task 5: AI Reply Classification & Suggested Reply Draft Endpoints

**Files:**
- Modify: `server/mailbox.ts` (accept `generate` option in `createMailbox`, mount `POST /api/projects/:projectId/leads/:leadId/incoming/:messageId/analyze` and `POST /api/projects/:projectId/leads/:leadId/incoming/:messageId/suggest-reply`)
- Modify: `server/app.ts` (pass `generate` and `aiLimit` into `createMailbox`)
- Test: `tests/track1-reply-intelligence.test.ts` (append tests)

**Interfaces:**
- `POST /api/projects/:projectId/leads/:leadId/incoming/:messageId/analyze` -> updated `IncomingMessage` with persisted `reply_category`, `reply_summary`, `ooo_return_date`.
- `POST /api/projects/:projectId/leads/:leadId/incoming/:messageId/suggest-reply` -> `{ reply: string; notes: string }`.

- [ ] **Step 1: Write failing tests in `tests/track1-reply-intelligence.test.ts`**
  - Verify `analyze` persists classification + summary, `suggest-reply` passes project/lead/booking_link context (never `contact_phone`) and returns draft without sending email, and cross-project/cross-lead IDs return `404`.
- [ ] **Step 2: Run test to verify failure**, implement routes in `server/mailbox.ts` + `server/app.ts`, verify pass, and commit.

---

### Task 6: Frontend — Booking Link, Draft with AI, Skip Weekends, and Reply Intelligence UI

**Files:**
- Modify: `src/MailboxSettings.tsx` (add `Booking link (optional)` field)
- Modify: `src/EmailComposer.tsx` (add **"Draft with AI"** button with angle selector/default, use `scheduleNextSend` with `skipWeekends` + `lead.country` for follow-up preview)
- Modify: `src/Funnels.tsx` (add **"Skip weekends & respect recipient hours"** checkbox on funnel create/edit and show badge on funnel cards)
- Modify: `src/IncomingReplies.tsx` (show intent badge + summary + OOO snooze note, **"Classify (AI)"** button, and **"Draft reply (AI)"** button inside `ReplyForm`)
- Modify: `src/EmailTab.css` (clean light-theme badges for reply categories using Track 5 CSS tokens)

- [ ] **Step 1: Implement all 4 UI updates cleanly using Track 5 CSS tokens (`--brand`, `--brand-soft`, `--line`, `--surface-subtle`, `--ink`, `--muted`).**
- [ ] **Step 2: Run full verification (`npm run lint`, `tests/track1-*.test.ts`, existing email/funnel/mailbox tests, `npm run build`).**
- [ ] **Step 3: Commit cleanly.**
