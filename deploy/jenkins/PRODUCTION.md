# IMT production: https://imt.zengineeringapp.com

Production runs the `production` branch on the same VPS as the sandbox, as a separate
stack with its own database. It replaces nothing: the legacy `innovista-research-ai`
stack (branch `main`, job `sinteriq`, port 8110) is left as it is.

| | Production | Sandbox |
|---|---|---|
| Branch | `production` | `sandbox` |
| Pipeline | `Jenkinsfile.production`, job `imt-production` | `Jenkinsfile.sandbox`, job `imt-sandbox` |
| GitHub Action | `.github/workflows/production.yml` | `.github/workflows/sandbox.yml` |
| Compose | `docker-compose.production.yml`, project `imt-production` | `docker-compose.sandbox.yml`, project `imt-sandbox` |
| Container | `imt-production-app` | `imt-sandbox-app` |
| Database volume | `imt-production_data` | `imt-sandbox_data` |
| Port (localhost) | 8112 | 8111 |
| Image tag | `production-<sha>`, built and kept on the VPS | `sandbox-<sha>` |
| Env credential | `imt-production-env` (copy of `/srv/imt-production/.env`) | `imt-sandbox-env` |
| nginx vhost | `imt-production.conf` | `imt-sandbox.conf` |
| Backups | `/srv/imt-production/backups` | `/srv/imt-sandbox/backups` |
| Chrome extension | "IMT Production" (`extension/production.key.pub.txt`) | "Send to IMT" (`extension/key.pub.txt`) |

## Setup that was done once

1. DNS `A` record `imt` -> `187.127.154.31`.
2. `deploy/nginx/imt-production.conf` installed at `/etc/nginx/http.d/`, then
   `certbot --nginx -d imt.zengineeringapp.com --non-interactive --agree-tos --redirect`.
3. `/srv/imt-production/backups` owned by uid 1000.
4. `/srv/imt-production/.env` (mode 600) with `APP_PORT=8112`,
   `INNOVISTA_ORIGIN=https://imt.zengineeringapp.com`, a new `INNOVISTA_SETUP_TOKEN`
   (`openssl rand -hex 24`; the browser setup link accepts 48 hex characters only) and a new
   `INNOVISTA_ENCRYPTION_KEY` (`openssl rand -hex 32`). Keep a copy of the encryption key in
   the password manager: losing it makes every stored provider key and mailbox password
   unreadable. The same file is the Jenkins Secret file credential `imt-production-env`.
5. Job `imt-production` from `deploy/jenkins/production-job-config.xml`.

The pipeline refuses an env file whose origin is not exactly `https://imt.zengineeringapp.com`.

## Deploying

Merge reviewed work into `production` and push. The action runs lint, tests, the build and
the production extension build (artifact `imt-production-extension`), then starts the
Jenkins job and waits until `/api/health` reports the pushed commit.

## Chrome extension

The production app offers its own extension ZIP (`/dist-extension.zip`), built with
`INNOVISTA_EXTENSION_VARIANT=production`: name "IMT Production", its own key, so its own
extension ID, and it opens only `https://imt.zengineeringapp.com`. It can be installed next
to the sandbox extension. The private key for a future Chrome Web Store upload is kept
outside the repository.

## Nightly backups

`deploy/host/periodic-daily-innovista` backs up one container. For production, install a copy
with `CONTAINER=imt-production-app` as `/etc/periodic/daily/imt-production`.
