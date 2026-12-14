# Operating a customer install

Each customer has one app container, SQLite database, encryption key, network, backup directory and loopback port. Operators use a host command. There is no customer administration endpoint. These scripts are development changes pending scratch-host acceptance. Do not onboard customers until the Phase 6 readiness and data protection reviews are complete.

## Prepare the host

Use a dedicated Alpine Linux host with root access, local Docker Engine, Compose v2, Nginx with HTTP/2 support, curl, OpenSSL, tar, cmp, jq, ss and flock. Authenticate to the approved image registry as root. The app image must use the bundled node user (UID 1000) and carry the commit SHA in INNOVISTA_BUILD_SHA. Certbot needs an existing registered account with accepted terms and the webroot plugin. Nginx must include /etc/nginx/http.d/*.conf.

Install this entire directory under /opt/imt/customer, owned by root and writable only by root. Preserve LF line endings. Run the command by absolute path so its sibling templates are available. Make imt-customer executable. Prepare /var/www/certbot and /srv/imt-platform/customers. Set /srv/imt-platform and its private subdirectories to root ownership and mode 0700. Install the updated deploy/host/periodic-daily-innovista nightly job. Keep a strong random recovery passphrase on one line in /srv/imt-platform/final.pass with mode 0600, owned by root. Store a separate protected recovery copy.

Choose a customer-controlled DNS name and point it to this host. Verify that it has no existing vhost, certificate managed by a different service, or stale AAAA record. Reserve ports 8200 through 8299 for IMT. The host reserves ports for suspended installs. Before real operations review the audit location, disk space, local Docker context and registry identity. The CLI never targets a remote Docker daemon.

## Create a workspace

Keep the limits file outside the repository. For example, use the following JSON.

```json
{"seats":5,"projects":3,"mailboxes":6,"ai_tokens_month":2000000,"screenings_month":3000,"search_calls_month":500,"features":{"whatsapp":false}}
```

Preview the intended change first, replacing the example image, slug, DNS name and ticket with approved values.

```sh
cd /opt/imt/customer
./imt-customer create alpine-co --domain imt.alpine.example --image registry.example/imt:app-0123456789ab --limits-file /root/alpine-plan.json --request TICKET-101 --dry-run
```

A dry run prints masked templates and uses the instance registry. It never checks ports against live Docker or ss. Remove the dry-run option only on an approved host. Type the slug at the confirmation prompt. The CLI validates port availability, generates fresh secrets, issues TLS and checks the HTTPS health response against the image commit. A failed create keeps private metadata for inspection. Examine the error and confirm rollback before attempting recovery.

Immediately save the encryption key from the customer's env file in a password manager. Losing that key makes encrypted data unreadable. Give the authorized Manager the one-time setup URL using an approved secret-sharing channel. Treat the command output as sensitive. The URL fragment is removed from browser history on load. The Manager enters a name, username and password. After the first account exists, the server rejects all further setup attempts. A fresh install has no preloaded customer brands, workspaces or signup domains. Use --signup-domains client.example to seed an exact signup domain at first boot. The Manager must create a brand before adding mailboxes.

To rotate an unused setup token, generate 24 random bytes in hexadecimal on the host. Replace only INNOVISTA_SETUP_TOKEN in the protected env file and recreate the container using the same project, compose file and env file. Never replace the encryption key. The replacement URL ends in #setup/ followed by that value. After activation, clear the setup token and recreate the container at the next maintenance window.

## Limits and maintenance

Customer AI keys are the default. For the optional platform plan, provision GEMINI_API_KEY alone in a root-owned mode 0600 platform.env file under /srv/imt-platform and add --use-our-ai-key with a positive token limit. The installer does not inherit arbitrary provider credentials. Use a separate provider budget as well. The app serializes calls with a capped managed key and counts tokens reported by the provider. The last request may cross the limit. A response without token usage cannot contribute to that counter. A customer-saved key bypasses the platform token allowance. Monthly counters reset at UTC month boundaries. Search units share a plan ceiling across providers. A cached quick-screen result does not use a new screening run.

Only operators can change INNOVISTA_LIMITS. Keep instance.json and env consistent, preserve the mandatory blocked sender domains and leave the Chrome extension disabled until a customer-specific build exists. Recreate the container to apply changes. Example operator commands follow.

```sh
./imt-customer list
./imt-customer status alpine-co
./imt-customer suspend alpine-co --reason TICKET-102
./imt-customer resume alpine-co --reason TICKET-103
./imt-customer upgrade alpine-co registry.example/imt:app-123456789abc
./imt-customer export alpine-co --request TICKET-104 --reason "Manager requested a copy"
```

Use --dry-run on any command for review. Use --yes only for authorized automation. Status contains totals and dates. Keep reasons short and free of private information. The host appends operator actions to /srv/imt-platform/audit.log. A recorded action can fail, so verify the resulting state with status. Suspension stops the container and replaces the app with a static 503 page. Resume checks health and reinstates suspension on failure. Upgrading takes a backup first and reverts the image on failed health checks. An image rollback does not undo schema changes. Inspect backups and compatibility before upgrading. Deliver requested ZIPs from exports/<slug> through an approved channel and remove working copies when receipt is confirmed.

## Final deletion

Obtain a written request, confirm retention with the data owner, deliver the customer export while active, then suspend. Preview the command below. A real deletion is irreversible.

```sh
./imt-customer delete alpine-co --request TICKET-105 --confirm alpine-co --retain-days 30 --dry-run
```

The suspended application remains stopped. A one-shot backup and ZIP export run without the app scheduler. The script packages the verified database snapshot, encryption key and ZIP, encrypts the package using OpenSSL AES-256-CBC with PBKDF2 and 600000 iterations, checks a decrypt-and-compare round trip and records its SHA-256. Keep the independently protected audit digest for comparison before recovery. The script removes the container, network, volume, vhost, customer env, backups and operator exports, then checks for leftovers. A deleted metadata record remains. The nightly job removes expired encrypted archives using their explicit expiry markers. Zero retention requires --customer-has-export. Coordinate separate handling of off-host backups, external copies, certificate renewal and DNS with the operator.

## Acceptance still required

Use a disposable host to exercise creation of two unrelated installs, rollback, suspension across restart, export integrity, final deletion verification and expiry cleanup. Verify separate volumes, secrets, suppressions and signup domains. Do not use real customer data or credentials for these checks.
