# Running Turus on a server (ICT-17)

Staging and production run the same files from this folder. Only `deploy/.env` differs.

|                      | Staging                                                        | Production                                            |
| -------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| EC2 (ap-southeast-3) | t4g.small (2 vCPU, 2 GB, arm64), 20 GB gp3, encrypted          | c5.large (2 vCPU, 4 GB, x86_64), 30 GB gp3, encrypted |
| ERP                  | `https://stagingbpr.berasraja.com/`, `ERP_ENVIRONMENT=staging` | production URL, `ERP_ENVIRONMENT=production`          |
| Clerk                | development instance (`pk_test_`)                              | production instance (`pk_live_`)                      |
| Backups              | on the server                                                  | on the server and in S3, plus EBS snapshots           |
| Reached through      | Cloudflare Tunnel, `turus-staging.berasraja.my.id`             | Caddy on an Elastic IP                                |

Why these sizes:

- **Production is c5.large** so it uses the c5 EC2 Instance Savings Plan in Jakarta (until Aug 2029), which has nothing else to cover once AppServer is downsized. See [appserver-migration.md](appserver-migration.md). It is not burstable, so it never runs out of CPU credits on a busy intake day.
- **Staging is t4g.small**, the cheapest size that runs the whole stack. Stop it outside UAT if you want to save more; the tunnel reconnects when it starts, whatever its new IP.
- The images are built for both arm64 and amd64, so staging (arm64) and production (x86_64) run the same tag. If you want staging on the same architecture as production, use t3.small instead.

## What runs

```
internet ──443──> caddy ──> web (nginx: app files, /api) ──> api ──> db (PostgreSQL 18)
                  HTTPS                                      │
                  Let's Encrypt                               └──> iDempiere
```

Only Caddy opens ports (80 and 443). The database is not reachable from outside.

Staging replaces Caddy with a Cloudflare Tunnel and opens no ports at all:

```
internet ──443──> Cloudflare ══tunnel══> cloudflared ──> web ──> api ──> db
                  HTTPS          (outbound from the server)
```

Images are built by GitHub Actions (`.github/workflows/images.yml`) after CI passes on `main`:

- `ghcr.io/ict-belitang/turus-api:sha-<commit>`
- `ghcr.io/ict-belitang/turus-web:sha-<commit>`

Nothing is built on the server, so what passed UAT on staging is exactly what runs in production.

Trivy scans each new build for both platforms, and only a build that passes gets the `main` tag. Deploy only a tag from an Images run whose **release** job is green: a red scan means the image has a known HIGH or CRITICAL vulnerability with a fix available.

The `main` images are rescanned every Monday. When that run turns red, a fix has been published: merge the Dependabot PR or push any commit to `main`, then deploy the new tag.

The api applies database migrations each time it starts.

## One-time server setup

Staging uses the Cloudflare Tunnel: in steps 1 to 3, attach no Elastic IP, open no inbound ports and add no A record. Do [Cloudflare Tunnel](#cloudflare-tunnel-staging) instead.

1. **Instance.** Launch the instance with Ubuntu 24.04 LTS (arm64 for t4g, x86_64 for c5). Attach an Elastic IP.
2. **Security group.** Open these only:
   - 80 and 443 to everyone (Caddy needs 80 for the certificate).
   - SSH 22 only from the office IP. Better: no SSH, and use Session Manager instead.
3. **DNS.** Add an A record from `SITE_DOMAIN` to the Elastic IP.
4. **Instance role (IAM).** Attach a role with:
   - `AmazonSSMManagedInstanceCore` (for Session Manager);
   - `logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents` (for alerts);
   - production only: `s3:PutObject` on the backup bucket prefix.
5. **Software.** Install:
   - Docker Engine and the compose plugin, from Docker's apt repository (docs.docker.com/engine/install/ubuntu);
   - production: the AWS CLI (`sudo snap install aws-cli --classic`).

   On t4g.small, add a 2 GB swap file.

6. **This folder.** Put it at `/opt/turus/deploy`. Either use a sparse checkout with a read-only deploy key:

   ```sh
   git clone --depth 1 --filter=blob:none --sparse git@github.com:ICT-Belitang/2027_sortir_app.git /opt/turus
   cd /opt/turus && git sparse-checkout set deploy
   ```

   or copy the folder up yourself.

7. **Registry login.** Create a GitHub _classic_ token with only `read:packages`, then:

   ```sh
   docker login ghcr.io -u <github-user>
   ```

8. **Settings.**

   ```sh
   cd /opt/turus/deploy
   cp .env.example .env
   chmod 600 .env
   ```

   Fill in every value. Generate the secrets on the server:
   - `openssl rand -hex 24` for `POSTGRES_PASSWORD` (letters and digits only, because it goes into a URL);
   - `openssl rand -base64 32` for `ERP_CRED_MASTER_KEY`. Keep an offline copy.

   Use a different master key on each server.

9. **First deploy.** Use a tag from the Images workflow summary:

   ```sh
   ./deploy.sh sha-1a2b3c4
   ```

10. **App setup.** In the app, as admin:
    - enter each site's ERP login (Akun ERP);
    - add terminals;
    - in the Clerk Dashboard, add the webhook `https://<SITE_DOMAIN>/api/webhooks/clerk` (events user.created, user.updated, user.deleted) and put its signing secret in `.env`. Then run `./deploy.sh <same tag>` so the api picks it up.
11. **Jobs.** Turn on `JOBS_ENABLED=true` only on the one server that should post PRs for that ERP environment, then redeploy the same tag.
12. **Backups.** Set up backups and alerts (below), then run `./restore-test.sh` once.

## Cloudflare Tunnel (staging)

`compose.tunnel.yml` adds a `cloudflared` container and leaves Caddy stopped. cloudflared connects out to Cloudflare, and Cloudflare sends `turus-staging.berasraja.my.id` through that connection to `web`. The server needs no inbound ports, no Elastic IP and no A record, and its IP may change at every start.

**In Cloudflare** (zone `berasraja.my.id`, done once):

1. **Zero Trust → Networks → Tunnels:** a tunnel per server (`turus-staging`). The token is in the tunnel's install command, after `--token`. Keep it in the password manager; it is the only thing a stranger needs to serve their own site under your hostname.
2. **Public hostname** (also called a published application route) on that tunnel: `turus-staging.berasraja.my.id` → `http://web:8080`. Cloudflare adds the CNAME itself. Use one subdomain level only: the free certificate covers `*.berasraja.my.id`, not `*.*.berasraja.my.id`.
3. **SSL/TLS → Edge Certificates:** Always Use HTTPS on, Minimum TLS 1.2, HSTS on with max-age 12 months and no includeSubDomains. This replaces Caddy's HSTS header.
4. No Cloudflare Access: staging is public, and the Clerk development instance is **Invite-only**, so only invited users can sign in.

**On the server**, in step 8, add to `.env`:

```
SITE_DOMAIN=turus-staging.berasraja.my.id
COMPOSE_FILE=compose.yml:compose.tunnel.yml
TUNNEL_TOKEN=<token>
```

Leave `ACME_EMAIL` as copied: Caddy does not run, but the compose file still requires a value. Then deploy as usual. In the dashboard the tunnel turns **Healthy**, and `deploy.sh` checks `https://<SITE_DOMAIN>/health/ready` through Cloudflare. Until the server connects, the hostname shows Cloudflare error 1033.

The security group needs **no inbound rules**: use Session Manager for a shell. Outbound stays open (cloudflared uses port 7844 and 443, plus ghcr.io, Clerk and the ERP).

**The ERP sees a changing IP.** Without an Elastic IP, the address staging uses to call `ERP_BASE_URL` changes when the instance is stopped and started. If the ERP only accepts known IPs, attach an Elastic IP anyway (for outbound only; still no inbound rules) and give the ERP that address.

To go back to Caddy, remove the two tunnel lines from `.env`, then do steps 1 to 3 above (Elastic IP, ports 80 and 443, A record) and redeploy the same tag.

## Deploy and roll back

```sh
cd /opt/turus/deploy
./deploy.sh sha-1a2b3c4     # back up, pull, restart, wait until healthy, check https
./deploy.sh --rollback      # start the tag that ran before
```

If the new version does not become healthy, `deploy.sh` starts the previous tag again by itself. `.deploy-history` lists past deploys.

A rollback does not undo a database migration. If the old version cannot run on the new schema, restore the dump `deploy.sh` took just before (below).

Deploy outside working hours: a restart is a short outage for every site. A PR posting that is in progress gets up to 60 s to finish first.

## Backups

`deploy.sh` backs up before every deploy. Also add a nightly job with `crontab -e` (server time is UTC, so 17:30 UTC is 00:30 WIB):

```
30 17 * * * cd /opt/turus/deploy && ./backup.sh >> /var/log/turus-backup.log 2>&1
```

- Dumps go to `BACKUP_DIR` (default `/var/backups/turus`). They are kept for `BACKUP_KEEP_DAYS` days and checked with `pg_restore --list`.
- Production: set `BACKUP_S3_URI` to a private bucket in ap-southeast-3 with default encryption and a 30-day lifecycle rule. Also add a Data Lifecycle Manager policy for daily EBS snapshots, kept 7 days.
- **Test a restore** after setup and then monthly. This restores into a scratch database, prints row counts, and drops it; the live database is not touched:

  ```sh
  ./restore-test.sh
  ```

**Real restore** (this replaces the live data):

```sh
docker compose stop api web
docker compose exec -T db dropdb -U sortirapp sortirapp
docker compose exec -T db createdb -U sortirapp sortirapp
docker compose exec -T db pg_restore -U sortirapp -d sortirapp --no-owner < /var/backups/turus/<file>.dump
docker compose up -d --wait
```

Before restoring, check the ERP Sync screen for PRs that were posted after the dump. Those PRs exist in the ERP even though the restored database doesn't know about them.

## Alerts

The posting job tags every log line that needs a person with `alert: "erp_posting"`:

- a PR posting ended dead or needs a check in the ERP;
- an unexpected posting error;
- a post cut off by a restart;
- a site with no ERP account;
- a failed job pass.

Ordinary retries are not tagged. To get an email for these:

1. In `.env`, set:

   ```
   COMPOSE_FILE=compose.yml:compose.cloudwatch.yml
   AWS_LOG_GROUP=/turus/production
   ```

   Then redeploy the same tag. The api's logs now also go to CloudWatch Logs.

2. In CloudWatch, on that log group, create a **metric filter**:
   - pattern `{ $.alert = "erp_posting" }`;
   - metric `Turus/ErpPostingAlerts`, value 1.
3. Create an **alarm** on that metric: Sum ≥ 1 within 5 minutes, sending to an SNS topic that emails the IT team. Treat "missing data" as not breaching.
4. Also add EC2 alarms that email the same topic:
   - **StatusCheckFailed**;
   - **CPUCreditBalance** below 20 (t4g staging only; if it fires, the instance is too small);
   - disk space, using the CloudWatch agent if you want it.

When the email arrives, open **ERP Sync** in the app. It shows the row, its last error, and **Kirim ulang**.

## Security scan after each new server (ICT-18)

Run the OWASP ZAP baseline scan from any PC with Docker, against the server's address:

```sh
docker run --rm -t ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://<SITE_DOMAIN>
```

It looks without attacking, so it is safe on production too. Expect no FAIL lines.

Two WARN lines are known and accepted:

- `style-src 'unsafe-inline'` in the CSP: Clerk styles its forms at runtime and needs it;
- the CSP allowing `*.protect.clerk.com`: Clerk's bot protection.

After the scan, also check:

- [SSL Labs](https://www.ssllabs.com/ssltest/): aim for grade A;
- [Mozilla Observatory](https://developer.mozilla.org/en-US/observatory): aim for grade A or better.

Both are free websites; enter the server's address.

## Everyday commands

```sh
docker compose ps                        # what runs, and health
docker compose logs -f --tail 100 api    # api and job logs (JSON)
docker compose exec db psql -U sortirapp sortirapp
docker compose restart api
```
