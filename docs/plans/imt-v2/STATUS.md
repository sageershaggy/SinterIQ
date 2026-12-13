# IMT v2 build status (handoff file)

**Read this first if you are taking over orchestration** (Claude, Codex or a person).
Updated after every merge. Last update: 13 Dec 2026.

> **Who is orchestrating now: CODEX (Claude stopped 13 Dec 2026 at 96% of its weekly limit).**

## Latest handoff (13 Dec 2026, read this before the older section below)

- **3.6 merged into phase-2** at b35a18b. 5.2 passed 905 tests. Scorecard on Today and the project lead list. Sandbox build 7 a6af4a2 verified for all three roles with Manager switcher in the top right.

- **5.2 merged into phase-2** at e157a44. Manager and assigned BDA edit and publish under D13. Prior DNA integration passed 891 tests. Verification running.

- **1.13 merged into phase-2** at d37eed2. Phase 1 passed all 702 tests after merge. Phase 2 uses the existing cost recorder. Sandbox switcher build a6af4a2 pushed after 875 tests passed.

- **1.12a merged into phase-1** at 1112198. Manager View as moved to the top right. The sidebar links scroll separately from the account footer. 686 task tests passed, plus Chrome desktop and mobile checks. Phase-1 post-merge lint, build and 686 tests passed. Local sandbox merge a6af4a2 under test before pushing.

- **Phase 1** branch `feat/imt-v2-phase-1`: merged through 1.13 + interim test guide (`docs/guides/phase-1/test-guide-interim.md`).
- **Phase 2** branch `feat/imt-v2-phase-2` (worktree `SinterIQ-imt-v2-p2`, head after "merge: IMT v2 task 5.1"): Phase 1 up to 1.12 + **all of Phase 2 (2.1–2.8)** + 3.1, 3.2, 3.3 + 4.4, 4.5 + 5.1. 843+ tests pass.
- **Sandbox:** `sandbox` = phase-2 merged and pushed (962e5f8); Verified Jenkins `imt-sandbox` build 5 and then build 6 live at https://imt.sb.zengineeringapp.com/api/health on 13 Dec, SHA `962e5f8`, database connected.
- **In flight:**
  - **1.13 merged into phase-1** at 3cd4d99. Reviewed 084c4d4 and fixed redirect handling and D14 in 5f8375e. 702 task tests passed. Post-merge verification running before phase-2 integration.
  - **5.2 batch approval** in `SinterIQ-p5-t02` (merges into phase-2). **D13 decided 13 Dec**. Managers and assigned BDAs can edit drafts and publish. Keep batch approval, impact and project-wide jobs Manager-only. Check both UI and routes against this decision because agy started with the earlier brief.
  - **3.6 scorecard** committed 4ec8c6b. 714 tests, lint and build passed. Wire the summary into Today on integration with phase-2.
- **agy hang:** agy sometimes starts tests as a background job and then waits forever. Every brief must say: "Run every test command in the FOREGROUND and wait for it to finish. Never start tests as a background job." If a build's log stops moving for over an hour and its CPU stays flat, stop the agy process and finish or restart the task.
- **Next after that:** 2.9 guide books (from the sandbox build), then cleanup worktrees in sandbox (`bash docs/plans/imt-v2/cleanup-worktrees.sh <ids>`), 1.14 → 1.16 → 1.17 → 1.15, 3.4/3.5 after DNA, 5.3. 4.1 waits for the user's D15 decision (dna-brand-plan.md).
- **User items:** revoke the Jenkins API token pasted in chat; fix the production `dockerhub-yasin` credential; sandbox needs an AI key and published training for step 3 tests.

## Handoff to Codex (13 Dec 2026): start here

**Paused at:** Phase 1 merged through 1.12 (686 tests pass); Phase 2 branch has Phase 1 up to 1.11
plus 2.1, 2.2, 2.4, 3.1, 4.5 (701 tests pass on 2.2's branch). Sandbox runs Phase 1 up to 1.11.

**Five agy builds were still running when Claude paused.** They finish on their own and commit on their
task branch with a `REPORT.md`; none is merged. For each, check `git -C <worktree> log --oneline -3`,
read `REPORT.md`, review, then merge:

| Task | Worktree / branch | Merge into | Review focus |
|---|---|---|---|
| 1.13 Company DNA | `SinterIQ-p1-t13` / `feat/imt-v2-p1-t13` | phase-1 | **Based on an OLD commit (7ba92ee): expect many conflicts.** Keep everything from phase-1; add 1.13's files. SSRF (server/network.ts guards), robots.txt, gzip HTML never returned, quotes verified, LinkedIn never fetched, Sales rule via the role helper. After merge: wire `collectSources`+`runDna` into "Check the company" (1.6, server/check-decision.ts) and add Sales tests. |
| 2.3 Sending health | `SinterIQ-p2-t03` / `feat/imt-v2-p2-t03` | phase-2 | DNS-only lookups, auto-pause above 2% logged, Manager-only routes, no passwords returned |
| 2.5 Contact rhythm | `SinterIQ-p2-t05` / `feat/imt-v2-p2-t05` | phase-2 | every hard-coded "3 steps" changed; call-task step never sends; gate, cap and brand rules on every email step; no FK to funnel_enrollments |
| 3.2 Public campaign form | `SinterIQ-p3-t02` / `feat/imt-v2-p3-t02` | phase-2 | **security-critical**: /c/:token outside /api, Origin check, unguessable token, rate limits, honeypot, 8 KB urlencoded limit, signed time token must have `enc:v1:` prefix, nothing echoed, not embeddable, AGENTS.md public-writers invariant |
| 3.6 Weekly scorecard | `SinterIQ-p3-t06` / `feat/imt-v2-p3-t06` | phase-2 | reads stage history/hand-offs/deals, not analytics.ts; weeks Mon–Sun Asia/Dubai; people by account id |

**Queue after that (in order):**
1. Phase 1: 1.14 DNA view (after 1.13) → **1.16 app shell + navigation from the mock-up** (alone; touches every page) → **1.17 mock-up visual style** → **1.15 guide books** (after Phase 1 is deployed to the sandbox).
2. Phase 2: 2.6 first-email guards (after 2.5: same send code) and 2.7 daily target per BDA → 2.8 inbox for owners → merge latest phase-1 into phase-2 → 2.9 guide books.
3. Phase 3: 3.3 (after 3.2), 3.4 and 3.5 (after 1.13/1.14) → 3.7 guide books. Phases 4–6 follow their READMEs.
4. Sandbox: after Phase 1 is complete, merge `feat/imt-v2-phase-1` into `sandbox` and push (see Sandbox below).

**Waiting for the user, do not build:** `dna-brand-plan.md` (Brand DNA add-on, decisions D15–D18); plan.md §2 open decisions (D1 names, D4 second brand name, D8–D12).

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
- Open decisions for Sageer: plan.md §2 (D1 names, D4 second brand name, D8–D12).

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
| 1.13 Company DNA | merged into phase-1 | p1-t13b | 3cd4d99, pending integration into phase-2 |
| 1.12 View as | merged | p1-t12 | global read-only guard after CSRF |
| 1.14 DNA view | to do | — | after 1.13 |
| 1.16 App shell + navigation from the mock-up | to do | — | after 1.12 and 1.14 merge (touches every page; do not run beside other UI tasks) |
| 1.17 Mock-up visual style | to do | — | after 1.16 |
| 1.15 Guide books (Phase 1) | to do | — | last: after 1.16, 1.17 and Phase 1 on the sandbox |
| 0.3 AGENTS.md v2 scope | merged | p0-t03 | |
| 0.4 Rename to IMT, archive Sintertechnik | to do | — | touches many files; do after Phase 1 merges |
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
| 3.3 They came to us priority | merged into phase-2 | p3-t03 | |
| 4.4 WhatsApp opt-in + click-to-chat | merged into phase-2 | p4-t04 | no API; switch off by default |
| 5.1 Suggested rules | merged into phase-2 | p5-t01 | |
| 5.2 Batch approval | awaiting merge | p5-t02 | cb8c310 implements updated D13. 888/889, all 35 funnel tests passed on rerun |
| 3.6 Weekly scorecard | reviewed, awaiting merge | p3-t06 | 714 tests passed including timing limit |
| 4.5 AI cost | merged into phase-2 | p4-t05 | |

Phase 1 merged head: `feat/imt-v2-phase-1` after 1.13 + interim test guide (702 task tests). **Phase 2 code complete**: `feat/imt-v2-phase-2` has Phase 1 up to 1.12 + 2.1–2.8 + 3.1–3.3 + 4.4 + 4.5 (843 tests before 4.4). Sandbox build 5 includes 5.1 and the above. Guide books 2.9 pending.

## Sandbox

- https://imt.sb.zengineeringapp.com — branch `sandbox` (pushed), `Jenkinsfile.sandbox`, Jenkins job `imt-sandbox`, credential `imt-sandbox-env`, compose project `imt-sandbox`, port 8111. Built and run locally on the VPS (no Docker Hub). Setup notes: `deploy/jenkins/SANDBOX.md` on the sandbox branch.
- To deploy: merge `feat/imt-v2-phase-1` into `sandbox`, push; the GitHub action triggers Jenkins (if the trigger times out, start job `imt-sandbox` in Jenkins).
- Deployed now: build 5, `962e5f8`. Users: `sb-manager`, `sb-bda`, `sb-sales` (passwords given to the user), and the user's own Manager account.

## Proposed, not yet approved

- [dna-brand-plan.md](dna-brand-plan.md): Pomelli-style Brand DNA add-on (tasks D.1–D.6, decisions D15–D18). Do not build until the user approves.

## Known issues for the user

- Production Jenkins job `sinteriq` fails at Docker Hub login (`dockerhub-yasin` credential invalid); production still runs a manual deploy of 26004b7 from 11 Dec.
- Self sign-up on a workspace with no mailbox never completes (password link not delivered), and a first self-sign-up leaves the workspace with no Manager. Needs a small task.
- The Jenkins API token pasted in chat on 13 Dec should be revoked.
