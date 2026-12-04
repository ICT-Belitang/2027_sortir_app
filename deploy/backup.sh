#!/bin/sh
# Dump the database (ICT-17). Run nightly from cron, and deploy.sh runs it before
# every deploy. Keeps BACKUP_KEEP_DAYS of dumps in BACKUP_DIR and, when BACKUP_S3_URI
# is set, copies each dump to S3 (needs the AWS CLI and an instance role that may
# s3:PutObject there; set the bucket's lifecycle rule for retention).
#
# The dump holds turus data and user names; the ERP passwords in it stay encrypted
# with ERP_CRED_MASTER_KEY, which is not in the dump. Keep the bucket private.
set -eu
cd "$(dirname "$0")"

env_get() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r'; }
user=$(env_get POSTGRES_USER); user=${user:-sortirapp}
db=$(env_get POSTGRES_DB); db=${db:-sortirapp}
dir=$(env_get BACKUP_DIR); dir=${dir:-/var/backups/turus}
keep=$(env_get BACKUP_KEEP_DAYS); keep=${keep:-7}
s3=$(env_get BACKUP_S3_URI)

mkdir -p "$dir"
chmod 700 "$dir"
file="$dir/$db-$(date -u +%Y%m%dT%H%M%SZ).dump"

# Custom format: compressed, restorable table by table with pg_restore.
docker compose exec -T db pg_dump -U "$user" -d "$db" --format=custom >"$file.part"
# A dump pg_restore cannot read is not a backup.
docker compose exec -T db pg_restore --list <"$file.part" >/dev/null
mv "$file.part" "$file"
chmod 600 "$file"
echo "backup: $file ($(du -h "$file" | cut -f1))"

if [ -n "$s3" ]; then
  aws s3 cp "$file" "${s3%/}/$(basename "$file")" --only-show-errors
  echo "backup: copied to ${s3%/}/"
fi

find "$dir" -name "$db-*.dump" -mtime +"$keep" -delete
find "$dir" -name '*.part' -mmin +60 -delete
