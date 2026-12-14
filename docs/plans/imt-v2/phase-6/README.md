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

- **6.1 in progress.** Managers can edit the workspace identity, logo, email footer, stage labels and four settings under Settings > Workspace. The time zone currently governs audits. Reporting and Today still need a common time zone. Other feature settings remain on their existing screens.
- **6.8 in progress.** Managers can open Settings > Request history and choose Load requests. Filter by project, company, account, time range, outcome or trace ID. Choose With linked AI usage to find requests with project usage records. Open a row to see the model, input and output tokens and recorded cost when available. The first 100 linked entries are displayed. A missing entry does not prove a call was free.
- History stores authenticated API request metadata locally. It excludes the history endpoint, read-only company DNA views, request bodies, headers, query strings and responses. It retains route patterns, account and scoped record IDs, status, time, duration and generated trace identifiers. Only project usage events sharing the trace and applicable company scope are linked. The in-memory queue holds 256 records. The dropped count resets on restart. There is no automatic retention policy or external exporter.
- Remaining work includes scheduled jobs, outbound attempts and retries, search credits, AI calls outside the usage ledger, provider and feature filters, retention limits and protected prompt and response inspection. Payload capture remains off.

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
