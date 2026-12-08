#!/bin/sh
# Create (or give a new password to) the read-only database user "report", for pgAdmin or
# DBeaver through db-tunnel.ps1. Run as root in /opt/turus/deploy:
#   ./db-report-user.sh
# Prints the new password once: put it in the password manager. Running it again gives
# the user a new password, and the old one stops working.
#
# "report" can read every table in the public schema, including tables added by later
# migrations. It can't change data: its sessions are read-only, and it has no write
# grants. Queries stop after 60 s so a heavy query can't slow down the app.
set -eu
cd "$(dirname "$0")"

env_get() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r'; }
owner=$(env_get POSTGRES_USER); owner=${owner:-sortirapp}
db=$(env_get POSTGRES_DB); db=${db:-sortirapp}

# Letters and digits only, so it needs no quoting in SQL or in a connection URL.
password=$(openssl rand -hex 24)

# Sent on stdin, so the password never appears in a process list.
docker compose exec -T db psql -v ON_ERROR_STOP=1 -q -U "$owner" -d "$db" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'report') THEN
    CREATE ROLE report LOGIN;
  END IF;
END
\$\$;
ALTER ROLE report WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
  CONNECTION LIMIT 5 PASSWORD '$password';
ALTER ROLE report SET default_transaction_read_only = on;
ALTER ROLE report SET statement_timeout = '60s';
GRANT CONNECT ON DATABASE "$db" TO report;
GRANT USAGE ON SCHEMA public TO report;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO report;
ALTER DEFAULT PRIVILEGES FOR ROLE "$owner" IN SCHEMA public GRANT SELECT ON TABLES TO report;
SQL

echo "User: report"
echo "Password: $password"
echo "Put the password in the password manager now; it is not shown again."
