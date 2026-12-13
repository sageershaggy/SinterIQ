# IMT v2 build status (handoff file)

**Read this first if you are taking over orchestration** (Claude, Codex or a person).
Updated after every merge. Last update: 13 Dec 2026, after tasks 1.10, 0.3 (Phase 1) and 2.1 (Phase 2).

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
- **Every phase ends with a guide-book task** (1.15, 2.9, 3.7, 4.6, 5.4, 6.6): `docs/guides/phase-N/user-guide.md` (per role) and `test-guide.md` (sandbox test cases), written after the phase is deployed to the sandbox. A phase is not finished without them.
- **Never:** push phase branches, merge to `main`, or deploy production without the user. Never add a FOREIGN KEY to `call_logs`, `funnel_enrollments`, `signals`, `signal_queries` (rebuilt by drop+rename). Count people by account id, never display name.
- **Machine load:** run at most **3 agy builds at once**, and run tests with `npx tsx --import ./tests/env.ts --test --test-concurrency=4 tests/*.test.ts` (the full parallel suite on many worktrees pins the CPU; Windows Defender scanning the worktrees adds to it).
- **Test baseline:** 473 tests before v2; occasional PDF-timeout flakes when several suites run at once. Re-run a single failing file before believing it.

## Decisions in force (from the user and the plan)

- Roles: Manager (`admin`), BDA (`researcher`), Sales (`sales`). Only the Manager can switch views ("View as", read-only, logged). BDA and Sales never see it.
- Qualified and Not a fit are only a person's decision (`markQualified` / `markNotAFit` in `server/stages.ts`); an AI run never moves the stage. `qualifiesForStage` = a current check and stage New or Assigned. "Qualify anyway" is allowed below the threshold (setting, default 60; the AI's own floor stays 50).
- Won, Lost, Call booked and Later are set only from Sales leads (deal value, lost reason, booked call, later date). Proposal may be set by hand.
- Not a fit: reason = the person's notes or "Not a fit"; allowed from New, Assigned or Qualified.
- The qualified gate is on the server: send, call and contact email/phone are refused or blanked for New, Assigned, Not a fit (Manager included).
- Brands: "Innovista Digital" (default) and "Second brand" (placeholder name). Brand fixed at first email. Sales may send only the audit video to a company at Replied or later (Phase 4).
- Company DNA: the server crawls only the company's own site (HTML + text stored); LinkedIn and other profile sites only through the extension's "Save to company DNA"; company pages only (D14); Manager edits DNA questions (5 built in + up to 10).
- Open decisions for Sageer: plan.md §2 (D1 names, D4 second brand name, D8–D13).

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
| 1.13 Company DNA | building | p1-t13 | based on an OLD commit (7ba92ee): expect conflicts; after merge, wire `collectSources`+`runDna` into "Check the company" (1.6) |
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
| 2.3 Sending health | building | p2-t03 | |
| 2.5 Contact rhythm | building | p2-t05 | |
| 2.6, 2.7 | to do | — | next free slots (2.6 after 2.5: same send code) |
| 2.8 Inbox for owners | to do | — | last in Phase 2 |
| 3.1 Campaigns | merged into phase-2 | p3-t01 | |
| 3.2 Public campaign form | building | p3-t02 | security-critical |
| 3.6 Weekly scorecard | building | p3-t06 | |
| 4.5 AI cost | merged into phase-2 | p4-t05 | |

Phase 1 merged head: `feat/imt-v2-phase-1` after "merge: IMT v2 task 1.12" (686 tests pass). Phase 2 head: `feat/imt-v2-phase-2` after "merge: IMT v2 task 2.2" (Phase 1 up to 1.11 + 2.1, 2.2, 2.4, 3.1, 4.5). Sandbox: Phase 1 up to 1.11 (build 4).

## Sandbox

- https://imt.sb.zengineeringapp.com — branch `sandbox` (pushed), `Jenkinsfile.sandbox`, Jenkins job `imt-sandbox`, credential `imt-sandbox-env`, compose project `imt-sandbox`, port 8111. Built and run locally on the VPS (no Docker Hub). Setup notes: `deploy/jenkins/SANDBOX.md` on the sandbox branch.
- To deploy: merge `feat/imt-v2-phase-1` into `sandbox`, push; the GitHub action triggers Jenkins (if the trigger times out, start job `imt-sandbox` in Jenkins).
- Deployed now: Phase 1 up to 1.8 (build 3). Users: `sb-manager`, `sb-bda`, `sb-sales` (passwords given to the user), and the user's own Manager account.

## Proposed, not yet approved

- [dna-brand-plan.md](dna-brand-plan.md): Pomelli-style Brand DNA add-on (tasks D.1–D.6, decisions D15–D18). Do not build until the user approves.

## Known issues for the user

- Production Jenkins job `sinteriq` fails at Docker Hub login (`dockerhub-yasin` credential invalid); production still runs a manual deploy of 26004b7 from 11 Dec.
- Self sign-up on a workspace with no mailbox never completes (password link not delivered), and a first self-sign-up leaves the workspace with no Manager. Needs a small task.
- The Jenkins API token pasted in chat on 13 Dec should be revoked.
