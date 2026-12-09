# BPR 1 go-live plan (ICT-20)

BPR 1 (ERP org `1000003`, ERP user TurusBPR1) moves from the old Turus on AppServer to Turus v2
on its own production server. **Deadline: 1 Jan 2027.** Other sites follow later (ICT-21).

Server setup follows [README.md](README.md); the wider AppServer plan is in
[appserver-migration.md](appserver-migration.md). This page covers the order of work, the
cutover day and the rollback.

## Timeline

| When                    | What                                                         | Needs UAT done? |
| ----------------------- | ------------------------------------------------------------ | --------------- |
| 9–18 Dec                | UAT on staging (ICT-19)                                      | —               |
| from 9 Dec, during UAT  | **A. Production server**, **B. Accounts**, **C. Checks**     | no              |
| after UAT sign-off      | **D. Final deploy and site setup** (the tag that passed UAT) | yes             |
| cutover day (to decide) | **E. Cutover**                                               | yes             |
| cutover day + 7 days    | **F. First week**                                            | yes             |

Parts A to C don't depend on what UAT finds, so they run while UAT runs. A bug found in UAT
only changes which image tag is deployed in D.

## A. Production server (during UAT)

Follow README.md "One-time server setup", with these values:

- [ ] EC2 **c5.large**, x86_64, Ubuntu 26.04 LTS, 30 GB gp3 encrypted, in VPC
      "AWS New App Server 2027", subnet 3a, auto-assign public IP on, no key pair,
      termination protection on, IMDSv2 only. Tags `Name=turus-production`,
      `Environment=Production`, `App=Turus`. The c5 Savings Plan covers it.
- [ ] Security group `turus-production` with **no inbound rules**.
- [ ] Role `turus-production-ec2`: `AmazonSSMManagedInstanceCore`,
      `CloudWatchAgentServerPolicy`, and `s3:PutObject` on the backup bucket prefix.
- [ ] S3 bucket for backups in ap-southeast-3: private, default encryption, 30-day
      lifecycle rule. Set `BACKUP_S3_URI`.
- [ ] Cloudflare: tunnel `turus-production`, public hostname `turus.berasraja.my.id` →
      `web:8080`. Token in the password manager.
- [ ] Docker, `/opt/turus/deploy`, registry login, `.env` (new `POSTGRES_PASSWORD` and new
      `ERP_CRED_MASTER_KEY`; offline copy of the key in the password manager).
- [ ] `JOBS_ENABLED=false` for now. It is turned on only at cutover (E3).
- [ ] CloudWatch logs (`AWS_LOG_GROUP=/turus/production`), the `erp_posting` alarm and
      StatusCheckFailed, emailing the IT team (README.md "Alerts").
- [ ] Nightly `backup.sh` cron, then `./restore-test.sh` once.

## B. Accounts (during UAT)

- [ ] **Clerk production instance**: create it, set it to **Invite-only**, add the DNS
      records Clerk asks for on `berasraja.my.id`, and wait until Clerk shows them as
      verified. Put `pk_live_` / `sk_live_` in `.env`. The site's CSP follows the key by
      itself (`docker/web-config.sh`).
- [ ] Clerk webhook `https://turus.berasraja.my.id/api/webhooks/clerk` (user.created,
      user.updated, user.deleted); its signing secret goes in `.env`.
- [ ] Production ERP: `ERP_ENVIRONMENT=production` and the production `ERP_BASE_URL`.
- [ ] ERP login **TurusBPR1** on production works, and can see org `1000003`.
- [ ] If the production ERP only accepts known IPs: attach an Elastic IP to the server
      (outbound only) and give the ERP team that address.

## C. Checks on production before go-live (during UAT)

- [ ] `ERP_PR_USER_ID` (1000006), `ERP_PR_DOCTYPE_ID` (1000088) and
      `ERP_PR_PRICELIST_ID` (1000005) are the right ids **in the production ERP**. They
      were checked on staging only. A wrong id makes every PR fail or land wrong.
- [ ] Deploy the current `main` tag with jobs off, then add the sites:
      `docker compose exec api node dist/db/seed.js`. As admin: enter the BPR 1 ERP login
      (Akun ERP) and press **Tes login**. Open Sortir as an operator and check that BPR 1's
      notas, suppliers, warehouses and grades load from the production ERP. Save nothing.
- [ ] Security scan on production: Actions → ZAP baseline with target
      `https://turus.berasraja.my.id`; SSL Labs and Mozilla Observatory grade A.

## D. Final deploy and site setup (after UAT sign-off)

- [ ] Deploy the tag that passed UAT: `./deploy.sh sha-<commit>`.
- [ ] Invite the BPR 1 operators and admins in Clerk production. Set each user's role and
      site (BPR1) in **Pengguna**.
- [ ] Short training for the operators: sign in, Sortir, Riwayat. Only admins cancel a
      turus (decided 2026-12-09): an operator who saved a wrong turus asks an admin.
      Hand out the new address.

## E. Cutover day

Pick a normal working day with low intake, with someone from IT on site or on call all day.
Times below are examples.

1. **Before work starts (about 07:00).** Check that production is healthy
   (`/health/ready`) and that the ERP Sync screen is empty.
2. **Stop new turus in the old app for BPR 1.** Close the old app on the BPR 1 weighbridge PCs
   and remove its bookmark. From now on, every new turus at BPR 1 goes into v2. Notas that
   were sorted in the old app still appear in v2's list until the ERP has their PR. They
   must not be sorted again. If one is, v2 does not make a second PR: before sending, the
   job finds the PR already in the ERP and links to it.
3. **Turn on v2 jobs.** In production `.env`, set `JOBS_ENABLED=true` and run
   `./deploy.sh <same tag>`. Production is the only server that posts PRs to the
   production ERP. Staging posts only to the staging ERP, so the two never clash.
4. **Let the old app's jobs finish BPR 1's open records,** then turn the old jobs off for
   org `1000003`, so nothing gets posted twice. _How this is done on the old messagingserver
   is still to be confirmed (see Open points)._
5. **Set the new bookmark** `https://turus.berasraja.my.id` on every BPR 1 weighbridge PC.
6. **First turus.** An operator saves the first real turus. Check on the **ERP Sync**
   screen that its PR is created, and check the PR in the ERP: lines, quantities and
   warehouse.

## F. First week

- Every day: ERP Sync screen. Rows that are **dead** or **needs check** get looked at the
  same day (**Kirim ulang** after the cause is fixed).
- Every day: compare the number of turus in v2 with the number of PRs in the ERP for org
  `1000003`.
- Answer the `erp_posting` alarm emails.
- After 7 quiet days: close ICT-20 and plan the next site (ICT-21).

## Rollback

Use this if v2 can't take intake at BPR 1 and a quick fix isn't possible.

1. On the ERP Sync screen, wait until nothing is waiting or posting.
2. Turn off v2 jobs: `JOBS_ENABLED=false` in production `.env`, then
   `./deploy.sh <same tag>`. While BPR 1 is the only site on v2, this switch covers it
   alone. Once more sites are on v2 (ICT-21), a per-site switch is needed instead.
3. Turn the old app's jobs back on for org `1000003`, and put the old bookmark back.
4. A turus that was saved in v2 but has no PR yet: an admin cancels it in v2 (**Batalkan**), then
   enter it again in the old app. A turus that already has a PR stays as it is.
5. Write down what went wrong on ICT-20 before trying again.

A broken deploy (rather than a broken cutover) only needs `./deploy.sh --rollback`.

## Open points

- [ ] **Cutover date.** It must be before 1 Jan, avoiding 24–25 Dec and 31 Dec. Proposal:
      Tue 22 Dec if UAT signs off by 18 Dec, otherwise Mon 28 Dec. To decide with the
      BPR 1 site lead.
- [ ] **Old app, step E4:** how to stop the messagingserver jobs (and new records) for org
      `1000003` alone, without stopping the other sites still on the old app. Needs whoever
      maintains the old Turus on AppServer.
- [ ] **Old-app records still open at cutover:** how many, and who checks that each one got
      its PR.
- [ ] Who is on call on cutover day and during the first week.
- [ ] c5.large Reserved Instance ending 13 Dec (ICT-52): the new production server uses the
      c5 Savings Plan, so it does not depend on that decision.
