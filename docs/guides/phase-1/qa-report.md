# Phase 1 QA report

**13 December 2026 | IMT Sandbox | Builds 11 (`573160e`) and 15 (`df3cda2`)**

**The seven-step path worked with a simulated call. Human acceptance is still pending.** We found no unresolved product defect in these runs. Of the 105 [acceptance items](test-guide.md), **34 are verified, 56 have partial evidence and 15 remain open**. Live email delivery and brand locking still need a mailbox that captures all mail. Leave the configured QA mailbox inactive because it can deliver externally.

## What worked

- **Find and assign.** Manager created an isolated project. BDA and Sales received 404 before assignment and 200 afterward. The [12-row file](test-companies.csv) yielded 11 companies. BDA took and released a company. Manager assigned and shared work. Sales could neither take a BDA assignment nor qualify a company.
- **Check and choose a brand.** BDA edited and published fictional training. Two live AI checks kept contacts locked. The first saved five DNA answers, one with a finding, quote and source. A human qualification unlocked that contact and the BDA's brand persisted. Editing the other company invalidated the check. A stale update and stale decision both returned 409.
- **Contact and give to Sales.** All roles saw locked contacts and received 409 when trying to log a call before qualification. A simulated interested call succeeded after qualification. An empty hand-off note returned 400, a valid hand-off succeeded and a duplicate returned 409. All roles could read the note.
- **Call and offer.** Sales took the hand-off. A Saturday midnight booking failed as expected. An in-hours booking succeeded. Sales logged a simulated offer and marked the deal Lost. The reason and closed call remained after reload. No external message, real call or sale occurred.
- **Role and layout checks.** Manager switched into both read-only views and back. Writes were refused in each. The build 15 run checked 19 role/page combinations at 390, 1,024 and 1,440 pixels, with no page-width overflow, uncaught browser errors or failed API loads on those paths. The BDA mobile check loaded the guide index and all eight team and test guides after an earlier burst hit a rate limit.

### Build 15 screen details

| Manager role control | Sales queue after the simulated deal |
|---|---|
| ![View as switcher](qa-evidence/manager-switcher.png) | ![One item in Won or lost](qa-evidence/sales-sales.png) |

![Profile, Outreach, Qualification and Activity on the company page](qa-evidence/manager-tabs.png)

![Sales Today showing one call recorded](qa-evidence/sales-today.png)

## Recorded assertions and retests

The [sanitized results](qa-evidence/checks.csv) list each recorded assertion. Counts include login checks, repeated steps and retests. The workflow used authenticated API calls alongside Chrome navigation, so it does not establish that every form and control works through clicks.

| Build | Run | Passed | Failed initially |
|---|---|---:|---:|
| 11 | setup | 47 | 2 |
| 11 | checks | 33 | 0 |
| 11 | train | 15 | 0 |
| 11 | ui | 138 | 0 |
| 15 | flow | 29 | 0 |
| 15 | live | 160 | 0 |
| 15 | advanced | 18 | 1 |
| 15 | retest | 8 | 0 |
| **Both** | **451 observations** | **448** | **3** |

| Initial failure | How to reproduce and verify | Resolution |
|---|---|---|
| setup 15 and 17 expected 12 distinct companies | Import the CSV twice in an empty test project. Rows 1 and 7 describe the same company. Count unique names before and after the second import. | The expected count was wrong. Checks 31-32 and retest 7-8 confirmed 11 distinct companies and no duplicates. |
| advanced 17 could not confirm the Sales result link | Reload the Sales record after recording a simulated offer and Lost outcome. Check the hand-off, closed call history and loss reason together. | Retest 3-6 passed. The saved failure contained no diagnostic values, so its original cause remains uncertain. |

## Acceptance reconciliation

Each cell lists the suffix of a case in the [test guide](test-guide.md). For example, A1 on the 1.1 row means `1.1-A1`. **Verified** requires evidence for the stated check, including local automated checks and nine reviews of [project invariants](../../../AGENTS.md). **Partial** means some steps or related fixture tests passed but additional checks remain. **Open** means the run did not establish the required behavior. No reviewer sign-off fields were filled. The 25 negative scenarios are supplemental and do not change the 105-item denominator.

The earlier build 15 release run passed all 1,018 automated tests on disposable fixtures. On the same code with revised guides, `npm run lint` and `npm run build` passed. The guide-specific rerun passed 16 of 16 tests in `guides.test.ts` and `flow-guide.test.ts`. Local tests simulate external services. They do not establish live email delivery. The [release notes](../../plans/imt-v2/STATUS.md) record the legacy-fixture checks.

| Task | Verified | Partial | Open | Evidence and work remaining |
|---|---|---|---|---|
| 1.1 Roles | A1, A6, A7 | A2, A3, A4, A5 | - | Sales role migration passed on fixtures. Sandbox confirmed project access before and after assignment. Review invitations, role changes, labels and the full permissions matrix. |
| 1.2 Stages | A3, A5, A7, A8 | A1, A2, A4, A6 | - | Migration tests 3 through 8 and 11 in `stages.test.ts` cover rollback, preservation and human qualification. Review a pre-release dry run, history, backward moves and all automatic triggers. |
| 1.3 Contact gate | A6, A7 | A1, A2, A3, A4, A5 | - | Locked contacts stayed hidden for all three roles. Unqualified calls returned 409. Check all payloads, edits, composer and sequences at each locked stage. |
| 1.4 Find | A5 | A1, A3 | A2, A4 | Import and inquiry checks passed for the sampled paths. Verify previews, assignment during upload and source labels. |
| 1.5 Assign | A7, A8 | A1, A2, A3, A4, A5, A6 | - | Take, release, assign and share worked with one BDA. Repeat with two BDAs for balancing and tie-breaking. Review queue details, button visibility and stage history. |
| 1.6 Check | A7, A8 | A1, A2, A3, A5, A6 | A4 | The gate refused absent and stale checks. Rejection needed a reason and only a Manager could reopen. Review thresholds, decision details, ownership and stored fields. |
| 1.7 Brand | A5, A6, A7 | A2, A3, A4 | A1 | The BDA choice persisted. Sales received 403. Migration test 9 in `brands.test.ts` passed. Check Manager controls, suggestions, switching and first-send locking with a capture-only mailbox. |
| 1.8 Give to Sales | A5, A6, A7 | A1, A2, A3, A4 | - | Early, empty and duplicate hand-offs were refused. All three roles read the saved note. Backfill test 14 in `handoff.test.ts` covers legacy records. Review owner choices, citations and sequence cancellation. |
| 1.9 Sales | A8, A9 | A1, A2, A3, A4, A5, A7 | A6 | Take, booking hours, offer, Lost and call history were exercised. Check concurrent Take, rescheduling, remaining outcomes, Won, Later, waiting time and unchanged qualification fields. |
| 1.10 Today | A4, A6 | A1 | A2, A3, A5 | All roles opened Today. Cross-account reads were denied, also covered by `today.test.ts` test 2. Reconcile counts, links and panels. |
| 1.11 Company header | A5 | A1 | A2, A3, A4 | The step indicator appeared for all roles. Review every step, primary action, matching list label and Sales restrictions. |
| 1.12 View as | A4, A6, A7 | A1, A2, A3, A5 | - | The Manager switched both ways and writes failed with 403. Tests 5 and 6 in `view-as.test.ts` verify identity. Review screen contents, disabled controls and audit events. |
| 1.13 DNA collection | A6, A7 | A1, A2, A3, A5 | A4 | One run saved five answers, with a source and quote on the one found answer. Check source coverage, extension capture, quote accuracy, question settings and usage logging. |
| 1.14 DNA display | A4, A5 | A1, A2, A3 | - | Profile opened and all four tabs worked. Rendering test 5 in `company-dna-view.test.ts` covers escaping. Walk through the source drawer and profile prompts for each role. |
| 1.16 Navigation | A5 | A1, A2, A3, A4 | - | Sidebar order, More, role navigation and page widths passed. Check badges, shortcuts, default redirects and compare to the design. |
| 1.17 Visual style | A4 | - | A1, A2, A3 | Width checks do not establish visual fidelity. Compare tokens, themes, contrast and font loading. |

## Next walkthrough

1. Use two BDAs and two Sales testers in a disposable project to check tie-breaking, non-owner permissions and simultaneous Take requests.
2. Use a confirmed capture-only mailbox to verify the first message, server refusal after brand lock, queued sequences and reply handling. The configured QA mailbox passed TLS and authentication only.
3. Review role-specific copy, all company steps, themes, fonts, mobile interactions, the DNA source drawer and extension capture. Exercise Won, Later and rescheduling with fictional records.
4. Run the migration dry run on an approved database copy before release. Record human results and any defects in the [test guide](test-guide.md), including the build and a redacted screenshot.
