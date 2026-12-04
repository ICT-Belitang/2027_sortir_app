#!/bin/sh
# Prove a backup can be restored (ICT-17), without touching the live database.
#   ./restore-test.sh                     newest dump in BACKUP_DIR
#   ./restore-test.sh /path/to/file.dump  a given dump (e.g. one fetched from S3)
#
# Restores into a scratch database next to the live one, prints row counts, then
# drops it. Run it after setting up a server and then monthly.
set -eu
cd "$(dirname "$0")"

env_get() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r'; }
user=$(env_get POSTGRES_USER); user=${user:-sortirapp}
db=$(env_get POSTGRES_DB); db=${db:-sortirapp}
dir=$(env_get BACKUP_DIR); dir=${dir:-/var/backups/turus}

file="${1:-$(ls -1t "$dir"/"$db"-*.dump 2>/dev/null | head -n 1)}"
[ -n "$file" ] && [ -f "$file" ] || { echo "restore-test: no dump found" >&2; exit 1; }
scratch="${db}_restore_test"

psql() { docker compose exec -T db psql -U "$user" -d "$1" -v ON_ERROR_STOP=1 -qtA -c "$2"; }

echo "restore-test: $file -> $scratch"
psql postgres "drop database if exists $scratch"
psql postgres "create database $scratch"
trap 'psql postgres "drop database if exists $scratch" >/dev/null' EXIT
docker compose exec -T db pg_restore -U "$user" -d "$scratch" --no-owner --exit-on-error <"$file"

for t in sites app_users terminals turus_header turus_detail erp_outbox erp_accounts; do
  printf '  %-14s %s rows\n' "$t" "$(psql "$scratch" "select count(*) from $t")"
done
echo "restore-test: OK (scratch database dropped)"
