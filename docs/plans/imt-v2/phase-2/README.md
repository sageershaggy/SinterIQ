# Phase 2: contact at volume, by brand

**Plan:** [plan.md](../plan.md) §5 Phase 2 · **Weeks:** 3 to 6 · **Branch:** `feat/imt-v2-phase-2`
**Gate:** about 100 new contacts a day are reachable, and the bounce rate stays under 2%.

Phase 2 turns "one mailbox per project, three emails, no daily limit" into "several mailboxes per
brand, each with a cap, a warm-up, a health check, and a contact rhythm that mixes emails and call
tasks". Every email and mailbox invariant in `AGENTS.md` stays, except the two that the plan says
change (one mailbox per project; Mailbox browsing is administrator-only). Each task names the
`AGENTS.md` lines it rewrites.

## Tasks

| Task | File | Size | Implementer |
|---|---|---|---|
| 2.1 | [task-01-mailboxes-per-project-with-brand.md](task-01-mailboxes-per-project-with-brand.md) | L | Claude (migration, sender resolution) |
| 2.2 | [task-02-daily-cap-rotation-warmup.md](task-02-daily-cap-rotation-warmup.md) | M | Claude (send path) |
| 2.3 | [task-03-sending-health.md](task-03-sending-health.md) | M | agy for the DNS probe and UI, Claude for auto-pause |
| 2.4 | [task-04-brand-suggestion-score.md](task-04-brand-suggestion-score.md) | S | agy |
| 2.5 | [task-05-contact-rhythm.md](task-05-contact-rhythm.md) | L | Claude (funnel worker) |
| 2.6 | [task-06-first-email-guards.md](task-06-first-email-guards.md) | M | Claude (send path) |
| 2.7 | [task-07-daily-target-per-bda.md](task-07-daily-target-per-bda.md) | S | agy |
| 2.8 | [task-08-inbox-for-owners.md](task-08-inbox-for-owners.md) | M | Claude (access change) |

## Dependency order

```
Phase 0:  0.3 AGENTS.md updated   0.5 placeholder guard
Phase 1:  1.1 roles   1.2 stages   1.3 gate   1.7 brands   1.8 Give to Sales   1.10 Today
             |
2.1 mailboxes  ----------------+--------------------+
  |                            |                    |
2.2 cap, rotation, warm-up    2.8 inbox for owners  2.4 brand suggestion  (2.4 needs only 1.7)
  |
  +--- 2.3 health (needs 2.2's per-mailbox counts)
  +--- 2.5 contact rhythm (needs 2.2's mailbox picker in the funnel worker)
  +--- 2.7 daily target (needs 2.2's counting and timezone)

2.6 first-email guards: needs only 0.5; it can run in parallel with everything above.
```

Build order that keeps every merge green: **2.1 → 2.2 → (2.3, 2.5, 2.6, 2.7 in any order) → 2.8**,
with 2.4 slotted in whenever Phase 1.7 is merged. 2.1 is the only task that cannot be split: the
table, the migration, the sender resolution and the per-mailbox inbox must land together.

## Depends on Phase 1 (names to confirm against the Phase 1 task files)

| Needed | From | Used by |
|---|---|---|
| `accounts.role` includes `sales`; role labels | 1.1 | 2.1, 2.8 (sales never sends) |
| The server qualified gate (a helper that answers 409 before Qualified) | 1.3 | 2.5 (a call task and a send both pass it), 2.1 (the send route keeps it) |
| `brands` table (id, name, services, colour, order) and `leads.brand_id` | 1.7 | 2.1, 2.4 |
| Give to Sales route and hand-off record | 1.8 | 2.8 |
| Today per role and the Manager's per-person table | 1.10 | 2.7 feeds it |

If a Phase 1 name differs from the one used here, change the Phase 2 task text, not the code
design. Nothing in Phase 2 invents a second stage, role or brand table.

## Shared decisions (apply to every task here)

1. **Sending policy is one workspace setting** (`settings` key `sending_policy`, JSON), created in
   2.2 and extended by 2.3, 2.7 and 2.8. Defaults live in one file, `server/sending-policy.ts`.
2. **The workspace timezone** is a new field of that setting. Today the code has none, only a
   per-request `tz` (see task 2.2). Default `Asia/Dubai`, confirmed in 2.2 Open questions.
3. **`project_mailboxes` stays** after 2.1 as the project-level row (booking link, outreach proof,
   and the legacy columns, unread), the same way the old workspace rows were left in place
   (`AGENTS.md:91`). Nothing is dropped.
4. **Tests inject everything external.** DNS (2.3), SMTP, IMAP and AI are fakes; no test reaches
   the network (`AGENTS.md:94`).
5. **`tests/funnels.test.ts` has uncommitted edits** on `main` today. Whoever starts 2.5 or 2.6
   rebases onto the committed version first.

## Phase gate checklist

- [ ] All eight tasks merged, `npm test` and `npm run build` pass.
- [ ] Every migration ran on a copy of production data and its counts were reviewed.
- [ ] Two mailboxes per BDA per brand connected, DNS checks green, warm-up dates entered.
- [ ] A day of real sending shows: no mailbox above its cap, bounce rate under 2% per mailbox.
- [ ] A reply reaches the owner's Inbox within one poll, and Interested to Give to Sales works.
