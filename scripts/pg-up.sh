#!/bin/bash
# Local PG bootstrap using prebuilt zonky 17 binaries (see worklog iter70).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGR=$ROOT/pg-root
PGBIN=$PGR/usr/lib/postgresql/17/bin
export PGROOT=$PGR
export LD_LIBRARY_PATH="$PGR/usr/lib/x86_64-linux-gnu:$PGR/usr/lib/postgresql/17/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

if "$PGBIN/pg_isready" -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  echo "PG already up"
else
  [ -f "$ROOT/pg/data/PG_VERSION" ] || {
    mkdir -p "$ROOT/pg/data" && chmod 700 "$ROOT/pg/data"
    "$PGBIN/initdb" -D "$ROOT/pg/data" -U postgres -E UTF8 --locale=C >/dev/null
    echo "unix_socket_directories = '/tmp'" >> "$ROOT/pg/data/postgresql.conf"
  }
  "$PGBIN/pg_ctl" -D "$ROOT/pg/data" -o "-p 5432 -h 127.0.0.1" -l "$ROOT/pg/pg.log" start >/dev/null
  sleep 2
  "$PGBIN/pg_isready" -h 127.0.0.1 -p 5432 >/dev/null 2>&1 || { echo "PG FAILED to start"; exit 1; }
  echo "PG started"
fi
for db in zerochat_live zerochat_test zerochat_system zerochat_acceptance zerochat_smoke; do
  "$PGBIN/psql" -h 127.0.0.1 -U postgres -lqt 2>/dev/null | cut -d'|' -f1 | grep -qw "$db" \
    || "$PGBIN/createdb" -h 127.0.0.1 -U postgres "$db"
done
echo "DBs ready"
