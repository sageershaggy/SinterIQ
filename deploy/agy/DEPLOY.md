# `imt-agy` Bridge & IMT App Deployment Runbook (Task 9)

Owner-approved operator runbook for deploying the `imt-agy` bridge container and wiring IMT **sandbox** (`https://imt.sb.zengineeringapp.com`), then IMT **production** (`https://imt.zengineeringapp.com`) on the shared Hostinger VPS (`ssh hostinger`, Alpine host `srv1601542`, IP `187.127.154.31`).

> **Scope and invariants (design sections 3.1, 6, 9, 11):**
> - `imt-agy` is a separate Compose project (`deploy/agy/docker-compose.yml`, `/srv/imt-agy/.env`, volume `imt-agy-home`) deployed manually under this owner-approved runbook — **never** by the IMT app Jenkins pipelines.
> - **Audit backup sources, off-host syncs, and actual backup directories/archives BEFORE creating `/srv/imt-agy/.env` or copying the OAuth login into `imt-agy-home` (Section 2).** Never print raw backup scripts, crontabs, or backup config files in full.
> - **Never** touch `docker-compose.prod.yml` (legacy `innovista-research-ai`), `innovista-research-ai-env`, or `deploy/customer` installs. Neither legacy nor customer installs ever join `imt-agy-prod` or `imt-agy-sb`.
> - **Never** run `docker system prune` on this shared VPS. Prune only `imt-agy` dangling images by label (`label=com.zengineering.app=imt-agy`).
> - **Never** remove `imt-agy-trial`, `imt-agy-trial:latest`, or `imt-agy-trial-home` until destination-volume, `agy login --status`, and authenticated `GET /health` + `quota` checks all pass inside `imt-agy` (Section 6).
> - **Never** unset `IMT_FUNDING_MODE=strict` or delete `imt-agy-home` during rollback (Section 10).

## Stack summary

| Component | Name / Path | Notes |
|---|---|---|
| SSH alias | `hostinger` | Shared Alpine VPS (`srv1601542`) |
| Bridge repo mirror | `${REPO_DIR:-/srv/imt-agy/repo}` | Clean checkout of the reviewed SinterIQ commit |
| Bridge Compose project | `imt-agy` (`deploy/agy/docker-compose.yml`) | Hardened: `read_only`, `cap_drop: ALL`, `cap_add: [SETUID, SETGID]`, `no-new-privileges`, **zero published host ports** |
| Bridge container | `imt-agy` | Listens on container port `8790` only |
| Bridge env file | `/srv/imt-agy/.env` (mode `600`) | `AGY_BRIDGE_TOKENS`, `AGY_RESERVE_FLOOR`, `AGY_MAX_INPUT_BYTES` |
| Bridge login volume | `imt-agy-home` (`/home/agy`, uid/gid `10001:10001`) | Copied from `imt-agy-trial-home`; **excluded from backups** |
| Private networks | `imt-agy-prod`, `imt-agy-sb` | `external: true`; **must exist before deploying `imt-agy` or app Compose files** |
| Sandbox Jenkins env | `imt-sandbox-env` (Secret file) | `imt-sandbox-app` joins `imt-sandbox_net` + `imt-agy-sb` |
| Production Jenkins env | `imt-production-env` (Secret file, copy at `/srv/imt-production/.env`) | `imt-production-app` joins `imt-production_net` + `imt-agy-prod` |

---

### Jobs at once

`JOB_SLOTS` sets how many jobs a bridge runs at the same time: 50 for `imt-agy` and 2 for `imt-codex` in their Compose files, 1 when the variable is missing. The most is 50 for agy and 8 for Codex. Managers choose how many of them bulk checks use (AI workers page, 20 at first). An `imt-agy` run needs about 150 MB (50 at once used 7.6 GB), so raise `mem_limit` with it. The bridge starts fewer when the server or the container runs short of memory. To change it, set `JOB_SLOTS` in the service's `.env` and recreate the container. `GET /health` reports `slots` and `active`.

A bulk qualification reads `slots` every minute and runs that many checks on each bridge. The bridge serves people's checks before a bulk job's. When jobs overlap for 30 minutes, it starts no new one until the running ones end and the home folder is clean, then goes on. While a video is being planned it puts this off, to 60 minutes at the latest.

Update both bridges before the app. The app treats a bridge that reports no `slots` as one slot, and a new bridge works with the earlier app.

## Prerequisites & owner gates before starting

Confirm all of the following before running Section 1:

1. **P1 live on both stacks:** `IMT_FUNDING_MODE=strict`, valid `IMT_INHOUSE_PROJECTS`, and `deploy/funding-strict-required` are already live on sandbox and production.
2. **P0 trial GO:** Task 7 (`deploy/agy/trial/RUNBOOK.md`) ended with owner **GO**, and the verified `imt-agy-trial-home` Docker volume is still present on `hostinger`.
3. **Owner approved local Task 8 results:** `npm run check` (including `npm run test:bridge`) passed and the owner reviewed the quota banner screenshot.
4. **Free disk ≥ 3 GiB:** `/var/lib/docker` has at least `3145728` KiB (3 GiB) free before and after building the image.

---

## 1. Check disk space and create the two external networks

**Who runs:** Claude / operator (with owner approval).
**Order constraint:** `imt-agy-prod` and `imt-agy-sb` are declared `external: true` in `deploy/agy/docker-compose.yml`, `docker-compose.production.yml`, and `docker-compose.sandbox.yml`. They **must** exist on `hostinger` before starting `imt-agy` or deploying either app Compose file.

```sh
# 1a. Disk check (HARD STOP if under 3 GiB free)
ssh hostinger 'sh -s' <<'EOF'
set -eu
df -h / /var/lib/docker
docker system df
target=/var/lib/docker
[ -d "$target" ] || target=/
avail_kb=$(df -Pk "$target" | awk 'NR==2 {print $4}')
echo "Available on $target: $((avail_kb / 1024)) MiB ($avail_kb KiB)"
[ "$avail_kb" -ge 3145728 ] || { echo "STOP: under 3 GiB free" >&2; exit 1; }
EOF

# 1b. Create the two isolated bridge networks (idempotent)
# Use the standard bridge driver (not --internal): imt-agy needs outbound HTTPS
# to Google Antigravity/OAuth while remaining isolated from all other Docker bridges.
ssh hostinger 'sh -s' <<'EOF'
set -eu
docker network inspect imt-agy-prod >/dev/null 2>&1 || docker network create --driver bridge imt-agy-prod
docker network inspect imt-agy-sb   >/dev/null 2>&1 || docker network create --driver bridge imt-agy-sb
docker network ls --filter name=^imt-agy- --format "table {{.Name}}\t{{.Driver}}\t{{.Scope}}"
EOF
```

Confirm both `imt-agy-prod` and `imt-agy-sb` appear with driver `bridge` and scope `local`.

---

## 2. Audit backup sources, off-host syncs, and backup destinations (BEFORE creating secrets or copying OAuth tokens)

**Who runs:** Claude / operator (strictly read-only).
**HARD GATE:** Complete this entire section **before** creating `/srv/imt-agy/.env` (Section 3) or copying the OAuth login into `imt-agy-home` (Section 5). `imt-agy-home` holds the owner's live Google Antigravity OAuth session/refresh token (`antigravity-oauth-token-unified`). It is replaceable via `agy login --no-browser` and must **never** be included in database backups, filesystem archives, or off-host syncs.

> **Credential hygiene rule:** **Never** print full backup scripts (`/etc/periodic/*`), full crontabs (`/etc/crontabs/*`), or sync configs (`rclone.conf`, etc.) into terminal logs, chat, or CI — they may contain embedded database, storage, or SSH credentials. The commands below emit **only sanitized backup-source metadata** (tool names and non-secret path tokens). If deeper script review is needed, read the file privately inside an interactive root SSH session (`less`) without copying its contents out.

### 2a. Sanitized audit of scheduled jobs, backup scripts, and off-host sync tools

On this Alpine host, daily backups run via `/etc/periodic/daily` — specifically `budai-qc`, `imt-production`, and `innovista` — alongside any root/user crontabs or off-host sync jobs. This command fails closed if any expected script is missing/unreadable or if any scheduled job references `imt-agy`, `agy-home`, `/var/lib/docker/volumes`, `/srv/imt-agy`, or a broad `/srv` sweep:

```sh
ssh hostinger 'sh -s' <<'EOF'
set -eu

echo "=== Periodic daily jobs (names & run-parts check only) ==="
ls -la /etc/periodic/daily
active_daily=$(run-parts --test /etc/periodic/daily)
printf '%s\n' "$active_daily"

for req in budai-qc imt-production innovista; do
  if [ ! -f "/etc/periodic/daily/$req" ] || [ ! -r "/etc/periodic/daily/$req" ]; then
    echo "FAIL: required daily backup script missing or unreadable: /etc/periodic/daily/$req" >&2
    exit 1
  fi
  if ! printf '%s\n' "$active_daily" | grep -Fxq "/etc/periodic/daily/$req"; then
    echo "FAIL: /etc/periodic/daily/$req is not active in run-parts --test" >&2
    exit 1
  fi
done

echo "=== Scheduled file inventory (filenames only; never printing raw scripts/crontabs) ==="
sched_files=""
for p in /etc/periodic/hourly/* /etc/periodic/daily/* /etc/periodic/weekly/* /etc/periodic/monthly/* \
         /etc/crontabs/* /etc/crontab /etc/cron.*/*; do
  [ -f "$p" ] || continue
  if [ ! -r "$p" ]; then
    echo "FAIL: scheduled file is unreadable: $p" >&2
    exit 1
  fi
  echo "  $p"
  if [ -n "$sched_files" ]; then
    sched_files="${sched_files}
$p"
  else
    sched_files="$p"
  fi
done

[ -n "$sched_files" ] || { echo "FAIL: no scheduled backup/cron files found" >&2; exit 1; }

echo "=== Sanitized backup-source & forbidden-scope scan (raw lines never printed) ==="
printf '%s\n' "$sched_files" | while IFS= read -r f; do
  [ -n "$f" ] || continue
  awk -v fname="$f" '
    BEGIN { bad = 0; tools = ""; paths = "" }
    /^[[:space:]]*#/ { next }
    {
      low = tolower($0)
      if (low ~ /imt-agy|agy-home|antigravity|oauth|\/var\/lib\/docker\/volumes|\/srv\/imt-agy|docker[[:space:]]+volume/) {
        printf "FAIL: %s:%d references forbidden agy or Docker volume scope\n", fname, NR > "/dev/stderr"
        bad = 1
      }
      if (low ~ /(rsync|rclone|restic|borg|tar|cp|scp|aws|s3cmd)[[:space:]].*(\/var\/lib\/docker([[:space:]\/]|$)|[[:space:]]\/srv\/?([[:space:]]|$))/) {
        printf "FAIL: %s:%d contains broad /srv or /var/lib/docker backup/sync sweep\n", fname, NR > "/dev/stderr"
        bad = 1
      }
      # Record only tool names (never arguments or secrets)
      split("backup.ts docker pg_dump pg_dumpall mysqldump sqlite3 tar rsync rclone restic borg scp aws s3cmd flock", tlist, " ")
      for (i in tlist) {
        t = tlist[i]
        if (index(low, t) > 0 && index(" " tools " ", " " t " ") == 0) {
          tools = (tools == "" ? t : tools "," t)
        }
      }
      # Extract only sanitized filesystem path tokens (skip anything credential-like)
      n = split($0, toks, /[[:space:]"\047`;|&()]+/)
      for (i = 1; i <= n; i++) {
        tok = toks[i]
        ltok = tolower(tok)
        if (tok ~ /^\/(srv|app|var\/backups|backups|opt|etc\/periodic)\/[A-Za-z0-9._\/-]+$/) {
          if (ltok ~ /key|secret|pass|token|cred|auth|@|:\/\//) continue
          if (index(" " paths " ", " " tok " ") == 0) {
            paths = (paths == "" ? tok : paths " " tok)
          }
        }
      }
    }
    END {
      printf "  %s | tools=[%s] | paths=[%s]\n", fname, (tools == "" ? "none" : tools), (paths == "" ? "none" : paths)
      if (bad) exit 1
    }
  ' "$f" || exit 1
done

echo "=== Off-host sync config presence (filenames ONLY; never print contents) ==="
for cfg in /root/.config/rclone/rclone.conf /etc/rclone.conf /etc/rclone/* /etc/restic/* /etc/borg/*; do
  [ -e "$cfg" ] || continue
  ls -ld "$cfg"
done
echo "If any off-host sync config or VPS-provider backup agent exists, confirm privately that its include list excludes /var/lib/docker/volumes and /srv/imt-agy."
EOF
```

### 2b. Inspect actual backup directories AND archives (IMT + Budai; fail closed)

`scripts/backup.ts` writes **timestamped backup directories** (`innovista-backup-YYYYMMDDTHHMMSSZ/` containing `innovista.db` and optionally `.innovista-encryption-key`), not `.tgz` files. Budai (`budai-qc`) and other stacks may write timestamped directories, `.tar.gz`/`.tgz`/`.tar`/`.tar.xz`/`.tar.zst`/`.zip` archives, encrypted `.tar.enc` archives, or single DB dump files.

For each backup destination, this command picks the **newest artifact by modification time (`mtime`) across both directories and archives** (never letting an older timestamped directory shadow a newer standalone archive), inspects nested archives inside directories in an **isolated subshell** (so recursion cannot overwrite parent shell variables), and **fails closed** on any missing destination, empty backup directory, unreadable archive/directory listing, or unexpected `agy`/OAuth entry.

If the newest artifact (or a nested archive inside it) is encrypted (`.tar.enc`, `.tar.gz.enc`, `.tgz.enc`, `.enc`), it is reported as **`cannot inspect: encrypted`** and **fails closed** until the operator reviews the backup script's source list privately (confirming `/var/lib/docker/volumes` and `/srv/imt-agy` are excluded) and re-runs with arg 2 set to `"yes"`.

Set `BUDAI_BACKUP_DIR` explicitly as arg 1 if auto-discovery from `/etc/periodic/daily/budai-qc` is ambiguous (e.g., `/srv/budai-qc/backups`):

```sh
# Arg 1: Budai backup directory (leave "" to auto-discover from /etc/periodic/daily/budai-qc)
# Arg 2: Set to "yes" ONLY AFTER privately confirming the backup source list excludes
#        /var/lib/docker/volumes and /srv/imt-agy when an encrypted (.tar.enc) artifact is present.
ssh hostinger 'sh -s -- "" ""' <<'EOF'
set -eu

BUDAI_BACKUP_DIR="${1:-}"
CONFIRM_ENCRYPTED_SOURCES="${2:-}"

docker info >/dev/null

resolve_mount_src() {
  _ctr="$1"
  _dest="$2"
  if ! docker container inspect "$_ctr" >/dev/null 2>&1; then
    return 0
  fi
  docker inspect "$_ctr" --format "{{range .Mounts}}{{if eq .Destination \"$_dest\"}}{{.Source}}{{end}}{{end}}"
}

prod_dir=$(resolve_mount_src imt-production-app /app/backups)
[ -n "$prod_dir" ] || prod_dir=/srv/imt-production/backups

legacy_dir=$(resolve_mount_src innovista-research-ai-app /app/backups)
[ -n "$legacy_dir" ] || legacy_dir=/srv/innovista-research-ai/backups

sb_dir=$(resolve_mount_src imt-sandbox-app /app/backups)

if [ -z "$BUDAI_BACKUP_DIR" ]; then
  # Extract existing candidate backup paths from /etc/periodic/daily/budai-qc without printing raw lines
  for cand in $(awk '
    /^[[:space:]]*#/ { next }
    {
      n = split($0, toks, /[[:space:]"\047`;|&()=]+/)
      for (i = 1; i <= n; i++) {
        if (toks[i] ~ /^\/(srv|var\/backups|backups|opt)\/[A-Za-z0-9._\/-]*backup[A-Za-z0-9._\/-]*$/) {
          print toks[i]
        }
      }
    }
  ' /etc/periodic/daily/budai-qc | sort -u); do
    if [ -d "$cand" ]; then
      BUDAI_BACKUP_DIR="$cand"
      break
    fi
  done
fi

if [ -z "$BUDAI_BACKUP_DIR" ]; then
  echo "FAIL: could not determine Budai backup directory from /etc/periodic/daily/budai-qc; re-run passing BUDAI_BACKUP_DIR as arg 1." >&2
  exit 1
fi

inspect_artifact() {
  _label="$1"
  _target="$2"
  _listing=""

  if [ -d "$_target" ]; then
    [ -r "$_target" ] && [ -x "$_target" ] || { echo "FAIL: unreadable backup directory: $_target" >&2; return 1; }
    _raw=$(cd "$_target" && find . ! -name .) || { echo "FAIL: failed listing backup directory: $_target" >&2; return 1; }
    _listing=$(printf '%s\n' "$_raw" | sed 's|^\./||' | sort)
    # Inspect any nested archive or encrypted files inside a backup directory in a subshell
    # so recursive inspection cannot overwrite parent variables (_label, _target, _listing).
    _nested_list=$(printf '%s\n' "$_listing" | awk '/\.(tar\.gz|tgz|tar|tar\.xz|txz|tar\.zst|zip|tar\.enc|tar\.gz\.enc|tgz\.enc|enc)$/')
    if [ -n "$_nested_list" ]; then
      printf '%s\n' "$_nested_list" | while IFS= read -r _rel; do
        [ -n "$_rel" ] || continue
        [ -f "$_target/$_rel" ] || continue
        ( inspect_artifact "${_label}:nested" "$_target/$_rel" ) || exit 1
      done || return 1
    fi
  else
    [ -r "$_target" ] && [ -s "$_target" ] || { echo "FAIL: unreadable or empty backup file: $_target" >&2; return 1; }
    case "$_target" in
      *.tar.gz|*.tgz)
        _listing=$(tar -tzf "$_target") || { echo "FAIL: cannot list tar.gz archive: $_target" >&2; return 1; }
        ;;
      *.tar)
        _listing=$(tar -tf "$_target") || { echo "FAIL: cannot list tar archive: $_target" >&2; return 1; }
        ;;
      *.tar.xz|*.txz)
        _listing=$(tar -tJf "$_target") || { echo "FAIL: cannot list tar.xz archive: $_target" >&2; return 1; }
        ;;
      *.tar.zst)
        if tar --zstd -tf "$_target" >/dev/null 2>&1; then
          _listing=$(tar --zstd -tf "$_target") || { echo "FAIL: cannot list tar.zst archive: $_target" >&2; return 1; }
        else
          zstd -t "$_target" >/dev/null || { echo "FAIL: invalid zstd archive: $_target" >&2; return 1; }
          _listing=$(zstd -dc "$_target" | tar -tf -) || { echo "FAIL: cannot list tar.zst archive: $_target" >&2; return 1; }
        fi
        ;;
      *.zip)
        if unzip -Z1 "$_target" >/dev/null 2>&1; then
          _listing=$(unzip -Z1 "$_target") || { echo "FAIL: cannot list zip archive: $_target" >&2; return 1; }
        else
          _listing=$(unzip -l "$_target") || { echo "FAIL: cannot list zip archive: $_target" >&2; return 1; }
        fi
        ;;
      *.tar.enc|*.tar.gz.enc|*.tgz.enc|*.enc)
        if basename "$_target" | grep -Eiq 'agy|oauth|antigravity|imt-agy|jetski_state|installation_id'; then
          echo "FAIL [$_label]: encrypted archive name matches forbidden agy/OAuth pattern: $_target" >&2
          return 1
        fi
        echo "NOTICE [$_label]: $_target: cannot inspect: encrypted"
        if [ "$CONFIRM_ENCRYPTED_SOURCES" = "yes" ]; then
          echo "CONFIRMED [$_label]: $_target (cannot inspect: encrypted; operator confirmed backup source list excludes /var/lib/docker/volumes and /srv/imt-agy)"
          return 0
        fi
        echo "FAIL [$_label]: $_target -> cannot inspect: encrypted; confirm the backup source list (Section 2a and private script review) excludes /var/lib/docker/volumes and /srv/imt-agy, then re-run with arg 2 set to 'yes'." >&2
        return 1
        ;;
      *.sql.gz|*.sql|*.dump|*.db|*.sqlite|*.sqlite3|*.bak)
        _listing=$(basename "$_target")
        ;;
      *)
        echo "FAIL: unrecognized backup artifact format (cannot verify contents): $_target" >&2
        return 1
        ;;
    esac
  fi

  if [ -z "$(printf '%s' "$_listing" | sed '/^$/d')" ]; then
    echo "FAIL: backup artifact listing is empty: $_target" >&2
    return 1
  fi

  if printf '%s\n' "$_listing" | grep -Eiq 'agy|oauth|antigravity|imt-agy|jetski_state|installation_id'; then
    echo "FAIL: unexpected agy/OAuth entry found inside $_target!" >&2
    return 1
  fi

  case "$(basename "$_target")" in
    innovista-backup-*)
      if ! printf '%s\n' "$_listing" | grep -Fxq 'innovista.db'; then
        echo "FAIL: IMT backup directory missing innovista.db: $_target" >&2
        return 1
      fi
      ;;
  esac

  count=$(printf '%s\n' "$_listing" | sed '/^$/d' | wc -l | tr -d '[:space:]')
  echo "PASS [$_label]: $_target ($count entries, 0 agy/OAuth matches)"
}

audit_dir() {
  _label="$1"
  _dir="$2"
  _required="$3"

  if [ ! -d "$_dir" ] || [ ! -r "$_dir" ] || [ ! -x "$_dir" ]; then
    if [ "$_required" = "1" ]; then
      echo "FAIL [$_label]: required backup directory missing or unreadable: $_dir" >&2
      return 1
    fi
    echo "INFO [$_label]: optional directory not present: $_dir"
    return 0
  fi

  # Pick the newest artifact by mtime across both directories and standalone archives.
  _latest=""
  _latest_mtime="-1"
  for _entry in "$_dir"/*; do
    if [ -L "$_entry" ] && [ ! -e "$_entry" ]; then
      echo "FAIL [$_label]: broken symlink in backup directory: $_entry" >&2
      return 1
    fi
    [ -e "$_entry" ] || continue
    _mtime=$(stat -c '%Y' "$_entry") || { echo "FAIL [$_label]: cannot stat backup artifact: $_entry" >&2; return 1; }
    case "$_mtime" in
      ''|*[!0-9]*)
        echo "FAIL [$_label]: unexpected non-numeric mtime '$_mtime' for $_entry" >&2
        return 1
        ;;
    esac
    if [ -z "$_latest" ] || [ "$_mtime" -ge "$_latest_mtime" ]; then
      _latest="$_entry"
      _latest_mtime="$_mtime"
    fi
  done

  if [ -z "$_latest" ]; then
    if [ "$_required" = "1" ]; then
      echo "FAIL [$_label]: zero backup directories or archives found in $_dir" >&2
      return 1
    fi
    echo "INFO [$_label]: no backups present in optional directory $_dir"
    return 0
  fi

  ( inspect_artifact "$_label" "$_latest" )
}

audit_dir "imt-production" "$prod_dir" 1
audit_dir "innovista-legacy" "$legacy_dir" 1
audit_dir "budai-qc" "$BUDAI_BACKUP_DIR" 1
if [ -n "$sb_dir" ]; then
  audit_dir "imt-sandbox" "$sb_dir" 0
fi

if [ -d /srv/imt-platform/customers ]; then
  for cdir in /srv/imt-platform/customers/*/backups; do
    [ -d "$cdir" ] || continue
    slug=$(basename "$(dirname "$cdir")")
    audit_dir "customer-$slug" "$cdir" 0
  done
fi

echo "PASS: Backup audit completed across required IMT and Budai destinations with zero agy/OAuth entries."
EOF
```

**Pass criteria (ALL must hold before proceeding to Section 3):**
- `budai-qc`, `imt-production`, and `innovista` all exist, are readable, and appear in `run-parts --test /etc/periodic/daily`.
- Sanitized scan of all `/etc/periodic/*`, `/etc/crontabs/*`, and cron files reports **zero** references to `imt-agy`, `agy-home`, `antigravity`, `oauth`, `/var/lib/docker/volumes`, `/srv/imt-agy`, or broad `/srv` sweeps.
- Any off-host sync configuration or VPS-level backup agent is confirmed privately to exclude `/var/lib/docker/volumes` and `/srv/imt-agy`.
- For `imt-production`, `innovista-legacy`, and `budai-qc`, the **newest artifact by mtime** (across both directories and standalone archives) exists, is readable, is non-empty, and either contains **zero** `agy`/`oauth`/`antigravity` entries or — if reported as `cannot inspect: encrypted` (e.g., `.tar.enc`) — the operator has explicitly inspected and confirmed the backup script's source list excludes `/var/lib/docker/volumes` and `/srv/imt-agy` before re-running with arg 2 set to `"yes"`.

---

## 3. Create `/srv/imt-agy/.env` (two 64-hex tokens + reserve floor)

**Who runs:** Claude / operator.
`services/agy-bridge/server.ts` requires `AGY_BRIDGE_TOKENS` to carry exactly two distinct hex tokens in the form `production:<hex>,sandbox:<hex>` (minimum 32 hex chars; use `openssl rand -hex 32` for **64-hex / 256-bit** tokens, which Jenkins also enforces). The bridge identifies caller priority from the token (`production` waits up to 120 s ahead of `sandbox`, which waits up to 30 s).

```sh
ssh hostinger 'sh -s' <<'EOF'
set -eu
mkdir -p /srv/imt-agy
chmod 700 /srv/imt-agy

if [ -f /srv/imt-agy/.env ]; then
  echo "STOP: /srv/imt-agy/.env already exists; refusing to overwrite." >&2
  exit 1
fi

prod_tok=$(openssl rand -hex 32)
sb_tok=$(openssl rand -hex 32)
[ "${#prod_tok}" -eq 64 ] && [ "${#sb_tok}" -eq 64 ]
[ "$prod_tok" != "$sb_tok" ]

umask 077
cat > /srv/imt-agy/.env <<ENVEOF
AGY_BRIDGE_TOKENS=production:${prod_tok},sandbox:${sb_tok}
AGY_RESERVE_FLOOR=0.05
AGY_MAX_INPUT_BYTES=1048576
ENVEOF
chmod 600 /srv/imt-agy/.env
ls -ld /srv/imt-agy /srv/imt-agy/.env
EOF
```

Notes:
- `AGY_RESERVE_FLOOR=0.05` (5% hard floor; allowed range `0.05`–`0.90`). Per-project reserves in IMT Project settings default to 20% weekly / 15% 5-hour; the bridge enforces `max(requested, AGY_RESERVE_FLOOR)`.
- `AGY_MAX_INPUT_BYTES=1048576` (1 MiB default; change only if P0 results and the owner explicitly raised it).
- Never commit `/srv/imt-agy/.env`, never print its values into CI/chat logs, and store a backup copy of the tokens only in the owner's password manager (tokens are rotatable at any time by updating `/srv/imt-agy/.env`, Jenkins credentials, and recreating `imt-agy`).

---

## 4. Build the `imt-agy` image from the repo mirror

**Who runs:** Claude / operator.

Point `REPO_DIR` at the VPS repo mirror (default `/srv/imt-agy/repo`) and check out the exact reviewed commit/branch that contains `services/agy-bridge/` and `deploy/agy/`.

> **Build context note:** `deploy/agy/Dockerfile.dockerignore` restricts the BuildKit context to `services/agy-bridge/*.ts` (excluding tests), `shared/ai-service-log.ts` and the three runtime files in `deploy/agy/`. Root `.dockerignore` also explicitly re-includes those three `deploy/agy/` files for the classic builder, so `docker compose ... build` works under either builder; setting `DOCKER_BUILDKIT=1` keeps the build context minimal.

```sh
# 4a. Update (or clone) the repo mirror on hostinger at the reviewed branch/commit
# Replace <BRANCH_OR_SHA> with the reviewed commit/branch (e.g., sandbox or a pinned commit SHA).
ssh hostinger 'sh -s -- "<BRANCH_OR_SHA>"' <<'EOF'
set -eu
REF="$1"
REPO_DIR=/srv/imt-agy/repo
if [ ! -d "$REPO_DIR/.git" ]; then
  echo "Clone the SinterIQ repo mirror into $REPO_DIR first (using the host deploy key / PAT), then re-run." >&2
  exit 1
fi
cd "$REPO_DIR"
git fetch --prune origin
git checkout --detach "$REF"
git rev-parse HEAD
ls -la deploy/agy/Dockerfile deploy/agy/Dockerfile.dockerignore deploy/agy/docker-compose.yml services/agy-bridge/server.ts
EOF

# 4b. Build the image (reuses node:24-bookworm-slim base layer shared with budai-qc-agy)
ssh hostinger 'sh -s' <<'EOF'
set -eu
cd /srv/imt-agy/repo
docker compose -p imt-agy -f deploy/agy/docker-compose.yml --env-file /srv/imt-agy/.env build
EOF

# 4c. Re-check disk space AFTER build (must remain >= 3 GiB free)
ssh hostinger 'sh -s' <<'EOF'
set -eu
df -h / /var/lib/docker
docker images --filter "label=com.zengineering.app=imt-agy" --format "table {{.Repository}}\t{{.Tag}}\t{{.ID}}\t{{.Size}}"
target=/var/lib/docker
[ -d "$target" ] || target=/
avail_kb=$(df -Pk "$target" | awk 'NR==2 {print $4}')
echo "Available on $target: $((avail_kb / 1024)) MiB ($avail_kb KiB)"
[ "$avail_kb" -ge 3145728 ] || { echo "STOP: under 3 GiB free after build" >&2; exit 1; }
EOF
```

---

## 5. Copy the trial login volume into `imt-agy-home` and `compose up`

**Who runs:** Claude / operator.
**Prerequisite:** Section 2 (backup & off-host sync audit) **must** have passed before copying the OAuth login into `imt-agy-home`.
**Hard rule:** Stop `imt-agy-trial` to quiesce files before copying, but **DO NOT remove `imt-agy-trial`, `imt-agy-trial:latest`, or `imt-agy-trial-home`** until Section 6 confirms destination-volume integrity, `agy login --status`, and authenticated `GET /health` + `quota` succeed in the new `imt-agy` container.

```sh
# 5a. Quiesce imt-agy-trial (stop only, do NOT remove) and copy imt-agy-trial-home -> imt-agy-home
ssh hostinger 'sh -s' <<'EOF'
set -eu
docker volume inspect imt-agy-trial-home >/dev/null

if docker ps --filter name=^/imt-agy-trial$ --filter status=running -q | grep -q .; then
  docker stop imt-agy-trial
fi

if docker volume inspect imt-agy-home >/dev/null 2>&1; then
  existing=$(docker run --rm -v imt-agy-home:/to:ro alpine sh -c 'ls -A /to')
  if [ -n "$existing" ]; then
    echo "STOP: imt-agy-home already exists and is non-empty. Inspect before overwriting." >&2
    exit 1
  fi
else
  docker volume create imt-agy-home >/dev/null
fi

# Preserve ownership (uid/gid 10001:10001) and permissions
docker run --rm \
  -v imt-agy-trial-home:/from:ro \
  -v imt-agy-home:/to \
  alpine sh -c 'cp -a /from/. /to/ && chown -R 10001:10001 /to'

# Inspect filenames/ownership ONLY (never print token file contents)
docker run --rm -v imt-agy-home:/to:ro alpine ls -la /to/.gemini/antigravity-cli
EOF

# 5b. Start imt-agy via Compose (uses the image built in Section 4)
ssh hostinger 'sh -s' <<'EOF'
set -eu
cd /srv/imt-agy/repo
docker compose -p imt-agy -f deploy/agy/docker-compose.yml --env-file /srv/imt-agy/.env up -d --no-build
EOF
```

---

## 6. Verify `agy login --status` and `/health` in `imt-agy` BEFORE removing trial resources

**Who runs:** Claude / operator (if login somehow fails, **Owner** signs in interactively using the fallback command below before proceeding).

```sh
# 6a. Verify destination volume, login status, hardening, zero published ports, networks, and authenticated /health
ssh hostinger 'sh -s' <<'EOF'
set -eu
echo "=== destination volume check ==="
home_mount=$(docker inspect imt-agy --format '{{range .Mounts}}{{if eq .Destination "/home/agy"}}{{.Type}}:{{.Name}}{{end}}{{end}}')
[ "$home_mount" = "volume:imt-agy-home" ] || { echo "FAIL: /home/agy mount is '$home_mount' (expected volume:imt-agy-home)" >&2; exit 1; }
docker run --rm -v imt-agy-home:/to:ro alpine test -s /to/.gemini/antigravity-cli/antigravity-oauth-token-unified
docker exec -u agy -e HOME=/home/agy imt-agy test -r /home/agy/.gemini/antigravity-cli/antigravity-oauth-token-unified

echo "=== agy version & login status ==="
docker exec -u agy -e HOME=/home/agy imt-agy agy --version
docker exec -u agy -e HOME=/home/agy imt-agy agy login --status

echo "=== container status & hardening ==="
docker ps --filter name=^/imt-agy$ --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
docker inspect imt-agy --format \
  'Readonly={{.HostConfig.ReadonlyRootfs}} CapDrop={{.HostConfig.CapDrop}} CapAdd={{.HostConfig.CapAdd}} SecOpt={{.HostConfig.SecurityOpt}} Ports={{json .NetworkSettings.Ports}} Nets={{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'

echo "=== authenticated GET /health (tokens never printed) ==="
# Give the startup probe a moment if imt-agy just started
for i in 1 2 3 4 5 6; do
  out=$(docker exec imt-agy node -e '
    const tok = process.env.AGY_BRIDGE_TOKENS.split(",")[0].split(":")[1].trim();
    fetch("http://127.0.0.1:8790/health", { headers: { Authorization: "Bearer " + tok } })
      .then(async r => {
        const text = await r.text();
        console.log(text);
        const j = JSON.parse(text);
        const q = j.quota;
        const req = j.requests && typeof j.requests === "object" ? Object.values(j.requests).reduce((a, c) => ({ lease: a.lease + c.lease, run: a.run + c.run, health: a.health + c.health }), { lease: 0, run: 0, health: 0 }) : null; // totals across all callers (production + sandbox)
        const ok = r.ok && j.healthy === true && j.auth === "signed_in"
          && q && q.weekly && Number.isFinite(q.weekly.remaining)
          && q.fiveHour && Number.isFinite(q.fiveHour.remaining)
          && typeof q.observedAt === "string"
          && req && Number.isInteger(req.lease) && Number.isInteger(req.run) && Number.isInteger(req.health);
        process.exit(ok ? 0 : 1);
      })
      .catch(() => process.exit(1));
  ' 2>/dev/null) && { echo "$out"; break; }
  [ "$i" -lt 6 ] || { echo "FAIL: imt-agy /health did not become signed_in + healthy with live quota: ${out:-no output}" >&2; exit 1; }
  sleep 5
done
EOF
```

**Pass criteria (ALL must hold before removing trial resources):**
- `imt-agy` mounts `volume:imt-agy-home` at `/home/agy` and contains a readable, non-empty `antigravity-oauth-token-unified`.
- `agy login --status` outputs `Signed in as <owner-email> (Google OAuth).`
- `Readonly=true`, `CapDrop=[ALL]`, `CapAdd=[SETUID SETGID]`, `SecOpt=[no-new-privileges:true]`, `Ports={}` (empty), `Nets=imt-agy-prod imt-agy-sb` only.
- `GET /health` returns HTTP `200` with `"auth":"signed_in"`, `"healthy":true`, populated `"quota"` (`weekly.remaining`, `fiveHour.remaining`, `observedAt`), and per-caller integer counters `"requests"` (`{"production":{lease,run,health},"sandbox":{...}}`; the checks below sum them across callers).

*(Only if login status failed — owner interactive sign-in fallback: `ssh -t hostinger docker exec -it -u agy -e HOME=/home/agy imt-agy agy login --no-browser`, then re-run 6a.)*

```sh
# 6b. ONLY AFTER 6a passes: re-verify destination volume, login, AND authenticated /health + quota
# immediately before deleting trial resources.
ssh hostinger 'sh -s' <<'EOF'
set -eu

# Guard 1: destination volume mounted at /home/agy and holds readable non-empty OAuth token
home_mount=$(docker inspect imt-agy --format '{{range .Mounts}}{{if eq .Destination "/home/agy"}}{{.Type}}:{{.Name}}{{end}}{{end}}')
[ "$home_mount" = "volume:imt-agy-home" ] || { echo "STOP: /home/agy mount is '$home_mount', expected volume:imt-agy-home" >&2; exit 1; }
docker run --rm -v imt-agy-home:/to:ro alpine test -s /to/.gemini/antigravity-cli/antigravity-oauth-token-unified
docker exec -u agy -e HOME=/home/agy imt-agy test -r /home/agy/.gemini/antigravity-cli/antigravity-oauth-token-unified

# Guard 2: agy CLI confirms signed in
docker exec -u agy -e HOME=/home/agy imt-agy agy login --status | grep -q "Signed in as"

# Guard 3: authenticated GET /health confirms healthy=true, auth=signed_in, and populated quota
docker exec imt-agy node -e '
  const tok = process.env.AGY_BRIDGE_TOKENS.split(",")[0].split(":")[1].trim();
  fetch("http://127.0.0.1:8790/health", { headers: { Authorization: "Bearer " + tok } })
    .then(async r => {
      const j = await r.json();
      const q = j.quota;
      const ok = r.ok && j.healthy === true && j.auth === "signed_in"
        && q && q.weekly && Number.isFinite(q.weekly.remaining)
        && q.fiveHour && Number.isFinite(q.fiveHour.remaining)
        && typeof q.observedAt === "string";
      if (!ok) { console.error("STOP: /health guard failed", JSON.stringify({ status: r.status, healthy: j.healthy, auth: j.auth, hasQuota: Boolean(q) })); process.exit(1); }
      console.log("PASS: pre-cleanup /health guard ok (auth=signed_in, healthy=true, quota observedAt=" + q.observedAt + ")");
    })
    .catch(err => { console.error("STOP: /health guard request failed:", err.message); process.exit(1); });
'

docker rm -f imt-agy-trial 2>/dev/null || true
docker image rm imt-agy-trial:latest 2>/dev/null || true
docker network rm imt-agy-trial-net 2>/dev/null || true
docker volume rm imt-agy-trial-home
rm -rf /tmp/imt-agy-trial-src "$HOME/.imt-agy-trial"

# Prune only dangling imt-agy images (never docker system prune!)
docker image prune -f --filter "label=com.zengineering.app=imt-agy"
df -h / /var/lib/docker
EOF
```

---

## 7. Configure Jenkins credentials & deploy **sandbox** first

**Who runs:** **Owner** updates Jenkins Secret file credentials (tokens stay out of git and logs); Claude / operator triggers or observes the sandbox deploy.

### 7a. Entries to add to Jenkins Secret files

Retrieve the `sandbox` token (for `imt-sandbox-env`) and `production` token (kept ready for Section 11 `imt-production-env`, **not** deployed yet) directly from `/srv/imt-agy/.env` on `hostinger` (do not paste them into chat, git, or public logs):

- **Jenkins credential `imt-sandbox-env`** (Manage Jenkins → Credentials → System → Global → `imt-sandbox-env` → Update Secret file):
  Keep all existing entries (`IMT_FUNDING_MODE=strict`, `IMT_INHOUSE_PROJECTS=<sandbox-in-house-uids>`, `INNOVISTA_ORIGIN=https://imt.sb.zengineeringapp.com`, etc.) and append:
  ```env
  AGY_BRIDGE_URL=http://imt-agy:8790
  AGY_BRIDGE_TOKEN=<64-hex-sandbox-token-without-sandbox:-prefix>
  IMT_AGY_PROJECTS=<comma-separated-sandbox-in-house-ai_uids>
  ```

- **Jenkins credential `imt-production-env`** (prepare in Section 11 **after** sandbox review; also keep `/srv/imt-production/.env` mode `600` in sync if maintained):
  Keep all existing entries (`IMT_FUNDING_MODE=strict`, `IMT_INHOUSE_PROJECTS=<production-in-house-uids>`, `INNOVISTA_ORIGIN=https://imt.zengineeringapp.com`, etc.) and append in Section 11:
  ```env
  AGY_BRIDGE_URL=http://imt-agy:8790
  AGY_BRIDGE_TOKEN=<64-hex-production-token-without-production:-prefix>
  IMT_AGY_PROJECTS=<comma-separated-production-in-house-ai_uids>
  ```

**Jenkins credential validation (enforced automatically by `Jenkinsfile.sandbox` and `Jenkinsfile.production`):**
- Both pipelines `unset` inherited `AGY_BRIDGE_URL` and `AGY_BRIDGE_TOKEN` before Compose interpolation so no Jenkins agent environment variable can override the per-install Secret file.
- Before `docker compose up` (and again before automatic rollback), the rendered Compose config is validated without logging secret values: `AGY_BRIDGE_URL` and `AGY_BRIDGE_TOKEN` must either **both be empty** (agy disabled) or `AGY_BRIDGE_URL` must be **exact** `http://imt-agy:8790` and `AGY_BRIDGE_TOKEN` must be **exact** 64 hexadecimal characters.

**Double-check before saving:**
1. Sandbox receives **only** the `sandbox` token; production receives **only** the `production` token.
2. Every `ai_uid` in `IMT_AGY_PROJECTS` MUST also be in that install's `IMT_INHOUSE_PROJECTS` (any non-in-house `ai_uid` is ignored and logged by `server/funding.ts`). Never add any client project's `ai_uid`.
3. Never modify `innovista-research-ai-env`, `docker-compose.prod.yml`, or `deploy/customer`.

### 7b. Deploy sandbox

1. Merge the reviewed P2a (`services/agy-bridge/`) + P2b + Task 9 branches (containing the updated `docker-compose.sandbox.yml`, `docker-compose.production.yml`, `Jenkinsfile.sandbox`, and `Jenkinsfile.production`) into `sandbox` and push.
2. Wait for the `imt-sandbox` Jenkins job to pass **Verify** (`npm run lint`, `npm test`, and `npm run test:bridge` when `services/agy-bridge/` is present), **Build image**, **Deploy**, and **Health check** (`https://imt.sb.zengineeringapp.com/api/health`).
3. Verify `imt-sandbox-app` is attached to both `imt-sandbox_net` and `imt-agy-sb`:
   ```sh
   ssh hostinger 'sh -s' <<'EOF'
   set -eu
   docker inspect imt-sandbox-app --format 'Nets={{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'
   EOF
   ```
   Expected: `imt-sandbox_net` and `imt-agy-sb` only.

---

## 8. Isolation checks (sandbox ↔ production, `imt-agy` ↛ Budai / databases)

**Who runs:** Claude / operator (strictly read-only).

### 8a. Automated read-only verifier (`deploy/agy/check-isolation.sh`)

`check-isolation.sh` requires explicit `--budai-app` and `--db` container names (`pgadmin` / port `5050` **never** counts as a database). First list the running containers and candidate names from `docker ps` so the operator can confirm the exact real container names, then pass those confirmed names to `check-isolation.sh` in `--phase sandbox` (here, before production joins `imt-agy-prod`) and again in `--phase production` (after Section 11 deploys production):

```sh
# 1. Read running containers from docker ps by name pattern and print candidates for operator confirmation
ssh hostinger 'sh -s' <<'EOF'
set -eu
echo "=== All running containers ==="
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}'
echo ""
echo "=== Candidate --budai-app targets (excluding *-agy bridges, databases, and pgadmin) ==="
docker ps --format '{{.Names}}|{{.Image}}' | awk -F'|' '
  $1 == "imt-agy" || $1 == "imt-production-app" || $1 == "imt-sandbox-app" { next }
  tolower($1 " " $2) ~ /pgadmin/ { next }
  tolower($1 " " $2) ~ /(^|[-_.\/: ])agy($|[-_.\/: 0-9])|agy-bridge/ { next }
  tolower($1 " " $2) ~ /postgres|mysql|mariadb|mongo|redis|valkey|sqlite|clickhouse|memcached|database|(^|[-_.\/: ])db($|[-_.\/: 0-9])/ { next }
  tolower($1 " " $2) ~ /budai/ { print "  --budai-app " $1 "  (image=" $2 ")" }
'
echo "=== Candidate --db targets (pgadmin / port 5050 NEVER counts as a database) ==="
docker ps --format '{{.Names}}|{{.Image}}' | awk -F'|' '
  $1 == "imt-agy" || $1 == "imt-production-app" || $1 == "imt-sandbox-app" { next }
  tolower($1 " " $2) ~ /pgadmin/ { next }
  tolower($1 " " $2) ~ /postgres|mysql|mariadb|mongo|redis|valkey|sqlite|clickhouse|memcached|database|(^|[-_.\/: ])db($|[-_.\/: 0-9])/ { print "  --db " $1 "  (image=" $2 ")" }
'
echo ""
echo "Operator confirmation required: verify the exact --budai-app and --db container names above against the full docker ps table before running step 2."
EOF

# 2. Run check-isolation.sh with the operator-confirmed container names
# Arg 1: phase ("sandbox" here; "production" in Section 11)
# Arg 2: space-separated confirmed --budai-app container name(s)
# Arg 3: space-separated confirmed --db container name(s) (never pgadmin)
# Arg 4: optional space-separated extra --forbid container name(s)
ssh hostinger 'sh -s -- "sandbox" "REPLACE_WITH_BUDAI_APP_CONTAINER" "REPLACE_WITH_DB_CONTAINER" ""' <<'EOF'
set -eu
PHASE="$1"
BUDAI_APPS="$2"
DB_CONTAINERS="$3"
EXTRA_FORBID="${4:-}"

set -- --phase "$PHASE"
for c in $BUDAI_APPS; do
  case "$c" in REPLACE_WITH_*) echo "STOP: replace placeholder with operator-confirmed --budai-app container name" >&2; exit 1 ;; esac
  set -- "$@" --budai-app "$c"
done
for c in $DB_CONTAINERS; do
  case "$c" in REPLACE_WITH_*) echo "STOP: replace placeholder with operator-confirmed --db container name" >&2; exit 1 ;; esac
  set -- "$@" --db "$c"
done
for c in $EXTRA_FORBID; do
  set -- "$@" --forbid "$c"
done

sh /srv/imt-agy/repo/deploy/agy/check-isolation.sh "$@"
EOF
```

What `check-isolation.sh` enforces (exits `0` only when **every** check passes):
- **Explicit required targets (fail closed):** Requires at least one explicit `--budai-app <container>` and at least one explicit `--db <container>` flag (all repeatable, plus optional `--forbid <container>`). Rejects `pgadmin` / port `5050` as a database and rejects `*-agy` bridges as `--budai-app`. Missing, stopped, or untestable explicit targets fail closed; additional running Budai, database, legacy/customer IMT, and `pgadmin` containers are also probed as defense-in-depth.
- **Fail-closed inspections & port-binding policy:** Every Docker and netns inspection fails closed with zero error suppression (`|| true` is never used around inspections); an empty port-binding list passes only when the inspection itself succeeded. Verifies zero host ports on `imt-agy` and loopback-only published TCP bindings (or loopback-only listening sockets for `network_mode=host`) on `imt-sandbox-app`, `imt-production-app`, and database containers.
- **Actual listening ports on host-network targets:** For any `network_mode=host` target, discovers the container's **actual** listening TCP ports via `ss`/`netstat` inside that container's network namespace (`nsenter` or `docker exec`) — never guessed ports. If no listening TCP port can be discovered, the check fails closed.
- **No silent DNS-only passes:** Fails closed if any forbidden target cannot be tested over live TCP.

### 8b. Exact standalone manual verification commands (read-only)

Use these to independently confirm every required isolation invariant:

```sh
# 1. Network membership, zero published ports on imt-agy, loopback-only app/DB bindings, ip_forward=0
ssh hostinger 'sh -s' <<'EOF'
set -eu
echo "=== imt-agy ports & networks ==="
docker inspect imt-agy --format 'Ports={{json .NetworkSettings.Ports}} Nets={{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'
echo "=== imt-agy-prod members ==="
docker network inspect imt-agy-prod --format '{{range .Containers}}{{.Name}} {{end}}'
echo "=== imt-agy-sb members ==="
docker network inspect imt-agy-sb --format '{{range .Containers}}{{.Name}} {{end}}'
echo "=== ip_forward inside imt-agy (must be 0) ==="
docker exec -u agy imt-agy cat /proc/sys/net/ipv4/ip_forward
echo "=== Published TCP bindings on apps, Budai, and databases ==="
for ctr in $(docker ps --format '{{.Names}}'); do
  binds=$(docker inspect "$ctr" --format '{{range $p,$bs := .NetworkSettings.Ports}}{{range $bs}}{{$p}}->{{.HostIp}}:{{.HostPort}} {{end}}{{end}}')
  [ -n "$binds" ] && printf '%s\t%s\n' "$ctr" "$binds"
done
EOF

# 2. Sandbox app CANNOT reach production app (DNS, container IPs on port 3000, AND published host port via gateway)
ssh hostinger 'sh -s' <<'EOF'
set -eu
prod_ips=$(docker inspect imt-production-app --format '{{range .NetworkSettings.Networks}}{{if .IPAddress}}{{.IPAddress}} {{end}}{{end}}')
sb_gws=$(docker inspect imt-sandbox-app --format '{{range .NetworkSettings.Networks}}{{if .Gateway}}{{.Gateway}} {{end}}{{end}}')
prod_hports=$(docker inspect imt-production-app --format '{{range $p,$bs := .NetworkSettings.Ports}}{{range $bs}}{{.HostPort}} {{end}}{{end}}')
docker exec imt-sandbox-app env -i PATH=/usr/local/bin:/usr/bin:/bin node -e '
  const dns = require("node:dns").promises, net = require("node:net");
  const [ipsArg, gwsArg, hportsArg] = process.argv.slice(1);
  const ips = ipsArg.split(/\s+/).filter(Boolean);
  const gws = gwsArg.split(/\s+/).filter(Boolean);
  const hports = hportsArg.split(/\s+/).filter(Boolean).map(Number);
  const strictBlocked = new Set(["ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"]);
  const hostBlocked = new Set([...strictBlocked, "ECONNREFUSED"]);
  const probe = (host, port, allowed, tag) => new Promise(res => {
    const s = net.createConnection({ host, port });
    s.setTimeout(2500);
    s.once("connect", () => { console.error("FAIL reachable (" + tag + "):", host + ":" + port); s.destroy(); res(1); });
    s.once("timeout", () => { console.log("PASS blocked (" + tag + " timeout):", host + ":" + port); s.destroy(); res(0); });
    s.once("error", e => {
      if (allowed.has(e.code)) { console.log("PASS blocked (" + tag + "):", host + ":" + port, e.code); res(0); }
      else { console.error("FAIL L3 reply (" + tag + "):", host + ":" + port, e.code); res(1); }
      s.destroy();
    });
  });
  (async () => {
    let fail = 0;
    try { const r = await dns.lookup("imt-production-app"); console.error("FAIL DNS resolved:", r); fail++; }
    catch (e) { console.log("PASS DNS blocked:", e.code); }
    if (!ips.length) { console.error("FAIL no prod container IPs"); fail++; }
    for (const ip of ips) fail += await probe(ip, 3000, strictBlocked, "container-ip");
    for (const gw of gws) for (const hp of hports) fail += await probe(gw, hp, hostBlocked, "host-gw");
    process.exit(fail ? 1 : 0);
  })();
' "$prod_ips" "$sb_gws" "$prod_hports"
EOF

# 3. Production app CANNOT reach sandbox app (DNS, container IPs on port 3000, AND published host port via gateway)
ssh hostinger 'sh -s' <<'EOF'
set -eu
sb_ips=$(docker inspect imt-sandbox-app --format '{{range .NetworkSettings.Networks}}{{if .IPAddress}}{{.IPAddress}} {{end}}{{end}}')
prod_gws=$(docker inspect imt-production-app --format '{{range .NetworkSettings.Networks}}{{if .Gateway}}{{.Gateway}} {{end}}{{end}}')
sb_hports=$(docker inspect imt-sandbox-app --format '{{range $p,$bs := .NetworkSettings.Ports}}{{range $bs}}{{.HostPort}} {{end}}{{end}}')
docker exec imt-production-app env -i PATH=/usr/local/bin:/usr/bin:/bin node -e '
  const dns = require("node:dns").promises, net = require("node:net");
  const [ipsArg, gwsArg, hportsArg] = process.argv.slice(1);
  const ips = ipsArg.split(/\s+/).filter(Boolean);
  const gws = gwsArg.split(/\s+/).filter(Boolean);
  const hports = hportsArg.split(/\s+/).filter(Boolean).map(Number);
  const strictBlocked = new Set(["ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"]);
  const hostBlocked = new Set([...strictBlocked, "ECONNREFUSED"]);
  const probe = (host, port, allowed, tag) => new Promise(res => {
    const s = net.createConnection({ host, port });
    s.setTimeout(2500);
    s.once("connect", () => { console.error("FAIL reachable (" + tag + "):", host + ":" + port); s.destroy(); res(1); });
    s.once("timeout", () => { console.log("PASS blocked (" + tag + " timeout):", host + ":" + port); s.destroy(); res(0); });
    s.once("error", e => {
      if (allowed.has(e.code)) { console.log("PASS blocked (" + tag + "):", host + ":" + port, e.code); res(0); }
      else { console.error("FAIL L3 reply (" + tag + "):", host + ":" + port, e.code); res(1); }
      s.destroy();
    });
  });
  (async () => {
    let fail = 0;
    try { const r = await dns.lookup("imt-sandbox-app"); console.error("FAIL DNS resolved:", r); fail++; }
    catch (e) { console.log("PASS DNS blocked:", e.code); }
    if (!ips.length) { console.error("FAIL no sandbox container IPs"); fail++; }
    for (const ip of ips) fail += await probe(ip, 3000, strictBlocked, "container-ip");
    for (const gw of gws) for (const hp of hports) fail += await probe(gw, hp, hostBlocked, "host-gw");
    process.exit(fail ? 1 : 0);
  })();
' "$sb_ips" "$prod_gws" "$sb_hports"
EOF

# 4. Positive sanity check: sandbox app CAN reach imt-agy:8790 (HTTP 401 without token)
ssh hostinger 'sh -s' <<'EOF'
set -eu
docker exec imt-sandbox-app env -i PATH=/usr/local/bin:/usr/bin:/bin node -e '
  fetch("http://imt-agy:8790/health").then(r => {
    console.log("sandbox -> imt-agy /health HTTP", r.status);
    process.exit(r.status === 401 ? 0 : 1);
  });
'
EOF
```

*(For full Budai application + database + host-published + `network_mode=host` probing from `imt-agy`, run `check-isolation.sh` in Section 8a — it enforces required target discovery and non-loopback database rejection automatically.)*

---

## 9. Sandbox scenario (Task 9 end-to-end verification)

**Who runs:** Owner / operator on `https://imt.sb.zengineeringapp.com`, plus Claude / operator running read-only verification queries on `hostinger`.

> **Bridge request evidence:** Both bridges write one metadata-only JSON line per request to stdout. Each keeps the last 5,000 AI requests and 500 control requests under `/var/lib/imt-logs` on its own volume (`imt-agy-logs` or `imt-codex-logs`). Rebuild and recreate both services with their updated Compose files and existing credentials. Keep the login volumes. Each caller's bearer token can read its own records at `GET /logs`. Managers can compare them with IMT attempts in Settings > AI service log. The in-memory counters in `GET /health` still reset at container start. Prove exact-request (Case A) and zero-request (Cases B & C) behavior using:
> 1. **Bridge `GET /health` per-endpoint counters (`requests.lease`, `requests.run`, `requests.health`)** recorded immediately before and after each case window (production is not wired to `imt-agy` yet in Section 9, so no other IMT stack is calling the bridge during these windows). For any project without `agy` (Cases B & C), `requests.lease` and `requests.run` **must not change** (`delta === 0` for both); `requests.health` may increment from background health polls and your snapshot calls.
> 2. **IMT SQLite ledgers** (`ai_usage_events`, `api_usage_events`, `qualification_runs`, `dna_refresh_runs`, `qualification_charges`, `assistant_budget`, and `request_history`).

### Pre-scenario baseline (run BEFORE Case A)

Record `START_TS`, baseline `qualification_charges`, baseline `api_usage_events`, and the initial `GET /health` per-endpoint counter + quota snapshot:

```sh
ssh hostinger 'sh -s' <<'EOF'
set -eu
date -u +"START_TS=%Y-%m-%dT%H:%M:%SZ"
docker exec imt-sandbox-app node --input-type=commonjs -e '
  const Database = require("better-sqlite3");
  const db = new Database("/app/data/innovista.db", { readonly: true });
  console.log("=== Baseline qualification_charges ===");
  console.table(db.prepare("SELECT month, COUNT(*) AS rows, COALESCE(SUM(cost_micros),0) AS total_cost_micros FROM qualification_charges GROUP BY month ORDER BY month").all());
  console.log("=== Baseline api_usage_events ===");
  console.table(db.prepare("SELECT month, funding, provider, COUNT(*) AS calls, COALESCE(SUM(units),0) AS total_units FROM api_usage_events GROUP BY month, funding, provider ORDER BY month, funding, provider").all());
'
EOF
```

Use this read-only **bridge `GET /health` counter & quota snapshot** command before/after Case A, before/after Case B, and before/after Case C:

```sh
ssh hostinger 'sh -s' <<'EOF'
set -eu
docker exec imt-agy node -e '
  const tok = process.env.AGY_BRIDGE_TOKENS.split(",")[0].split(":")[1].trim();
  fetch("http://127.0.0.1:8790/health", { headers: { Authorization: "Bearer " + tok } })
    .then(async r => {
      if (!r.ok) { console.error("FAIL: /health returned HTTP", r.status); process.exit(1); }
      const h = await r.json();
      const req = h.requests && typeof h.requests === "object" ? Object.values(h.requests).reduce((a, c) => ({ lease: a.lease + c.lease, run: a.run + c.run, health: a.health + c.health }), { lease: 0, run: 0, health: 0 }) : null; // totals across all callers (production + sandbox)
      if (!req
        || !Number.isInteger(req.lease) || req.lease < 0
        || !Number.isInteger(req.run) || req.run < 0
        || !Number.isInteger(req.health) || req.health < 0) {
        console.error("FAIL: /health missing integer requests.{lease,run,health} counters:", JSON.stringify(req));
        process.exit(1);
      }
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        requests: {
          lease: req.lease,
          run: req.run,
          health: req.health
        },
        busy: h.busy,
        queued: h.queued,
        quota_weekly: h.quota?.weekly?.remaining ?? null,
        quota_5h: h.quota?.fiveHour?.remaining ?? null,
        quota_observedAt: h.quota?.observedAt ?? null
      }));
    })
    .catch(err => { console.error("FAIL:", err.message); process.exit(1); });
'
EOF
```

Use this read-only **zero-request window assertion** immediately after Case B and immediately after Case C, passing the exact `requests.lease` and `requests.run` counts captured right before that window (exits non-zero if either counter changed):

```sh
# Replace arg 1 and arg 2 with the exact before-window requests.lease and requests.run integers
ssh hostinger 'sh -s -- "REPLACE_BEFORE_LEASE" "REPLACE_BEFORE_RUN"' <<'EOF'
set -eu
BEFORE_LEASE="$1"
BEFORE_RUN="$2"
docker exec imt-agy node -e '
  const [bLeaseRaw, bRunRaw] = process.argv.slice(1);
  if (!/^[0-9]+$/.test(bLeaseRaw) || !/^[0-9]+$/.test(bRunRaw)) {
    console.error("FAIL: pass non-negative integer before-window requests.lease and requests.run counts");
    process.exit(1);
  }
  const bLease = Number(bLeaseRaw);
  const bRun = Number(bRunRaw);
  const tok = process.env.AGY_BRIDGE_TOKENS.split(",")[0].split(":")[1].trim();
  fetch("http://127.0.0.1:8790/health", { headers: { Authorization: "Bearer " + tok } })
    .then(async r => {
      if (!r.ok) { console.error("FAIL: /health returned HTTP", r.status); process.exit(1); }
      const h = await r.json();
      const req = h.requests && typeof h.requests === "object" ? Object.values(h.requests).reduce((a, c) => ({ lease: a.lease + c.lease, run: a.run + c.run, health: a.health + c.health }), { lease: 0, run: 0, health: 0 }) : null; // totals across all callers (production + sandbox)
      if (!req
        || !Number.isInteger(req.lease) || req.lease < 0
        || !Number.isInteger(req.run) || req.run < 0
        || !Number.isInteger(req.health) || req.health < 0) {
        console.error("FAIL: /health missing integer requests.{lease,run,health} counters");
        process.exit(1);
      }
      const dLease = req.lease - bLease;
      const dRun = req.run - bRun;
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        before: { lease: bLease, run: bRun },
        after: { lease: req.lease, run: req.run, health: req.health },
        delta: { lease: dLease, run: dRun }
      }));
      if (dLease !== 0 || dRun !== 0) {
        console.error("FAIL: bridge received non-zero lease/run requests during non-agy window (delta lease=" + dLease + ", run=" + dRun + ")");
        process.exit(1);
      }
      console.log("PASS: requests.lease and requests.run both unchanged (delta=0) across window");
    })
    .catch(err => { console.error("FAIL:", err.message); process.exit(1); });
' "$BEFORE_LEASE" "$BEFORE_RUN"
EOF
```

### Case A — In-house `agy` project
1. Pick a sandbox in-house project whose `ai_uid` is in both `IMT_INHOUSE_PROJECTS` and `IMT_AGY_PROJECTS`.
2. As a Manager, open **Settings → AI** and verify the **agy** quota card shows `signed_in` with live weekly and 5-hour percentages.
3. Open **Project settings → AI** for this project:
   - Confirm `agy` is offered alongside `workspace_key` and `project_key`.
   - Confirm the per-project reserve fields (`weekly` default 20%, `5-hour` default 15%) are visible **only** on agy-granted projects.
   - Select **agy** and save.
4. Capture the bridge `GET /health` counter snapshot before Case A, then execute the three required workloads on this project:
   - **5 company qualifications** (verify pre-run estimate shows `agy/*` and `$0`, job completes, evidence-backed results saved).
   - **1 40-row CSV import** with import screening (verify it uses batched `screenRows` via `agy`, not Jev/OpenRouter; Quick Decisions remains off for agy projects).
   - **1 DNA refresh** (verify it completes and is recorded with `funding='agy'`).
5. Capture the bridge `GET /health` counter snapshot after Case A and confirm via **Request history / Operations** and the read-only SQL check below:
   - `ai_usage_events` rows for this project have `provider = 'agy'`, `model LIKE 'agy/%'`, `funding = 'agy'`, `cost_micros = 0`, `cost_source = 'none'`, and real token counts.
   - `qualification_runs` and `dna_refresh_runs` rows have `funding = 'agy'`.
   - Bridge `GET /health` counters show positive increments in `requests.run` (and `requests.lease` for leased workloads) across the Case A workloads.
   - **Zero** rows were added to `qualification_charges` for this project, and **Settings → AI prices** does not list any `agy/*` model.

### Case B — Client project WITHOUT a project key
1. Pick or create a sandbox project whose `ai_uid` is **NOT** in `IMT_INHOUSE_PROJECTS` and **NOT** in `IMT_AGY_PROJECTS`, with **no** project AI key saved.
2. Open **Project settings → AI**: confirm **only** `project_key` is available (no `workspace_key`, no `agy`, no agy reserve fields; Assistant switch off/disabled).
3. Capture the bridge `GET /health` counter snapshot (`requests.lease`, `requests.run`, `requests.health`) before the window, then attempt to run qualification, import screening, DNA refresh, and drafting on this project:
   - Every attempt must fail closed with `"Add this project's AI key in Project settings."` (HTTP `409`).
   - Run the zero-request window assertion command immediately afterward (passing the before-window `requests.lease` and `requests.run`) and the read-only SQLite check below:
     - Confirm **zero** change in `requests.lease` (`delta === 0`) and **zero** change in `requests.run` (`delta === 0`) — proving no lease or run request reached the bridge (`requests.health` may increment from health polls/snapshots).
     - Confirm **zero** new rows in `ai_usage_events`, **`api_usage_events`**, `qualification_runs`, `dna_refresh_runs`, and `assistant_budget` for this project.
     - Confirm `request_history` records the failed triggers as HTTP `409`.

### Case C — Client project WITH its own API key
1. In a client project (not in `IMT_INHOUSE_PROJECTS` or `IMT_AGY_PROJECTS`), enter the client's own API key in **Project settings → AI**, save, and click **Test** (verify test succeeds against the bound endpoint and does not touch workspace AI status).
2. Capture the bridge `GET /health` counter snapshot (`requests.lease`, `requests.run`, `requests.health`) before the window, then run a qualification (and/or screening / DNA refresh / search) on this project.
3. Run the zero-request window assertion command immediately afterward (passing the before-window `requests.lease` and `requests.run`) and confirm via **Request history / Operations** and the read-only SQL check below:
   - `requests.lease` delta is **`0`** and `requests.run` delta is **`0`** (only `requests.health` may increment).
   - `ai_usage_events` rows for this project have `funding = 'project'` (never `provider = 'agy'`).
   - `api_usage_events` rows (if search ran) have `funding = 'project'` — **zero** `funding = 'workspace'` rows added.
   - `qualification_runs` (and `dna_refresh_runs` if run) have `funding = 'project'`.
   - **Zero** rows were added to `qualification_charges`, and Innovista's workspace monthly USD limit and screening/DNA caps did not move.

### Read-only SQLite + bridge cleanup verification (sandbox)

```sh
# Replace <UTC_ISO_TIMESTAMP> with START_TS recorded before Case A
# Replace <CASE_B_PROJECT_ID> with the numeric project id used in Case B
ssh hostinger 'sh -s -- "<UTC_ISO_TIMESTAMP>" "<CASE_B_PROJECT_ID>"' <<'EOF'
set -eu
START_TS="$1"
CASE_B_PID="$2"

docker exec imt-sandbox-app node --input-type=commonjs -e '
  const Database = require("better-sqlite3");
  const db = new Database("/app/data/innovista.db", { readonly: true });
  const [since, caseBPid] = process.argv.slice(1);

  console.log("=== ai_usage_events since", since, "===");
  console.table(db.prepare(`
    SELECT p.id, p.name, e.funding, e.provider, e.model, e.cost_source,
           COUNT(*) AS calls, COALESCE(SUM(e.cost_micros), 0) AS total_cost_micros
    FROM ai_usage_events e
    LEFT JOIN projects p ON p.id = e.project_id
    WHERE e.created_at >= ?
    GROUP BY p.id, e.funding, e.provider, e.model, e.cost_source
    ORDER BY p.id, e.funding, e.model
  `).all(since));

  console.log("=== api_usage_events since", since, "===");
  console.table(db.prepare(`
    SELECT p.id, p.name, e.funding, e.provider, e.action,
           COUNT(*) AS calls, COALESCE(SUM(e.units), 0) AS total_units
    FROM api_usage_events e
    LEFT JOIN projects p ON p.id = e.project_id
    WHERE e.created_at >= ?
    GROUP BY p.id, e.funding, e.provider, e.action
    ORDER BY p.id, e.funding, e.provider, e.action
  `).all(since));

  console.log("=== qualification_runs since", since, "===");
  console.table(db.prepare(`
    SELECT project_id, funding, COUNT(*) AS runs
    FROM qualification_runs WHERE created_at >= ?
    GROUP BY project_id, funding
  `).all(since));

  console.log("=== dna_refresh_runs since", since, "===");
  console.table(db.prepare(`
    SELECT project_id, funding, status, COUNT(*) AS runs
    FROM dna_refresh_runs WHERE started_at >= ?
    GROUP BY project_id, funding, status
  `).all(since));

  console.log("=== assistant_budget since", since, "===");
  console.table(db.prepare(`
    SELECT project_id, funding, COUNT(*) AS rows, COALESCE(SUM(used), 0) AS total_used
    FROM assistant_budget WHERE created_at >= ?
    GROUP BY project_id, funding
  `).all(since));

  console.log("=== Case B request_history (expect HTTP 409 on blocked AI routes) ===");
  console.table(db.prepare(`
    SELECT method, route, status, COUNT(*) AS hits, MAX(duration_ms) AS max_ms
    FROM request_history
    WHERE started_at >= ? AND project_id = ?
    GROUP BY method, route, status
    ORDER BY route, status
  `).all(since, Number(caseBPid)));

  console.log("=== qualification_charges by month (compare to pre-scenario baseline: must be unchanged) ===");
  console.table(db.prepare(`
    SELECT month, COUNT(*) AS rows, COALESCE(SUM(cost_micros), 0) AS total_cost_micros
    FROM qualification_charges
    GROUP BY month
    ORDER BY month
  `).all());
' "$START_TS" "$CASE_B_PID"

echo "=== Verify imt-agy /tmp/jobs empty and keep-list clean ==="
docker exec imt-agy sh -c 'if [ -d /tmp/jobs ]; then ls -A /tmp/jobs; else echo "(no /tmp/jobs directory)"; fi'
docker exec -u agy imt-agy ls -A /home/agy/.gemini/antigravity-cli
EOF
```

Verify that:
- Case A project shows `funding='agy'`, `provider='agy'`, `model LIKE 'agy/%'`, `cost_source='none'`, `total_cost_micros=0`, and `qualification_charges` is unchanged from the pre-scenario baseline.
- Case B project has **zero** rows in `ai_usage_events`, **`api_usage_events`**, `qualification_runs`, `dna_refresh_runs`, and `assistant_budget`, `request_history` shows HTTP `409` on blocked AI attempts, and `qualification_charges` is unchanged.
- Case C project shows `funding='project'`, non-`agy` provider in `ai_usage_events`, zero `funding='workspace'` rows in `api_usage_events`, and `qualification_charges` is unchanged.
- Bridge `GET /health` per-endpoint counters confirm `requests.lease` and `requests.run` deltas are both `0` during Cases B and C (and positive during Case A).
- `/tmp/jobs` is empty and `/home/agy/.gemini/antigravity-cli` contains only the 6-entry keep-list (`antigravity-oauth-token-unified`, `antigravity-oauth-token-unified-session`, `installation_id`, `jetski_state.pbtxt`, `agents`, `builtin`).

---

## 10. Rollback runbook (Task 9)

> **Non-negotiable rollback invariants:**
> 1. **Strict funding mode NEVER turns off.** Never unset `IMT_FUNDING_MODE=strict` or empty `IMT_INHOUSE_PROJECTS`.
> 2. **Migrations are strictly additive** (`projects.ai_uid`, `project_ai_settings`, `funding` columns, `qualification_jobs.route_fingerprint`), so rolling back to an earlier strict-aware app image requires **no** database downgrade.
> 3. **Never delete `imt-agy-home`** during rollback (avoid `docker compose down -v` and `docker volume rm imt-agy-home`).

### P2 rollback — disable `agy` only (keep strict mode, BYOLLM, and workspace key live)

Choose Option A (instant, no Jenkins deploy) or Option B (clean per-install revoke):

- **Option A — Stop the `imt-agy` bridge immediately (affects sandbox + production):**
  ```sh
  ssh hostinger 'docker stop imt-agy'
  ```
  - Result: every `agy`-routed project immediately fails closed with `"The agy service is not reachable."` (`503 unreachable`). There is **no** automatic fallback to a paid API key (decision D6). In-house `workspace_key` and client `project_key` projects continue working normally. `imt-agy-home` remains intact.
  - To re-enable later: `ssh hostinger 'docker start imt-agy'` and re-verify Section 6a.

- **Option B — Revoke `agy` grants on one install (sandbox or production):**
  1. Edit `imt-sandbox-env` and/or `imt-production-env` in Jenkins: set `IMT_AGY_PROJECTS=` (blank) while leaving `IMT_FUNDING_MODE=strict` and `IMT_INHOUSE_PROJECTS` unchanged.
  2. Re-run the `imt-sandbox` and/or `imt-production` Jenkins job.
  - Result: `agy`-configured projects fail closed with `"agy is not allowed for this project."` (`409 not_allowed`). Managers may explicitly switch in-house projects back to `workspace_key` in Project settings if needed.

### P1 rollback — emergency global AI stop or strict-aware image rollback

- **Instant global AI kill switch (keeps the web app online and strict mode intact):**
  1. Set `IMT_AI_SUSPENDED=1` in `imt-sandbox-env` and/or `imt-production-env` (keep `IMT_FUNDING_MODE=strict` and `IMT_INHOUSE_PROJECTS` set!).
  2. Redeploy via Jenkins. Every AI route refuses work immediately until `IMT_AI_SUSPENDED` is cleared.

- **Roll back the app container to a previous strict-aware image (`imt.strict-aware=1`):**
  ```sh
  # 1. List available local rollback tags and verify imt.strict-aware=1 BEFORE touching anything
  ssh hostinger 'sh -s' <<'EOF'
  set -eu
  REPO=docker.io/yasinshaikh111/innovista-research-ai
  for ref in $(docker images "$REPO" --format '{{.Repository}}:{{.Tag}}' | grep -E ':(production|sandbox)-'); do
    lbl=$(docker inspect --format '{{ index .Config.Labels "imt.strict-aware" }}' "$ref")
    printf '%s\timt.strict-aware=%s\n' "$ref" "${lbl:-MISSING}"
  done
  EOF
  ```
  - **NEVER** roll back to an image where `imt.strict-aware` is not `1` (Jenkins also refuses this automatically once `deploy/funding-strict-required` exists and stops the container instead).
  - If a valid `imt.strict-aware=1` previous tag exists, check out that commit (or deploy that tag with the strict env file intact, keeping `IMT_FUNDING_MODE=strict` and `IMT_INHOUSE_PROJECTS` set).
  - If **no** strict-aware previous image exists, stop the app container (`docker stop imt-production-app` or `docker stop imt-sandbox-app`) and alert the owner — never fall back to a pre-strict image.

---

## 11. Production rollout (ONLY after owner review of sandbox)

**Gate:** Do **not** proceed until the owner has reviewed the Section 2 backup audit, Section 8 isolation check, and Section 9 sandbox scenario results and explicitly approved production rollout.

1. **Confirm bridge health and `imt-agy-prod` network:**
   ```sh
   ssh hostinger 'sh -s' <<'EOF'
   set -eu
   docker network inspect imt-agy-prod >/dev/null
   docker exec -u agy -e HOME=/home/agy imt-agy agy login --status
   docker inspect imt-agy --format 'Status={{.State.Status}} Health={{.State.Health.Status}}'
   EOF
   ```
2. **Confirm production `IMT_AGY_PROJECTS` with the owner:**
   List all existing production projects (`id`, `name`, `ai_uid`, `archived_at`) and confirm with the owner which **in-house** projects (strict subset of production's `IMT_INHOUSE_PROJECTS`) should be listed in `IMT_AGY_PROJECTS`. Zero client projects may appear in either list.
   ```sh
   ssh hostinger 'sh -s' <<'EOF'
   set -eu
   docker exec imt-production-app node --input-type=commonjs -e '
     const Database = require("better-sqlite3");
     const db = new Database("/app/data/innovista.db", { readonly: true });
     console.table(db.prepare("SELECT id, name, ai_uid, archived_at FROM projects ORDER BY id").all());
   '
   EOF
   ```
3. **Update Jenkins Secret file `imt-production-env`** (and `/srv/imt-production/.env`, mode `600`, if kept in sync):
   Add `AGY_BRIDGE_URL=http://imt-agy:8790`, `AGY_BRIDGE_TOKEN=<production-64-hex-token>`, and `IMT_AGY_PROJECTS=<confirmed-uids>` while keeping `IMT_FUNDING_MODE=strict`, `IMT_INHOUSE_PROJECTS`, and `INNOVISTA_ORIGIN=https://imt.zengineeringapp.com` intact.
4. **Deploy production:**
   Merge the reviewed branch into `production` and push. Wait for the `imt-production` Jenkins job to pass **Verify** (`npm run lint`, `npm test`, and `npm run test:bridge` when `services/agy-bridge/` is present), **Build image**, **Deploy** (including the rendered `AGY_BRIDGE_URL`/`AGY_BRIDGE_TOKEN` validation), and **Health check** (`https://imt.zengineeringapp.com/api/health`).
5. **Run full production isolation check (must exit `0`):**
   Re-confirm the `--budai-app` and `--db` container names from Section 8a Step 1 (never `pgadmin`), then pass them explicitly in `--phase production`:
   ```sh
   ssh hostinger 'sh -s -- "production" "REPLACE_WITH_BUDAI_APP_CONTAINER" "REPLACE_WITH_DB_CONTAINER" ""' <<'EOF'
   set -eu
   PHASE="$1"
   BUDAI_APPS="$2"
   DB_CONTAINERS="$3"
   EXTRA_FORBID="${4:-}"

   set -- --phase "$PHASE"
   for c in $BUDAI_APPS; do
     case "$c" in REPLACE_WITH_*) echo "STOP: replace placeholder with operator-confirmed --budai-app container name" >&2; exit 1 ;; esac
     set -- "$@" --budai-app "$c"
   done
   for c in $DB_CONTAINERS; do
     case "$c" in REPLACE_WITH_*) echo "STOP: replace placeholder with operator-confirmed --db container name" >&2; exit 1 ;; esac
     set -- "$@" --db "$c"
   done
   for c in $EXTRA_FORBID; do
     set -- "$@" --forbid "$c"
   done

   sh /srv/imt-agy/repo/deploy/agy/check-isolation.sh "$@"
   EOF
   ```
6. **Re-run sanitized backup & archive verification** (Section 2a and Section 2b — confirm `/etc/periodic/daily/imt-production`, `budai-qc`, and `innovista` plus the latest backup directories/archives still exclude `imt-agy-home` and `/srv/imt-agy`).
7. **Production smoke check (Owner / Manager):**
   - Sign in to `https://imt.zengineeringapp.com` as Manager → open **Settings → AI** and confirm the **agy** quota card is live.
   - Open an agy-granted in-house project → **Project settings → AI** → switch to **agy** → run a small qualification check and confirm `ai_usage_events` logs `provider='agy'`, `model LIKE 'agy/%'`, `funding='agy'`, `cost_micros=0`, `cost_source='none'`, with zero `qualification_charges`.
   - Open a client project → confirm only `project_key` is available (no `workspace_key`, no `agy`, no agy reserve fields).
8. **Guide book follow-up:** Task 9's documentation item (user guide "AI for this project" and sandbox test guide) is authored and shipped in the repository alongside/after rollout per the Task 9 checklist.
