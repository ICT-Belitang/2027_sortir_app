/**
 * Admin endpoints (ICT-13) against a real database, with fake Clerk.
 * Needs TEST_DATABASE_URL; skipped when it is not set.
 */
import { randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ClerkUserFields } from '../src/auth/user-sync.js';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/run-migrations.js';
import { appUsers, auditLog, erpOutbox, sites, turusHeader } from '../src/db/schema.js';
import { loadEnv } from '../src/env.js';
import { bearer, fakeAuth, session } from './fake-auth.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('admin API (ICT-13)', () => {
  let db: Db;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const tag = `A${randomInt(1e6, 9e6)}`;
  const ids = { site: '', site2: '', admin: '', op: '', target: '', ghost: '' };
  const clerk = {
    admin: `user_ad_${tag}`,
    op: `user_op_${tag}`,
    target: `user_tg_${tag}`,
    ghost: `user_gh_${tag}`, // in app_users but not in (fake) Clerk
  };
  const outbox: Record<string, string> = {};
  const clerkUser = (id: string, meta: Record<string, unknown>): ClerkUserFields => ({
    id,
    firstName: 'Target',
    lastName: tag,
    username: null,
    email: null,
    publicMetadata: meta,
    banned: false,
    locked: false,
  });
  const clerkUsers: Record<string, ClerkUserFields> = {
    [`user_tg_${tag}`]: clerkUser(`user_tg_${tag}`, {
      role: 'operator',
      site: tag,
      nik: `NIK-${tag}`,
    }),
  };

  const req = (method: 'GET' | 'POST' | 'PATCH', path: string, who: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1/admin${path}`,
      headers: bearer(who),
      ...(payload && { payload }),
    });

  async function turusWithOutbox(
    n: number,
    status: 'pending' | 'posted' | 'failed' | 'needs_check' | 'dead',
    opts: { turusStatus?: 'ready' | 'posted' | 'cancelled'; siteId?: string } = {},
  ) {
    const turusStatus = opts.turusStatus ?? (status === 'posted' ? 'posted' : 'ready');
    const now = new Date();
    const [h] = await db
      .insert(turusHeader)
      .values({
        siteId: opts.siteId ?? ids.site,
        createdBy: ids.op,
        notaId: 700000 + n,
        notaNo: `N${n}-${tag}`,
        supplierId: 5001,
        supplierName: 'Supplier Test',
        warehouseId: 3001,
        warehouseName: 'Gudang Test',
        kgPerSack: '50',
        totalSacks: 20,
        totalKg: '1000',
        nettoKg: '990',
        selisihKg: '10',
        status: turusStatus,
        readyAt: now,
        ...(turusStatus === 'posted' && { prNo: `PR.T.${n}`, postedAt: now }),
        ...(turusStatus === 'cancelled' && { cancelledAt: now, cancelReason: 'test' }),
      })
      .returning();
    const [o] = await db
      .insert(erpOutbox)
      .values({
        turusId: h!.id,
        siteId: h!.siteId,
        status,
        attempts: status === 'dead' ? 5 : 1,
        payload: { lines: [{ qtyKg: 990 }] },
        lastError: status === 'posted' ? null : `error ${n}`,
        lastErrorAt: now,
        ...(status === 'posted' && { prNo: `PR.T.${n}`, postedAt: now }),
      })
      .returning();
    return { turus: h!, outboxId: o!.id };
  }

  beforeAll(async () => {
    await runMigrations(url!);
    ({ db, pool } = createDb(url!, 6));
    const [s1, s2] = await db
      .insert(sites)
      .values([
        { code: tag, name: `Admin ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) },
        { code: `${tag}B`, name: `Admin B ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) },
      ])
      .returning({ id: sites.id });
    ids.site = s1!.id;
    ids.site2 = s2!.id;
    const users = await db
      .insert(appUsers)
      .values([
        { clerkUserId: clerk.admin, name: 'Admin', role: 'admin', homeSiteId: ids.site },
        { clerkUserId: clerk.op, name: 'Operator', role: 'operator', homeSiteId: ids.site },
        { clerkUserId: clerk.target, name: 'Target', role: 'operator', homeSiteId: ids.site },
        { clerkUserId: clerk.ghost, name: 'Ghost', role: 'operator' },
      ])
      .returning({ id: appUsers.id });
    const [a, o, t, g] = users.map((u) => u.id);
    Object.assign(ids, { admin: a!, op: o!, target: t!, ghost: g! });

    outbox.pending = (await turusWithOutbox(1, 'pending')).outboxId;
    outbox.posted = (await turusWithOutbox(2, 'posted')).outboxId;
    outbox.failed = (await turusWithOutbox(3, 'failed')).outboxId;
    outbox.needsCheck = (await turusWithOutbox(4, 'needs_check')).outboxId;
    outbox.dead = (await turusWithOutbox(5, 'dead')).outboxId;
    outbox.deadCancelled = (
      await turusWithOutbox(6, 'dead', { turusStatus: 'cancelled', siteId: ids.site2 })
    ).outboxId;

    const auth = fakeAuth(
      {
        [clerk.admin]: session(clerk.admin, 'admin', { siteCode: tag }),
        [clerk.op]: session(clerk.op, 'operator', { siteCode: tag }),
      },
      clerkUsers,
    );
    const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: url });
    app = await buildApp({ env, pool, db, auth, erpClient: null });
  });

  afterAll(async () => {
    if (!db) return;
    const siteIds = [ids.site, ids.site2].filter(Boolean);
    const headers = await db
      .select({ id: turusHeader.id })
      .from(turusHeader)
      .where(inArray(turusHeader.siteId, siteIds));
    if (headers.length) {
      const hIds = headers.map((h) => h.id);
      await db.delete(erpOutbox).where(inArray(erpOutbox.turusId, hIds));
      await db.delete(turusHeader).where(inArray(turusHeader.id, hIds));
    }
    await db
      .update(appUsers)
      .set({ isActive: false, homeSiteId: null, nik: null })
      .where(inArray(appUsers.clerkUserId, Object.values(clerk)));
    await db.update(sites).set({ isActive: false }).where(inArray(sites.id, siteIds));
    await pool.end();
  });

  it('an operator gets 403 on every admin endpoint', async () => {
    const calls = [
      req('GET', '/erp-sync', clerk.op),
      req('GET', `/erp-sync/${outbox.dead}`, clerk.op),
      req('POST', `/erp-sync/${outbox.dead}/retry`, clerk.op, { reason: 'coba' }),
      req('GET', '/users', clerk.op),
      req('PATCH', `/users/${ids.target}`, clerk.op, { role: 'admin' }),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'Forbidden', code: 'forbidden' });
    }
  });

  describe('ERP sync monitor', () => {
    it('counts rows per status and lists them, filtered by site and status', async () => {
      const all = await req('GET', `/erp-sync?site=${tag}`, clerk.admin);
      expect(all.statusCode).toBe(200);
      expect(all.json().counts).toEqual({
        waiting: 0,
        pending: 1,
        processing: 0,
        posted: 1,
        failed: 1,
        needs_check: 1,
        dead: 1,
      });
      expect(all.json().rows).toHaveLength(5);

      const dead = await req('GET', `/erp-sync?site=${tag}&status=dead`, clerk.admin);
      expect(dead.json().rows).toEqual([
        expect.objectContaining({
          id: outbox.dead,
          status: 'dead',
          attempts: 5,
          lastError: 'error 5',
          notaNo: `N5-${tag}`,
          siteCode: tag,
          turusCode: expect.stringMatching(/^TRS-/),
        }),
      ]);
      // The list leaves the payload out; the detail has it.
      expect(dead.json().rows[0]).not.toHaveProperty('payload');
    });

    it('rejects an unknown site or status', async () => {
      expect((await req('GET', '/erp-sync?site=NOPE', clerk.admin)).statusCode).toBe(404);
      const bad = await req('GET', '/erp-sync?status=lost', clerk.admin);
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ code: 'invalid_request', fields: ['status'] });
    });

    it('shows one row with its last error and the data sent', async () => {
      const res = await req('GET', `/erp-sync/${outbox.failed}`, clerk.admin);
      expect(res.json().row).toMatchObject({
        status: 'failed',
        lastError: 'error 3',
        payload: { lines: [{ qtyKg: 990 }] },
      });
      const missing = await req('GET', `/erp-sync/${crypto.randomUUID()}`, clerk.admin);
      expect(missing.statusCode).toBe(404);
    });
  });

  describe('retry', () => {
    it('puts a dead row back in the queue with fresh attempts, and audits it', async () => {
      const res = await req('POST', `/erp-sync/${outbox.dead}/retry`, clerk.admin, {
        reason: 'Periode Desember sudah dibuka',
      });
      expect(res.statusCode).toBe(200);
      const [row] = await db.select().from(erpOutbox).where(eq(erpOutbox.id, outbox.dead!));
      expect(row).toMatchObject({ status: 'pending', attempts: 0, lastError: 'error 5' });
      expect(row!.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());

      const [audit] = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, 'erp_outbox.retry'), eq(auditLog.actorUserId, ids.admin)));
      expect(audit).toMatchObject({ entityType: 'turus', siteId: ids.site });
      expect(audit!.changes).toMatchObject({
        status: { from: 'dead', to: 'pending' },
        reason: 'Periode Desember sudah dibuka',
      });
    });

    it('also retries failed and needs_check rows', async () => {
      for (const id of [outbox.failed, outbox.needsCheck]) {
        const res = await req('POST', `/erp-sync/${id}/retry`, clerk.admin, { reason: 'cek ERP' });
        expect(res.json().row.status).toBe('pending');
      }
    });

    it('refuses rows that are posted, queued, or whose turus is not ready', async () => {
      for (const id of [outbox.posted, outbox.pending, outbox.deadCancelled]) {
        const res = await req('POST', `/erp-sync/${id}/retry`, clerk.admin, { reason: 'coba' });
        expect(res.statusCode).toBe(409);
        expect(res.json().code).toBe('not_retryable');
      }
      const noReason = await req('POST', `/erp-sync/${outbox.pending}/retry`, clerk.admin, {});
      expect(noReason.statusCode).toBe(400);
    });
  });

  describe('users', () => {
    it('lists users with role and site', async () => {
      const res = await req('GET', '/users', clerk.admin);
      const target = res.json().users.find((u: { id: string }) => u.id === ids.target);
      expect(target).toMatchObject({ role: 'operator', siteCode: tag, isActive: true });
    });

    it('changes role and site in Clerk, mirrors it, and audits it', async () => {
      const res = await req('PATCH', `/users/${ids.target}`, clerk.admin, {
        role: 'admin',
        siteCode: `${tag}B`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toMatchObject({ role: 'admin', siteCode: `${tag}B` });
      // Clerk got it; other metadata stays.
      expect(clerkUsers[clerk.target]!.publicMetadata).toEqual({
        role: 'admin',
        site: `${tag}B`,
        nik: `NIK-${tag}`,
      });
      const [audit] = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, 'user.access'), eq(auditLog.entityId, clerk.target)));
      expect(audit!.changes).toEqual({
        role: { from: 'operator', to: 'admin' },
        site: { from: tag, to: `${tag}B` },
      });

      // Taking the site away.
      const none = await req('PATCH', `/users/${ids.target}`, clerk.admin, { siteCode: null });
      expect(none.json().user).toMatchObject({ role: 'admin', siteCode: null });
    });

    it('refuses bad input, unknown sites and demoting yourself', async () => {
      const empty = await req('PATCH', `/users/${ids.target}`, clerk.admin, {});
      expect(empty.statusCode).toBe(400);
      const badRole = await req('PATCH', `/users/${ids.target}`, clerk.admin, { role: 'root' });
      expect(badRole.statusCode).toBe(400);
      const site = await req('PATCH', `/users/${ids.target}`, clerk.admin, { siteCode: 'NOPE' });
      expect(site.statusCode).toBe(404);
      const self = await req('PATCH', `/users/${ids.admin}`, clerk.admin, { role: 'operator' });
      expect(self.statusCode).toBe(409);
      expect(self.json().code).toBe('cannot_demote_self');
      const unknown = await req('PATCH', `/users/${crypto.randomUUID()}`, clerk.admin, {
        role: 'admin',
      });
      expect(unknown.statusCode).toBe(404);
    });

    it('answers 502 when Clerk refuses, and changes nothing', async () => {
      const res = await req('PATCH', `/users/${ids.ghost}`, clerk.admin, { role: 'admin' });
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({
        error: 'Clerk menolak perubahan; coba lagi',
        code: 'clerk_error',
      });
      const [ghost] = await db.select().from(appUsers).where(eq(appUsers.id, ids.ghost));
      expect(ghost!.role).toBe('operator');
    });
  });
});
