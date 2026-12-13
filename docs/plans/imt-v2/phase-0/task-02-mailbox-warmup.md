# Task 0.2: Buy mailbox domains and start warm-up for both brands

**Phase:** 0 · **Depends on:** 0.1 (D4 brand name, D8 volume, D9 mailboxes per brand) · **Size:** S (≤1 day of work, then 3 weeks of waiting)
**Implementer:** Furqan (outside the app). No code.
**Plan:** [plan.md](../plan.md) §2 (D8, D9), §3.5, §7

## Why
New mailboxes need about three weeks of warm-up. This is the longest wait in the plan. If it
does not start now, Phase 2 (contact at volume, by brand) has nothing to send from.

## What exists today
- One mailbox per project, stored in `project_mailboxes` (primary key `project_id`):
  `server/mailbox-schema.ts`. It is set in Project → Mailbox (`src/MailboxSettings.tsx`).
- The app checks only that the SMTP host is a public address on a submission port
  (`AGENTS.md:43`). It does not check SPF, DKIM or DMARC yet; that is task 2.3.
- Several mailboxes per project, each with a brand, arrive in task 2.1. Until then, the new
  mailboxes are warmed outside the app and are **not** entered in IMT.

## What changes

### Data
None in the app.

### Server
None.

### UI
None.

### Checklist (outside the app)
Work through it in order. Tick each line in this file when it is done, with the date.

**Decide the numbers (from 0.1)**
- [ ] D8 answered: per person or per team. If per person, plan 2 to 3 mailboxes per BDA per
      brand in use.
- [ ] D9 answered: how many mailboxes per brand. Proposed: about 3 per BDA per brand.
- [ ] Write the total here: ___ mailboxes for Innovista Digital, ___ for the second brand.

**Domains**
- [ ] Buy sending domains that are **not** the main website domain, one or two per brand
      (a reputation problem on a sending domain must not hit the main domain).
- [ ] Point each sending domain's website at the brand's real site (a redirect), so a
      recipient who types it lands somewhere real.
- [ ] Record each domain, registrar and renewal date in the team's password manager, not in
      this repository.

**DNS for every sending domain**
- [ ] SPF: one TXT record that names the mail provider. Only one SPF record per domain.
- [ ] DKIM: the provider's key, published and showing "verified" in the provider's console.
- [ ] DMARC: start with `p=none` and a reporting address the team reads. Move to
      `p=quarantine` after two clean weeks.
- [ ] MX records, so replies arrive (IMT reads replies over IMAP; task 2.1 connects them).
- [ ] Check all four with a public DNS checker and paste the result date here: ___

**Mailboxes**
- [ ] Create the mailboxes with a real person's name as the sender (for example
      "Shahmin at <brand>"), not "info@" or "sales@". `AGENTS.md:43` requires a named sender.
- [ ] Turn on IMAP and SMTP submission (port 587 or 465) for each. IMT will refuse any other.
- [ ] Use app passwords where the provider offers them. Store them only in the password
      manager. They are typed into IMT once, in task 2.1, where they are encrypted at rest.
- [ ] Add a signature with the company's postal address (task 0.5 checks it in the footer).

**Warm-up**
- [ ] Start a warm-up service or a manual warm-up on every mailbox on the same day.
- [ ] Start at about 5 messages a day per mailbox and rise slowly for three weeks. Do not send
      real outreach from a mailbox in its first two weeks.
- [ ] Write the start date here: ___ . Phase 2 can use a mailbox from about three weeks later.
- [ ] Each Monday, record the warm-up provider's health score per mailbox in the team sheet.

**Until Phase 2**
- [ ] Keep sending the first real emails from today's single project mailbox, about 10 a day,
      to qualified companies only (gap plan "Send first",
      `docs/strategy/2026-12-12-growth-strategy-gap-plan.md:218`).

### Access rules
- Mailbox passwords never go into the repository, a task file, a chat or a ticket.
- Only a Manager enters a mailbox in IMT (it stays administrator-only, `AGENTS.md:43`).

## Tests (write these first)
None. Nothing in the app changes.

## Acceptance
- [ ] Every mailbox for both brands exists, with SPF, DKIM and DMARC passing.
- [ ] Warm-up has started on all of them; the start date is written above.
- [ ] No password or secret is written in this repository.
- [ ] The Phase 0 gate line "Warm-up has started" can be ticked.

## Out of scope
- Adding the mailboxes to IMT, caps, rotation and health checks: tasks 2.1 to 2.3.
- Choosing which brand a company gets: tasks 1.7 and 2.4.

## Open questions
- D4: the second brand's name is still a placeholder. Domains for it cannot be bought until
  the name is known. If the name comes late, start warm-up for Innovista Digital first.
- Which warm-up service to use, and its cost. Not covered by the plan; Furqan to choose.
