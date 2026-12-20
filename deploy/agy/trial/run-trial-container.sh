#!/bin/sh
# Task 7 VPS trial launcher for imt-agy-trial.
# Mirrors deploy/agy/docker-compose.yml hardening and resource limits, throwaway network only,
# named volume imt-agy-trial-home, and NO published ports.
set -eu

EXPECTED_CONTAINER="imt-agy-trial"
EXPECTED_IMAGE="imt-agy-trial:latest"
EXPECTED_NETWORK="imt-agy-trial-net"
EXPECTED_VOLUME="imt-agy-trial-home"
EXPECTED_BRIDGE_URL="http://${EXPECTED_CONTAINER}:8790"

die() {
  echo "ERROR: $*" >&2
  exit 1
}

# Refuse environment overrides that could target a non-trial container, image, network, volume, or URL.
[ "${CONTAINER_NAME:-$EXPECTED_CONTAINER}" = "$EXPECTED_CONTAINER" ] ||
  die "Refusing CONTAINER_NAME override '${CONTAINER_NAME:-}' (must be '$EXPECTED_CONTAINER')."
[ "${IMAGE_NAME:-$EXPECTED_IMAGE}" = "$EXPECTED_IMAGE" ] ||
  die "Refusing IMAGE_NAME override '${IMAGE_NAME:-}' (must be '$EXPECTED_IMAGE')."
[ "${NETWORK_NAME:-$EXPECTED_NETWORK}" = "$EXPECTED_NETWORK" ] ||
  die "Refusing NETWORK_NAME override '${NETWORK_NAME:-}' (must be '$EXPECTED_NETWORK')."
[ "${VOLUME_NAME:-$EXPECTED_VOLUME}" = "$EXPECTED_VOLUME" ] ||
  die "Refusing VOLUME_NAME override '${VOLUME_NAME:-}' (must be '$EXPECTED_VOLUME')."
[ "${AGY_BRIDGE_URL:-$EXPECTED_BRIDGE_URL}" = "$EXPECTED_BRIDGE_URL" ] ||
  die "Refusing AGY_BRIDGE_URL override '${AGY_BRIDGE_URL:-}' (must be '$EXPECTED_BRIDGE_URL')."

CONTAINER_NAME="$EXPECTED_CONTAINER"
IMAGE_NAME="$EXPECTED_IMAGE"
NETWORK_NAME="$EXPECTED_NETWORK"
VOLUME_NAME="$EXPECTED_VOLUME"

STATE_DIR="${TRIAL_STATE_DIR:-$HOME/.imt-agy-trial}"
CONTAINER_ENV="$STATE_DIR/container.env"
CLIENT_ENV="$STATE_DIR/client.env"
MIN_FREE_KB="${MIN_FREE_KB:-3145728}" # 3 GiB
AGY_RESERVE_FLOOR="${AGY_RESERVE_FLOOR:-0.05}"
AGY_MAX_INPUT_BYTES="${AGY_MAX_INPUT_BYTES:-1048576}"

gen_hex32() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

check_disk() {
  target="/var/lib/docker"
  [ -d "$target" ] || target="/"
  avail_kb=$(df -Pk "$target" | awk 'NR==2 {print $4}')
  avail_mb=$((avail_kb / 1024))
  echo "Free disk on $target: ${avail_mb} MiB (${avail_kb} KiB; minimum ${MIN_FREE_KB} KiB = 3 GiB)"
  if [ "$avail_kb" -lt "$MIN_FREE_KB" ]; then
    die "Insufficient free disk space (< 3 GiB). STOP before building or starting the trial container."
  fi
}

ensure_tokens() {
  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR"
  if [ ! -f "$CONTAINER_ENV" ] || [ ! -f "$CLIENT_ENV" ]; then
    prod_token=$(gen_hex32)
    sb_token=$(gen_hex32)
    [ "$prod_token" != "$sb_token" ] || die "Generated identical tokens"
    umask 077
    cat >"$CONTAINER_ENV" <<EOF
AGY_BRIDGE_TOKENS=production:${prod_token},sandbox:${sb_token}
AGY_RESERVE_FLOOR=${AGY_RESERVE_FLOOR}
AGY_MAX_INPUT_BYTES=${AGY_MAX_INPUT_BYTES}
EOF
    cat >"$CLIENT_ENV" <<EOF
AGY_BRIDGE_URL=http://${CONTAINER_NAME}:8790
AGY_PROD_TOKEN=${prod_token}
AGY_SANDBOX_TOKEN=${sb_token}
EOF
    chmod 600 "$CONTAINER_ENV" "$CLIENT_ENV"
    echo "Generated trial credentials in $STATE_DIR (mode 600)."
  else
    awk -v expected="AGY_BRIDGE_URL=${EXPECTED_BRIDGE_URL}" '
      /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
      /^[[:space:]]*(export[[:space:]]+)?AGY_BRIDGE_URL[[:space:]]*=/ {
        count++
        if ($0 != expected) bad = 1
      }
      END {
        if (count != 1 || bad) exit 1
      }
    ' "$CLIENT_ENV" ||
      die "Existing $CLIENT_ENV must contain exactly one AGY_BRIDGE_URL entry set verbatim to 'AGY_BRIDGE_URL=${EXPECTED_BRIDGE_URL}'."
    echo "Reusing existing trial credentials in $STATE_DIR."
  fi
}

verify_trial_volume() {
  vol_actual=$(docker volume inspect --format '{{.Name}}' "$VOLUME_NAME")
  vol_driver=$(docker volume inspect --format '{{.Driver}}' "$VOLUME_NAME")
  vol_opts_len=$(docker volume inspect --format '{{if .Options}}{{len .Options}}{{else}}0{{end}}' "$VOLUME_NAME")
  vol_opts_str=$(docker volume inspect --format '{{range $k,$v := .Options}}{{$k}}={{$v}} {{end}}' "$VOLUME_NAME" | awk '{$1=$1; print}')
  vol_label=$(docker volume inspect --format '{{if .Labels}}{{index .Labels "com.zengineering.app"}}{{end}}' "$VOLUME_NAME")

  [ "$vol_actual" = "$VOLUME_NAME" ] ||
    die "Volume mismatch: expected '$VOLUME_NAME', got '$vol_actual'."
  [ "$vol_driver" = "local" ] ||
    die "Volume '$VOLUME_NAME' has unexpected driver '$vol_driver' (must be 'local')."
  [ "$vol_opts_len" = "0" ] && [ -z "$vol_opts_str" ] ||
    die "Volume '$VOLUME_NAME' has unexpected driver options '$vol_opts_str' (must have no driver options, e.g. no device/o/type bind)."
  [ "$vol_label" = "imt-agy" ] ||
    die "Volume '$VOLUME_NAME' missing required label com.zengineering.app=imt-agy (got '$vol_label')."
}

check_disk

docker image inspect "$IMAGE_NAME" >/dev/null 2>&1 ||
  die "Image '$IMAGE_NAME' not found. Build it first: docker build -f deploy/agy/Dockerfile -t $IMAGE_NAME ."

img_label=$(docker image inspect --format '{{index .Config.Labels "com.zengineering.app"}}' "$IMAGE_NAME")
[ "$img_label" = "imt-agy" ] ||
  die "Image '$IMAGE_NAME' missing expected label com.zengineering.app=imt-agy (got '$img_label')."
expected_img_id=$(docker image inspect --format '{{.Id}}' "$IMAGE_NAME")

if docker container inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  die "Container '$CONTAINER_NAME' already exists. Stop and remove it first (keep volume '$VOLUME_NAME'): docker rm -f $CONTAINER_NAME"
fi

ensure_tokens

if ! docker network inspect "$NETWORK_NAME" >/dev/null 2>&1; then
  docker network create --driver bridge "$NETWORK_NAME" >/dev/null
  echo "Created throwaway network: $NETWORK_NAME"
else
  net_driver=$(docker network inspect --format '{{.Driver}}' "$NETWORK_NAME")
  net_internal=$(docker network inspect --format '{{.Internal}}' "$NETWORK_NAME")
  [ "$net_driver" = "bridge" ] || die "Network '$NETWORK_NAME' has unexpected driver '$net_driver'."
  [ "$net_internal" = "false" ] || die "Network '$NETWORK_NAME' must not be internal."
  attached=$(docker network inspect --format '{{range .Containers}}{{.Name}} {{end}}' "$NETWORK_NAME")
  if [ -n "$(printf '%s' "$attached" | tr -d ' \t\r\n')" ]; then
    die "Throwaway network '$NETWORK_NAME' already has attached containers: $attached"
  fi
fi

if ! docker volume inspect "$VOLUME_NAME" >/dev/null 2>&1; then
  docker volume create --driver local --label com.zengineering.app=imt-agy "$VOLUME_NAME" >/dev/null
  verify_trial_volume
  echo "Created trial login volume: $VOLUME_NAME"
else
  verify_trial_volume
  vol_users=$(docker ps -a --filter "volume=$VOLUME_NAME" --format '{{.Names}}')
  if [ -n "$vol_users" ]; then
    die "Volume '$VOLUME_NAME' is already mounted by container(s): $vol_users"
  fi
fi

# Production hardening and resource limits mirrored verbatim from deploy/agy/docker-compose.yml.
# Intentionally NO -p / --publish flags (no host ports).
HEALTH_CMD='const token = process.env.AGY_BRIDGE_TOKENS.split(",")[0].split(":")[1].trim(); fetch("http://127.0.0.1:8790/health",{headers:{Authorization:"Bearer "+token}}).then(r=>r.json()).then(s=>process.exit(s.healthy?0:1)).catch(()=>process.exit(1))'

docker run -d \
  --name "$CONTAINER_NAME" \
  --restart unless-stopped \
  --log-driver json-file \
  --log-opt max-size=20m \
  --log-opt max-file=5 \
  --memory 1g \
  --memory-swap 1g \
  --cpus 1.0 \
  --pids-limit 256 \
  --read-only \
  --tmpfs /tmp:size=512m,mode=1777 \
  --cap-drop ALL \
  --cap-add SETUID \
  --cap-add SETGID \
  --security-opt no-new-privileges:true \
  --env-file "$CONTAINER_ENV" \
  --network "$NETWORK_NAME" \
  --mount "type=volume,source=${VOLUME_NAME},target=/home/agy" \
  --health-cmd "node -e '$HEALTH_CMD'" \
  --health-interval 60s \
  --health-timeout 10s \
  --health-retries 3 \
  --health-start-period 60s \
  "$IMAGE_NAME" >/dev/null

echo "Started $CONTAINER_NAME. Verifying identity, hardening, limits, and isolation:"
actual_name=$(docker inspect --format '{{.Name}}' "$CONTAINER_NAME")
actual_img_id=$(docker inspect --format '{{.Image}}' "$CONTAINER_NAME")
actual_nets=$(docker inspect --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$CONTAINER_NAME" | awk '{$1=$1; print}')
actual_vols=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}:{{.Destination}} {{end}}{{end}}' "$CONTAINER_NAME" | awk '{$1=$1; print}')
actual_binds=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}:{{.Destination}} {{end}}{{end}}' "$CONTAINER_NAME" | awk '{$1=$1; print}')
actual_ports=$(docker inspect --format '{{range $p,$b := .NetworkSettings.Ports}}{{if $b}}{{$p}} {{end}}{{end}}' "$CONTAINER_NAME")
actual_limits=$(docker inspect --format 'Readonly={{.HostConfig.ReadonlyRootfs}} Mem={{.HostConfig.Memory}} Swap={{.HostConfig.MemorySwap}} NanoCpus={{.HostConfig.NanoCpus}} Pids={{.HostConfig.PidsLimit}} Log={{.HostConfig.LogConfig.Type}}:{{index .HostConfig.LogConfig.Config "max-size"}}x{{index .HostConfig.LogConfig.Config "max-file"}} CapDrop={{.HostConfig.CapDrop}} CapAdd={{.HostConfig.CapAdd}} SecOpt={{.HostConfig.SecurityOpt}}' "$CONTAINER_NAME")

[ "$actual_name" = "/$CONTAINER_NAME" ] || die "Container name mismatch: $actual_name"
[ "$actual_img_id" = "$expected_img_id" ] || die "Container image mismatch: $actual_img_id != $expected_img_id"
[ "$actual_nets" = "$NETWORK_NAME" ] || die "Container network mismatch: expected '$NETWORK_NAME', got '$actual_nets'"
[ "$actual_vols" = "${VOLUME_NAME}:/home/agy" ] || die "Container volume mismatch: expected '${VOLUME_NAME}:/home/agy', got '$actual_vols'"
[ -z "$actual_binds" ] || die "Container has unexpected bind mounts: $actual_binds"
[ -z "$(printf '%s' "$actual_ports" | tr -d ' \t\r\n')" ] || die "Container unexpectedly published ports: $actual_ports"
[ "$actual_limits" = "Readonly=true Mem=1073741824 Swap=1073741824 NanoCpus=1000000000 Pids=256 Log=json-file:20mx5 CapDrop=[ALL] CapAdd=[SETUID SETGID] SecOpt=[no-new-privileges:true]" ] ||
  die "Container limits/hardening mismatch: $actual_limits"

docker inspect "$CONTAINER_NAME" --format \
  'Name={{.Name}} ReadonlyRootfs={{.HostConfig.ReadonlyRootfs}} Mem={{.HostConfig.Memory}} Swap={{.HostConfig.MemorySwap}} NanoCpus={{.HostConfig.NanoCpus}} Pids={{.HostConfig.PidsLimit}} Log={{.HostConfig.LogConfig.Type}}:{{index .HostConfig.LogConfig.Config "max-size"}}x{{index .HostConfig.LogConfig.Config "max-file"}} CapDrop={{.HostConfig.CapDrop}} CapAdd={{.HostConfig.CapAdd}} SecurityOpt={{.HostConfig.SecurityOpt}} Ports={{json .NetworkSettings.Ports}} Vol={{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}:{{.Destination}}{{end}}{{end}} Networks={{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'

echo ""
echo "Next step (run interactively by the owner to sign in):"
echo "  ssh -t hostinger docker exec -it -u agy $CONTAINER_NAME /usr/local/bin/agy login --no-browser"
echo "Client env for probe.mjs / canaries.sh: $CLIENT_ENV"
