# Task 6.3: One install per customer: deploy script, per-install keys and limits

**Phase:** 6 · **Depends on:** 0.4, 4.5 (AI event wrapper) · **Size:** L (4–5 days)
**Implementer:** Claude (deployment, secrets, limits that the customer must not be able to raise)
**Plan:** [plan.md](../plan.md) §5 Phase 6, task 6.3; §8 ("Phase 6 uses one install per customer")

## Why
A new customer gets their own container and database in minutes, with keys nobody else has and limits
Innovista sets. Afterwards `imt-customer create acme --domain imt.acme.example` prints the setup link
and the checks, and the customer cannot spend more AI than their plan or see another company.

## What exists today
- **Deployment** is one compose file, one Jenkins job and one vhost, all named for Innovista:
  `docker-compose.prod.yml:33` (`container_name: innovista-research-ai-app`), `:102` (port
  `127.0.0.1:${APP_PORT}:3000`), `:109,114` (network and volume names); `Jenkinsfile:39-44` (`IMAGE_REPO`,
  `PROJECT`, `DOMAIN`); `deploy/nginx/innovista-research-ai.conf` (one `server_name`, `proxy_pass` to
  `127.0.0.1:8110`); runbook `docs/DEPLOYMENT.md` (the four values, lines 46-55; port checks `:118-134`).
- **Env** the app reads: `INNOVISTA_ORIGIN`, `INNOVISTA_ENCRYPTION_KEY`, `INNOVISTA_SETUP_TOKEN`,
  `INNOVISTA_TRUST_PROXY`, `INNOVISTA_DATA_DIR`, provider keys (`docker-compose.prod.yml:44-92`,
  `.env.example`). Production refuses to start without an `https://` origin (`server/app.ts:~416`), and
  rejects any other `Host` (`server/app.ts:~470`).
- **Keys**: `secretStore` encrypts stored provider keys with a 32-byte key from env or
  `data/.innovista-encryption-key` and refuses to create a new key next to an existing database
  (`server/secrets.ts:7-31`). Losing it makes stored credentials unreadable (`docker-compose.prod.yml:14-17`).
  `getAiConfig` reports `source: 'database' | 'environment' | 'unconfigured'` (`server/ai.ts:93-95`):
  **`environment` means a key the operator set, `database` a key the customer saved.**
- **Setup token**: at least 24 characters and not an `__x__` placeholder (`server/auth.ts:296-298`).
- **Backups**: `scripts/backup.ts <dir> [--keep]` run inside the container; the nightly host job names a
  single container (`deploy/host/periodic-daily-innovista:20`, `docs/DEPLOYMENT.md:294-330`).
- **Caps today** are Innovista's defaults, adjustable by the install's own admin
  (`server/api-usage.ts:21-25,73-87,222-243`).
- **Seats, projects**: accounts are created at `server/auth.ts:379` (self sign-up), `:572` (invite),
  `:650` (create); projects at `POST /api/projects` (`server/app.ts:1000`).
- **Extension zip** is built with Innovista's origin (`Dockerfile:44-47`) and offered at
  `server/app.ts:573`. **Sign-up domains** are seeded with Innovista's (`server/account-schema.ts:39-45`).
- **Rollback pattern**: previous image recorded, compose up, health check on `/api/health` matching the
  build sha, rollback on failure (`Jenkinsfile:117-200`).

## What changes

### Data
None in the database. Per customer, on the host (never in the repo): `/srv/imt-platform/customers/<slug>/`
with `instance.json` and `env` (mode 0600, owner root):
```json
{ "slug":"acme", "domain":"imt.acme.example", "port":8201, "image_tag":"app-1a2b3c4d5e6f",
  "state":"active", "created_at":"2026-12-20T09:00:00Z", "limits":{...}, "plan_note":"" }
```

### Server
- New `server/limits.ts`: reads `INNOVISTA_LIMITS` (JSON, set only in the env file) once at start.
  Unset means no limits (Innovista's own install behaves exactly as today).
  ```json
  { "seats": 5, "projects": 3, "mailboxes": 6, "ai_tokens_month": 2000000,
    "screenings_month": 3000, "search_calls_month": 500,
    "features": { "whatsapp": false, "extension": false },
    "blocked_sender_domains": ["innovista.com","zengineering.in"] }
  ```
  Parsed with zod `.strict()`; a bad value stops the boot with a clear message (never a silent default).
  `limitsFor(db)` returns each limit with `used` (counts from the database) for the read-only screen.
- Enforcement, each a 409 with plain words and the limit, never a 500:
  - **Seats**: active, non-removed accounts at `server/auth.ts:379,572,650`: "Your plan includes 5 people."
  - **Projects**: `POST /api/projects` (`server/app.ts:1000`).
  - **Mailboxes**: the create route of 2.1.
  - **AI allowance**: `assertWithinAiAllowance(db, config)` inside 4.5's `meteredGenerate`, **only when
    `config.source === 'environment'`** (our key). Sum of `ai_usage_events` tokens plus
    `qualification_runs` tokens for the month. A customer who saved their own key is never limited.
    This task puts `meteredGenerate` on the remaining callers (`server/app.ts:408,426,433,592,676,738,748,828,1318,1536`,
    `server/mailbox.ts:81`) and adds `'qualification'`, `'compose'`, `'screening'`, `'training'`,
    `'reply'` to the `feature` list through the table-rebuild used by `widenCallLog`
    (`server/crm-schema.ts:51-95`), because 4.5's CHECK lists only its own features.
  - **Screenings**: runs of the quick screen (`server/import-screen.ts`) counted per month.
  - **Search calls**: `getMonthlyCap` returns `min(saved cap, limit)` when a limit is set
    (`server/api-usage.ts:73-82`), so a customer admin can lower but not raise it.
  - **Features**: `features.extension=false` makes the extension download URL empty
    (`server/app.ts:573`) and hides the extension settings; `features.whatsapp=false` makes
    `whatsapp_enabled` unsettable (4.4's switch answers 409 "Not part of your plan").
  - **Sender domains**: saving a mailbox whose from-address domain (or its subdomain) is in
    `blocked_sender_domains` → 400 "Use your own domain." (customers never send from ours).
- `GET /api/workspace/limits`, `adminOnly`, read-only: `[{ key, limit, used }]`; 404 when no limits are
  configured. There is **no PUT**; limits change only by editing the env file and restarting.
- **Sign-up domains**: replace the seed at `server/account-schema.ts:39-45` with the env
  `INNOVISTA_SIGNUP_DOMAINS` (comma list, default empty). Innovista's production already has the meta key
  `signup_domains_v1` and is untouched. Update `tests/team-access.test.ts:~42` to set the env for its case.
- **Keys**: nothing in the app changes: each install already has its own `.innovista-encryption-key`
  or env key, and its own `settings` rows. The script supplies them.

### Deployment files (new, under `deploy/customer/`; Innovista's own files are untouched)
- `docker-compose.customer.yml`: one service, everything from `${INSTANCE}` (`imt-<slug>`):
  `name: ${INSTANCE}`, `container_name: ${INSTANCE}-app`, network `${INSTANCE}_net`, volume
  `${INSTANCE}_data`, port `127.0.0.1:${APP_PORT}:3000`, backups mounted from
  `/srv/imt-platform/backups/${SLUG}`, `init: true`, `restart: unless-stopped`, `mem_limit: ${MEM_LIMIT:-512m}`,
  `cpus: ${CPUS:-1.0}`, logging as the prod file. The environment block lists exactly the variables the
  app reads, so an unrelated host variable never leaks in. Image `${IMAGE}`.
- `nginx-customer.conf.tpl`: the prod vhost with `@DOMAIN@` and `@PORT@`, `client_max_body_size 55m`,
  `proxy_set_header Host $host`, `X-Forwarded-For`; a suspended variant `nginx-suspended.conf.tpl` that
  returns a static 503 page.
- `env.customer.tpl`: variables with `@PLACEHOLDERS@`; **the script refuses to finish while any `@...@`
  remains**.
- `imt-customer` (POSIX `sh`, runs as root on the Alpine host; commands below and in 6.4/6.5):
  `imt-customer create <slug> --domain <d> --image <tag> [--limits-file f] [--mem 512m]`:
  1. Validate the slug `^[a-z][a-z0-9-]{2,30}$`, the domain (not Innovista's), and that the folder
     does not exist.
  2. Allocate the first free port in 8200-8299 not in `docker ps --format '{{.Ports}}'` or `ss -ltn`.
  3. Generate `INNOVISTA_ENCRYPTION_KEY=$(openssl rand -hex 32)`, `INNOVISTA_SETUP_TOKEN=$(openssl rand -hex 24)`;
     write `env` (0600). Provider keys are left blank unless `--use-our-ai-key` copies the platform key
     from `/srv/imt-platform/platform.env` (then `source` is `environment` and the allowance applies).
  4. `docker compose -p imt-<slug> -f docker-compose.customer.yml --env-file env up -d`.
  5. Install the vhost, `nginx -t`, reload, issue TLS with certbot (as `docs/DEPLOYMENT.md` step 3).
  6. Poll `https://<domain>/api/health` until `database: connected` and the expected sha (20 tries).
  7. Print: URL, the one-time setup URL, **and the line "Copy the encryption key into the password
     manager now: it is in <path>. Without it the database cannot be read."**
  8. On any failure after step 3: stop and remove only what this run created (container, network,
     volume, vhost), leave the folder for inspection, exit non-zero.
  `--dry-run` prints every command and the generated files with secrets masked, touching nothing.
  `imt-customer upgrade <slug> <tag>`: backup first (`docker exec imt-<slug>-app node --import tsx
  scripts/backup.ts /app/backups`), `up -d`, health check on the new sha, **rollback to the previous tag
  on failure** (the Jenkins pattern, `Jenkinsfile:117-200`).
- Nightly job: `deploy/host/periodic-daily-innovista` loops over `imt-*-app` containers as well as the
  Innovista one (one backup directory per customer, 7 kept), and logs each result.
- `deploy/customer/README.md`: the runbook (prerequisites, DNS record to create, what to give the
  customer, how to rotate the setup token).

### UI
- Settings, Workspace tab (6.1): a read-only "Your plan" panel from `/api/workspace/limits`: "People
  3 of 5 · Projects 1 of 3 · Mailboxes 2 of 6 · AI this month 1.2M of 2M tokens", with "Ask your account
  manager to change these." Hidden when no limits exist. A refused action shows the 409 sentence.

### Access rules
- Limits come only from the environment. The customer admin can read them and can only lower the
  search caps.
- Invariant for `AGENTS.md`: see the phase README.

## Tests (write these first)
`tests/limits.test.ts` (the app) and `tests/customer-scripts.test.ts` (the scripts in `--dry-run`, skipped
with a message when `sh` is missing, as on a bare Windows shell):
1. `INNOVISTA_LIMITS` unset: no limit anywhere; invalid JSON, an unknown key or `seats: -1` → boot throws.
2. Seats: with `seats: 2` and 2 active accounts, invite, create and self sign-up each answer 409; a removed
   account frees a seat; a revoked (inactive) one is counted as the code counts active accounts.
3. Projects and mailboxes limits answer 409 at the limit and 201 below it.
4. AI allowance: with key `source: 'environment'` and `ai_tokens_month: 1000`, a call after 1,000 recorded
   tokens answers 409 and the fake `generate` is **not** called; with a saved key (`source: 'database'`)
   the same call succeeds.
5. Every AI caller listed above records an `ai_usage_events` row (one test per caller, fake `generate`).
6. `getMonthlyCap` with a limit of 500 and a saved cap of 950 returns 500; `PUT /api/settings/api-usage/caps`
   with 900 is accepted but the effective cap stays 500; with 100 it becomes 100.
7. `features.whatsapp=false`: `PUT /api/settings/whatsapp {enabled:true}` → 409; `features.extension=false`:
   the production page config has an empty extension URL.
8. A mailbox from `x@innovista.com` or `x@mail.innovista.com` → 400 when blocked; from another domain → 201.
9. Sign-up domains: a fresh database with no env has none; with `INNOVISTA_SIGNUP_DOMAINS=acme.example` it has
   that one; a database with `signup_domains_v1` already set is unchanged.
10. `GET /api/workspace/limits`: 403 for researcher and sales; 404 when no limits; no write route exists.
11. Script `create --dry-run`: generated `env` has a 64-hex encryption key, a setup token of at least 24
    characters not matching `^__.*__$`, no unreplaced `@...@`, a port in 8200-8299, a compose project
    `imt-<slug>`; two dry runs generate different keys; the output never prints a secret unmasked.
12. Script refuses a slug `Acme!`, a domain equal to Innovista's, an existing slug, and a port range with no
    free port (stub the port lookup).
13. `upgrade --dry-run` shows backup before `up -d` and a rollback command; the compose file contains no
    `innovista-research-ai` name and no host path outside `/srv/imt-platform`.

## Acceptance
- [ ] A scratch host runs two customer installs and Innovista's, each with its own key, volume, network,
      port and vhost, and each answers `/api/health`.
- [ ] A customer admin cannot raise any limit from the app.
- [ ] The allowance counts every AI call made with our key, and none made with theirs.
- [ ] A failed `create` leaves nothing running or bound.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Plans, prices and billing (invoicing by hand, plan §8). Per-customer extension builds. Shared
  workspaces. Automatic scaling or a second host.

## Open questions
1. VPS capacity: each container needs about 150 to 300 MB at rest plus AI work. How many customers fit on
   the shared host before a second one is needed? The default `mem_limit` of 512m is a guess.
2. Is "our AI key with an allowance" offered at all in the first customers' plans, or must they bring
   their own key? The allowance code is small but needs a platform key and a price.
3. Image registry: customers pull the same private image; confirm it is acceptable that the host holds the
   Docker Hub credentials (the Jenkins job does today).
4. The extension: leave it off for customers (this task) or build a per-customer zip later?
