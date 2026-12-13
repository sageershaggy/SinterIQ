# IMT v2 Sandbox Testing Index

Start with the [sandbox health check](https://imt.sb.zengineeringapp.com/api/health). Record the build number and commit, then sign in to [IMT](https://imt.sb.zengineeringapp.com) and open **Sandbox test project**. Use the **Test guide** column for checks and the **Team guide** for role instructions.

The guides cover 224 acceptance items. Open **Testing guides** from the account menu after signing in. Use separate browser profiles for Manager, BDA and Sales. Keep credentials and real prospect details out of reports. Live AI tests need a provider key and published training. Use a mailbox that captures all mail without external delivery for send tests.

See [build notes](../plans/imt-v2/STATUS.md) and the [implementation plan](../plans/imt-v2/plan.md).

## Test reports

- [Stage migration rehearsal with synthetic records](phase-1/migration-rehearsal.md)
- [First email and Day 4 delivery format](phase-4/mime-qa.md)
- [Repeat the local Chrome scenarios](../../scripts/qa/README.md)

Start with the [browser QA and defect report](browser-qa.md) for the fixes, retest results, mobile screenshots and remaining checks.

| Scope | Evidence |
|---|---|
| Phase 1 | [Sandbox QA and 105 acceptance items](phase-1/qa-report.md) and [Additional local Chrome checks](phase-1/local-chrome-qa.md) and [Chrome extension retest](phase-1/extension-qa.md) |
| Phases 2 and 3 | [Mailboxes, sequences, campaigns and inbound leads](phase-2-3-qa.md) |
| Phase 4 | [Images, video replies and audit limits](phase-4/qa-report.md) and [57 recorded checks](phase-4/checks.csv) |
| Phase 5 | [Training, revenue, WhatsApp and AI cost](phase-5/chrome-qa.md) |

Local checks used disposable records and captured mail. Keep the real QA mailbox inactive. The acceptance guides include visual checks and external delivery checks that need separate review.

## Guides by phase

| Phase | Sandbox status | Test guide | Team guide | Fictional CSV |
|---|---|---|---|---|
| **Phase 1** (Steps 1 to 7, DNA, shell, style) | Live on build 15 (`df3cda2`); isolated Chrome QA run completed (AI + simulated-call path), human sign-off pending | [phase-1/test-guide.md](phase-1/test-guide.md) | [phase-1/user-guide.md](phase-1/user-guide.md) | [phase-1/test-companies.csv](phase-1/test-companies.csv) |
| **Phase 2** (Brand mailboxes, caps, rhythm, guards, Inbox) | Live, walkthrough pending | [phase-2/test-guide.md](phase-2/test-guide.md) | [phase-2/user-guide.md](phase-2/user-guide.md) | [phase-2/test-companies.csv](phase-2/test-companies.csv) |
| **Phase 3** (Campaigns, form, queues, tabs, refresh, scorecard) | 3.1 to 3.6 live (build 11 baseline; company tabs retested on build 15), walkthrough pending | [phase-3/test-guide.md](phase-3/test-guide.md) | [phase-3/user-guide.md](phase-3/user-guide.md) | [phase-3/test-companies.csv](phase-3/test-companies.csv) |
| **Phase 4** (Images, video replies, audits, WhatsApp and AI cost) | Live on build 16. Manager settings and role access verified. Human review pending. | [Test guide](phase-4/test-guide.md) | [Team guide](phase-4/user-guide.md) | [Fictional CSV](phase-4/test-companies.csv) |
| **Phase 5** (Suggested rules, batch approval, revenue) | 5.1 to 5.3 live (build 11 baseline), walkthrough pending | [phase-5/test-guide.md](phase-5/test-guide.md) | [phase-5/user-guide.md](phase-5/user-guide.md) | [phase-5/test-companies.csv](phase-5/test-companies.csv) |
| **Phase 6** (Multi-customer IMT) | Not started yet | None yet | None yet | None yet |

The older build 4 document [phase-1/test-guide-interim.md](phase-1/test-guide-interim.md) is retired and now points to [phase-1/test-guide.md](phase-1/test-guide.md) and this index.

## Phase 1 QA

**13 December 2026, Sandbox build 15** (`df3cda2`). Manager, BDA and Sales exercised all seven steps in a separate QA project. Both live AI checks left contacts locked. The BDA unlocked one company by qualifying it. One fictional company reached Sales through a simulated call, then a booked call, an offer and a lost deal. Editing the second company invalidated its earlier check. No email or real call went out. First-send brand locking and human sign-off are still pending.

Read the [Phase 1 QA report and acceptance coverage](phase-1/qa-report.md) in this repository. The signed-in guide viewer serves the team and test guides only.

## Phase 2 and 3 local QA

The [browser QA report](phase-2-3-qa.md) covers 41 Phase 2 and 64 Phase 3 observations plus 73 scheduled delivery, replies and refresh checks on a disposable local database. Both runs passed. Live sandbox walkthroughs and reviewer sign-off remain open.

## Project archive checks for releases after build 11

When the health endpoint identifies the application as IMT, sign in as Manager and open project settings. Confirm **Archive project** appears beside the deletion controls. Check that BDA and Sales cannot archive a project. Leave **Sandbox test project** active. Run archive and restore tests only on a disposable project with no queued mail, active jobs or connected mailboxes.

## Phase 4 read-only checks

- **4.4** Open Settings as Manager and find **WhatsApp click-to-chat**. Check that the default is Off. Confirm the setting is hidden for BDA and Sales. Leave settings unchanged and do not open a chat.
- **4.5** In Manager settings open **AI cost**. Check the month and model prices. Unknown prices should read **Not priced**. Confirm BDA and Sales cannot access the workspace cost panel. Do not save prices or start a paid check.

## Build 11 checks

These checks keep your project data unchanged.

1. **Company page 4 tabs (`3.4`):** Open any company page and confirm the four tabs **Profile**, **Outreach**, **Qualification**, and **Activity** replace the old tabs, with legacy `#projects/<id>/leads/<leadId>/overview` and `/dna` links landing on **Profile**.
2. **Company refresh (`3.5`):** As `sb-manager`, open **Settings → Company refresh** and confirm the **Off** badge, default caps (`25` daily, `2,000,000` monthly tokens), and `22:00 to 06:00 Dubai time` window without enabling it. Check **What changed** when changes are available.
3. **Revenue scorecard (`5.3`):** Open **Companies** and **Pipeline** as `sb-manager` and `sb-sales` to confirm **Monthly revenue added** and the **Open scorecard** revenue columns, then confirm `sb-bda` sees no revenue cell or revenue columns.
4. **Testing guides page (`/api/guides`):** Open the Account menu on `https://imt.sb.zengineeringapp.com` as `sb-manager`, `sb-bda`, and `sb-sales`, click **Testing guides**, and confirm `/api/guides` loads the phase links while an unauthenticated private window receives `401`.
