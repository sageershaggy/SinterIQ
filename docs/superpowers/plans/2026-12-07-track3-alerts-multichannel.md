# Track 3 — Real-Time External Alerts & Email↔Calls Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans.

**Goal:** Push real-time Slack/webhook alerts on replies, repeat email opens (2+), and high-winability Upwork jobs, surface warm email leads directly onto the Calls page, stop active email sequences on decisive call outcomes, and guide reps to researched contacts when primary email is blank.

**Architecture:** Encrypted per-project alert webhooks live in `server/alerts-schema.ts` + `server/alerts.ts` (`publicRequest`, `https:` only, `followRedirects: false`, injectable `sendWebhook` seam), hooked into `mailbox.ts`, `funnel-opens.ts`, and `signal-pulls.ts`. Warm email leads and call-outcome funnel stopping live cleanly in `server/calls.ts`. UI lives in `src/AlertSettings.tsx`, `src/Settings.tsx`, `src/Calls.tsx`, and `src/ContactCampaigns.tsx`.

**Tech Stack:** Node.js 22.16+, TypeScript (strict), Express 5, better-sqlite3, Zod, React 19, Vite 8, Lucide, Node `node:test` + supertest.

**Spec:** `docs/superpowers/specs/2026-12-07-track3-alerts-multichannel-design.md`

## Global Constraints

- Project-scoped (`404` on unassigned project); admin-only alerts config (`403` for researcher).
- Webhook URL strictly validated via `checkedUrl` (`https:` + dotted hostname, `followRedirects: false`), encrypted at rest, never returned in full (host-only preview), never carries personal email/phone in alert payload.
- Open pixel still stores NO IP/UA and responds with the identical GIF immediately.
- Logging a call never mutates qualification fields or `leads.revision`.
- Zero new dependencies; do NOT touch Track 4 files (`server/analytics.ts`, `shared/analytics.ts`, `server/funnels.ts`, `shared/funnels.ts`, `server/funnel-tracking-schema.ts`, `src/ConversionDashboard.*`, `src/Funnels.*`, `src/App.tsx`).

## Review Focus

1. **Webhook SSRF & secret masking:** Reject `http://`, `https://127.0.0.1/hook`, `https://localhost/hook` (`400`), never return full Slack webhook path/token in `GET .../alerts`. (Task 1.)
2. **Hot-open alert fires once per message token:** 1st open does not fire, 2nd open fires `'hot_open'`, 3rd+ open does not spam again; GIF response still returns 200 immediately. (Task 2.)
3. **OOO reply does NOT fire `'reply'` alert:** Only real human non-OOO replies trigger `'reply'` alerts. (Task 2.)
4. **Decisive call outcomes stop queued funnels without touching qualification:** `INTERESTED` / `MEETING_BOOKED` / `NOT_INTERESTED` stop `QUEUED` enrollments (`stop_cause='CALL_OUTCOME'`), whereas `NO_ANSWER` / `CALLBACK` leave sequences running, and `leads.status`/`score`/`revision` remain untouched. (Task 3.)
5. **Cross-project isolation:** Unassigned researcher gets `404` on `GET/PUT .../alerts`, `POST .../alerts/test`, and `GET .../calls/warm-leads`. (Tasks 1 & 3.)

---

### Task 1: Per-Project Alert Webhooks Schema, Service & Admin Routes

**Files:**
- Create: `shared/alerts.ts`
- Create: `server/alerts-schema.ts`
- Create: `server/alerts.ts`
- Modify: `server/database.ts` (call `installAlertsSchema(db)`)
- Modify: `server/app.ts` (mount `installAlerts`, expose `sendWebhook` option on `createApp`)
- Test: `tests/track3-alerts.test.ts`

- [ ] **Step 1:** Write failing tests in `tests/track3-alerts.test.ts` covering admin save/get/test/clear, masked host-only preview, `400` on `http://` / private IP / localhost webhook URL, `403` for assigned researcher, `404` for unassigned researcher.
- [ ] **Step 2:** Implement `shared/alerts.ts`, `server/alerts-schema.ts`, `server/alerts.ts`, wire into `database.ts` & `app.ts`, verify pass, and commit.

---

### Task 2: Wire Real-Time Alerts into Replies, Hot Opens (2+), and High-Winability Upwork Signals

**Files:**
- Modify: `server/mailbox.ts` (dispatch `'reply'` alert on non-OOO matched/linked reply)
- Modify: `server/funnel-opens.ts` (dispatch `'hot_open'` alert asynchronously when `open_count` transitions `1 -> 2`)
- Modify: `server/signal-pulls.ts` (dispatch `'high_upwork'` alert when new Upwork signal score `>= min_upwork_score`)
- Modify: `server/app.ts` (pass alert dispatcher callback to `createMailbox`, `installOpenTracking`, `createSignalPulls`)
- Test: `tests/track3-alerts.test.ts` (append tests)

- [ ] **Step 1:** Write failing tests asserting: human reply fires `'reply'` (no email/phone in payload), OOO reply does NOT fire `'reply'`, 2nd GIF open fires `'hot_open'` once (1st and 3rd do not), high-score Upwork pull fires `'high_upwork'` while low-score does not.
- [ ] **Step 2:** Implement hooks, verify pass, and commit.

---

### Task 3: Email↔Calls Bridge (Warm Email Leads Queue & Call-Outcome Funnel Stop)

**Files:**
- Modify: `shared/calls.ts` (add `WarmEmailLead` interface)
- Modify: `server/calls.ts` (add `GET /api/projects/:projectId/calls/warm-leads`; stop `QUEUED`/`BLOCKED` funnel enrollments in `recordCall` on `INTERESTED`, `MEETING_BOOKED`, `NOT_INTERESTED`)
- Test: `tests/track3-multichannel.test.ts`

- [ ] **Step 1:** Write failing tests asserting: `warm-leads` returns unassigned leads with `open_count >= 2` or `COMPLETED` sequence (excluding replied/archived/already-assigned leads), `404` on unassigned project; `recordCall` with `INTERESTED`/`MEETING_BOOKED`/`NOT_INTERESTED` stops `QUEUED` enrollments (`stop_cause='CALL_OUTCOME'`) without changing `leads.status`, `score`, or `revision`, while `NO_ANSWER`/`CALLBACK` leave enrollments `QUEUED`.
- [ ] **Step 2:** Implement in `shared/calls.ts` + `server/calls.ts`, verify pass, and commit.

---

### Task 4: Frontend — Alert Settings, Warm Leads Strip on Calls Page, and Researched Contacts Prompt

**Files:**
- Create: `src/AlertSettings.tsx`
- Modify: `src/Settings.tsx` (render `<AlertSettings projects={projects} />` for admins)
- Modify: `src/Calls.tsx` + `src/Calls.css` (add **"Warm email leads to call"** strip with one-click **"Assign to me"**)
- Modify: `src/ContactCampaigns.tsx` (show researched-contact availability callout when primary `contact_email` is blank)

- [ ] **Step 1:** Implement all three UI enhancements using Track 5 light CSS tokens (`--brand`, `--brand-soft`, `--line`, `--surface-subtle`, `--ink`, `--muted`).
- [ ] **Step 2:** Run `npm run lint`, `npx tsx --import ./tests/env.ts --test tests/track3-*.test.ts tests/calls.test.ts tests/funnels.test.ts`, and `npm run build`, then commit cleanly.
