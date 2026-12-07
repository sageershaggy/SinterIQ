# Track 4 — Conversion Funnel Dashboard, Attribution & Funnel A/B Testing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans.

**Goal:** Give teams complete visibility into their conversion funnel, daily high-leverage follow-up actions, source/service attribution, and step-level A/B email testing in funnels.

**Architecture:** Read-only project-scoped conversion analytics & attribution live in `shared/analytics.ts` + `server/analytics.ts`. Funnel A/B testing adds `funnel_enrollments.variant` (`A`/`B`) in `server/funnel-tracking-schema.ts`, deterministic 50/50 assignment + variant rendering + per-variant reporting in `server/funnels.ts`. Frontend adds `src/ConversionDashboard.tsx` inside Project Overview (`src/App.tsx`) and A/B step editing/reporting inside `src/Funnels.tsx`.

**Tech Stack:** Node.js 22.16+, TypeScript (strict), Express 5, better-sqlite3, Zod, React 19, Vite 8, Lucide, Node `node:test` + supertest.

**Spec:** `docs/superpowers/specs/2026-12-07-track4-conversion-analytics-design.md`

## Global Constraints

- Project-scoped (`404` on unassigned project); A/B funnel editing admin-only (`403` for researcher).
- Archived leads excluded from conversion funnel and action buckets.
- Variant B HTML/subjects go through the exact same CR/LF, `sanitizeEmailHtml`, and merge-field checks as Variant A.
- Zero new npm dependencies; deterministic offline tests.
- Worktree isolation: do NOT touch Track 3 files (`server/alerts*`, `shared/alerts.ts`, `server/mailbox.ts`, `server/funnel-opens.ts`, `server/signal-pulls.ts`, `server/calls.ts`, `src/AlertSettings.tsx`, `src/Settings.tsx`, `src/Calls.*`, `src/ContactCampaigns.tsx`).

## Review Focus

1. **Archived & stale exclusion:** Archived leads must never appear in `funnel` counts or `actions_today`; stale qualifications must not appear in `uncontacted_high_fit`, `missing_contacts`, or `by_service`. (Task 1.)
2. **Unanswered replies accuracy:** A lead with an `OUT_OF_OFFICE` incoming message must NOT appear in `unanswered_replies`; once the team sends an outbound reply AFTER the incoming message's timestamp, the lead disappears from `unanswered_replies`. (Task 1.)
3. **Variant B merge-field & HTML safety:** Enrolling a lead into an A/B funnel must validate merge fields on BOTH Variant A and Variant B before enrolling, and Variant B HTML must be sanitized through `sanitizeEmailHtml`. (Task 2.)
4. **Deterministic 50/50 split & per-variant metrics:** Enrolling 4 leads into an A/B funnel assigns `A, B, A, B`, delivers each lead's assigned variant subject/body, and reports separate accurate `variants.A` and `variants.B` open/reply rates. (Task 2.)
5. **Cross-project isolation:** Unassigned researcher gets `404` on `GET /api/projects/:projectId/analytics/conversion`. (Task 1.)

---

### Task 1: Conversion Funnel, Action Queue & Source/Service Attribution API

**Files:**
- Create: `shared/analytics.ts`
- Create: `server/analytics.ts`
- Modify: `server/app.ts` (mount `installAnalytics`)
- Test: `tests/track4-analytics.test.ts`

- [ ] **Step 1:** Write failing tests in `tests/track4-analytics.test.ts` covering funnel stage counts, archived exclusion, all 4 `actions_today` buckets (including OOO excluded from `unanswered_replies` and cleared once team replies), `by_source` (Signals vs Google Places vs Import), `by_service`, and `404` on unassigned project.
- [ ] **Step 2:** Implement `shared/analytics.ts`, `server/analytics.ts`, mount in `server/app.ts`, verify pass, and commit.

---

### Task 2: Funnel Step A/B Testing Backend & Per-Variant Metrics

**Files:**
- Modify: `server/funnel-tracking-schema.ts` (add `funnel_enrollments.variant TEXT NOT NULL DEFAULT 'A' CHECK (variant IN ('A','B'))`)
- Modify: `shared/funnels.ts` (add `subject_b?`, `body_b?`, `html_b?` on `FunnelStep`, `VariantStats` & `variants?` on `FunnelCounts`, `variant?` on `Enrollment`)
- Modify: `server/funnels.ts` (accept/sanitize Variant B in `funnelSchema` & `storedSteps`, check both variants' merge fields at enrollment, deterministically alternate `A`/`B`, render Variant B during delivery, compute per-variant counts in `counts()`)
- Test: `tests/track4-ab-funnels.test.ts`

- [ ] **Step 1:** Write failing tests in `tests/track4-ab-funnels.test.ts` covering creating an A/B funnel (sanitizing HTML B, rejecting CR/LF in `subject_b`), alternating 50/50 assignment (`A, B, A, B`), delivering Variant A subject/body to A and Variant B subject/body to B, per-variant open & reply rate calculation, and refusing enrollment when Variant B has an unresolved merge field.
- [ ] **Step 2:** Implement A/B testing cleanly in `funnel-tracking-schema.ts`, `shared/funnels.ts`, and `server/funnels.ts`, verify pass, and commit.

---

### Task 3: Frontend — Conversion Dashboard in Project Overview & Funnel A/B UI

**Files:**
- Create: `src/ConversionDashboard.tsx`
- Create: `src/ConversionDashboard.css`
- Modify: `src/App.tsx` (render `<ConversionDashboard project={project} refresh={refresh} />` inside Project Overview)
- Modify: `src/Funnels.tsx` + `src/Funnels.css` (add optional A/B Variant B editor per step + Variant A vs Variant B comparison strip on funnel cards)

- [ ] **Step 1:** Build `src/ConversionDashboard.tsx` + `src/ConversionDashboard.css` using Track 5 light CSS tokens (`--canvas`, `--surface`, `--surface-subtle`, `--line`, `--ink`, `--muted`, `--brand`, `--brand-soft`, semantic status colors) and wire into Project Overview in `src/App.tsx`.
- [ ] **Step 2:** Add A/B Variant B toggle/inputs and side-by-side variant performance pills in `src/Funnels.tsx` + `src/Funnels.css`.
- [ ] **Step 3:** Run `npm run lint`, `npx tsx --import ./tests/env.ts --test tests/track4-*.test.ts tests/funnels.test.ts`, and `npm run build`, then commit cleanly.
