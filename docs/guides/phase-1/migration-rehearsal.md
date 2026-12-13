# Phase 1 stage migration rehearsal

**Passed on 14 December 2026.** All 10 focused migration checks passed against the local code at `b7f2690` plus the new test 9b. The dry run predicted **18 new history rows across 24 companies**. Startup appended exactly 18. The eight earlier rows retained their original fields. Restarting without the migration flag left the 26 history rows and four legacy Sales hand-offs unchanged.

This supplements [Phase 1 cases 1.2-A2, A3 and A7](test-guide.md). The rehearsal ran on Windows with Node 22, using a fresh temporary SQLite database. It did not access Sandbox or production data, start a live server, send mail or contact a provider.

## Forecast and result

The fixture covered every migration rule, including one archived company. Its event table used the old required creator ID and lacked the new cause and reason fields. The rest of the database came from the current installer. The second project included two simulated sent messages for one company, inserted in reverse chronological order.

| Stage after migration | Migration Project | Second Project | Total |
|---|---:|---:|---:|
| New | 1 | 1 | 2 |
| Assigned | 2 | 0 | 2 |
| Qualified | 2 | 0 | 2 |
| Not a fit | 2 | 0 | 2 |
| Contacted | 5 | 1 | 6 |
| Replied | 4 | 1 | 5 |
| Call booked | 1 | 0 | 1 |
| Proposal | 1 | 0 | 1 |
| Won | 1 | 0 | 1 |
| Lost | 2 | 0 | 2 |
| **Total** | **21** | **3** | **24** |

The stored counts matched the dry run for every rule. In order from R1 through R13, the counts were **1, 1, 1, 1, 1, 2, 2, 1, 6, 2, 2, 2, 2**. Six companies needed no new stage event.

- **Sales** received three historical hand-offs in the first project and one in the second. The ordinary reply did not create a hand-off.
- **Brand adoption** fixed one brand at the earliest recorded send on 2 June 2026 at 10:00 UTC. Fifteen companies received the default brand without a lock and eight remained unbranded.
- **Preservation** checks compared the qualification status, score, revision, owner, outreach status and archive timestamp for every company. They stayed unchanged through both startups.

## Safety checks

1. The test invoked `scripts/stage-migration.ts`, the CLI behind `npm run stages:dry-run`. The database file had the same SHA-256 digest before and after the preview.
2. Startup without the apply flag refused to migrate. The test then set `IMT_STAGE_MIGRATION=apply` for one call to the application's database startup routine.
3. SQLite reopened one snapshot from before the event table rebuild and one from before stage mapping. Both retained the eight original history rows and all 24 sets of company facts, with no completed migration marker. Both snapshots and the restarted database passed `quick_check` and returned zero foreign-key errors.
4. The next startup used no flag, created no new snapshot and retained the same migration marker, history and hand-offs.
5. Separate failure tests verified that a failed snapshot blocked application and that an injected fifth event-insert failure rolled back all stage changes and left the migration marker unset.

## Repeat locally

Run from the repository root with dependencies installed. The test creates its own fixture and cleans up the temporary directory. It accepts no database path.

```sh
node --import tsx --import ./tests/env.ts --test --test-concurrency=4 --test-name-pattern="^[1-9]b?[.] " tests/stages.test.ts
```

This rehearsal covers the pre-v2 stage conversion and associated hand-offs and brands. It does not reproduce every historical schema, import a legacy CRM database, measure production-scale runtime or test restoring a deployment from a backup. Release review of a dry run on an authorized pre-release copy remains pending.
