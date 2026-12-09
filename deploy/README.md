# Running Turus on a server (ICT-17)

Staging and production run the same files from this folder. Only `deploy/.env` differs.

Going live at a site: [golive-bpr1.md](golive-bpr1.md) (ICT-20).

|                      | Staging                                                        | Production                                            |
| -------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| EC2 (ap-southeast-3) | t4g.small (2 vCPU, 2 GB, arm64), 20 GB gp3, encrypted          | c5.large (2 vCPU, 4 GB, x86_64), 30 GB gp3, encrypted |
| ERP                  | `https://stagingbpr.berasraja.com/`, `ERP_ENVIRONMENT=staging` | production URL, `ERP_ENVIRONMENT=production`          |
| Clerk                | development instance (`pk_test_`)                              | production instance (`pk_live_`)                      |
| OS                   | Ubuntu 26.04 LTS                                               | Ubuntu 26.04 LTS                                      |
| Backups              | on the server, plus AWS Backup images                          | on the server and in S3, plus AWS Backup images       |
| Reached through      | Cloudflare Tunnel, `turus-staging.berasraja.my.id`             | Cloudflare Tunnel, `turus.berasraja.my.id`            |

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

Staging and production replace Caddy with a Cloudflare Tunnel and open no ports at all:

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

Both servers use the Cloudflare Tunnel: in steps 1 to 3, attach no Elastic IP, open no inbound ports and add no A record. Do [Cloudflare Tunnel](#cloudflare-tunnel) instead. Steps 1 to 3 as written are for running Caddy.

1. **Instance.** In the EC2 console (Jakarta), launch with:
   - **Ubuntu 26.04 LTS**, arm64 for t4g, x86_64 for c5 (supported until April 2031);
   - **no key pair**: shells go through Session Manager;
   - the VPC "AWS New App Server 2027", its public subnet in ap-southeast-3a, and **Auto-assign public IP: Enable**. The subnet doesn't assign one by itself and the VPC has no NAT, so without it the server can't reach ghcr.io, Clerk, the ERP or Cloudflare. The account has no default VPC: always pick the subnet;
   - the disk as gp3 with **Encrypted** ticked (`aws/ebs` key); encryption is not on by default in this account;
   - under Advanced details: **Termination protection** on, **Metadata version** V2 only with hop limit 2, and on t4g **Credit specification** Standard;
   - tags `Name`, `Environment` and `App = Turus`, on the instance and its volume.

   With Caddy instead of the tunnel, attach an Elastic IP.

2. **Security group.** One per server, named after it (`turus-staging`, `turus-production`). AWS rejects names that start with `sg-`. With the tunnel it has **no inbound rules**. With Caddy, open only:
   - 80 and 443 to everyone (Caddy needs 80 for the certificate);
   - no SSH: use Session Manager.
3. **DNS.** With Caddy only: add an A record from `SITE_DOMAIN` to the Elastic IP.
4. **Instance role (IAM).** One role per server, `turus-staging-ec2` and `turus-production-ec2` (IAM → Roles → Create role → AWS service → EC2), with:
   - `AmazonSSMManagedInstanceCore` (for Session Manager);
   - `CloudWatchAgentServerPolicy` (logs for alerts);
   - production only: `s3:PutObject` on the backup bucket prefix, as an inline policy.

   Don't reuse `EC2RoleForSSM`: its old `AmazonEC2RoleforSSM` policy can read and write every S3 bucket in the account.

5. **Software.** Connect with Session Manager (EC2 → instance → Connect → Session Manager). It opens `sh` as `ssm-user`; run `sudo -i` first, because `deploy.sh` and `backup.sh` call `docker` without `sudo`. Install:
   - Docker Engine and the compose plugin, from Docker's apt repository (docs.docker.com/engine/install/ubuntu);
   - production: the AWS CLI (`snap install aws-cli --classic`).

   On t4g.small, add a 2 GB swap file:

   ```sh
   fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
   echo '/swapfile none swap sw 0 0' >> /etc/fstab
   ```

6. **This folder.** Put it at `/opt/turus/deploy`. The repository is public, so a sparse checkout over HTTPS needs no key:

   ```sh
   git clone --depth 1 --filter=blob:none --sparse https://github.com/ICT-Belitang/2027_sortir_app.git /opt/turus
   cd /opt/turus && git sparse-checkout set deploy
   ```

   `git -C /opt/turus pull` brings later changes to this folder.

7. **Registry login.** The images are private. Create a GitHub _classic_ token with only `read:packages` (keep it in the password manager), then:

   ```sh
   docker login ghcr.io -u <github-user>
   ```

   Paste the token at the password prompt.

8. **Settings.** Copy the template and generate the secrets straight into it, so they are never printed:

   ```sh
   cd /opt/turus/deploy
   cp .env.example .env
   chmod 600 .env
   sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|; s|^ERP_CRED_MASTER_KEY=.*|ERP_CRED_MASTER_KEY=$(openssl rand -base64 32)|" .env
   ```

   `POSTGRES_PASSWORD` is letters and digits only, because it goes into a URL. Keep an offline copy of `ERP_CRED_MASTER_KEY` (`grep '^ERP_CRED_MASTER_KEY=' .env`) in the password manager: without it the stored ERP passwords must be entered again. Each server gets its own master key.

   Fill in the rest with `nano .env`. Then check that only the values set later are still empty (`IMAGE_TAG`, `CLERK_WEBHOOK_SIGNING_SECRET`, and `BACKUP_S3_URI` on staging), without printing any secret:

   ```sh
   grep -E '^[A-Z_]+=$' .env | cut -d= -f1
   IMAGE_TAG=sha-1a2b3c4 docker compose config --quiet && echo compose-ok
   ```

   `IMAGE_TAG` is empty until the first deploy, and the compose file requires it, so give it one just for this check. Nothing is written to `.env`.

9. **First deploy.** Use a tag from the Images workflow summary:

   ```sh
   ./deploy.sh sha-1a2b3c4
   ```

   Then add the sites. A new database gets its tables from the migrations but no sites, and Akun ERP lists only sites. Safe to run again:

   ```sh
   docker compose exec api node dist/db/seed.js    # prints: Seeded 4 site(s).
   ```

10. **App setup.** In the app, as admin:
    - enter each site's ERP login (Akun ERP);
    - in the Clerk Dashboard, add the webhook `https://<SITE_DOMAIN>/api/webhooks/clerk` (events user.created, user.updated, user.deleted) and put its signing secret in `.env`. Then run `./deploy.sh <same tag>` so the api picks it up.
11. **Jobs.** Turn on `JOBS_ENABLED=true` only on the one server that should post PRs for that ERP environment, then redeploy the same tag.
12. **Backups.** Set up backups and alerts (below), then run `./restore-test.sh` once.

## Cloudflare Tunnel

`compose.tunnel.yml` adds a `cloudflared` container and leaves Caddy stopped. cloudflared connects out to Cloudflare, and Cloudflare sends the site's hostname (`turus-staging.berasraja.my.id`, `turus.berasraja.my.id`) through that connection to `web`. The server needs no inbound ports, no Elastic IP and no A record, and its IP may change at every start.

**In Cloudflare** (zone `berasraja.my.id`, done once):

1. **Zero Trust → Networks → Tunnels:** a tunnel per server (`turus-staging`, `turus-production`), type Cloudflared. Don't run its install command: Docker runs cloudflared. The token is in the tunnel's install command, after `--token`. Keep it in the password manager; it is the only thing a stranger needs to serve their own site under your hostname.
2. **Public hostname** (also called a published application route) on that tunnel: the site's hostname → service type HTTP, URL `web:8080`. Cloudflare adds the CNAME itself. Use one subdomain level only: the free certificate covers `*.berasraja.my.id`, not `*.*.berasraja.my.id`.
3. **SSL/TLS → Edge Certificates:** Always Use HTTPS on, Minimum TLS 1.2, HSTS on with max-age 12 months and no includeSubDomains. This replaces Caddy's HSTS header.
4. No Cloudflare Access: the site is public, and both Clerk instances are **Invite-only**, so only invited users can sign in.

**On the server**, in step 8, set in `.env` (staging shown; production uses `turus.berasraja.my.id` and its own tunnel's token):

```
SITE_DOMAIN=turus-staging.berasraja.my.id
COMPOSE_FILE=compose.yml:compose.tunnel.yml
TUNNEL_TOKEN=<token>
```

Leave `ACME_EMAIL` as copied: Caddy does not run, but the compose file still requires a value. Then deploy as usual. In the dashboard the tunnel turns **Healthy**, and `deploy.sh` checks `https://<SITE_DOMAIN>/health/ready` through Cloudflare. Until the server connects, the hostname shows Cloudflare error 1033.

The security group needs **no inbound rules**: use Session Manager for a shell. Outbound stays open (cloudflared uses port 7844 and 443, plus ghcr.io, Clerk and the ERP).

**The ERP sees a changing IP.** Without an Elastic IP, the address the server uses to call `ERP_BASE_URL` changes when the instance is stopped and started. If the ERP only accepts known IPs, attach an Elastic IP anyway (for outbound only; still no inbound rules) and give the ERP that address.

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
- Production: set `BACKUP_S3_URI` to a private bucket in ap-southeast-3 with default encryption and a 30-day lifecycle rule.
- Whole-server images: the account's AWS Backup plan already images every EC2 instance in Jakarta every 4 hours and keeps them 7 days, staging included. No Data Lifecycle Manager policy is needed.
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

Run the OWASP ZAP baseline scan from GitHub: **Actions → ZAP baseline → Run workflow**, with the
server's address as target (staging is the default). The findings are on the run's summary page;
decisions about known findings live in [`.zap/rules.tsv`](../.zap/rules.tsv). From a PC with Docker
the same scan is:

```sh
docker run --rm -t ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://<SITE_DOMAIN>
```

It looks without attacking, so it is safe on production too, and during UAT. Expect no FAIL lines.

Two WARN lines are known and accepted:

- `style-src 'unsafe-inline'` in the CSP: Clerk styles its forms at runtime and needs it;
- the CSP allowing `*.protect.clerk.com`: Clerk's bot protection.

After the scan, also check:

- [SSL Labs](https://www.ssllabs.com/ssltest/): aim for grade A;
- [Mozilla Observatory](https://developer.mozilla.org/en-US/observatory): aim for grade A or better.

Both are free websites; enter the server's address.

## Querying the database (pgAdmin, DBeaver)

The database has no open port. From a PC, reach it through a Session Manager port
forward, which finds the server by its Name tag, so it keeps working when the server's IP
changes:

```
pgAdmin/DBeaver -> localhost:15432 == Session Manager ==> server 127.0.0.1:5432 -> db
```

`compose.yml` publishes the database on the server's loopback only (`127.0.0.1:5432`).
Nothing outside the server can reach it, and the security group still has no inbound
rules.

**Once per server**, make the read-only user `report`. It prints the password once:

```sh
cd /opt/turus/deploy && ./db-report-user.sh
```

`report` can read every table in `public`, including tables added later. It can't change
anything, and its queries stop after 60 s. Don't use `sortirapp` in a GUI tool: it owns
the database, and one wrong click can change or delete data.

**Once per PC:** install the AWS CLI and the
[Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html).
The AWS user needs `ec2:DescribeInstances` and `ssm:StartSession` on the document
`AWS-StartPortForwardingSession`. A read-only CLI user does not have `ssm:StartSession`.

**Each time**, run this in PowerShell from this folder, and leave the window open while
you work:

```powershell
.\db-tunnel.ps1                          # staging
.\db-tunnel.ps1 -Environment production  # production
```

Then connect with host `localhost`, port `15432`, database `sortirapp`, user `report`, and
SSL mode `disable`. The tunnel itself is already encrypted. Close the window, or press
Ctrl+C, to end the tunnel.

## Everyday commands

```sh
docker compose ps                        # what runs, and health
docker compose logs -f --tail 100 api    # api and job logs (JSON)
docker compose exec db psql -U sortirapp sortirapp
docker compose restart api
```
