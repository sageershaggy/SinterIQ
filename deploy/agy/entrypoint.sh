#!/bin/sh
set -eu
umask 022

as_agy() {
  set -- env -i \
    HOME=/home/agy PATH=/opt/agy/bin:/usr/local/bin:/usr/bin:/bin \
    XDG_RUNTIME_DIR=/tmp/runtime-agy DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/runtime-agy/bus "$@"
  # docker exec -u agy already dropped privileges and cannot reset groups.
  if [ "$(id -u)" -ne 10001 ]; then
    set -- setpriv --reuid=10001 --regid=10001 --init-groups "$@"
  fi
  if [ "${0##*/}" = agy ]; then
    exec "$@"
  fi
  "$@"
}

if [ "${0##*/}" = agy ]; then
  as_agy /opt/agy/bin/agy "$@"
fi

as_agy mkdir -m 700 -p /tmp/runtime-agy
as_agy dbus-daemon --session --fork --address=unix:path=/tmp/runtime-agy/bus
printf '\n' | as_agy gnome-keyring-daemon --unlock --components=secrets
agents=/home/agy/.gemini/antigravity-cli/agents
as_agy mkdir -p "$agents"
as_agy cp /opt/agy/imt-worker.md "$agents/imt-worker.md"
as_agy node /app/cleanup.ts
exec node /app/server.ts
