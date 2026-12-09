# Moving Turus off AppServer

AppServer (c5.2xlarge, CentOS 7.9, no OS security updates since June 2024) is being
retired app by app. Turus goes first. This plan covers Turus only.

## Why the dates matter

| Commitment                              | Ends        | Effect                                                                                 |
| --------------------------------------- | ----------- | -------------------------------------------------------------------------------------- |
| c5.large Reserved Instance              | 13 Dec 2026 | ¼ of AppServer becomes on-demand                                                       |
| c5.xlarge Reserved Instance             | 7 May 2027  | ¾ of AppServer becomes on-demand: AppServer should be stopped or downsized before this |
| c5 EC2 Instance Savings Plan ($0.042/h) | 3 Aug 2029  | applies only to c5 instances in Jakarta: the new Turus server uses it                  |

Target after the move: Turus on a c5.large (covered by the Savings Plan) and AppServer
downsized to c5.xlarge (covered by its Reserved Instance) until the other apps leave.

## What moves, and what doesn't

Turus v2 is a rebuild with its own PostgreSQL database. **No data is copied** from the old
Turus. Old records stay in the old database and in the ERP.

The old Turus (nginx site `/var/www/html/sortirapp` and a Node backend, about 120 MB, on
`sortirapps.berasraja.com` and `sortirapps.sep-food.com`) keeps running on AppServer until
the last site has switched to v2. Sites switch one at a time (ICT-20), so for a while both
run side by side.

## Servers

|         | Production                                                        | Staging                         |
| ------- | ----------------------------------------------------------------- | ------------------------------- |
| Type    | c5.large (2 vCPU, 4 GB, x86_64)                                   | t4g.small (2 vCPU, 2 GB, arm64) |
| OS      | Ubuntu 26.04 LTS                                                  | same as production              |
| Disk    | 30 GB gp3, **encrypted**                                          | 20 GB gp3, encrypted            |
| Network | Cloudflare Tunnel; security group with no inbound rules           | same                            |
| Access  | own IAM role with SSM (Session Manager), no key pair, no SSH port | same                            |
| Backups | `backup.sh` daily, copy to S3; AWS Backup images every 4 h        | `backup.sh` daily; AWS Backup   |

Both run the same images (`ghcr.io/ict-belitang/turus-{api,web}`, multi-arch). Setup and
deploy follow [README.md](README.md).

## Hostnames

v2 needs **new** hostnames, because `sortirapps.*` still serve the old app during the
switch:

- production: `turus.berasraja.my.id`;
- staging: `turus-staging.berasraja.my.id`.

After the last site has switched, `sortirapps.*` point to the new server and redirect to
the v2 hostname, so old bookmarks keep working.

## Steps

### 1. Servers and staging (ICT-17)

1. Launch the staging and production instances as above, following README.md steps 1 to 5.
2. Create a Cloudflare Tunnel per server with its public hostname; Cloudflare adds the DNS
   records itself.
3. On each server: install Docker, copy `deploy/`, fill `.env`, run `./deploy.sh <tag>`.
4. Staging: Clerk development instance, ERP `https://stagingbpr.berasraja.com/`.
5. Security checks on staging (ICT-18): ZAP baseline, SSL Labs, Mozilla Observatory.
6. Run a restore test (`restore-test.sh`) once.

### 2. UAT on staging (ICT-19)

Operators and admins test with the staging ERP. Fix what comes up, redeploy.

### 3. Production and first site (ICT-20)

1. Production `.env`: Clerk production instance, production ERP URL, new `ERP_CRED_MASTER_KEY`
   (keep an offline copy).
2. Deploy, then set up BPR 1 users.
3. Cutover for BPR 1 as in ICT-20: stop new records for org `1000003` in the old app, let
   its jobs finish, turn its jobs off for that site, switch the bookmarks on the weighbridge PCs.
4. Watch ERP posting daily for the first week.

### 4. Remaining sites

BPR 2, BPR 3 and BPR 15, one at a time, same steps as BPR 1.

### 5. Retire the old Turus on AppServer

About a week after the last site has switched:

1. Final backup of the old Turus database and code folder; keep it.
2. Stop the old Node backend and remove the two `sortirapps.*` nginx sites on AppServer.
3. Point `sortirapps.*` DNS to the new server; Caddy redirects them to the v2 hostname.
4. Close the ports on AppServer's security group that only the old Turus used.

### 6. Downsize AppServer to c5.xlarge

Only after AppServer uses less than about 6.5 GB of memory (it uses about 10 GB; Turus frees
only about 120 MB). That needs the `delivery-api` memory fix or one large app moved off
first. Then: snapshot, stop, change the type to c5.xlarge, start, outside working hours.

## Open points

- Final hostnames for production and staging.
- OS image for the new servers.
- Which database the old Turus uses (needed for the final backup in step 5).
- Who owns the AppServer changes in steps 5 and 6.
