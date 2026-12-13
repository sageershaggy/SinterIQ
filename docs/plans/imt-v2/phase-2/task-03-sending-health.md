# Task 2.3: Sending health, SPF, DKIM and DMARC, bounce rate and auto-pause

**Phase:** 2 · **Depends on:** 2.1, 2.2 (policy file, per-mailbox counts) · **Size:** M (2–3 days)
**Implementer:** agy for the DNS probe and the UI; Claude for the auto-pause rule and its review
**Plan:** [plan.md](../plan.md) §5 Phase 2 task 2.3, gate "bounce rate stays under 2%"

## Why
A burned domain ends the whole sending plan. After this task a mailbox's DNS records are checked
when it is saved, its bounce rate is tracked per mailbox, and it stops by itself above 2%.

## What exists today
- **No DNS health check.** `server/mail-domain.ts` only asks whether a lead's domain can receive mail
  (MX, then A) and is deliberately generous: a timeout is `'unknown'` and "records, never acts"
  (`server/mail-domain.ts:3-15`, `:20-39`). SPF, DKIM and DMARC need different lookups and a
  different failure meaning, so this task adds a new module instead of bending that one. The gap
  plan says the same: "SPF/DKIM/DMARC checks (none in code)" (line 83).
- **Bounces are recorded without a mailbox.** `email_bounces(recipient, project_id, lead_id, source
  SMTP|DSN, status_code, created_at)` (`server/email-schema.ts:27-33`). `recordBounce` is called from
  the send path (`server/outreach.ts:289`, source `SMTP`, a permanent RCPT refusal) and from
  `applyIncomingBounce` (`server/bounces.ts:218`, source `DSN`, a delivery report in the project's
  inbox). `recordBounce` suppresses the address, stops sequences and marks the lead BOUNCED
  (`server/bounces.ts:109-181`, `AGENTS.md:48`).
- **A delivery report is tied to our own mail** by its quoted Message-ID, through
  `email_messages` (`server/bounces.ts:183-225`); 2.1 gives that table `mailbox_id`.
- **Funnel stats** show bounces per sequence (`server/funnels.ts:405-407`), not per mailbox.
- **Mock-up:** DNS pills `SPF`, `DKIM`, `DMARC` (`dnsPill`), a bounce column that turns to a warning
  chip above 2.0, a paused chip "Paused automatically..." with a **Resume** link, and the add flow
  "Check domain DNS" with three rows (`IMT-prototype.html`, `activeSection === 'mailboxes'`).
- **Test seam:** `createApp` takes injected fakes (`webSearch` at `server/app.ts:379`, `:658`).
  DNS gets the same: `AGENTS.md:94`, nothing reaches the network in a test.

## What changes

### Data
Columns on `mailboxes` (same installer helper as 2.1):
```sql
ALTER TABLE mailboxes ADD COLUMN dkim_selector TEXT NOT NULL DEFAULT '';
ALTER TABLE mailboxes ADD COLUMN spf_status   TEXT NOT NULL DEFAULT 'unknown';   -- 'pass' | 'fail' | 'unknown'
ALTER TABLE mailboxes ADD COLUMN dkim_status  TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE mailboxes ADD COLUMN dmarc_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE mailboxes ADD COLUMN dmarc_policy TEXT NOT NULL DEFAULT '';          -- 'none' | 'quarantine' | 'reject' | ''
ALTER TABLE mailboxes ADD COLUMN dns_checked_at TEXT NOT NULL DEFAULT '';
ALTER TABLE mailboxes ADD COLUMN paused_at TEXT;                                  -- NULL = running
ALTER TABLE mailboxes ADD COLUMN pause_reason TEXT NOT NULL DEFAULT '';          -- 'BOUNCE_RATE' | 'MANUAL' | 'DNS'
ALTER TABLE mailboxes ADD COLUMN pause_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE mailboxes ADD COLUMN health_reset_at TEXT NOT NULL DEFAULT '';       -- set on Resume; older bounces stop counting
ALTER TABLE email_bounces ADD COLUMN mailbox_id INTEGER REFERENCES mailboxes(id);
CREATE INDEX IF NOT EXISTS email_bounces_mailbox ON email_bounces(mailbox_id, created_at);
```
Existing rows: the migrated mailbox #1 keeps `unknown` (it is already sending, so unchecked must not
block it; only `fail` blocks, see below). History backfill, once, in the 2.3 installer under meta
key `bounce_mailbox_v1`:
```sql
UPDATE email_bounces SET mailbox_id=(
  SELECT m.mailbox_id FROM email_messages m
  WHERE m.project_id=email_bounces.project_id AND m.lead_id=email_bounces.lead_id
    AND lower(trim(m.to_email))=email_bounces.recipient AND m.mailbox_id IS NOT NULL
  ORDER BY m.id DESC LIMIT 1)
WHERE mailbox_id IS NULL AND project_id IS NOT NULL AND lead_id IS NOT NULL;
```
Bounces that cannot be matched stay `NULL` and count toward no mailbox.

`sending_policy` (from 2.2) gains `bounce_pause_percent: 2`, `bounce_min_sample: 50`,
`bounce_window_days: 7`.

### Server
**New file `server/sending-dns.ts`.**
```ts
type DnsState = 'pass' | 'fail' | 'unknown';
type ResolveTxt = (name: string) => Promise<string[] | null>;  // null = lookup failed or timed out; [] = no such record
checkSendingDns(domain: string, selector: string, resolveTxt: ResolveTxt):
  Promise<{ spf: DnsState; dkim: DnsState; dmarc: DnsState; dmarc_policy: string; dkim_selector: string }>
```
Default `resolveTxt` wraps `dns.promises.Resolver({timeout: 2000, tries: 1})` like
`server/mail-domain.ts:17`, with a 5 s ceiling per lookup. Rules:
- **SPF:** TXT at the domain. Exactly one record starting `v=spf1` → `pass`; none → `fail`; more than
  one → `fail` (two SPF records are a permanent error); lookup null → `unknown`. SPF is not inherited
  by subdomains, so only the exact domain is read.
- **DMARC:** TXT at `_dmarc.<domain>`, then one label up while at least two labels remain (the
  organisational domain, without a public-suffix list; documented limit for `*.co.uk`). A record
  starting `v=DMARC1` → `pass`, and `p=` is stored in `dmarc_policy` (`none` passes but the UI says
  "monitoring only"). None → `fail`. Null → `unknown`.
- **DKIM:** with a saved `dkim_selector`, TXT at `<selector>._domainkey.<domain>` containing
  `v=DKIM1` or `p=` → `pass`, else `fail`. Without one, try `default, google, selector1, selector2,
  k1, k2, s1, s2, mail, dkim` in turn; the first hit is stored as `dkim_selector` and passes; none
  found is `unknown`, **not** `fail` (the key may sit under a selector we cannot guess), and the UI
  asks for the selector.
- The domain comes from the saved `from_email` and must match `^[a-z0-9.-]+\.[a-z]{2,}$` and be at most
  253 characters, as `mailDomainStatus` requires (`server/mail-domain.ts:22`). Only TXT lookups for
  that name and its `_dmarc` and `_domainkey` children are ever made.

`createApp` takes an optional `resolveTxt` (default: the real resolver); tests pass a fake.

**Saving a mailbox runs the check.** `POST` and `PUT /api/projects/:projectId/mailboxes` (2.1)
run `checkSendingDns` after validation when the sender domain or selector changed, store the three
states and `dns_checked_at`, and return them. A failed lookup never fails the save (a person must
not lose typed credentials to a DNS hiccup).

**Usable mailbox (extends 2.1's test, in `pickMailbox` and in the worker's SQL):**
```sql
... AND m.paused_at IS NULL AND m.spf_status<>'fail' AND m.dkim_status<>'fail' AND m.dmarc_status<>'fail'
```
`unknown` does not block (a warning shows); `fail` does. A new mailbox is created `active=1`, so a
Manager sees red pills at once instead of a silent refusal.

**Bounce rate per mailbox.** `recordBounce` gains `mailboxId: number | null`:
- the send path passes `options.config.mailbox_id` (`server/outreach.ts:289`);
- `applyIncomingBounce` takes `m.mailbox_id` from the `email_messages` row it matched
  (`server/bounces.ts:183-225`, both queries select it) and passes it.

`mailboxBounceRate(db, mailboxId, nowMs, policy)`:
```sql
SELECT
  (SELECT COUNT(*) FROM email_deliveries d
     WHERE d.mailbox_id=:m AND d.status IN ('SENT','UNKNOWN') AND d.started_at>=:fromMs) AS sent,
  (SELECT COUNT(DISTINCT b.recipient) FROM email_bounces b
     WHERE b.mailbox_id=:m AND b.created_at>=:fromIso) AS bounced,
  (SELECT COUNT(DISTINCT b.recipient) FROM email_bounces b
     WHERE b.mailbox_id=:m AND b.source='SMTP' AND b.created_at>=:fromIso) AS refused
```
`fromMs = max(now − bounce_window_days × 86 400 000, parse(health_reset_at))`; `fromIso` is the same
instant as an ISO string. A send refused at RCPT is a `BLOCKED` delivery, not `SENT`, so it is added
to the denominator: `rate = bounced / (sent + refused)`. `enough_sample = (sent + refused) >=
bounce_min_sample`.

**Auto-pause.** `evaluateMailboxHealth(db, mailboxId, nowMs)` runs at the end of `recordBounce`,
inside its transaction. If `paused_at IS NULL`, `enough_sample`, and `rate × 100 >
bounce_pause_percent` (strictly above 2), then
```sql
UPDATE mailboxes SET paused_at=:now, pause_reason='BOUNCE_RATE', pause_detail=:detail
WHERE id=:m AND paused_at IS NULL
```
with `detail = '3 bounces in 125 emails (2.4%) over the last 7 days'`, plus
`audit(db, project_id, 'Mailbox', 'mailbox.auto_paused', <address + detail>)`. A paused mailbox is not
usable, so the worker leaves its pinned sequences `QUEUED` (2.2) and the composer picks another
mailbox of the brand or answers 409. Pausing is **never** a delete and never changes a lead.

**Routes** (all admin, project-scoped; 404 for an unreachable project or a mailbox of another project):
| Method and path | Answers |
|---|---|
| `POST /api/projects/:projectId/mailboxes/:mailboxId/check-dns` | 200 `{spf, dkim, dmarc, dmarc_policy, dkim_selector, checked_at}`; limited to 10 a quarter hour per user (`express-rate-limit`, as `mailLimit`) |
| `POST /api/projects/:projectId/mailboxes/:mailboxId/pause` | 200; sets `pause_reason='MANUAL'` |
| `POST /api/projects/:projectId/mailboxes/:mailboxId/resume` | 200, sets `paused_at=NULL`, `health_reset_at=now`; 409 if any DNS state is `fail` ("Fix the DNS record first.") |
| `PUT /api/settings/sending` (2.2) | accepts the three bounce keys; `bounce_pause_percent` 0.5 to 10, `bounce_min_sample` 20 to 500, `bounce_window_days` 1 to 30, else 400 |
| `GET .../mailboxes`, `GET /api/mailboxes` (2.1) | each item gains `dns {spf,dkim,dmarc,dmarc_policy,dkim_selector,checked_at}`, `bounce {sent, bounced, rate_percent, window_days, min_sample, enough_sample}`, `paused {at, reason, detail} \| null` |

### UI
Settings, Mailboxes, matching the mock-up:
- **DNS health** column: pills `SPF`, `DKIM`, `DMARC`, green for pass, red for fail, grey "Not checked"
  for unknown. Under a DMARC pill with policy `none`: "Monitoring only".
- **Bounce rate** column: `1.1%`; a warning chip above 2.0; with too few sends it shows
  "Too few sends yet" instead of a percentage.
- Paused rows: chip `Paused automatically: 2.4% bounced (3 of 125)` and a **Resume** link;
  a Manager-only **Pause** in the row menu.
- Add and Edit dialog: a "DKIM selector" field with help "Your email provider gives you this. Leave
  empty and we will try the common ones." and a **Check domain DNS** button showing the three rows
  ("SPF record", "DKIM signing key", "DMARC policy") with "Passed", "Not found" or "Could not check".
- Copy: "Fix the record at your domain host, then check again."

### Access rules
Managers only. A BDA or Sales sees nothing about DNS or bounce rates (403). The DNS probe sends no
mail and makes lookups only for names derived from a validated sender domain, so it is not an SSRF
surface; it is still rate limited. A bounce never reveals the lead's address across projects (the
workspace-wide suppression of `AGENTS.md:48,52` is unchanged).
**Add to `AGENTS.md:48`:** "A permanent bounce is also counted against the mailbox that sent it; a
mailbox above the workspace's bounce threshold over its rolling window, with at least the minimum
sample, is paused until a Manager resumes it. A mailbox with a failing SPF, DKIM or DMARC check
does not send."

## Tests (write these first)
`tests/sending-health.test.ts` (new). All DNS goes through an injected `resolveTxt`.
1. SPF: one `v=spf1` record → pass; none → fail; two records → fail; null → unknown.
2. DMARC: `_dmarc.sub.example.com` missing but `_dmarc.example.com` present → pass with its policy;
   `p=none` stored as `none`; none anywhere → fail.
3. DKIM: saved selector found → pass; missing → fail; no selector and `google._domainkey` found →
   pass and the selector is stored; no selector and nothing found → unknown (not fail).
4. A malformed sender domain (`a b.com`, 300 characters) makes no lookups.
5. Saving a mailbox stores the states; a lookup that throws still saves the mailbox.
6. `pickMailbox` skips a mailbox whose DMARC is `fail` but not one that is `unknown`.
7. Bounce rate: 2 bounces in 100 sends = 2.0%, not paused; 3 in 100 = 3.0%, paused with a detail
   string; 3 bounces in 20 sends (below the sample) never pauses.
8. An SMTP-refused send counts in the denominator and the numerator.
9. A DSN for a message sent from mailbox B is counted against B, never A, even when both are in one
   project; an unmatched bounce counts for no mailbox.
10. Resume sets `health_reset_at`; the same old bounces do not re-pause it, a new bounce can.
11. Resume with a failing DNS state answers 409; pause/resume as researcher 403, wrong project 404.
12. `evaluateMailboxHealth` is idempotent: a second call does not rewrite `paused_at`.
13. The worker does not send from a paused mailbox and leaves its enrollment `QUEUED`.

## Acceptance
- [ ] Tests pass; `npm test` and `npm run build` pass.
- [ ] No test touches the network (the fake resolver is the only DNS).
- [ ] The Mailboxes page shows pills, a bounce rate and a Resume link as in the mock-up.
- [ ] `AGENTS.md:48` is extended in the same merge.

## Out of scope
A daily DNS re-check job, e-mailing the Manager when a mailbox pauses, a deliverability or
blacklist check, and domain reputation scoring. Replying to bounces is unchanged.

## Open questions
1. **Window and sample.** Defaults: 7 days, at least 50 emails, above 2%. At 25 a day a mailbox
   reaches 50 in two days, and 2 bounces out of 50 (4%) pause it. Is that too eager for the first
   week? A larger sample (100) delays the first pause.
2. **Telling the Manager.** A paused mailbox shows on the Mailboxes page and, once task 1.10 exists,
   in the Manager's Today. Also send a notification (the `notifications` table is lead-scoped,
   `server/workspace.ts:95`) or an email?
3. **Daily DNS re-check.** A record can be removed later. Add a once-a-day re-check that sets
   `pause_reason='DNS'` when a state becomes `fail`? Cheap to add; not needed for the gate.
4. **DKIM selector.** Which providers will the six to ten mailboxes use? If only one (for example
   Google Workspace), the selector can default to `google` and the guesswork goes away.
