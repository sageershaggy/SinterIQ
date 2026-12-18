# IMT v2 build status (handoff file)

**Read this first if you are taking over orchestration** (Claude, Codex or a person).
Updated after every merge. Last update: 18 Dec 2026.

> **Who is orchestrating now: CLAUDE (since 17 Dec 2026), with Codex as second coder and reviewer, and agy as assistant.**

## Salesforce-parity programme (started 18 Dec 2026): start here
Plan: [salesforce-parity/README.md](salesforce-parity/README.md). The user approved everything and asked for no back-and-forth.
Rule from the user: no coder is ever idle until everything is finished; reassign the moment one finishes.
Reports go to the session scratchpad as `report-<stream>.md`; launch notes are `launch-<stream>.md` beside them.

State at about 09:30 IST, 18 Dec. Every planned feature stream is built; the work is now fixes, merges and QA.

Merged into `feat/imt-assistant`: W1-A..D, W2-A (+ nits), W2-B, W2-C, W3-B, W4-A1, W4-D, W5 UX pass, W4-A2 (+ 9 review fixes),
and the stage-history rebuild fix `4ddab55` (deal triggers blocked the legacy upgrade). Last full suite before the last
three merges: 1522 / 1524; both failures were that rebuild bug, now fixed.

Committed on their own branches, waiting to merge:
- `fix/wiring` (`-n`, 31cc72a): W2-B screens in navigation, contacted-again, UTM, Sales call brief button, deal forecast in
  the call brief, calendar invite on company page and Calls. Codex review running (`report-review-wiring.md`).
- `feat/imt-assistant-w4bc` (`-p`): W4-B + W4-C combined (testVersion 8) + W4-B fixes `bd99b8e` (10 findings). agy is
  fixing 5 W4-C findings there (uncommitted); agy also verifying the W4-B fixes read-only (`verify-w4b-fixes-agy.md`).
- `feat/imt-assistant-w3a` (`-g`, 4fdb33d): Codex is fixing 16 review findings (7 high: send-later race, send-time gates,
  legacy templates, server-side AI approval, voice-kit privacy, outbox contact data, no-reply branches).
- `fix/integration-review` (`-q`, from 2510c83): Codex is fixing 15 findings from the integration bug hunt, including
  the release blocker: compose files must forward IMT_STAGE_MIGRATION (set it once on deploy, never hard-coded).
- `docs/guide-draft` (`-b`): user and test guide drafts updated for everything; `<!-- verify after fixes -->` markers.

Next: merge wiring, integration fixes, W3-A, W4-BC; full suite; independent full reviews by Codex (fresh) and Claude;
Chrome checks of every role at 1440/1024/390 (Claude only, persistent profile); final guide book. Then ask the user once:
paid AI eval, push, sandbox deploy. After the sandbox merge: Claude, Codex and agy each test independently.
Local test IMT runs from `SinterIQ-assistant-d` (frozen at the tested build, port 3100). Do not merge into `-d`.

## Assistant Release 2 (17 Dec 2026)

- **Ask IMT (read-only chat, shipped locked):** Tasks 2.1 to 2.15 built locally on the assistant worktree, not pushed or deployed. Adds private per-person conversations, Manager settings (`Settings → Assistant`) and double lock (`IMT_ASSISTANT_CHAT=1` + `IMT_ASSISTANT_TESTED`), durable monthly token budget, safe projections, built-in read-only skills/tools, live access re-checks, chat panel UI (`Assistant` with `Start my day` and `Ask IMT`), offline evaluation harness and spending guard, updated guides under `docs/guides/assistant/`, and Access/Privacy/Skills/Cost invariants in `AGENTS.md`. The fresh Codex review found 20 points: 17 fixed, 3 declined with reasons (View as switched on and off inside one answer by the same Manager; finding a person's record by a name the user typed; more than 500 calls due for one BDA). Local paid test on 17 Dec 2026 with OpenAI `gpt-6-luna`: 19/20 on the first run, 20/20 after clearer instructions, all answers read by Claude. Chat is unlocked only on the local test IMT. The user then asked for assigning from chat: a Manager asks, checks a card and presses Confirm ([plan](../../superpowers/plans/2026-12-17-imt-assistant-confirm-assign.md)). Built, reviewed by Codex (11 points: 10 fixed, 1 declined because a company name may contain a colleague's first name) and checked in Chrome with a scripted AI. The paid test for this version passed on 18 Dec 2026 with OpenAI `gpt-6-luna` (20 of 20 questions, 5 of 5 assignments), and the local test IMT now runs it. Full suite: 1,349 tests, 0 failures. Next: the user tries it locally, then sandbox with their approval.

## Assistant Release 1 (17 Dec 2026)

- **Start my day (no AI):** Tasks 1.1 to 1.7 complete on the assistant worktree. Added the team guide and 34-check test guide under `docs/guides/assistant/`, allowed the `assistant` guide folder in `server/guides.ts` and `Dockerfile`, and recorded the brief invariant in `AGENTS.md`. Local verification and walkthrough pending; nothing pushed or deployed.

## Latest handoff (14 Dec 2026)

- Sandbox build 17 at `b7f2690` passed 69 live Chrome checks across Manager, BDA and Sales with a connected database. See the [browser report](../../guides/browser-qa.md).
- The next Sandbox update fixes first outreach formatting. The delivery check verifies plain text, the unsubscribe footer and headers, the hidden copy and the exact inline PNG in the follow-up. See the [email report](../../guides/phase-4/mime-qa.md).
- The [migration rehearsal](../../guides/phase-1/migration-rehearsal.md) used 24 synthetic companies. The [video test](../../guides/phase-4/qa-report.md) used a simulated provider. The [local Chrome suite](../../../scripts/qa/README.md) covers the sequence, blocked image, inbox and scheduled refresh.
- Keep real delivery disabled for QA. Human acceptance, a rehearsal on an approved database copy, paid provider verification and external delivery checks remain open. Phase 6 onboarding awaits the agreed volume and review. Brand DNA remains on hold.

## Earlier handoff (13 Dec 2026)
- **Sandbox build 16 deployed and verified** at a8d2c82 with a connected database, 1,048 passing local tests, a clean dependency audit and successful GitHub and Jenkins checks. [Release and browser QA](../../guides/browser-qa.md) records 62 live Chrome observations. All three roles opened ten guides. Manager-only settings and mobile width passed. No real sends. The follow-up adds live screenshots and aligns weekly audit settings with adjacent controls. Reviewer sign-off and Phase 6 readiness are still open.

- **Mobile and CI follow-up.** [Defect report](../../guides/browser-qa.md) includes 47 role and page combinations at three widths. Fixed Signals overflow and a duplicated BDA queue. The first GitHub check at 8f38578 stopped before deployment when the test client closed its temporary listener during the 12-request audit test. The revised fixture holds one loopback listener until all responses arrive. The expected 10 accepted and 2 refused requests are unchanged.

- **Release verification.** The original build 15 passed 1,018 tests. The first integration suite passed 1,046 tests. Focused follow-up checks covered the three image layouts, a blocked stage shortcut, and the Chrome capture form fix. The real extension passed 15 local checks including one-time claim and duplicate detection. Final deployment verification belongs to the Sandbox pipeline.
- **Integration handoff, 13 Dec evening.** Phase 1 through 5 guides and Chrome evidence are in [the test index](../../guides/README.md). The initial public signup now requires a provisioned Manager and readable system email configuration. The first administrator remains a deliberate setup step. Phase 4 integration includes the Day 4 renderer, video, audit reservations, and the 26-case guide. No real mail or production changes.
- **Phase 6 readiness.** The Phase 5 review and evidence of 2 to 3 interested companies per day are still outstanding. Before customer onboarding, confirm pricing, AI key ownership, data export and retention policy. Inventory the real DNA refresh keys before building 6.1. For 6.3, isolate signup domains and the extension origin per install. The export command in 6.4 depends on 6.5. Brand DNA is a separate proposal.

- **D11 and D15 decided 13 Dec.** The video reply exception is only for Sales after hand-off at Replied or later. Manual audit logging is approved. Use the 4.2 and 4.3 defaults including 10 per workspace per Dubai week. Day 4 images use our branding and the prospect's name and verified facts only. The separate Brand DNA add-on remains on hold.
- **Build 15 verified** at df3cda2. The isolated Sandbox QA project used two paid company checks and a simulated call. No messages left the real mailbox. Keep it inactive. Use local capture-only fixtures for delivery tests.


- **Docker verification test fix merged into sandbox** at cf5718e. The complete suite passed 1018 with and without the historic handbook. This release includes project archive controls, mobile guide layout and nine screenshots. Confirm the live build at /api/health and use docs/guides/README.md as the test index.

- **Docker verification test fix merged into sandbox** at cf5718e. The complete suite passed 1018 with and without the historic handbook. This release includes project archive controls, mobile guide layout and nine screenshots. Confirm the live build at /api/health and use docs/guides/README.md as the test index.

- **Legacy migration test fixture merged into phase-2** at 37e0d21. Sandbox Jenkins build 14 failed at Verify on test 704. Reproduced with the handbook absent. The test now creates its historical source marker if absent, keeping all assertions intact. Lint, build and all 1018 tests passed without the handbook.

- **Sandbox release checks merged** at 6b4dc7b. The previous workflow only confirmed a queued Jenkins job. Build 11 remained live after the cdb39b4 deployment request and retry. The sandbox-only workflow now waits for the exact commit and database health. Four simulated checks passed. Both phase and sandbox runs passed 1018.

- **Project archive and updated guide books merged into sandbox** at cfb0e15. Combined phase checks passed all 1018 tests. Sandbox docs/guides is the testing reference, including the interim pointer, four phase guides and the partial Phase 4 checks. Build 11 is the verified screenshot baseline. Verify the newer mobile layout and IMT health response after deploy. Existing projects were left active.

- **0.4, mobile guide fix and nine live screenshots merged into phase-2** at c92bdfb. Build 11 (573160e) verified on all three roles, guides and downloads available. Anonymous guide access returned 401. The Phase 5 mobile overflow was reproduced and fixed. All 32 local layout checks passed. Archive passed 1008 on task, guides passed 1006. See docs/guides/README.md. Live AI and email walkthroughs still require setup.

- **Sandbox guide index and phase integration merged** at 16cb88b. Combined phase suite passed 1006 before the sandbox merge. See docs/guides/README.md for the build matrix and links. All four guide sets cover 198 items. Verify health and the three roles after deployment. Project archive remains on its own branch with 48 targeted tests passed.

- **Guide books and authenticated guide page merged into phase-2** at f33c483. Phase 2 passed 996 after 3.5. Guide serving passed 944. Phase 3 and 5 guide drafts cover 42 and 13 items. Keep the full docs/guides folder, plans and notes on sandbox. Check the deployed build before live testing.

- **3.5 merged into phase-2** at 80b68b4. Retained both revenue and refresh rules in AGENTS.md. 980 passed on task with Chrome checks plus focused owner-only regression. 1.15 passed 934 after merge. Include all tracked guides, plans and notes in sandbox.

- **Phase 1 guides merged** at c0527aa. All 17 Phase 1 tasks merged. Reviewer walkthrough pending. 3.5 passed 980 and focused owner check, revenue passed 956 post-merge.

- **Sandbox build 10** at 3c5a236. Both 1.17a suites passed 934. Health and all three sandbox accounts verified. View as is at top right for Manager only. 1.15 guides include five screenshots and pass 105/105 coverage. Live reviewer sign-off pending.
- **In progress** 0.4, live verification of 3.7 and 5.4 and offline validation for 4.2 and 4.3. D11 and video defaults pending. 5.3 integrated with the new Profile link in b271e47. 3.5 is suggestion-only for requalification.
- **Local CPU** Another Codex terminal is active. Keep test concurrency at 4, limit new full suites to one at a time, run our processes below normal priority on four of twelve processors while sharing this machine.

- **5.3 merged into phase-2** at a2bc9de. 946 passed before merge, 3.4 passed 940 after merge. 3.5 server with company tabs passed 973. Revenue retest in progress.

- **3.4 merged into phase-2** at 1562103. Reviewed 940 tests and three-role Chrome checks. Retesting after merge. Phase 1 and sandbox passed 934 each with the Docker fixture. Sandbox push 3c5a236.

- **3.4 merged into the 3.5 task branch** at 6ebd206. Local dependency only. 3.4 and 3.5 server passed 940 and 963 respectively. Verifying together before UI integration. 0.4 and 1.15 drafts in parallel.

- **1.17a merged into local sandbox** at 3c5a236. Retesting Phase 1 and sandbox before push.

- **1.17a merged into phase-1** at bae028b. Both 2.6b merges passed 934. Jenkins accepted d5d5e6c but health stayed on build 8. Docker had excluded required prototype HTML. 3.5 server a7ce994 passed 963 on updated base, needs Profile integration.

- **2.6b merged into local sandbox** at d5d5e6c. Phase 1 and sandbox each running their own full post-merge suite before push.

- **2.6b merged into phase-1** at 5378bbc. Single creation timestamp fixes a 1 ms mismatch in the sandbox run. Task branch passed 934 with no test changes. 3.4 a6e9e0b and 5.3 eec4d1b reviewed, awaiting integration.

- **Navigation and styling merged into local sandbox** at 3d346d7. Phase 1 passed 934 after merge. Sandbox recheck pending. 3.4 passed 940 and 5.3 passed 946 on their task branches. 3.5 server checks passed 33, pending integration after 3.4.

- **1.17 merged into phase-1** at 355ac71. Navigation passed 930 after merge. Styling passed 934 before merge. Chrome verified self-hosted fonts and mobile layout for Manager, BDA and Sales. Recheck before sandbox.

- **Sandbox build 8** verified via health at 43d2637 with connected database. Includes 1.13, 1.14, 5.2 and 3.6. All 930 tests passed before push. 1.16 is local.
- **Parallel tasks** 1.17, 3.4, 3.5 server logic and 5.3 in separate worktrees. Integrate 3.5 after 3.4. User decision for 3.5 on 13 Dec: refresh off until enabled. Start at 25 daily and 2 million tokens monthly, 22:00 to 06:00 Dubai. Suggest requalification to the owner and wait for an authorised click. No automatic requalification.

- **1.16 merged into phase-1** at 54870bd. 930 passed on task branch. Rechecking after merge. Sandbox 43d2637 passed 930 and was pushed separately without 1.16.

- **Reviewed set merged into local sandbox** at 43d2637. Phase 2 guides 921 passed. Combined Phase 1 930 passed. Sandbox verification before push.

- **Phase 2 merged back into Phase 1** at ea646ad. Combined base for 1.16 with Campaigns and Inbox. 1.14 passed 711 tests after merge. Full combined verification running.

- **2.9 guides merged into phase-2** at e9edcea. 38 of 38 acceptance items mapped, all 921 tests passed after the test clock fix. Sandbox sign-off remains pending.

- **1.14 merged into phase-1** at 8e04945. 711 passed and local browser checks passed. User decision: merge phase-2 back into phase-1 before implementing 1.16 there. Keep View as at top right.

- **2.6a test clock fix merged into phase-2** at 3421fda. All 921 passed on its task branch. 2.9 has the same intermittent test failure on its older base and no app changes.

- **Sandbox** build 7, `a6af4a2`, verified by health and by signing in as each test role. Manager View as is at the top right. Keep it there through 1.16 and 1.17. The sidebar links scroll above the account footer.
- **Live features** 1.1?1.12 plus 1.12a, 2.1?2.8, 3.1?3.3, 4.4?4.5, 5.1. The Phase 1 interim guide covers 1.1?1.11 on build 4.
- **Phase 1** 1.13 merged at 3cd4d99 after redirect, D14 and concurrency fixes. 702 tests passed before and after merge. 1.14 in progress in SinterIQ-p1-t14.
- **Phase 2** merged DNA at d37eed2 (891 passed), 5.2 at e157a44 (905 passed), 3.6 at b35a18b (920/921, unrelated open-image test assumes a 100 ms setup time). Task 2.6a fixes that fixture in SinterIQ-p2-t06a.
- **Guides** 2.9 drafted in SinterIQ-p2-t09 against build 7, 38/38 acceptance items mapped with eight screenshots. Live walkthrough pending AI key, published training, test mail and reviewer sign-off. Sixteen merged task worktrees removed. Keep old p1-t13 draft until safe to remove.
- **Next** Sandbox verification and 1.15. Follow with 3.4, 3.5 and 5.3. Keep Brand DNA on hold and wait for D15 before 4.1.
- **D13 decided** Manager and assigned BDA may edit and publish rules. Only Managers batch approve, see impact and start project-wide jobs. Open D1 names, D4 second brand, D8 to D10, D12, D16 to D18. Production credentials and Jenkins token revocation are user tasks.

## Handoff to Codex (13 Dec 2026): start here

**Paused at:** Phase 1 merged through 1.12 (686 tests pass); Phase 2 branch has Phase 1 up to 1.11
plus 2.1, 2.2, 2.4, 3.1, 4.5 (701 tests pass on 2.2's branch). Sandbox runs Phase 1 up to 1.11.

**Five agy builds were still running when Claude paused.** They finish on their own and commit on their
task branch with a `REPORT.md`; none is merged. For each, check `git -C <worktree> log --oneline -3`,
read `REPORT.md`, review, then merge:

| Task | Worktree / branch | Merge into | Review focus |
|---|---|---|---|
| 1.13 Company DNA | merged into both phases | p1-t13b | 702 and 891 passed |
| 2.3 Sending health | `SinterIQ-p2-t03` / `feat/imt-v2-p2-t03` | phase-2 | DNS-only lookups, auto-pause above 2% logged, Manager-only routes, no passwords returned |
| 2.5 Contact rhythm | `SinterIQ-p2-t05` / `feat/imt-v2-p2-t05` | phase-2 | every hard-coded "3 steps" changed; call-task step never sends; gate, cap and brand rules on every email step; no FK to funnel_enrollments |
| 3.2 Public campaign form | `SinterIQ-p3-t02` / `feat/imt-v2-p3-t02` | phase-2 | **security-critical**: /c/:token outside /api, Origin check, unguessable token, rate limits, honeypot, 8 KB urlencoded limit, signed time token must have `enc:v1:` prefix, nothing echoed, not embeddable, AGENTS.md public-writers invariant |
| 3.6 Weekly scorecard | `SinterIQ-p3-t06` / `feat/imt-v2-p3-t06` | phase-2 | reads stage history/hand-offs/deals, not analytics.ts; weeks Mon–Sun Asia/Dubai; people by account id |

**Queue after that (in order):**
1. Phase 1: 1.14 DNA view (after 1.13) → **1.16 app shell + navigation from the mock-up** (alone; touches every page) → **1.17 mock-up visual style** → **1.15 guide books** (after Phase 1 is deployed to the sandbox).
2. Phase 2: 2.6 first-email guards (after 2.5: same send code) and 2.7 daily target per BDA → 2.8 inbox for owners → merge latest phase-1 into phase-2 → 2.9 guide books.
3. Phase 3: 3.3 (after 3.2), 3.4 and 3.5 (after 1.13/1.14) → 3.7 guide books. Phases 4–6 follow their READMEs.
4. Sandbox: after Phase 1 is complete, merge `feat/imt-v2-phase-1` into `sandbox` and push (see Sandbox below).

**Waiting for the user, do not build:** `dna-brand-plan.md` (Brand DNA add-on, decisions D16 to D18); plan.md §2 open decisions (D1 names, D4 second brand name, D8 to D10 and D12).

**How each brief was written:** copy `.imt-brief.md` from any finished worktree (for example `SinterIQ-p2-t05`) and change the task, context and rulings; keep the "Working rules" section. Tests use `--test-concurrency=4`. Keep at most 5 agy builds at once (the user's PC is 12 cores; Defender exclusion for `D:\Furquan\Projects` is in place).

## How the work is run

- **Plan:** [plan.md](plan.md) (decisions §2, design calls §3). **Task files:** `phase-N/task-NN-*.md`. A task file is the spec; follow it exactly.
- **Branches:** `feat/imt-v2-phase-1` (worktree `D:/Furquan/Projects/SinterIQ-imt-v2`) and `feat/imt-v2-phase-2` (worktree `D:/Furquan/Projects/SinterIQ-imt-v2-p2`). Phase 3/4 tasks currently branch from phase-1 and merge into the phase-2 branch after Phase 1 is complete.
- **One worktree and branch per task:** `D:/Furquan/Projects/SinterIQ-pX-tNN` on `feat/imt-v2-pX-tNN`, created from the phase branch. `node_modules` is a junction to `D:/Furquan/Projects/SinterIQ/node_modules`. Make one with:
  ```sh
  git -C D:/Furquan/Projects/SinterIQ-imt-v2 worktree add -b feat/imt-v2-pX-tNN D:/Furquan/Projects/SinterIQ-pX-tNN feat/imt-v2-phase-1
  cmd //c mklink //J "D:\Furquan\Projects\SinterIQ-pX-tNN\node_modules" "D:\Furquan\Projects\SinterIQ\node_modules"
  ```
- **Implementer:** the `agy` CLI. Each worktree has `.imt-brief.md` (what to build, binding rulings, working rules); agy commits on the task branch and writes `REPORT.md`. Run from PowerShell, in the worktree, in the background:
  `agy --dangerously-skip-permissions --output-format text --model gemini-4-neon-xhigh -p 'Read the task brief in .imt-brief.md and carry it out.' *> agy.log`
  (use `gemini-4-neon-high` for UI/simple tasks). Copy the "Working rules" section from an existing brief.
- **Review before merge (never skip):** read REPORT.md; `git diff --stat`; read security-relevant code (roles, gate, migrations, public routes, Sales access); check that edited old tests were not weakened; confirm `npm run lint`, `npm test`, `npm run build` pass. Then merge into the phase branch with `git merge --no-ff`, resolve conflicts by keeping both sides' features, run the full suite again, commit.
- **Clean up after the sandbox merge:** once a task branch is in `sandbox`, delete its worktree with `bash docs/plans/imt-v2/cleanup-worktrees.sh <task ids>` (it removes the node_modules junction first, never the real node_modules, and skips anything unmerged or with uncommitted changes). Keep the branches. Never pass a task that is still building.
- **Every phase ends with a guide-book task** (1.15, 2.9, 3.7, 4.6, 5.4, 6.6): `docs/guides/phase-N/user-guide.md` (per role) and `test-guide.md` (sandbox test cases), written after the phase is deployed to the sandbox. A phase is not finished without them.
- **Never:** push phase branches, merge to `main`, or deploy production without the user. Never add a FOREIGN KEY to `call_logs`, `funnel_enrollments`, `signals`, `signal_queries` (rebuilt by drop+rename). Count people by account id, never display name.
- **Machine load:** run at most **5 agy builds at once** (3 before the Defender exclusion), and run tests with `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/*.test.ts` (the full parallel suite on many worktrees pins the CPU; Windows Defender scanning the worktrees adds to it).
- **Test baseline:** 473 tests before v2; occasional PDF-timeout flakes when several suites run at once. Re-run a single failing file before believing it.

## Decisions in force (from the user and the plan)

- Roles: Manager (`admin`), BDA (`researcher`), Sales (`sales`). Only the Manager can switch views ("View as", read-only, logged). BDA and Sales never see it.
- Qualified and Not a fit are only a person's decision (`markQualified` / `markNotAFit` in `server/stages.ts`); an AI run never moves the stage. `qualifiesForStage` = a current check and stage New or Assigned. "Qualify anyway" is allowed below the threshold (setting, default 60; the AI's own floor stays 50).
- Won, Lost, Call booked and Later are set only from Sales leads (deal value, lost reason, booked call, later date). Proposal may be set by hand.
- Not a fit: reason = the person's notes or "Not a fit"; allowed from New, Assigned or Qualified.
- The qualified gate is on the server: send, call and contact email/phone are refused or blanked for New, Assigned, Not a fit (Manager included).
- Brands: "Innovista Digital" (default) and "Second brand" (placeholder name). Brand fixed at first email. Sales may send only the audit video to a company at Replied or later (Phase 4).
- Company DNA: the server crawls only the company's own site (HTML + text stored); LinkedIn and other profile sites only through the extension's "Save to company DNA"; company pages only (D14); Manager edits DNA questions (5 built in + up to 10).
- Open decisions for Sageer: plan.md §2 (D1 names, D4 second brand name, D8 to D10 and D12).

## Task status

| Task | State | Branch / worktree | Notes |
|---|---|---|---|
| 0.5 Placeholder guard, footer | merged | p0-t05 | |
| 1.1 Sales role | merged | p1-t01 | accounts rebuilt FK-off; salesGuard deny-by-default |
| 1.2 Stages + migration | merged | p1-t02 | prod boot needs `IMT_STAGE_MIGRATION=apply` after the dry run (`npm run stages:dry-run`) |
| 1.3 Qualified gate | merged | p1-t03 | |
| 1.4 Add companies | merged | p1-t04 | imports now require a list name |
| 1.5 Assign / share evenly | merged | p1-t05 | |
| 1.6 Check and qualify | merged | p1-t06 | moveStage Rule 4 tightened |
| 1.7 Brands | merged | p1-t07 | |
| 1.8 Give to Sales | merged | p1-t08 | |
| 1.9 Sales leads + deals | merged | p1-t09 | AGENTS.md scope now allows deals |
| 1.11 Company header | merged | p1-t11 | |
| 1.10 Today per role | merged | p1-t10 | |
| 1.12a Manager switcher | merged into phase-1 | p1-t12a | 1112198 |
| 1.13 Company DNA | merged into both phases | p1-t13b | 3cd4d99 and d37eed2 |
| 1.12 View as | merged | p1-t12 | global read-only guard after CSRF |
| 1.14 DNA view | merged into phase-1 | p1-t14 | 8e04945, 711 tests passed |
| 1.16 App shell and navigation | merged into phase-1 | p1-t16 | Chrome checked all three roles at 1440, 1024 and 390 |
| 1.17 Mock-up visual style | merged into phase-1 | p1-t17 | 934 passed before merge. All roles checked in Chrome. |
| 1.15 Guide books (Phase 1) | merged, walkthrough pending | p1-t15 | 105 checks, 5 images, build 10 |
| 0.3 AGENTS.md v2 scope | merged | p0-t03 | |
| 0.4 Rename to IMT, archive Sintertechnik | merged into phase-2 | p0-t04 | Existing projects stay active until a Manager archives them. |
| 2.1 Mailboxes per brand | merged into phase-2 | p2-t01 | leadEffectiveBrandId now uses 2.4's resolveBrand |
| 2.4 Brand suggestion | merged into phase-2 | p2-t04 | |
| 2.2 Daily cap, rotation, warm-up | merged into phase-2 | p2-t02 | cap checked inside the send reservation |
| 2.3 Sending health | merged into phase-2 | p2-t03 | |
| 2.5 Contact rhythm | merged into phase-2 | p2-t05 | 4 steps, call tasks never send |
| 2.6 First-email guards | merged into phase-2 | p2-t06 | first email plain, no pixel; opt-out kept |
| 2.7 Daily target per BDA | merged into phase-2 | p2-t07 | counts by sent_by_account_id |
| 2.8 Inbox for owners | merged into phase-2 | p2-t08 | BDA sees own replies only |
| 3.1 Campaigns | merged into phase-2 | p3-t01 | |
| 3.2 Public campaign form | merged into phase-2 | p3-t02 | token hashed, escaped, rate-limited |
| 3.4 Company tabs | merged into phase-2 | p3-t04 | 940 passed before and after merge |
| 3.5 Scheduled DNA refresh | merged into phase-2 | p3-t05 | 980 passed before merge. Disabled until enabled, manual requalification only. |
| 3.7 Guides | merged into phase-2 | p3-t07 | 42 acceptance items, 4 live screenshots. Reviewer sign-off pending. |
| 5.3 Revenue scorecard | merged into phase-2 | p5-t03 | 956 passed after integration |
| 5.4 Guides | merged into phase-2 | p5-t04 | 13 acceptance items, 5 live screenshots. Reviewer sign-off pending. |
| 3.3 They came to us priority | merged into phase-2 | p3-t03 | |
| 4.1 Company image | integrated | p4-t01 | Windows renderer and follow-up capture verified |
| 4.2 Video replies | integrated | p4-t02 | D11 approved. Only a fixed video reply for Sales after hand-off |
| 4.3 Weekly audits | integrated | p4-t03 | Cross-project cap and visibility tested in Chrome |
| 4.6 Guide books | integrated | p4-t02 | 26 acceptance items mapped. Human review pending |
| 4.4 WhatsApp opt-in + click-to-chat | merged into phase-2 | p4-t04 | no API; switch off by default |
| 5.1 Suggested rules | merged into phase-2 | p5-t01 | |
| 2.9 Guide books | merged into phase-2 | p2-t09 | e9edcea, build 7, walkthrough pending |
| 5.2 Batch approval | merged into phase-2 | p5-t02 | cb8c310 implements updated D13. 905 passed on integration |
| 3.6 Weekly scorecard | merged into phase-2 | p3-t06 | 714 tests passed including timing limit |
| 4.5 AI cost | merged into phase-2 | p4-t05 | |

See the latest handoff above for current branch heads.

## Sandbox

- https://imt.sb.zengineeringapp.com — branch `sandbox` (pushed), `Jenkinsfile.sandbox`, Jenkins job `imt-sandbox`, credential `imt-sandbox-env`, compose project `imt-sandbox`, port 8111. Built and run locally on the VPS (no Docker Hub). Setup notes: `deploy/jenkins/SANDBOX.md` on the sandbox branch.
- To deploy: merge `feat/imt-v2-phase-1` into `sandbox`, push; the GitHub action triggers Jenkins (if the trigger times out, start job `imt-sandbox` in Jenkins).
- Deployed now: build 7, `a6af4a2`. Users: `sb-manager`, `sb-bda`, `sb-sales` (passwords given to the user), and the user's own Manager account.

## Proposed, not yet approved

- [dna-brand-plan.md](dna-brand-plan.md): Pomelli-style Brand DNA add-on (tasks D.1–D.6, decisions D16 to D18). Do not build until the user approves.

## Known issues for the user

- Production Jenkins job `sinteriq` fails at Docker Hub login (`dockerhub-yasin` credential invalid); production still runs a manual deploy of 26004b7 from 11 Dec.
- The Jenkins API token pasted in chat on 13 Dec should be revoked.
