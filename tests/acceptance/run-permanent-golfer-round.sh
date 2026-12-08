#!/usr/bin/env bash
set -euo pipefail

# Requires node-postgres (pg) and native PostgreSQL binaries. All database
# connections use the private socket created here.
cd "$(dirname "$0")/../.."
postgres_bin="${ELLENG_POSTGRES_BIN:-$(pg_config --bindir)}"
umask 077
export ELLENG_QA_SOCKET
ELLENG_QA_SOCKET="$(mktemp -d /tmp/elleng-qa.XXXXXX)"
cluster="$ELLENG_QA_SOCKET/data"

cleanup() {
  if [ -e "$cluster/postmaster.pid" ]; then
    "$postgres_bin/pg_ctl" -D "$cluster" -m immediate stop >/dev/null
  fi
  rm -rf "$ELLENG_QA_SOCKET"
}
trap cleanup EXIT

"$postgres_bin/initdb" -D "$cluster" -A trust -U postgres --no-locale >/dev/null
"$postgres_bin/pg_ctl" -D "$cluster" -l "$ELLENG_QA_SOCKET/postgres.log" \
  -o "-k $ELLENG_QA_SOCKET -p 55432 -c listen_addresses='' -c unix_socket_permissions=0700" -w start
node tests/acceptance/permanent-golfer-round.cjs
