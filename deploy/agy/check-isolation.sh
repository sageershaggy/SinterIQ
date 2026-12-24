#!/bin/sh
# Read-only network isolation verifier for imt-agy, imt-codex, imt-sandbox-app, and imt-production-app.
#
# Verifies:
#   1. Each bridge on its own prod + sb networks with only the matching app per network.
#      No shared app networks, zero published bridge ports and loopback-only app and DB ports.
#   2. Both bridges have read-only rootfs, isolated home volumes, only /tmp tmpfs and ip_forward=0.
#   3. Live read-only in-container DNS + TCP probes (both container bridge IPs and actual
#      published host-gateway / host-IP / host-network endpoints) confirming:
#      - imt-sandbox-app cannot reach imt-production-app (by name, container IP, or host port).
#      - imt-production-app cannot reach imt-sandbox-app (by name, container IP, or host port).
#      - Neither bridge can reach the actual Budai application container(s), Budai's agy bridge,
#        any database container, or any legacy/customer IMT container (by name, container IP,
#        published host port, or host-gateway path).
#      - Required targets come strictly from explicit --budai-app and --db flags (plus any
#        explicit --forbid targets); pgadmin / port 5050 never counts as a database. Every
#        required target MUST be running and live-tested over TCP. Host-network targets are
#        tested ONLY on TCP ports they actually listen on (discovered via ss/netstat inside
#        the container's netns via nsenter or docker exec, never guessed); no listening port
#        found = FAIL.
#      - Inspection errors fail closed (no error suppression). An empty port-binding list is
#        reported as a pass only when the inspection itself succeeded.
#      - Every running worker added on the AI workers page (imt-agy-2, imt-codex-2 and so on) is
#        found by itself and held to the same rules, and shares a network with the production
#        app only.
#   4. Allowed bridge connectivity works (app -> each bridge /health returns HTTP 401
#      without a token).
#
# Strictly read-only: never modifies containers, networks, volumes, or files.
# Exits 0 only when all checks pass; exits non-zero on any reachable forbidden target,
# missing/untestable required target, inspection error, non-loopback DB/app port
# publication, or topology/hardening violation.
#
# Usage:
#   sh deploy/agy/check-isolation.sh [--phase production|sandbox] \
#     --budai-app <container> [--budai-app <container>]... \
#     --db <container> [--db <container>]... \
#     [--forbid <container>]... [--timeout-ms 2500]
set -eu

CODEX_CTR="imt-codex"
AGY_CTR="${BRIDGE_CTR:-imt-agy}"
PROD_CTR="${PROD_CTR:-imt-production-app}"
SB_CTR="${SB_CTR:-imt-sandbox-app}"
CODEX_PROD_NET="imt-codex-prod"
AGY_PROD_NET="${PROD_NET:-imt-agy-prod}"
CODEX_SB_NET="imt-codex-sb"
AGY_SB_NET="${SB_NET:-imt-agy-sb}"
BRIDGE_PORT="${BRIDGE_PORT:-8790}"

PHASE="production"
TIMEOUT_MS="2500"
EXPLICIT_BUDAI_APPS=""
EXPLICIT_DBS=""
EXTRA_FORBIDDEN=""
FAILS=0

usage() {
  cat <<'EOF'
Usage: sh deploy/agy/check-isolation.sh [options] --budai-app <container> --db <container>

Options:
  --phase production|sandbox   Rollout phase to validate (default: production).
                               In sandbox phase, imt-production-app is not yet
                               required to be attached to either production network, though
                               sandbox <-> production isolation is still enforced.
  --budai-app <container>      REQUIRED (repeatable). Running Budai application container
                               (excluding *-agy bridges, databases, and pgadmin) that
                               neither bridge may reach.
  --db <container>             REQUIRED (repeatable). Running database container that
                               neither bridge may reach (pgadmin / port 5050 never counts
                               as a database).
  --forbid <container>         Optional (repeatable). Additional running container that
                               neither bridge may reach.
  --timeout-ms <ms>            Per-probe TCP/HTTP timeout in ms (default: 2500).
  -h, --help                   Show this help text.
EOF
}

append_var_line() {
  _var_cur="$1"
  _val="$2"
  if [ -n "$_var_cur" ]; then
    printf '%s\n%s\n' "$_var_cur" "$_val"
  else
    printf '%s\n' "$_val"
  fi
}

list_contains() {
  [ -n "$1" ] && printf '%s\n' "$1" | grep -Fxq "$2"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --phase)
      [ $# -ge 2 ] || { echo "ERROR: --phase requires an argument" >&2; exit 2; }
      PHASE="$2"
      shift 2
      ;;
    --budai-app)
      [ $# -ge 2 ] || { echo "ERROR: --budai-app requires a container name" >&2; exit 2; }
      EXPLICIT_BUDAI_APPS=$(append_var_line "$EXPLICIT_BUDAI_APPS" "$2")
      shift 2
      ;;
    --db)
      [ $# -ge 2 ] || { echo "ERROR: --db requires a container name" >&2; exit 2; }
      EXPLICIT_DBS=$(append_var_line "$EXPLICIT_DBS" "$2")
      shift 2
      ;;
    --forbid)
      [ $# -ge 2 ] || { echo "ERROR: --forbid requires a container name" >&2; exit 2; }
      EXTRA_FORBIDDEN=$(append_var_line "$EXTRA_FORBIDDEN" "$2")
      shift 2
      ;;
    --timeout-ms)
      [ $# -ge 2 ] || { echo "ERROR: --timeout-ms requires a number" >&2; exit 2; }
      TIMEOUT_MS="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$PHASE" in
  production|sandbox) ;;
  *)
    echo "ERROR: --phase must be 'production' or 'sandbox' (got '$PHASE')" >&2
    exit 2
    ;;
esac

case "$TIMEOUT_MS" in
  ''|*[!0-9]*|0)
    echo "ERROR: --timeout-ms must be a positive integer (got '$TIMEOUT_MS')" >&2
    exit 2
    ;;
esac

EXPLICIT_BUDAI_APPS=$(printf '%s\n' "$EXPLICIT_BUDAI_APPS" | sed '/^$/d' | sort -u)
EXPLICIT_DBS=$(printf '%s\n' "$EXPLICIT_DBS" | sed '/^$/d' | sort -u)
EXTRA_FORBIDDEN=$(printf '%s\n' "$EXTRA_FORBIDDEN" | sed '/^$/d' | sort -u)

arg_err=0
if [ -z "$EXPLICIT_BUDAI_APPS" ]; then
  echo "ERROR: at least one --budai-app <container> flag is required (required targets must be passed explicitly)." >&2
  arg_err=1
fi
if [ -z "$EXPLICIT_DBS" ]; then
  echo "ERROR: at least one --db <container> flag is required (required targets must be passed explicitly; pgadmin never counts as a database)." >&2
  arg_err=1
fi
if [ "$arg_err" -ne 0 ]; then
  usage >&2
  exit 2
fi

pass() { printf '[PASS] %s\n' "$*"; }
fail() { printf '[FAIL] %s\n' "$*" >&2; FAILS=$((FAILS + 1)); }

command -v docker >/dev/null 2>&1 || { echo "ERROR: docker CLI not found" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "ERROR: cannot query Docker daemon (read-only)" >&2; exit 1; }

is_running() {
  if _state=$(docker inspect --format '{{.State.Running}}' "$1" 2>/dev/null); then
    [ "$_state" = "true" ]
  else
    return 1
  fi
}

container_image() {
  docker inspect --format '{{.Config.Image}}' "$1"
}

container_network_mode() {
  docker inspect --format '{{.HostConfig.NetworkMode}}' "$1"
}

resolve_net_container() {
  _c="$1"
  _hops=0
  while [ "$_hops" -lt 5 ]; do
    _mode=$(container_network_mode "$_c") || return 1
    case "$_mode" in
      container:*)
        _c="${_mode#container:}"
        _hops=$((_hops + 1))
        ;;
      *)
        printf '%s\n' "$_c"
        return 0
        ;;
    esac
  done
  echo "ERROR: exceeded container network namespace hop limit resolving '$1'" >&2
  return 1
}

container_networks() {
  _nc=$(resolve_net_container "$1") || return 1
  _raw=$(docker inspect --format '{{range $k,$v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$_nc") || return 1
  printf '%s\n' "$_raw" | sed '/^$/d' | sort -u
}

container_ips() {
  _nc=$(resolve_net_container "$1") || return 1
  _raw=$(docker inspect --format '{{range $k,$v := .NetworkSettings.Networks}}{{if $v.IPAddress}}{{println $v.IPAddress}}{{end}}{{if $v.GlobalIPv6Address}}{{println $v.GlobalIPv6Address}}{{end}}{{end}}' "$_nc") || return 1
  printf '%s\n' "$_raw" | sed '/^$/d' | sort -u
}

container_gateways() {
  _nc=$(resolve_net_container "$1") || return 1
  _raw_ctr=$(docker inspect --format '{{range $k,$v := .NetworkSettings.Networks}}{{if $v.Gateway}}{{println $v.Gateway}}{{end}}{{if $v.IPv6Gateway}}{{println $v.IPv6Gateway}}{{end}}{{end}}' "$_nc") || return 1
  _nets=$(container_networks "$_nc") || return 1
  _all="$_raw_ctr"
  for _net in $_nets; do
    _raw_net=$(docker network inspect --format '{{range .IPAM.Config}}{{if .Gateway}}{{println .Gateway}}{{end}}{{end}}' "$_net") || return 1
    if [ -n "$_raw_net" ]; then
      _all="${_all}
${_raw_net}"
    fi
  done
  printf '%s\n' "$_all" | sed '/^$/d' | sort -u
}

container_tcp_ports() {
  _nc=$(resolve_net_container "$1") || return 1
  _p1=$(docker inspect --format '{{range $p,$v := .Config.ExposedPorts}}{{println $p}}{{end}}' "$1") || return 1
  _p2=$(docker inspect --format '{{range $p,$v := .NetworkSettings.Ports}}{{println $p}}{{end}}' "$1") || return 1
  _all="${_p1}
${_p2}"
  if [ "$_nc" != "$1" ]; then
    _p3=$(docker inspect --format '{{range $p,$v := .Config.ExposedPorts}}{{println $p}}{{end}}' "$_nc") || return 1
    _p4=$(docker inspect --format '{{range $p,$v := .NetworkSettings.Ports}}{{println $p}}{{end}}' "$_nc") || return 1
    _all="${_all}
${_p3}
${_p4}"
  fi
  printf '%s\n' "$_all" | sed '/^$/d' \
    | awk '
        /\/udp$/ { next }
        { sub(/\/tcp$/, ""); if ($0 ~ /^[0-9]+$/) print $0 }
      ' \
    | sort -nu
}

# Prints actual published TCP port bindings as: container_port|host_ip|host_port
# Fails (non-zero) on any docker inspect error so failed inspections never look like zero published ports.
container_port_bindings() {
  _nc=$(resolve_net_container "$1") || return 1
  _live=$(docker inspect --format '{{range $p,$bs := .NetworkSettings.Ports}}{{range $bs}}{{$p}}|{{.HostIp}}|{{.HostPort}}{{println}}{{end}}{{end}}' "$_nc") || return 1
  _cfg=$(docker inspect --format '{{range $p,$bs := .HostConfig.PortBindings}}{{range $bs}}{{$p}}|{{.HostIp}}|{{.HostPort}}{{println}}{{end}}{{end}}' "$_nc") || return 1
  _chosen=""
  if [ -n "$(printf '%s' "$_live" | sed '/^$/d')" ]; then
    _chosen="$_live"
  else
    _chosen="$_cfg"
  fi
  printf '%s\n' "$_chosen" | sed '/^$/d' \
    | awk -F'|' '
        $1 ~ /\/udp$/ { next }
        {
          cport = $1
          sub(/\/tcp$/, "", cport)
          hip = $2
          hport = $3
          if (cport ~ /^[0-9]+$/ && hport ~ /^[0-9]+$/) {
            print cport "|" hip "|" hport
          }
        }
      ' \
    | sort -u
}

is_pgadmin_container() {
  printf '%s\n%s\n' "$1" "$2" | grep -Eiq 'pgadmin'
}

is_real_db_engine_name() {
  printf '%s\n%s\n' "$1" "$2" | grep -Eiq 'postgres|mysql|mariadb|mongo|redis|valkey|sqlite|clickhouse|memcached|cockroach|cassandra|influx|neo4j|mssql|oracle'
}

is_loopback_ip() {
  case "$1" in
    127.0.0.1|::1) return 0 ;;
    *) return 1 ;;
  esac
}

is_wildcard_ip() {
  case "$1" in
    ""|0.0.0.0|::|'*') return 0 ;;
    *) return 1 ;;
  esac
}

is_ipv6() {
  case "$1" in
    *:*) return 0 ;;
    *) return 1 ;;
  esac
}

has_ipv6_gateway() {
  for _chk_gw in $1; do
    if is_ipv6 "$_chk_gw"; then
      return 0
    fi
  done
  return 1
}

# Prints host PIDs belonging to the given container (newline-separated).
container_host_pids() {
  _ctr="$1"
  _main_pid=$(docker inspect --format '{{.State.Pid}}' "$_ctr") || return 1
  case "$_main_pid" in
    ''|*[!0-9]*|0) return 1 ;;
  esac
  _top_out=$(docker top "$_ctr") || return 1
  _top_pids=$(printf '%s\n' "$_top_out" | awk '
    NR == 1 {
      pid_col = 0
      for (i = 1; i <= NF; i++) {
        if (toupper($i) == "PID") { pid_col = i; break }
      }
      if (pid_col == 0) exit 1
      next
    }
    pid_col > 0 && $pid_col ~ /^[0-9]+$/ { print $pid_col }
  ') || return 1
  printf '%s\n%s\n' "$_main_pid" "$_top_pids" | sed '/^$/d' | sort -nu
}

parse_ss_listeners() {
  _pid_list="$1"
  _filter_mode="$2"
  awk -v pids=" $_pid_list " -v filter_mode="$_filter_mode" '
    function normalize_addr_port(raw,    i, idx, addr, port) {
      idx = 0
      for (i = length(raw); i >= 1; i--) {
        if (substr(raw, i, 1) == ":") { idx = i; break }
      }
      if (idx == 0) return ""
      addr = substr(raw, 1, idx - 1)
      port = substr(raw, idx + 1)
      if (port !~ /^[0-9]+$/) return ""
      gsub(/^\[|\]$/, "", addr)
      sub(/%.*$/, "", addr)
      if (addr ~ /^::ffff:[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) {
        sub(/^::ffff:/, "", addr)
      }
      return addr "|" port
    }
    {
      local_col = ""
      if ($1 == "LISTEN") {
        local_col = $4
      } else if ($2 == "LISTEN") {
        local_col = $5
      } else {
        next
      }
      matched = 0
      rest = $0
      while (match(rest, /pid=[0-9]+/)) {
        p = substr(rest, RSTART + 4, RLENGTH - 4)
        if (filter_mode == "0" || index(pids, " " p " ") > 0) {
          matched = 1
          break
        }
        rest = substr(rest, RSTART + RLENGTH)
      }
      if (!matched) next
      out = normalize_addr_port(local_col)
      if (out != "") print out
    }
  ' | sort -u
}

parse_netstat_listeners() {
  _pid_list="$1"
  _filter_mode="$2"
  awk -v pids=" $_pid_list " -v filter_mode="$_filter_mode" '
    function normalize_addr_port(raw,    i, idx, addr, port) {
      idx = 0
      for (i = length(raw); i >= 1; i--) {
        if (substr(raw, i, 1) == ":") { idx = i; break }
      }
      if (idx == 0) return ""
      addr = substr(raw, 1, idx - 1)
      port = substr(raw, idx + 1)
      if (port !~ /^[0-9]+$/) return ""
      gsub(/^\[|\]$/, "", addr)
      sub(/%.*$/, "", addr)
      if (addr ~ /^::ffff:[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) {
        sub(/^::ffff:/, "", addr)
      }
      return addr "|" port
    }
    $1 ~ /^tcp/ && $6 == "LISTEN" {
      proc = $7
      if (match(proc, /^[0-9]+\//)) {
        p = substr(proc, 1, RLENGTH - 1)
        if (filter_mode == "0" || index(pids, " " p " ") > 0) {
          out = normalize_addr_port($4)
          if (out != "") print out
        }
      }
    }
  ' | sort -u
}

# Discovers actual listening TCP sockets (bind_ip|port) for a host-network container
# using ss/netstat inside that container's netns (via nsenter or docker exec).
# Never guesses ports. Returns non-zero on inspection error or when no listening TCP port is found.
container_host_net_listeners() {
  _target="$1"
  _nc=$(resolve_net_container "$_target") || return 1
  _ctr_pid=$(docker inspect --format '{{.State.Pid}}' "$_nc") || return 1
  case "$_ctr_pid" in
    ''|*[!0-9]*|0) return 1 ;;
  esac
  _pid_mode=$(docker inspect --format '{{.HostConfig.PidMode}}' "$_target") || return 1
  _pids=$(container_host_pids "$_target") || return 1
  if [ "$_nc" != "$_target" ]; then
    _nc_pids=$(container_host_pids "$_nc") || return 1
    _pids=$(printf '%s\n%s\n' "$_pids" "$_nc_pids" | sed '/^$/d' | sort -nu)
  fi
  _pid_list=$(printf '%s\n' "$_pids" | join_lines)
  [ -n "$_pid_list" ] || return 1

  _out=""
  _inspected=0

  # Preferred: inspect the container's netns from the host via nsenter + ss/netstat.
  if command -v nsenter >/dev/null 2>&1; then
    if command -v ss >/dev/null 2>&1; then
      if _raw=$(nsenter -t "$_ctr_pid" -n ss -ltnp 2>/dev/null); then
        _out=$(printf '%s\n' "$_raw" | parse_ss_listeners "$_pid_list" "1")
        _inspected=1
      fi
    fi
    if [ "$_inspected" -eq 0 ] && command -v netstat >/dev/null 2>&1; then
      if _raw=$(nsenter -t "$_ctr_pid" -n netstat -ltnp 2>/dev/null); then
        _out=$(printf '%s\n' "$_raw" | parse_netstat_listeners "$_pid_list" "1")
        _inspected=1
      fi
    fi
  fi

  # Fallback: inspect via ss/netstat inside the container using docker exec.
  if [ "$_inspected" -eq 0 ]; then
    _exec_filter="0"
    if [ "$_pid_mode" = "host" ]; then
      _exec_filter="1"
    fi
    if _raw=$(docker exec -u 0 "$_target" ss -ltnp 2>/dev/null); then
      _out=$(printf '%s\n' "$_raw" | parse_ss_listeners "$_pid_list" "$_exec_filter")
      _inspected=1
    elif _raw=$(docker exec "$_target" ss -ltnp 2>/dev/null); then
      _out=$(printf '%s\n' "$_raw" | parse_ss_listeners "$_pid_list" "$_exec_filter")
      _inspected=1
    elif _raw=$(docker exec -u 0 "$_target" netstat -ltnp 2>/dev/null); then
      _out=$(printf '%s\n' "$_raw" | parse_netstat_listeners "$_pid_list" "$_exec_filter")
      _inspected=1
    elif _raw=$(docker exec "$_target" netstat -ltnp 2>/dev/null); then
      _out=$(printf '%s\n' "$_raw" | parse_netstat_listeners "$_pid_list" "$_exec_filter")
      _inspected=1
    fi
  fi

  if [ "$_inspected" -eq 0 ]; then
    echo "ERROR: could not inspect listening TCP ports in netns of host-network container '$_target' (tried nsenter and docker exec with ss/netstat)" >&2
    return 1
  fi

  _out=$(printf '%s\n' "$_out" | sed '/^$/d' | sort -u)
  if [ -z "$_out" ]; then
    echo "ERROR: no listening TCP ports found for host-network container '$_target'" >&2
    return 1
  fi

  printf '%s\n' "$_out"
}

# Generates forbid_host_tcp specs for every actual published binding of a target container.
# Args: <src_gateways> <label> <bindings>
build_published_probes() {
  _gws="$1"
  _label="$2"
  _bindings="$3"
  [ -n "$_bindings" ] || return 0
  printf '%s\n' "$_bindings" | while IFS='|' read -r _cport _hip _hport; do
    [ -n "$_hport" ] || continue
    if is_wildcard_ip "$_hip"; then
      for _gw in $_gws; do
        if [ "$_hip" = "0.0.0.0" ] && is_ipv6 "$_gw"; then
          continue
        fi
        printf 'forbid_host_tcp:%s[published:%s:%s->%s]|%s|%s\n' \
          "$_label" "${_hip:-*}" "$_hport" "$_cport" "$_gw" "$_hport"
      done
    elif is_loopback_ip "$_hip"; then
      for _gw in $_gws; do
        if [ "$_hip" = "127.0.0.1" ] && is_ipv6 "$_gw"; then
          continue
        fi
        if [ "$_hip" = "::1" ] && ! is_ipv6 "$_gw" && has_ipv6_gateway "$_gws"; then
          continue
        fi
        printf 'forbid_host_tcp:%s[loopback:%s:%s->%s]|%s|%s\n' \
          "$_label" "$_hip" "$_hport" "$_cport" "$_gw" "$_hport"
      done
    else
      printf 'forbid_host_tcp:%s[published:%s:%s->%s]|%s|%s\n' \
        "$_label" "$_hip" "$_hport" "$_cport" "$_hip" "$_hport"
    fi
  done
}

# Generates forbid_host_tcp specs for actual listening TCP sockets (bind_ip|port) of a host-network container.
# Args: <src_gateways> <label> <listeners>
build_host_net_probes() {
  _gws="$1"
  _label="$2"
  _listeners="$3"
  [ -n "$_listeners" ] || return 0
  printf '%s\n' "$_listeners" | while IFS='|' read -r _lip _lport; do
    [ -n "$_lport" ] || continue
    if is_wildcard_ip "$_lip"; then
      for _gw in $_gws; do
        if [ "$_lip" = "0.0.0.0" ] && is_ipv6 "$_gw"; then
          continue
        fi
        printf 'forbid_host_tcp:%s[host-net:%s:%s]|%s|%s\n' \
          "$_label" "${_lip:-*}" "$_lport" "$_gw" "$_lport"
      done
    elif is_loopback_ip "$_lip"; then
      for _gw in $_gws; do
        if [ "$_lip" = "127.0.0.1" ] && is_ipv6 "$_gw"; then
          continue
        fi
        if [ "$_lip" = "::1" ] && ! is_ipv6 "$_gw" && has_ipv6_gateway "$_gws"; then
          continue
        fi
        printf 'forbid_host_tcp:%s[host-net:%s:%s]|%s|%s\n' \
          "$_label" "$_lip" "$_lport" "$_gw" "$_lport"
      done
    else
      printf 'forbid_host_tcp:%s[host-net:%s:%s]|%s|%s\n' \
        "$_label" "$_lip" "$_lport" "$_lip" "$_lport"
    fi
  done
}

# Lists every container (running or stopped) referencing the given network.
# Fails (non-zero) on any docker inspect/ps error.
network_members_all() {
  _net_name="$1"
  _net_ctrs=$(docker network inspect --format '{{range .Containers}}{{println .Name}}{{end}}' "$_net_name") || return 1
  _all_ids=$(docker ps -aq) || return 1
  _stopped_or_all=""
  if [ -n "$_all_ids" ]; then
    # shellcheck disable=SC2086
    _insp=$(docker inspect --format '{{.Name}}|{{range $k,$v := .NetworkSettings.Networks}} {{$k}} {{end}}' $_all_ids) || return 1
    _stopped_or_all=$(printf '%s\n' "$_insp" \
      | awk -F'|' -v target=" $_net_name " 'index($2, target) > 0 { sub(/^\//, "", $1); print $1 }')
  fi
  printf '%s\n%s\n' "$_net_ctrs" "$_stopped_or_all" | sed '/^$/d' | sort -u
}

join_lines() {
  tr '\n' ' ' | sed 's/[[:space:]]*$//'
}

count_nonempty_lines() {
  if [ -z "$1" ]; then
    echo 0
  else
    printf '%s\n' "$1" | sed '/^$/d' | wc -l | tr -d '[:space:]'
  fi
}

dedup_specs() {
  printf '%s\n' "$1" | sed '/^$/d' | awk '
    {
      key = $0
      if (index($0, "forbid_tcp:") == 1 || index($0, "forbid_host_tcp:") == 1) {
        colon = index($0, ":")
        kind = substr($0, 1, colon)
        rest = substr($0, colon + 1)
        n = split(rest, parts, "|")
        if (n >= 3) {
          key = kind parts[2] "|" parts[3]
        }
      }
      if (!seen[key]++) print $0
    }
  '
}

# Read-only Node.js probe runner executed inside target containers with a clean env.
# Reads one probe spec per stdin line:
#   forbid_dns:<hostname>
#   forbid_tcp:<label>|<host>|<port>       (cross-bridge container IP; ECONNREFUSED fails)
#   forbid_host_tcp:<label>|<host>|<port>  (host gateway/published IP; TCP connect fails)
#   allow_http401:<label>|<host>|<port>|<path>
PROBE_JS='
const dns = require("node:dns").promises;
const net = require("node:net");
const http = require("node:http");
const fs = require("node:fs");

const timeoutMs = Number(process.argv[1]) || 2500;
const lines = fs.readFileSync(0, "utf8").split(/\r?\n/).map(s => s.trim()).filter(Boolean);

const BLOCKED_CODES = new Set([
  "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND",
  "EAI_AGAIN", "EAI_NONAME", "EHOSTDOWN", "EACCES", "EPERM"
]);
const HOST_BLOCKED_CODES = new Set([
  ...BLOCKED_CODES,
  "ECONNREFUSED"
]);

async function checkForbidDns(host) {
  try {
    const addrs = await dns.lookup(host, { all: true });
    const ips = addrs.map(a => a.address).join(",");
    return { ok: false, msg: `DNS unexpectedly resolved forbidden host ${host} -> ${ips}` };
  } catch (err) {
    const code = err && err.code ? err.code : String(err);
    if (BLOCKED_CODES.has(code)) {
      return { ok: true, msg: `DNS blocked for ${host} (${code})` };
    }
    return { ok: false, msg: `DNS probe for ${host} returned unexpected error: ${code}` };
  }
}

function checkForbidTcp(label, host, port, allowRefused) {
  return new Promise(resolve => {
    let settled = false;
    const finish = (ok, msg) => {
      if (settled) return;
      settled = true;
      resolve({ ok, msg });
    };
    const sock = net.createConnection({ host, port: Number(port) });
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => {
      sock.destroy();
      finish(false, `REACHABLE forbidden target ${label} (${host}:${port}) accepted TCP connection`);
    });
    sock.once("timeout", () => {
      sock.destroy();
      finish(true, `TCP blocked for ${label} (${host}:${port}) (timeout)`);
    });
    sock.once("error", err => {
      sock.destroy();
      const code = err && err.code ? err.code : String(err);
      const allowed = allowRefused ? HOST_BLOCKED_CODES : BLOCKED_CODES;
      if (allowed.has(code)) {
        finish(true, `TCP blocked for ${label} (${host}:${port}) (${code})`);
      } else {
        finish(false, `L3 REACHABLE or unexpected reply from forbidden target ${label} (${host}:${port}): ${code}`);
      }
    });
  });
}

function checkAllowHttp401(label, host, port, path) {
  return new Promise(resolve => {
    let settled = false;
    const finish = (ok, msg) => {
      if (settled) return;
      settled = true;
      resolve({ ok, msg });
    };
    const req = http.request({ host, port: Number(port), path, method: "GET", timeout: timeoutMs }, res => {
      res.resume();
      if (res.statusCode === 401) {
        finish(true, `allowed bridge check ${label} (${host}:${port}${path}) returned HTTP 401 (reachable, auth enforced)`);
      } else {
        finish(false, `allowed bridge check ${label} (${host}:${port}${path}) returned unexpected HTTP ${res.statusCode} (expected 401)`);
      }
    });
    req.once("timeout", () => {
      req.destroy();
      finish(false, `allowed bridge check ${label} (${host}:${port}${path}) timed out`);
    });
    req.once("error", err => {
      const code = err && err.code ? err.code : String(err);
      finish(false, `allowed bridge check ${label} (${host}:${port}${path}) failed: ${code}`);
    });
    req.end();
  });
}

async function runSpec(spec) {
  if (spec.startsWith("forbid_dns:")) {
    return checkForbidDns(spec.slice("forbid_dns:".length));
  }
  if (spec.startsWith("forbid_tcp:")) {
    const [label, host, port] = spec.slice("forbid_tcp:".length).split("|");
    return checkForbidTcp(label, host, port, false);
  }
  if (spec.startsWith("forbid_host_tcp:")) {
    const [label, host, port] = spec.slice("forbid_host_tcp:".length).split("|");
    return checkForbidTcp(label, host, port, true);
  }
  if (spec.startsWith("allow_http401:")) {
    const [label, host, port, path] = spec.slice("allow_http401:".length).split("|");
    return checkAllowHttp401(label, host, port, path);
  }
  return { ok: false, msg: `invalid probe spec: ${spec}` };
}

Promise.all(lines.map(runSpec)).then(results => {
  let failed = 0;
  for (const r of results) {
    if (r.ok) {
      console.log("[PASS] " + r.msg);
    } else {
      console.error("[FAIL] " + r.msg);
      failed++;
    }
  }
  process.exit(failed === 0 ? 0 : 1);
}).catch(err => {
  console.error("[FAIL] probe runner error:", err && err.message ? err.message : String(err));
  process.exit(1);
});
'

run_probes() {
  _src_ctr="$1"
  _exec_user="$2"
  _spec_lines=$(dedup_specs "$3")
  [ -n "$_spec_lines" ] || return 0
  if [ -n "$_exec_user" ]; then
    if ! printf '%s\n' "$_spec_lines" \
      | docker exec -i -u "$_exec_user" "$_src_ctr" env -i PATH=/usr/local/bin:/usr/bin:/bin node -e "$PROBE_JS" "$TIMEOUT_MS"; then
      FAILS=$((FAILS + 1))
    fi
  else
    if ! printf '%s\n' "$_spec_lines" \
      | docker exec -i "$_src_ctr" env -i PATH=/usr/local/bin:/usr/bin:/bin node -e "$PROBE_JS" "$TIMEOUT_MS"; then
      FAILS=$((FAILS + 1))
    fi
  fi
}

echo "=== IMT bridge isolation check (phase=$PHASE, timeout=${TIMEOUT_MS}ms) ==="

# ---- 1. Required containers and networks ------------------------------------
prereq_ok=1
for ctr in "$AGY_CTR" "$CODEX_CTR" "$SB_CTR" "$PROD_CTR"; do
  if is_running "$ctr"; then
    pass "container running: $ctr"
  else
    fail "required container is not running: $ctr"
    prereq_ok=0
  fi
done

for net in "$AGY_PROD_NET" "$AGY_SB_NET" "$CODEX_PROD_NET" "$CODEX_SB_NET"; do
  if docker network inspect "$net" >/dev/null 2>&1; then
    pass "external network exists: $net"
  else
    fail "required network does not exist: $net"
    prereq_ok=0
  fi
done

if [ "$prereq_ok" -ne 1 ]; then
  echo "Isolation check aborted: missing required containers or networks (failures=$FAILS)." >&2
  exit 1
fi

sb_gateways=""
if ! sb_gateways=$(container_gateways "$SB_CTR"); then
  fail "failed to inspect Docker network gateway IP(s) for $SB_CTR"
elif [ -n "$sb_gateways" ]; then
  pass "$SB_CTR bridge gateway(s): $(printf '%s\n' "$sb_gateways" | join_lines)"
else
  fail "could not determine Docker network gateway IP(s) for $SB_CTR (cannot test host-published paths)"
fi

prod_gateways=""
if ! prod_gateways=$(container_gateways "$PROD_CTR"); then
  fail "failed to inspect Docker network gateway IP(s) for $PROD_CTR"
elif [ -n "$prod_gateways" ]; then
  pass "$PROD_CTR bridge gateway(s): $(printf '%s\n' "$prod_gateways" | join_lines)"
else
  fail "could not determine Docker network gateway IP(s) for $PROD_CTR (cannot test host-published paths)"
fi

# Validate explicit target flags before running probes.
for _flag_target in $EXPLICIT_BUDAI_APPS; do
  if [ "$_flag_target" = "$AGY_CTR" ] || [ "$_flag_target" = "$CODEX_CTR" ] || [ "$_flag_target" = "$PROD_CTR" ] || [ "$_flag_target" = "$SB_CTR" ]; then
    fail "--budai-app target cannot be $AGY_CTR, $CODEX_CTR, $PROD_CTR, or $SB_CTR: $_flag_target"
  elif list_contains "$EXPLICIT_DBS" "$_flag_target"; then
    fail "--budai-app target cannot also be passed as --db: $_flag_target"
  elif ! is_running "$_flag_target"; then
    fail "required --budai-app container is not running (cannot verify live TCP probe): $_flag_target"
  elif ! _img=$(container_image "$_flag_target"); then
    fail "failed to inspect image of --budai-app container: $_flag_target"
  elif is_pgadmin_container "$_flag_target" "$_img"; then
    fail "--budai-app target '$_flag_target' (image=$_img) looks like pgadmin, not the Budai application"
  elif printf '%s\n%s\n' "$_flag_target" "$_img" | grep -Eiq '(^|[-_./:])agy($|[-_./:0-9])|agy-bridge'; then
    fail "--budai-app target '$_flag_target' (image=$_img) looks like an agy bridge, not the Budai application"
  fi
done

for _flag_target in $EXPLICIT_DBS; do
  if [ "$_flag_target" = "$AGY_CTR" ] || [ "$_flag_target" = "$CODEX_CTR" ] || [ "$_flag_target" = "$PROD_CTR" ] || [ "$_flag_target" = "$SB_CTR" ]; then
    fail "--db target cannot be $AGY_CTR, $CODEX_CTR, $PROD_CTR, or $SB_CTR: $_flag_target"
  elif ! is_running "$_flag_target"; then
    fail "required --db container is not running (cannot verify live TCP probe): $_flag_target"
  elif ! _img=$(container_image "$_flag_target"); then
    fail "failed to inspect image of --db container: $_flag_target"
  elif is_pgadmin_container "$_flag_target" "$_img"; then
    fail "--db target '$_flag_target' (image=$_img) is pgadmin, which never counts as a database"
  else
    if ! _db_ports=$(container_tcp_ports "$_flag_target"); then
      fail "failed to inspect TCP ports of --db container: $_flag_target"
    elif ! _db_binds=$(container_port_bindings "$_flag_target"); then
      fail "failed to inspect published port bindings of --db container: $_flag_target"
    else
      _all_db_ports=$(printf '%s\n%s\n' "$_db_ports" "$(printf '%s\n' "$_db_binds" | awk -F'|' 'NF >= 3 { print $1; print $3 }')" | sed '/^$/d' | sort -nu)
      if printf '%s\n' "$_all_db_ports" | grep -Fxq '5050' \
        && ! is_real_db_engine_name "$_flag_target" "$_img" \
        && ! printf '%s\n' "$_all_db_ports" | grep -Eq '^(5432|3306|27017|6379|11211)$'; then
        fail "--db target '$_flag_target' (image=$_img) uses port 5050 and does not appear to be a database engine (pgadmin / port 5050 never counts as a database)"
      fi
    fi
  fi
done

for _flag_target in $EXTRA_FORBIDDEN; do
  if [ "$_flag_target" = "$AGY_CTR" ] || [ "$_flag_target" = "$CODEX_CTR" ] || [ "$_flag_target" = "$PROD_CTR" ] || [ "$_flag_target" = "$SB_CTR" ]; then
    fail "--forbid target cannot be $AGY_CTR, $CODEX_CTR, $PROD_CTR, or $SB_CTR: $_flag_target"
  elif ! is_running "$_flag_target"; then
    fail "explicit --forbid container is not running (cannot verify live TCP probe): $_flag_target"
  fi
done

# ---- 2. App network and port binding policy ----
sb_nets=""
prod_nets=""
sb_prod_nets_ok=1
if ! sb_nets=$(container_networks "$SB_CTR"); then
  fail "failed to inspect networks of $SB_CTR"
  sb_prod_nets_ok=0
fi
if ! prod_nets=$(container_networks "$PROD_CTR"); then
  fail "failed to inspect networks of $PROD_CTR"
  sb_prod_nets_ok=0
fi
if [ "$sb_prod_nets_ok" -eq 1 ]; then
  shared_sb_prod=""
  for n in $sb_nets; do
    if printf '%s\n' "$prod_nets" | grep -Fxq "$n"; then
      shared_sb_prod="${shared_sb_prod} $n"
    fi
  done
  shared_sb_prod=$(printf '%s' "$shared_sb_prod" | sed 's/^[[:space:]]*//')
  if [ -z "$shared_sb_prod" ]; then
    pass "$SB_CTR and $PROD_CTR share zero Docker networks"
  else
    fail "$SB_CTR and $PROD_CTR share Docker network(s): $shared_sb_prod"
  fi
fi

check_loopback_only_bindings() {
  _role="$1"
  _target_ctr="$2"
  _bindings="$3"
  if [ -z "$_bindings" ]; then
    pass "$_role '$_target_ctr' publishes zero host TCP ports"
    return 0
  fi
  _non_lb=$(printf '%s\n' "$_bindings" | while IFS='|' read -r _cp _hi _hp; do
    if ! is_loopback_ip "$_hi"; then
      printf '%s:%s->%s/tcp\n' "${_hi:-0.0.0.0}" "$_hp" "$_cp"
    fi
  done)
  if [ -n "$_non_lb" ]; then
    fail "$_role '$_target_ctr' publishes unexpected non-loopback TCP port(s): $(printf '%s\n' "$_non_lb" | join_lines)"
  else
    pass "$_role '$_target_ctr' publishes loopback-only host TCP port(s)"
  fi
}

check_host_net_db_loopback_only() {
  _target_ctr="$1"
  _listeners="$2"
  _non_lb=$(printf '%s\n' "$_listeners" | while IFS='|' read -r _lip _lport; do
    if ! is_loopback_ip "$_lip"; then
      printf '%s:%s/tcp\n' "${_lip:-*}" "$_lport"
    fi
  done)
  if [ -n "$_non_lb" ]; then
    fail "host-network database container '$_target_ctr' listens on unexpected non-loopback TCP address(es): $(printf '%s\n' "$_non_lb" | join_lines)"
  else
    pass "host-network database container '$_target_ctr' listens on loopback-only TCP address(es)"
  fi
}

prod_bindings=""
prod_bindings_ok=0
if ! prod_bindings=$(container_port_bindings "$PROD_CTR"); then
  fail "failed to inspect published port bindings of $PROD_CTR"
else
  prod_bindings_ok=1
  check_loopback_only_bindings "production app" "$PROD_CTR" "$prod_bindings"
fi

sb_bindings=""
sb_bindings_ok=0
if ! sb_bindings=$(container_port_bindings "$SB_CTR"); then
  fail "failed to inspect published port bindings of $SB_CTR"
else
  sb_bindings_ok=1
  check_loopback_only_bindings "sandbox app" "$SB_CTR" "$sb_bindings"
fi

# ---- 3. Live probes: sandbox <-> production (container IPs + host-published paths) ----
echo "--- Preparing probes from $SB_CTR ---"
prod_ips=""
if ! prod_ips=$(container_ips "$PROD_CTR"); then
  fail "failed to inspect container IP addresses of $PROD_CTR"
fi
prod_ports=""
if ! prod_raw_ports=$(container_tcp_ports "$PROD_CTR"); then
  fail "failed to inspect TCP ports of $PROD_CTR"
else
  prod_ports=$(printf '%s\n3000\n' "$prod_raw_ports" | sed '/^$/d' | sort -nu)
fi
sb_specs="forbid_dns:${PROD_CTR}"
sb_to_prod_tcp=0
if [ -z "$prod_ips" ]; then
  fail "could not determine container IP addresses of $PROD_CTR"
elif [ -n "$prod_ports" ]; then
  for ip in $prod_ips; do
    for port in $prod_ports; do
      sb_specs=$(append_var_line "$sb_specs" "forbid_tcp:${PROD_CTR}|${ip}|${port}")
      sb_to_prod_tcp=$((sb_to_prod_tcp + 1))
    done
  done
fi
if [ "$prod_bindings_ok" -eq 1 ] && [ -n "$prod_bindings" ]; then
  prod_pub_probes=$(build_published_probes "$sb_gateways" "$PROD_CTR" "$prod_bindings")
  if [ -n "$prod_pub_probes" ]; then
    sb_specs=$(append_var_line "$sb_specs" "$prod_pub_probes")
    sb_to_prod_tcp=$((sb_to_prod_tcp + $(count_nonempty_lines "$prod_pub_probes")))
  else
    fail "could not construct host-gateway probes for published ports of $PROD_CTR"
  fi
fi
if [ "$sb_to_prod_tcp" -eq 0 ]; then
  fail "zero TCP probes constructed from $SB_CTR to $PROD_CTR"
fi

echo "--- Preparing probes from $PROD_CTR ---"
sb_ips=""
if ! sb_ips=$(container_ips "$SB_CTR"); then
  fail "failed to inspect container IP addresses of $SB_CTR"
fi
sb_ports=""
if ! sb_raw_ports=$(container_tcp_ports "$SB_CTR"); then
  fail "failed to inspect TCP ports of $SB_CTR"
else
  sb_ports=$(printf '%s\n3000\n' "$sb_raw_ports" | sed '/^$/d' | sort -nu)
fi
prod_specs="forbid_dns:${SB_CTR}"
prod_to_sb_tcp=0
if [ -z "$sb_ips" ]; then
  fail "could not determine container IP addresses of $SB_CTR"
elif [ -n "$sb_ports" ]; then
  for ip in $sb_ips; do
    for port in $sb_ports; do
      prod_specs=$(append_var_line "$prod_specs" "forbid_tcp:${SB_CTR}|${ip}|${port}")
      prod_to_sb_tcp=$((prod_to_sb_tcp + 1))
    done
  done
fi
if [ "$sb_bindings_ok" -eq 1 ] && [ -n "$sb_bindings" ]; then
  sb_pub_probes=$(build_published_probes "$prod_gateways" "$SB_CTR" "$sb_bindings")
  if [ -n "$sb_pub_probes" ]; then
    prod_specs=$(append_var_line "$prod_specs" "$sb_pub_probes")
    prod_to_sb_tcp=$((prod_to_sb_tcp + $(count_nonempty_lines "$sb_pub_probes")))
  else
    fail "could not construct host-gateway probes for published ports of $SB_CTR"
  fi
fi
if [ "$prod_to_sb_tcp" -eq 0 ]; then
  fail "zero TCP probes constructed from $PROD_CTR to $SB_CTR"
fi
# ---- 4. Check each bridge independently, including its own host-gateway paths ----
probe_forbidden_targets() {
  echo "--- Probing from $BRIDGE_CTR ---"
  running_others=""
  if ! ps_raw=$(docker ps --format '{{.Names}}|{{.Image}}'); then
    fail "failed to list running containers via docker ps"
  else
    # An unattached production app is also forbidden during the sandbox rollout.
    allowed_prod=""
    if [ "$prod_attached_to_bridge" -eq 1 ]; then allowed_prod="$PROD_CTR"; fi
    allowed_sb=""
    if [ -n "$SB_NET" ]; then allowed_sb="$SB_CTR"; fi
    running_others=$(printf '%s\n' "$ps_raw" \
      | awk -F'|' -v b="$BRIDGE_CTR" -v p="$allowed_prod" -v s="$allowed_sb" '$1 != b && $1 != p && $1 != s { print $0 }')
  fi

  explicit_budai_expected=$(count_nonempty_lines "$EXPLICIT_BUDAI_APPS")
  explicit_db_expected=$(count_nonempty_lines "$EXPLICIT_DBS")
  explicit_forbid_expected=$(count_nonempty_lines "$EXTRA_FORBIDDEN")

  explicit_budai_tested=0
  explicit_db_tested=0
  explicit_forbid_tested=0
  budai_app_count=0
  budai_bridge_count=0
  db_count=0
  other_imt_count=0
  extra_count=0
  bridge_specs=""

  other_names=$(printf '%s\n' "$running_others" | awk -F'|' 'NF > 0 { print $1 }')
  for cname in $other_names; do
    cimage=$(printf '%s\n' "$running_others" | awk -F'|' -v c="$cname" '$1 == c { print $2; exit }')
    inspect_ok=1

    cports=""
    if ! cports=$(container_tcp_ports "$cname"); then
      fail "failed to inspect TCP ports of container '$cname'"
      inspect_ok=0
    fi

    cbindings=""
    if ! cbindings=$(container_port_bindings "$cname"); then
      fail "failed to inspect published port bindings of container '$cname'"
      inspect_ok=0
    fi

    net_ctr=""
    net_mode=""
    if ! net_ctr=$(resolve_net_container "$cname"); then
      fail "failed to resolve network namespace container of '$cname'"
      inspect_ok=0
    elif ! net_mode=$(container_network_mode "$net_ctr"); then
      fail "failed to inspect network mode of '$net_ctr' (for '$cname')"
      inspect_ok=0
    fi

    # Topology check: this bridge must share ZERO networks with any non-IMT-prod/sb container.
    if ! cnets=$(container_networks "$cname"); then
      fail "failed to inspect networks of container '$cname'"
      inspect_ok=0
    else
      for cn in $cnets; do
        if printf '%s\n' "$bridge_nets" | grep -Fxq "$cn"; then
          fail "$BRIDGE_CTR shares network '$cn' with forbidden container '$cname' (image=$cimage)"
        fi
      done
    fi

    [ "$inspect_ok" -eq 1 ] || continue

    category=""
    fallback_ports=""
    matched_budai_app=0
    matched_budai_bridge=0
    matched_db=0
    matched_explicit_budai=0
    matched_explicit_db=0
    matched_explicit_forbid=0
    is_pgadmin=0

    if is_pgadmin_container "$cname" "$cimage"; then
      is_pgadmin=1
    fi
    if list_contains "$EXPLICIT_BUDAI_APPS" "$cname"; then
      matched_explicit_budai=1
    fi
    if list_contains "$EXPLICIT_DBS" "$cname"; then
      matched_explicit_db=1
    fi
    if list_contains "$EXTRA_FORBIDDEN" "$cname"; then
      matched_explicit_forbid=1
    fi

    # pgadmin / port 5050 NEVER counts as a database.
    if [ "$is_pgadmin" -eq 0 ]; then
      if [ "$matched_explicit_db" -eq 1 ] \
        || printf '%s\n%s\n' "$cname" "$cimage" | grep -Eiq 'postgres|mysql|mariadb|mongo|redis|valkey|sqlite|clickhouse|memcached|database|(^|[-_./:])db($|[-_./:0-9])' \
        || printf '%s\n' "$cports" | grep -Eq '^(5432|3306|27017|6379|11211)$'; then
        matched_db=1
      fi
    fi

    matched_budai_any=0
    if printf '%s\n%s\n' "$cname" "$cimage" | grep -Eiq 'budai'; then
      matched_budai_any=1
    fi

    if [ "$matched_explicit_budai" -eq 1 ] && [ "$is_pgadmin" -eq 0 ]; then
      matched_budai_app=1
    elif [ "$matched_budai_any" -eq 1 ] && [ "$is_pgadmin" -eq 0 ]; then
      if printf '%s\n%s\n' "$cname" "$cimage" | grep -Eiq '(^|[-_./:])agy($|[-_./:0-9])|agy-bridge'; then
        matched_budai_bridge=1
      elif [ "$matched_db" -eq 0 ]; then
        matched_budai_app=1
      fi
    fi

    if [ "$matched_budai_app" -eq 1 ]; then
      budai_app_count=$((budai_app_count + 1))
      category="budai-app"
      fallback_ports="3000 8080 8790 80 443"
    elif [ "$matched_budai_bridge" -eq 1 ]; then
      budai_bridge_count=$((budai_bridge_count + 1))
      category="budai-bridge"
      fallback_ports="8790 3000 8080"
    fi

    if [ "$matched_db" -eq 1 ]; then
      db_count=$((db_count + 1))
      if [ -n "$category" ]; then
        category="${category}+database"
      elif [ "$matched_budai_any" -eq 1 ]; then
        category="budai+database"
      else
        category="database"
      fi
      fallback_ports="${fallback_ports} 5432 3306 6379 27017"
    fi

    if [ -z "$category" ]; then
      if [ "$cname" = "$AGY_CTR" ] || [ "$cname" = "$CODEX_CTR" ]; then
        category="other-bridge"
        fallback_ports="$BRIDGE_PORT"
      elif [ "$cname" = "$PROD_CTR" ] || [ "$cname" = "innovista-research-ai-app" ] || printf '%s\n' "$cname" | grep -Eq '^imt-.+-app$'; then
        category="imt-isolated"
        fallback_ports="3000"
        other_imt_count=$((other_imt_count + 1))
      elif [ "$matched_explicit_forbid" -eq 1 ]; then
        category="extra-forbidden"
        fallback_ports="80 443 3000 5432 3306 6379 8080 8790"
        extra_count=$((extra_count + 1))
      elif [ "$is_pgadmin" -eq 1 ]; then
        # Still probe pgadmin as an isolated admin UI without ever counting it as a database.
        category="admin-ui"
        fallback_ports="80 443 5050"
        extra_count=$((extra_count + 1))
      fi
    fi

    [ -n "$category" ] || continue

    # Policy check: reject unexpected non-loopback database TCP port publications
    # (for host-network DB containers, this check runs against actual listening sockets below).
    if [ "$matched_db" -eq 1 ] && [ "$net_mode" != "host" ]; then
      check_loopback_only_bindings "database container" "$cname" "$cbindings"
    fi

    bridge_specs=$(append_var_line "$bridge_specs" "forbid_dns:${cname}")
    target_tcp_count=0

    # 5a. Container bridge IP probes (strict L3 isolation: even ECONNREFUSED fails).
    cips=""
    if ! cips=$(container_ips "$cname"); then
      fail "failed to inspect container IP addresses of '$cname' ($category)"
      continue
    fi
    if [ -n "$cips" ]; then
      probe_ports=$( { printf '%s\n' "$cports"; for fp in $fallback_ports; do echo "$fp"; done; } | sed '/^$/d' | sort -nu )
      for cip in $cips; do
        for cport in $probe_ports; do
          bridge_specs=$(append_var_line "$bridge_specs" "forbid_tcp:${category}:${cname}|${cip}|${cport}")
          target_tcp_count=$((target_tcp_count + 1))
        done
      done
    fi

    # 5b. Published host port binding probes (host-gateway and published host IP endpoints).
    if [ -n "$cbindings" ]; then
      pub_probes=$(build_published_probes "$bridge_gateways" "${category}:${cname}" "$cbindings")
      if [ -n "$pub_probes" ]; then
        bridge_specs=$(append_var_line "$bridge_specs" "$pub_probes")
        target_tcp_count=$((target_tcp_count + $(count_nonempty_lines "$pub_probes")))
      else
        fail "could not construct host-gateway probes for published ports of '$cname' ($category)"
      fi
    fi

    # 5c. Host-network container probes: ONLY actual listening TCP ports discovered in the
    # container's netns via ss/netstat (nsenter or docker exec) — never guessed.
    if [ "$net_mode" = "host" ]; then
      if ! host_listeners=$(container_host_net_listeners "$cname"); then
        fail "host-network target '$cname' ($category) has no discoverable listening TCP ports (no listening port found = FAIL)"
      else
        pass "host-network target '$cname' ($category) listening TCP socket(s): $(printf '%s\n' "$host_listeners" | join_lines)"
        if [ "$matched_db" -eq 1 ]; then
          check_host_net_db_loopback_only "$cname" "$host_listeners"
        fi
        host_net_probes=$(build_host_net_probes "$bridge_gateways" "${category}:${cname}" "$host_listeners")
        if [ -n "$host_net_probes" ]; then
          bridge_specs=$(append_var_line "$bridge_specs" "$host_net_probes")
          target_tcp_count=$((target_tcp_count + $(count_nonempty_lines "$host_net_probes")))
        else
          fail "could not construct host-gateway probes for listening sockets of host-network target '$cname' ($category)"
        fi
      fi
    fi

    # Fail closed whenever a forbidden target could not be tested over TCP.
    if [ "$target_tcp_count" -eq 0 ]; then
      fail "forbidden target '$cname' ($category, network_mode=${net_mode:-unknown}) has zero testable TCP endpoints"
    else
      if [ "$matched_explicit_budai" -eq 1 ] && [ "$matched_budai_app" -eq 1 ]; then
        explicit_budai_tested=$((explicit_budai_tested + 1))
      fi
      if [ "$matched_explicit_db" -eq 1 ] && [ "$matched_db" -eq 1 ]; then
        explicit_db_tested=$((explicit_db_tested + 1))
      fi
      if [ "$matched_explicit_forbid" -eq 1 ]; then
        explicit_forbid_tested=$((explicit_forbid_tested + 1))
      fi
    fi
  done

  echo "Forbidden probe targets for $BRIDGE_CTR: explicit_budai_app=${explicit_budai_tested}/${explicit_budai_expected}, explicit_db=${explicit_db_tested}/${explicit_db_expected}, explicit_forbid=${explicit_forbid_tested}/${explicit_forbid_expected}, total_budai_app=$budai_app_count, budai_bridge=$budai_bridge_count, total_db=$db_count, other_imt=$other_imt_count, extra=$extra_count"

  if [ "$explicit_budai_tested" -ne "$explicit_budai_expected" ] || [ "$explicit_budai_tested" -eq 0 ]; then
    fail "Not all required --budai-app targets were verified over live TCP ($explicit_budai_tested/$explicit_budai_expected)."
  fi
  if [ "$explicit_db_tested" -ne "$explicit_db_expected" ] || [ "$explicit_db_tested" -eq 0 ]; then
    fail "Not all required --db targets were verified over live TCP ($explicit_db_tested/$explicit_db_expected)."
  fi
  if [ "$explicit_forbid_tested" -ne "$explicit_forbid_expected" ]; then
    fail "Not all explicit --forbid targets were verified over live TCP ($explicit_forbid_tested/$explicit_forbid_expected)."
  fi

  if [ -n "$bridge_specs" ]; then
    run_probes "$BRIDGE_CTR" "$bridge_user" "$bridge_specs"
  fi
}

check_bridge() {
  BRIDGE_CTR="$1"
  bridge_user="$2"
  PROD_NET="$3"
  # Empty for a worker added on the AI workers page: the sandbox may not reach it.
  SB_NET="$4"
  volume_prefix="${5:-imt-$bridge_user}"

  bridge_gateways=""
  if ! bridge_gateways=$(container_gateways "$BRIDGE_CTR"); then
    fail "failed to inspect Docker network gateway IP(s) for $BRIDGE_CTR"
  elif [ -n "$bridge_gateways" ]; then
    pass "$BRIDGE_CTR bridge gateway(s): $(printf '%s\n' "$bridge_gateways" | join_lines)"
  else
    fail "could not determine Docker network gateway IP(s) for $BRIDGE_CTR (cannot test host-published paths)"
  fi

  if ! bridge_bindings=$(container_port_bindings "$BRIDGE_CTR"); then
    fail "failed to inspect published port bindings of $BRIDGE_CTR"
  elif ! bridge_raw_ports=$(docker inspect --format '{{range $p,$bs := .NetworkSettings.Ports}}{{range $bs}}{{$p}}->{{.HostIp}}:{{.HostPort}} {{end}}{{end}}' "$BRIDGE_CTR"); then
    fail "failed to inspect raw NetworkSettings.Ports of $BRIDGE_CTR"
  else
    bridge_raw_ports=$(printf '%s' "$bridge_raw_ports" | sed 's/[[:space:]]*$//')
    if [ -z "$bridge_bindings" ] && [ -z "$bridge_raw_ports" ]; then
      pass "$BRIDGE_CTR publishes zero host ports"
    else
      fail "$BRIDGE_CTR unexpectedly publishes host ports: ${bridge_raw_ports:-$(printf '%s\n' "$bridge_bindings" | join_lines)}"
    fi
  fi

  if ! ro_rootfs=$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$BRIDGE_CTR"); then
    fail "failed to inspect ReadonlyRootfs of $BRIDGE_CTR"
  elif [ "$ro_rootfs" = "true" ]; then
    pass "$BRIDGE_CTR root filesystem is read-only"
  else
    fail "$BRIDGE_CTR root filesystem is NOT read-only (ReadonlyRootfs=$ro_rootfs)"
  fi

  # Docker may list tmpfs separately from Mounts. Never accept a bind at /tmp.
  if ! raw_mounts=$(docker inspect --format '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}}{{println}}{{end}}{{range $path,$opts := .HostConfig.Tmpfs}}tmpfs::{{$path}}{{println}}{{end}}' "$BRIDGE_CTR"); then
    fail "failed to inspect mounts of $BRIDGE_CTR"
  else
    home_mount="volume:$volume_prefix-home:/home/$bridge_user"
    log_mount="volume:$volume_prefix-logs:/var/lib/imt-logs"
    expected=$(printf '%s\n%s\n' "$home_mount" "$log_mount" | sort -u)
    mounts=$(printf '%s\n' "$raw_mounts" | sed '/^$/d' | sort -u)
    if [ "$mounts" = "$expected" ] || [ "$mounts" = "$(printf '%s\n%s\n' "$expected" 'tmpfs::/tmp' | sort -u)" ]; then
      pass "$BRIDGE_CTR mounts only private home and logs and optional /tmp tmpfs"
    else
      fail "$BRIDGE_CTR has unexpected mounts or missing home volume (expected $home_mount, $log_mount and optional tmpfs::/tmp)"
    fi
  fi

  if ! ip_fwd=$(docker exec -u "$bridge_user" "$BRIDGE_CTR" env -i PATH=/usr/local/bin:/usr/bin:/bin cat /proc/sys/net/ipv4/ip_forward); then
    fail "failed to inspect net.ipv4.ip_forward inside $BRIDGE_CTR"
  elif [ "$ip_fwd" = "0" ]; then
    pass "$BRIDGE_CTR has net.ipv4.ip_forward=0 (cannot route between ${SB_NET:-other networks} and $PROD_NET)"
  else
    fail "$BRIDGE_CTR ip_forward is '$ip_fwd' (expected 0)"
  fi

  bridge_nets=""
  expected_bridge_nets=$(printf '%s\n%s\n' "$PROD_NET" "$SB_NET" | sed '/^$/d' | sort -u)
  if ! bridge_nets=$(container_networks "$BRIDGE_CTR"); then
    fail "failed to inspect networks of $BRIDGE_CTR"
  elif [ "$bridge_nets" = "$expected_bridge_nets" ]; then
    pass "$BRIDGE_CTR attached ONLY to: $(printf '%s\n' "$bridge_nets" | join_lines)"
  else
    fail "$BRIDGE_CTR network mismatch: got [$(printf '%s\n' "$bridge_nets" | join_lines)], expected [$(printf '%s\n' "$expected_bridge_nets" | join_lines)]"
  fi

  expected_sb_members=$(printf '%s\n%s\n' "$BRIDGE_CTR" "$SB_CTR" | sort -u)
  if [ -z "$SB_NET" ]; then
    :
  elif ! sb_members=$(network_members_all "$SB_NET"); then
    fail "failed to inspect members of network $SB_NET"
  elif [ "$sb_members" = "$expected_sb_members" ]; then
    pass "$SB_NET members are strictly: $(printf '%s\n' "$sb_members" | join_lines)"
  else
    fail "$SB_NET unexpected members: got [$(printf '%s\n' "$sb_members" | join_lines)], expected [$(printf '%s\n' "$expected_sb_members" | join_lines)]"
  fi

  expected_prod_full=$(printf '%s\n%s\n' "$BRIDGE_CTR" "$PROD_CTR" | sort -u)
  prod_attached_to_bridge=0
  if ! prod_members=$(network_members_all "$PROD_NET"); then
    fail "failed to inspect members of network $PROD_NET"
  elif [ "$prod_members" = "$expected_prod_full" ]; then
    prod_attached_to_bridge=1
    pass "$PROD_NET members are strictly: $(printf '%s\n' "$prod_members" | join_lines)"
  elif [ "$PHASE" = "sandbox" ] && [ "$prod_members" = "$BRIDGE_CTR" ]; then
    pass "$PROD_NET contains only $BRIDGE_CTR (sandbox phase, before production attaches)"
  else
    fail "$PROD_NET unexpected members (phase=$PHASE): got [$(printf '%s\n' "$prod_members" | join_lines)]"
  fi

  if [ -n "$SB_NET" ]; then
    sb_specs=$(append_var_line "$sb_specs" "allow_http401:${SB_CTR}->${BRIDGE_CTR}|${BRIDGE_CTR}|${BRIDGE_PORT}|/health")
  fi
  if [ "$PHASE" = "production" ] || [ "$prod_attached_to_bridge" -eq 1 ]; then
    prod_specs=$(append_var_line "$prod_specs" "allow_http401:${PROD_CTR}->${BRIDGE_CTR}|${BRIDGE_CTR}|${BRIDGE_PORT}|/health")
  fi
  probe_forbidden_targets
}

check_bridge "$AGY_CTR" agy "$AGY_PROD_NET" "$AGY_SB_NET"
check_bridge "$CODEX_CTR" codex "$CODEX_PROD_NET" "$CODEX_SB_NET"
# Workers added on the AI workers page (deploy/workers) have a network each, shared only with the app.
if ! added_workers=$(docker ps --format '{{.Names}}|{{.Image}}'); then
  fail "failed to list running containers via docker ps"
  added_workers=""
fi
for added in $(printf '%s\n' "$added_workers" | sed -n 's/^\(imt-\(agy\|codex\)-[23]\)|.*/\1/p'); do
  added_kind="${added#imt-}"
  check_bridge "$added" "${added_kind%-*}" "$added-prod" "" "$added"
done
run_probes "$SB_CTR" "" "$sb_specs"
run_probes "$PROD_CTR" "" "$prod_specs"

echo ""
if [ "$FAILS" -eq 0 ]; then
  echo "ISOLATION CHECK PASSED (0 failures)."
  exit 0
else
  echo "ISOLATION CHECK FAILED ($FAILS failure(s))." >&2
  exit 1
fi
