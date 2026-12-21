#!/bin/sh
set -eu
umask 022

as_codex() {
  set -- env -i HOME=/home/codex CODEX_HOME=/home/codex/.codex \
    PATH=/usr/local/bin:/usr/bin:/bin "$@"
  if [ "$(id -u)" -ne 10001 ]; then
    set -- setpriv --reuid=10001 --regid=10001 --init-groups "$@"
  fi
  if [ "${0##*/}" = codex ]; then
    exec "$@"
  fi
  "$@"
}

if [ "${0##*/}" = codex ]; then
  as_codex /usr/local/bin/codex-real "$@"
fi

as_codex node /app/cleanup.ts
exec node /app/server.ts
