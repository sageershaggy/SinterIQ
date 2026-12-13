# IMT sandbox: https://imt.sb.zengineeringapp.com

The sandbox runs the `sandbox` branch on the same VPS as production, as a separate
stack. Use it to review work (for example IMT v2 phases) before it goes to `main`.

| | Production | Sandbox |
|---|---|---|
| Branch | `main` | `sandbox` |
| Pipeline | `Jenkinsfile`, job `sinteriq` | `Jenkinsfile.sandbox`, job `imt-sandbox` |
| GitHub Action | `.github/workflows/check.yml` | `.github/workflows/sandbox.yml` |
| Compose | `docker-compose.prod.yml`, project `innovista-research-ai` | `docker-compose.sandbox.yml`, project `imt-sandbox` |
| Container | `innovista-research-ai-app` | `imt-sandbox-app` |
| Database volume | `innovista-research-ai_data` | `imt-sandbox_data` (separate, starts empty) |
| Port (localhost) | 8110 | 8111 |
| Image tag | `app-<sha>` | `sandbox-<sha>`, built and kept on the VPS (no Docker Hub) |
| Env credential | `innovista-research-ai-env` | `imt-sandbox-env` |
| nginx vhost | `innovista-research-ai.conf` | `imt-sandbox.conf` |

## One-time setup

1. **DNS (Hostinger, zone zengineeringapp.com):** `A` record, name `imt.sb`, value
   `187.127.154.31`. Wait until `nslookup imt.sb.zengineeringapp.com` returns that IP.
2. **Port check on the VPS:** `ss -ltn | grep 8111` must print nothing. If 8111 is taken,
   pick a free port and set `APP_PORT` in the env file and the `proxy_pass` in the vhost.
3. **nginx (as root on the VPS):**
   ```sh
   cp deploy/nginx/imt-sandbox.conf /etc/nginx/http.d/imt-sandbox.conf
   nginx -t && rc-service nginx reload
   certbot --nginx -d imt.sb.zengineeringapp.com --non-interactive --agree-tos --redirect
   ```
   Do this BEFORE the first build: the health check needs HTTPS, and a failed health check
   rolls back.
4. **Backups folder:** `mkdir -p /srv/imt-sandbox/backups && chown 1000:1000 /srv/imt-sandbox/backups`.
5. **Env file, Jenkins credential `imt-sandbox-env` (Secret file):** start from
   `.env.production.example` and set at least:
   ```
   REGISTRY=docker.io
   IMAGE_OWNER=yasinshaikh111
   IMAGE_REPO=innovista-research-ai
   APP_PORT=8111
   INNOVISTA_ORIGIN=https://imt.sb.zengineeringapp.com
   INNOVISTA_SETUP_TOKEN=<a new random token, not production's>
   INNOVISTA_ENCRYPTION_KEY=<a new key, not production's>
   ```
   The pipeline refuses an env file whose origin is production's.
6. **Jenkins job:** create job `imt-sandbox` from `deploy/jenkins/sandbox-job-config.xml`
   (Pipeline script from SCM, branch `*/sandbox`, script `Jenkinsfile.sandbox`, credential
   `github-https-pat`), for example:
   ```sh
   mkdir -p /var/jenkins_home/jobs/imt-sandbox
   cp deploy/jenkins/sandbox-job-config.xml /var/jenkins_home/jobs/imt-sandbox/config.xml
   ```
   then Manage Jenkins → Reload Configuration from Disk.
7. **GitHub:** the existing `JENKINS_USER` and `JENKINS_API_TOKEN` secrets are reused. Optional
   repository variable `JENKINS_SANDBOX_JOB` if the job is not named `imt-sandbox`.
8. **First Manager:** open https://imt.sb.zengineeringapp.com and create the first account with
   the sandbox setup token. Then remove the token from the env file and redeploy.

## Safety in the sandbox

- **Real email goes out if a real mailbox is connected.** Connect only a test mailbox in the
  sandbox, or none, and import only test companies or companies you are allowed to contact.
- Use separate, low-limit AI and search keys so sandbox testing cannot use up production's caps.
- The sandbox database is never copied from production. If you need realistic data, export a
  test list and import it.

## Deploying to the sandbox

Push to `sandbox` (for example merge `feat/imt-v2-phase-1` into it). The action runs the
checks and starts the Jenkins job, which builds, deploys and health-checks the sandbox.
