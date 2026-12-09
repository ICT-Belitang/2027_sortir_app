# Turus Sortir v2

Rebuild of the legacy Turus/Sortir intake app (sack tally for gabah/beras). Operators at
the weighbridge count sacks per grade, and the result is posted to iDempiere as a
Purchase Requisition. Linear project: **Turus Sortir App v2 (P-ICT-1)**.

| Path               | What                                                     |
| ------------------ | -------------------------------------------------------- |
| `apps/api`         | Fastify 5 + TypeScript API, Drizzle ORM, PostgreSQL 18   |
| `apps/web`         | React 19 + Vite web app (shell only; screens in ICT-14+) |
| `apps/api/drizzle` | SQL migrations (generated + custom)                      |

## Requirements

- Node.js 26 (`.nvmrc`) and pnpm 12: `npm install -g pnpm@12.25.1`
  (Node 25+ no longer ships Corepack, so `corepack enable` does not work)
- PostgreSQL **18+** (the schema uses `uuidv7()`)
- Docker Desktop, only for the `docker compose` route

## Option A: run against the PostgreSQL on this PC (`sortirapp`)

```powershell
copy .env.example .env
# edit .env: DATABASE_URL=postgres://sortirapp:<password>@localhost:5432/sortirapp
pnpm install
pnpm db:migrate     # apply migrations (safe to re-run)
pnpm db:seed        # sites BPR 1, 2, 3, 15 (safe to re-run)
pnpm dev            # api on :3000, web on :5173
```

The `sortirapp` user must own the `sortirapp` database (or have `CREATE` on it), because
migrations create tables, types and the `drizzle` schema for migration history.

## Option B: everything in Docker

```powershell
copy .env.example .env   # set POSTGRES_PASSWORD
docker compose up --build
```

Web: <http://localhost:8080>. API: <http://localhost:3000/health/ready>. The compose
database is on host port `5433` so it does not clash with a local PostgreSQL on `5432`.
The api container applies migrations on start.

## Everyday commands

| Command                              | Does                                                      |
| ------------------------------------ | --------------------------------------------------------- |
| `pnpm lint`                          | ESLint                                                    |
| `pnpm format`                        | Prettier                                                  |
| `pnpm typecheck`                     | `tsc` in every app                                        |
| `pnpm test`                          | Vitest. DB tests run only when `TEST_DATABASE_URL` is set |
| `pnpm db:generate`                   | New migration from changes in `apps/api/src/db/schema.ts` |
| `pnpm db:migrate`                    | Apply pending migrations                                  |
| `pnpm --filter @turus/api db:studio` | Drizzle Studio                                            |

Run the DB tests against a database you can write to (they clean up after themselves):

```powershell
$env:TEST_DATABASE_URL="postgres://sortirapp:<password>@localhost:5432/sortirapp"; pnpm test
```

## Database schema (ICT-8)

All primary keys are `uuid DEFAULT uuidv7()`, weights are `numeric(12,2)` and timestamps
are `timestamptz`. ERP ids (`*_ID` in iDempiere) are integer columns next to a name
snapshot taken at save time.

| Table                    | Purpose                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `sites`                  | Site code, name, ERP `AD_Org_ID` (BPR 1 = `1000003`), active flag                                               |
| `app_users`              | Mirror of Clerk users: Clerk id, NIK, name, role (`admin`/`operator`), home site                                |
| `erp_accounts`           | iDempiere login per site + environment, password AES-256-GCM encrypted (ICT-24)                                 |
| `turus_header`           | One tally per nota timbang: delivery, kg per sack, totals, netto, selisih, zak tolak, status, `ready_at`, PR no |
| `turus_detail`           | Lines: product, parent product, sacks, kg per sack, `weight_kg` (generated)                                     |
| `erp_outbox`             | One row per turus to post as a PR: status, attempts, lock, last error, PR no                                    |
| `product_category_cache` | ERP product → category, `is_gabah` generated from the category name                                             |
| `audit_log`              | Who did what; append-only (trigger blocks UPDATE/DELETE)                                                        |
| `turus_code_counter`     | Daily counter behind `next_turus_code()`                                                                        |

Rules enforced by the database:

- **One active turus per nota** (ICT-23): unique index on `turus_header(site_id, nota_id) WHERE status <> 'cancelled'`.
  Two operators saving the same nota at once: one succeeds, the other gets a unique violation (map to 409).
- `turus_header.code` is `TRS-YYYYMMDD-nnnn`, numbered per day in Asia/Jakarta time.
- `kg_per_sack > 0` on header and lines, `sack_count > 0` on lines, no negative totals or zak tolak.
- A turus with a PR number can't be cancelled; `posted` needs a PR number; `ready` needs `ready_at`.
- `erp_outbox.turus_id` is unique: at most one PR per turus.
- `updated_at` is set by trigger on every update.

Turus status flow: `waiting` (saved, weighing not done) → `ready` (weighing done, queued in
`erp_outbox`) → `posted` (PR created). `cancelled` is allowed only before posting, and only by an admin (decided 2026-12-09).

Migrations:

- `0000_turus_code_fn.sql`: custom. Checks PostgreSQL ≥ 18, creates `next_turus_code()`.
- `0001_init_schema.sql`: generated by drizzle-kit from `schema.ts`.
- `0002_db_guards.sql`: custom. `audit_log` append-only, `updated_at` triggers.
- `0003_outbox_needs_check.sql`: outbox status `needs_check` (PR may exist; check before resending).
- `0004_drop_terminals.sql`: terminals removed (2026-12-09). A terminal was a label the
  operator picked, not tied to a PC, so a turus now records only its user and site.

The seed (`apps/api/src/db/seeding.ts`) creates the sites BPR 1, 2, 3 and 15.

## Login and roles (ICT-9)

Login is Clerk (application "Sortir APP"). Sign-up is turned off (restricted mode): an admin
creates each user in the Clerk Dashboard (Users → Create user) with a **username and
password** (at least 8 characters). There is no email and no MFA, so Clerk's "device trust"
(a code on new devices) is also off.

Each user's Clerk **public metadata** holds:

```json
{ "role": "operator", "site": "BPR1", "nik": "1234567890" }
```

- `role` is `operator` or `admin`. Roles are hierarchical: an admin can do everything an
  operator can. Code checks `hasRole(user, 'operator')`, never `role === 'operator'`.
- `site` is a `sites.code`. A user without a valid `role` can sign in but gets 403 everywhere.
- The session token carries `role` and `site` as custom claims (Clerk → Sessions →
  Customize session token), so a role change applies within about a minute.

API rules (`apps/api/src/routes/api.ts`): every `/api/*` route needs a session (401 without),
and at least `operator` (403 otherwise). Admin-only routes set `config: { minRole: 'admin' }`.
Without Clerk keys every `/api` route answers 503.

`app_users` mirrors Clerk users through the webhook `POST /api/webhooks/clerk` (events
`user.created`, `user.updated`, `user.deleted`; set `CLERK_WEBHOOK_SIGNING_SECRET`). Webhooks
can't reach a dev PC, so a user is also mirrored on their first `/api/me` call.

## Servers: staging and production (ICT-17)

GitHub Actions builds the images after CI passes on `main`, and each server pulls a tagged image. See [deploy/README.md](deploy/README.md) for server setup, deploy and rollback, backups and alerts.

## Secrets

`.env` is git-ignored. Never commit real passwords, Clerk keys or `ERP_CRED_MASTER_KEY`.
On servers keep `.env` readable only by the service user (`chmod 600`).
