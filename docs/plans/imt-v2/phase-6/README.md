# Phase 6: IMT for other companies (weeks 12 to 18)

**Plan:** [plan.md](../plan.md) §5 Phase 6, §8 · **Branch:** `feat/imt-v2-phase-6` · **Gate:** Innovista
reaches 2 to 3 interested companies a day with IMT. No customer is onboarded before the gate.

**Status: less certain than Phases 1 to 5.** Phase 6 depends on how Phases 1 to 5 turn out, on the
advisor's answers on data protection, and on pricing Sageer has not set. Each task is concrete enough
to build, but every one lists its assumptions and open questions. Re-read this phase at the Phase 5
review before starting it.

**Goal.** A second company can have its own private IMT, set up in an afternoon: its own address,
database, encryption key, AI and search keys or an allowance of ours, its own team and sending
domains, and a way for Innovista to suspend, export or delete it. Design choice (gap plan §5 Phase 6,
plan §8): **one install per customer**, no shared multi-company workspace.

## Implementation progress on the Phase 6 branch

- **6.1 Workspace.** Settings > Workspace covers identity, logo, stage labels, email footer, targets and lists. The registry validates 29 keys. Advanced controls remain with their feature. Viewer time zones still take precedence.
- **6.2 Onboarding.** Open setup guide in Settings to resume the five-step checklist. Only Managers can change setup. Training publication is always explicit.
- **6.7 Cost planner.** Settings > AI cost planner simulates six scenarios. The defaults represent 550 leads and 2,750 candidates per month. Simulations neither change provider settings nor call a provider.
- **6.3 Customer installation.** The local candidate adds a first Manager link, separate install configuration, customer limits and usage counters. Managed AI limits use reported token counts. A final request may exceed its remaining allowance.
- **6.4 Operations.** The customer CLI includes lifecycle, audit and status commands. Three isolated script checks passed. Real installation, rollback and removal still require a separate disposable host.
- **6.5 Export.** Manager downloads are available for 24 hours. The customer ZIP excludes credential columns and diagnostic payloads. Treat files and free text as private. Suppressions are local to each installation.
- **6.6 Guides.** See the [team guide](../../../guides/phase-6/user-guide.md) and [acceptance cases](../../../guides/phase-6/test-guide.md). Run node scripts/check-phase-six-guides.mjs to check coverage. The team walkthrough is pending.
- **6.8 Operations and inspection.** The local update links jobs, failed requests and saved qualification usage to Manager history. See [capture limits and trace coverage](task-08-opentelemetry.md). Content capture is opt-in. Upgrading resets older discovery-only consent. No external collector is configured.

Sandbox build 29 predates the local additions. Verify the new code on a separate candidate before making any release decision. The isolated sandbox exercise recorded two failed checks without project attribution. The candidate records matched route IDs earlier and links saved-run usage separately. Existing unlinked rows are unchanged.

## Tasks, in build order

| Order | Task | What | Size | Implementer |
|---|---|---|---|---|
| 1 | [6.1](task-01-workspace-profile.md) | The workspace profile and one typed settings registry | M | agy, Claude reviews the footer change |
| 2 | [6.3](task-03-install-per-customer.md) | Deploy script, per-install keys and limits | L | Claude (security, deployment) |
| 3 | [6.2](task-02-onboarding-wizard.md) | The onboarding wizard | M | agy |
| 4 | [6.4](task-04-platform-administration.md) | Create, suspend, resume, export, list (the `imt-customer` command) | M | Claude |
| 5 | [6.5](task-05-export-delete-suppression.md) | Customer data export, delete, suppression per customer | L | Claude (personal data) |
| 6 | [6.7](task-07-ai-cost-planner.md) | Optional AI cost planner with live provider comparisons | M | Unassigned |
| 7 | [6.8](task-08-opentelemetry.md) | Manager request history and AI inspection with OpenTelemetry | L | Unassigned |
| 8 | [6.6](task-06-guide-book.md) | Team and sandbox test guides for shipped features | M | agy |

6.3 comes before 6.2 because the wizard needs the limits and the first-run state; 6.4 and 6.5 build on
6.3's per-customer folders and scripts.

## Assumptions (check before building)

1. Task 0.4 has landed: a fresh install no longer seeds Sintertechnik or fetches its website at boot
   (`server/database.ts:224-270`, `server/bootstrap.ts:9-33`), and the image and job names are
   renamed behind redirects. If not, 6.3 cannot start.
2. Phases 1 to 5 added their settings as rows in the `settings` table (`server/database.ts:66`), with
   the key names listed in 6.1. A key renamed later must be renamed in 6.1.
3. Brands are workspace-level (`brands`, task 1.7), so one install = one company's brands.
4. The hosting stays the shared VPS with host nginx (`docs/DEPLOYMENT.md`), Docker Compose and the
   Jenkins-built image on Docker Hub. A customer install uses the **same image** as Innovista's, with
   its own compose project, volume, network, port, vhost and env file. Innovista's own deployment
   (`Jenkinsfile`, `docker-compose.prod.yml`) is not changed by this phase.
5. The shared VPS can hold a handful of small containers. Sizing is an open question (6.3).

## What the code does today that this phase has to change

- **One `settings` table and one set of accounts per install** (`server/database.ts:66-71`); no
  organisation column anywhere. This is why one install per customer needs almost no code.
- **Innovista's sign-up domains are seeded into every new database**
  (`server/account-schema.ts:39-45`: `innovista.com`, `zengineering.in`). A customer install would let
  Innovista staff sign up. `tests/team-access.test.ts:~42` asserts the seed.
- **The Chrome extension is built with Innovista's origin** (`Dockerfile:44-47`, `INNOVISTA_ORIGIN`
  build arg) and the app offers that zip (`server/app.ts:573`). It must not be offered to customers.
- **AI usage is counted only for qualification runs** (`server/app.ts:1038`, `server/ai-usage-schema.ts`);
  4.5 adds `ai_usage_events` for scripts and images. Allowances (6.3) need every AI call counted;
  6.3 puts 4.5's wrapper on the remaining callers (`server/app.ts:408-1536`, `server/mailbox.ts:81`).
- **API caps are Innovista's free-tier defaults** (`server/api-usage.ts:21-25`: Tavily 950, Places 950)
  and a customer's Manager can raise them (`:222-243`).
- **Backup and nightly job name one container** (`deploy/host/periodic-daily-innovista:20`,
  `CONTAINER=innovista-research-ai-app`).
- **First administrator** is created at `POST /api/auth/setup` with `INNOVISTA_SETUP_TOKEN`
  (`server/auth.ts:287-312`); the token must be 24+ characters and not an `__x__` placeholder (`:297`).
- **The project delete tool** (`server/project-delete.ts`) already finds every project table from the
  schema and takes a snapshot first; 6.5 reuses its approach for export.

## AGENTS.md lines this phase adds

- An install belongs to one company. Platform limits come from the environment and cannot be raised
  from inside the app; a customer's own settings can only tighten them.
- A customer install never seeds, shares or reads another company's data, keys, sign-up domains,
  suppressions or sender domains.
- Workspace exports use explicit columns, exclude stored credentials, password hashes, sessions and
  access tokens, and protect every CSV cell from spreadsheet formulas. Treat message text and files
  as private customer data.
- The platform tools never read leads. The only way company data leaves an install is the customer's
  own export, or a logged export run for a written request.
- Deleting an install is a platform action: suspended first, a final encrypted export kept for a
  stated time, then the container, volume, vhost, env file and backups are removed and the removal is
  checked.

## Gate checklist

- [ ] A test customer is created, onboarded, suspended, resumed, exported and deleted with the scripts
      only, on a scratch VPS or Docker host, and no Innovista data or key is present in it.
- [ ] Two installs on one host cannot see each other (separate volumes, keys, suppression lists).
- [ ] `npm test` and `npm run build` pass; the scripts' dry-run tests pass.
- [ ] The advisor has reviewed the data processing agreement draft and the delete and retention
      wording (not built here).
