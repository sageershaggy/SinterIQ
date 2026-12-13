# IMT v2 Sandbox Testing Index

Start with the [sandbox health check](https://imt.sb.zengineeringapp.com/api/health). Record the build number and commit, then sign in to [IMT](https://imt.sb.zengineeringapp.com) and open **Sandbox test project**. Use the **Test guide** column for checks and the **Team guide** for role instructions.

**Build 11** (573160e) was verified on 13 December 2026. All three roles opened [Testing guides](https://imt.sb.zengineeringapp.com/api/guides) from the account menu. The release includes company tabs, scheduled refresh and revenue reporting. The guide links below cover 198 acceptance items. Reviewer sign-off is pending.

Use separate browser profiles for Manager, BDA and Sales. Keep all credentials and real prospect details out of test notes. Use the fictional CSVs. Live AI checks require an AI key and published training. Send tests require a test mailbox that captures all mail. Never contact real prospects.

See [build notes](../plans/imt-v2/STATUS.md) and the [implementation plan](../plans/imt-v2/plan.md).

## Guides by phase

| Phase | Sandbox status | Test guide | Team guide | Fictional CSV |
|---|---|---|---|---|
| **Phase 1** (Steps 1 to 7, DNA, shell, style) | Live, walkthrough pending | [phase-1/test-guide.md](phase-1/test-guide.md) | [phase-1/user-guide.md](phase-1/user-guide.md) | [phase-1/test-companies.csv](phase-1/test-companies.csv) |
| **Phase 2** (Brand mailboxes, caps, rhythm, guards, Inbox) | Live, walkthrough pending | [phase-2/test-guide.md](phase-2/test-guide.md) | [phase-2/user-guide.md](phase-2/user-guide.md) | [phase-2/test-companies.csv](phase-2/test-companies.csv) |
| **Phase 3** (Campaigns, form, queues, tabs, refresh, scorecard) | 3.1 to 3.6 live on build 11 | [phase-3/test-guide.md](phase-3/test-guide.md) | [phase-3/user-guide.md](phase-3/user-guide.md) | [phase-3/test-companies.csv](phase-3/test-companies.csv) |
| **Phase 4** (Image, video, Audit sent, WhatsApp, AI cost) | Partial only: `4.4` and `4.5` live on sandbox, `4.1` to `4.3` and `4.6` not complete | See safe smoke checks below | Not written yet (`4.6` pending) | None yet |
| **Phase 5** (Suggested rules, batch approval, revenue) | 5.1 to 5.3 live on build 11 | [phase-5/test-guide.md](phase-5/test-guide.md) | [phase-5/user-guide.md](phase-5/user-guide.md) | [phase-5/test-companies.csv](phase-5/test-companies.csv) |
| **Phase 6** (Multi-customer IMT) | Not started yet | None yet | None yet | None yet |

The older build 4 document [phase-1/test-guide-interim.md](phase-1/test-guide-interim.md) is retired and now points to [phase-1/test-guide.md](phase-1/test-guide.md) and this index.

## Project archive checks for releases after build 11

When the health endpoint identifies the application as IMT, sign in as Manager and open project settings. Confirm **Archive project** appears beside the deletion controls. Check that BDA and Sales cannot archive a project. Leave **Sandbox test project** active. Run archive and restore tests only on a disposable project with no queued mail, active jobs or connected mailboxes.

## Phase 4 read-only checks

- **4.4** Open Settings as Manager and find **WhatsApp click-to-chat**. Check that the default is Off. Confirm the setting is hidden for BDA and Sales. Leave settings unchanged and do not open a chat.
- **4.5** In Manager settings open **AI cost**. Check the month and model prices. Unknown prices should read **Not priced**. Confirm BDA and Sales cannot access the workspace cost panel. Do not save prices or start a paid check.

## Build 11 checks

These checks keep your project data unchanged.

1. **Company page 4 tabs (`3.4`):** Open any company page and confirm the four tabs **Profile**, **Outreach**, **Qualification**, and **Activity** replace the old tabs, with legacy `#projects/<id>/leads/<leadId>/overview` and `/dna` links landing on **Profile**.
2. **Company refresh (`3.5`):** As `sb-manager`, open **Settings → Company refresh** and confirm the **Off** badge, default caps (`25` daily, `2,000,000` monthly tokens), and `22:00 to 06:00 Dubai time` window without enabling it. Open **Today → What changed** across all three roles.
3. **Revenue scorecard (`5.3`):** Open **Companies** and **Pipeline** as `sb-manager` and `sb-sales` to confirm **Monthly revenue added** and the **Open scorecard** revenue columns, then confirm `sb-bda` sees no revenue cell or revenue columns.
4. **Testing guides page (`/api/guides`):** Open the Account menu on `https://imt.sb.zengineeringapp.com` as `sb-manager`, `sb-bda`, and `sb-sales`, click **Testing guides**, and confirm `/api/guides` loads the phase links while an unauthenticated private window receives `401`.
