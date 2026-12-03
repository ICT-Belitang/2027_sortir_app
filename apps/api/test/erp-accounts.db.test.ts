/**
 * Per-site ERP accounts (ICT-24) against a real database, with a fake ERP.
 * Needs TEST_DATABASE_URL; skipped when it is not set.
 *
 * audit_log is append-only, so a site with audit rows cannot be deleted (the FK's
 * SET NULL is an update). The test sites are deactivated instead of removed.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/run-migrations.js';
import { auditLog, erpAccounts, sites } from '../src/db/schema.js';
import { ErpAccountMissingError, loginForSite } from '../src/erp/accounts.js';
import type { ErpClient } from '../src/erp/client.js';
import { ErpError } from '../src/erp/errors.js';
import { loadEnv } from '../src/env.js';
import { bearer, fakeAuth, session } from './fake-auth.js';

const url = process.env.TEST_DATABASE_URL;

/** Accepts only user "erp_<tag>" with password GOOD; returns one warehouse of the org. */
function fakeErp(tag: string, good: string): ErpClient & { calls: number } {
  const erp = {
    calls: 0,
    async query(login, serviceType, filters) {
      erp.calls++;
      if (login.user !== `erp_${tag}` || login.password !== good) {
        throw new ErpError('ERP login failed: Error login - User invalid', 'login', false);
      }
      expect(serviceType).toBe('getWarehouses');
      return [
        {
          M_Warehouse_ID: '1000100',
          Name: 'Gudang A',
          Value: 'GA',
          AD_Org_ID: String(filters!.AD_Org_ID),
        },
      ];
    },
    async composite() {
      throw new Error('no writes in this test');
    },
  } satisfies ErpClient & { calls: number };
  return erp;
}

describe.skipIf(!url)('ERP accounts per site (admin API)', () => {
  let db: Db;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let noKeyApp: Awaited<ReturnType<typeof buildApp>>;
  const tag = `E${randomInt(1e6, 9e6)}`;
  const password = `Pw-${randomBytes(6).toString('hex')}`;
  const masterKey = randomBytes(32);
  const erp = fakeErp(tag, password);
  const siteIds: { main: string; empty: string } = { main: '', empty: '' };
  const base = '/api/v1/admin/erp-accounts';

  const call = (method: 'GET' | 'PUT' | 'POST', path: string, who: string, payload?: object) =>
    app.inject({
      method,
      url: `${base}${path}`,
      headers: bearer(who),
      ...(payload && { payload }),
    });

  beforeAll(async () => {
    await runMigrations(url!);
    ({ db, pool } = createDb(url!, 4));
    const inserted = await db
      .insert(sites)
      .values([
        { code: `${tag}A`, name: `Test ${tag} A`, erpOrgId: randomInt(2e9, 2.1e9) },
        { code: `${tag}B`, name: `Test ${tag} B`, erpOrgId: randomInt(2e9, 2.1e9) },
      ])
      .returning({ id: sites.id });
    siteIds.main = inserted[0]!.id;
    siteIds.empty = inserted[1]!.id;

    const auth = fakeAuth({
      operator: session(`user_op_${tag}`, 'operator', { siteCode: `${tag}A` }),
      admin: session(`user_ad_${tag}`, 'admin'),
    });
    const env = (key?: string) =>
      loadEnv({
        NODE_ENV: 'test',
        DATABASE_URL: url,
        ERP_ENVIRONMENT: 'staging',
        ...(key && { ERP_CRED_MASTER_KEY: key }),
      });
    app = await buildApp({
      env: env(masterKey.toString('base64')),
      pool,
      db,
      auth,
      erpClient: erp,
    });
    noKeyApp = await buildApp({ env: env(), pool, db, auth, erpClient: erp });
  });

  afterAll(async () => {
    if (!db) return;
    const ids = Object.values(siteIds).filter(Boolean);
    await db.delete(erpAccounts).where(inArray(erpAccounts.siteId, ids));
    await db.update(sites).set({ isActive: false }).where(inArray(sites.id, ids));
    await pool.end();
  });

  it('an operator gets 403 on every endpoint', async () => {
    const id = siteIds.main;
    expect((await call('GET', '', 'operator')).statusCode).toBe(403);
    expect(
      (await call('PUT', `/${id}`, 'operator', { username: 'x', password: 'y' })).statusCode,
    ).toBe(403);
    expect((await call('POST', `/${id}/test`, 'operator')).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: base })).statusCode).toBe(401);
  });

  it('a new account needs a password; bad input names fields, never values', async () => {
    const noPw = await call('PUT', `/${siteIds.main}`, 'admin', { username: `erp_${tag}` });
    expect(noPw.statusCode).toBe(400);
    expect(noPw.json()).toMatchObject({ fields: ['password'] });

    const bad = await call('PUT', `/${siteIds.main}`, 'admin', {
      username: '',
      password,
      roleId: -1,
      extra: 1,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toEqual(expect.arrayContaining(['username', 'roleId']));
    expect(bad.body).not.toContain(password);

    expect((await call('PUT', '/not-a-uuid', 'admin', { username: 'x' })).statusCode).toBe(400);
  });

  it('saves an account encrypted: no readable password in the row, the API or audit_log', async () => {
    const res = await call('PUT', `/${siteIds.main}`, 'admin', {
      username: `erp_${tag}`,
      password,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ created: true });
    expect(res.body).not.toContain(password);

    // The whole row as text, as anyone with database access would see it.
    const { rows } = await pool.query<{ row: string }>(
      'SELECT a::text AS row FROM erp_accounts a WHERE site_id = $1',
      [siteIds.main],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.row).not.toContain(password);
    expect(rows[0]!.row).not.toContain(Buffer.from(password).toString('hex'));

    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.siteId, siteIds.main), eq(auditLog.action, 'erp_account.create')));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.changes).toMatchObject({
      password: 'changed',
      erpUsername: { from: null, to: `erp_${tag}` },
    });
    expect(JSON.stringify(audit[0])).not.toContain(password);

    const list = await call('GET', '', 'admin');
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(password);
    const row = list.json().accounts.find((a: { siteId: string }) => a.siteId === siteIds.main);
    expect(row).toMatchObject({
      status: 'active',
      account: { username: `erp_${tag}`, passwordSet: true, clientId: 1000003, roleId: 1000006 },
    });
    expect(
      list.json().accounts.find((a: { siteId: string }) => a.siteId === siteIds.empty),
    ).toMatchObject({ status: 'not_set', account: null });
  });

  it('an update without a password keeps the stored one', async () => {
    const res = await call('PUT', `/${siteIds.main}`, 'admin', {
      username: `erp_${tag}`,
      password: '',
      warehouseId: 1000100,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ created: false, changed: ['warehouseId'] });

    const { login } = await loginForSite(db, masterKey, 'staging', siteIds.main);
    expect(login).toMatchObject({ user: `erp_${tag}`, password, warehouseId: 1000100 });
  });

  it('"Test koneksi" logs in with the stored account and saves the result', async () => {
    const ok = await call('POST', `/${siteIds.main}/test`, 'admin');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, message: 'ok: login berhasil, 1 gudang aktif' });

    // A wrong password: the test fails and the status shows it.
    await call('PUT', `/${siteIds.main}`, 'admin', { username: `erp_${tag}`, password: 'wrong' });
    const failed = await call('POST', `/${siteIds.main}/test`, 'admin');
    expect(failed.json()).toMatchObject({ ok: false });
    expect(failed.json().message).toMatch(/^failed: ERP login failed/);
    expect(failed.body).not.toContain('wrong');

    const list = await call('GET', '', 'admin');
    const row = list.json().accounts.find((a: { siteId: string }) => a.siteId === siteIds.main);
    expect(row.status).toBe('test_failed');
    expect(row.account.lastVerifiedAt).not.toBeNull();

    // Back to the right password for the next tests.
    await call('PUT', `/${siteIds.main}`, 'admin', { username: `erp_${tag}`, password });
  });

  it('no fallback user: a site without an active account cannot call the ERP', async () => {
    const before = erp.calls;
    const res = await call('POST', `/${siteIds.empty}/test`, 'admin');
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(`Akun ERP untuk site ${tag}B belum diatur`);
    expect(erp.calls).toBe(before);

    await expect(loginForSite(db, masterKey, 'staging', siteIds.empty)).rejects.toBeInstanceOf(
      ErpAccountMissingError,
    );
    // Staging and production accounts are separate.
    await expect(loginForSite(db, masterKey, 'production', siteIds.main)).rejects.toBeInstanceOf(
      ErpAccountMissingError,
    );

    await call('PUT', `/${siteIds.main}`, 'admin', { username: `erp_${tag}`, isActive: false });
    await expect(loginForSite(db, masterKey, 'staging', siteIds.main)).rejects.toBeInstanceOf(
      ErpAccountMissingError,
    );
    await call('PUT', `/${siteIds.main}`, 'admin', { username: `erp_${tag}`, isActive: true });
  });

  it('a different master key cannot read the stored password', async () => {
    await expect(loginForSite(db, randomBytes(32), 'staging', siteIds.main)).rejects.toThrow(
      /could not be decrypted/,
    );
  });

  it('without ERP_CRED_MASTER_KEY saving and testing answer 503; listing still works', async () => {
    const hdr = bearer('admin');
    const put = await noKeyApp.inject({
      method: 'PUT',
      url: `${base}/${siteIds.main}`,
      headers: hdr,
      payload: { username: 'x', password: 'y' },
    });
    expect(put.statusCode).toBe(503);
    const test = await noKeyApp.inject({
      method: 'POST',
      url: `${base}/${siteIds.main}/test`,
      headers: hdr,
    });
    expect(test.statusCode).toBe(503);
    const list = await noKeyApp.inject({ method: 'GET', url: base, headers: hdr });
    expect(list.json()).toMatchObject({ keyConfigured: false, environment: 'staging' });
  });

  it('every change is in audit_log, never with the password', async () => {
    const rows = await db
      .select({ action: auditLog.action, changes: auditLog.changes })
      .from(auditLog)
      .where(eq(auditLog.siteId, siteIds.main));
    expect(rows.length).toBeGreaterThanOrEqual(4);
    const all = JSON.stringify(rows);
    expect(all).not.toContain(password);
    expect(all).not.toContain('"wrong"');
    const { rows: n } = await pool.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE site_id = $1 AND changes::text LIKE $2`,
      [siteIds.main, `%${password}%`],
    );
    expect(n[0].n).toBe(0);
  });
});
