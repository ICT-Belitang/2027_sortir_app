/**
 * Turus API (ICT-11, ICT-23) against a real database, with a fake ERP.
 * Needs TEST_DATABASE_URL; skipped when it is not set.
 *
 * audit_log is append-only, so the test site and users stay (deactivated) afterwards.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/run-migrations.js';
import {
  appUsers,
  auditLog,
  erpAccounts,
  sites,
  terminals,
  turusDetail,
  turusHeader,
} from '../src/db/schema.js';
import { saveAccount } from '../src/erp/accounts.js';
import type { ErpClient } from '../src/erp/client.js';
import type { ErpRow } from '../src/erp/envelope.js';
import { loadEnv } from '../src/env.js';
import { bearer, fakeAuth, session } from './fake-auth.js';

const url = process.env.TEST_DATABASE_URL;

/** A small staging-like ERP for one org. Notas: gross 37,000, tare 11,880 → netto 25,120. */
function fakeErp(orgId: number, tag: string) {
  const nota = (n: number, tare: string | null, id = 900000 + n): ErpRow => ({
    BPR_Timbangan_ID: String(id),
    Value: `N${n}-${tag}`,
    AD_Org_ID: String(orgId),
    C_BPartner_ID: '5001',
    M_Product_ID: '7001',
    BPR_NoKendaraan: 'BN 1000 XX',
    TimbangIsi: '37000',
    TimbangKosong: tare,
    TypeTimbang: 'BELI',
  });
  const notas = [
    nota(1, '11880'),
    nota(2, '11880'),
    nota(3, null),
    nota(4, '11880'),
    nota(5, '11880'),
    // The ERP does not keep nota numbers unique (seen on staging 2026-12-04).
    nota(6, null),
    nota(6, '11880', 900016),
  ];
  const calls: string[] = [];
  const client: ErpClient = {
    async query(_login, serviceType, filters) {
      calls.push(serviceType);
      switch (serviceType) {
        case 'getListTimbangan':
          return notas;
        case 'getTimbangInfo':
          return notas
            .filter((n) => n.Value === filters?.Value)
            .map((n) => ({
              ...n,
              supplier: 'Supplier Test A',
              Product: 'Gabah',
              StartDate: '2026-12-03 08:00:00',
            }));
        case 'getWarehouses':
          return [
            { M_Warehouse_ID: '3001', Name: 'Gudang A', Value: 'GA', AD_Org_ID: String(orgId) },
          ];
        case 'getVendors':
          return [{ C_BPartner_ID: '5001', Name: 'Supplier Test A', Value: 'V-1' }];
        case 'getProductHasRltd':
          return [{ M_Product_ID: '7001', Name: 'Gabah', Value: 'GB' }];
        case 'getProducts':
          return filters?.M_Product_ID === 7001
            ? [{ M_Product_ID: '7001', Name: 'Gabah', Value: 'GB', M_Product_Category_ID: '9001' }]
            : [];
        case 'getProductCategory':
          return filters?.M_Product_Category_ID === 9001
            ? [{ M_Product_Category_ID: '9001', Name: 'GABAH TEST', Value: 'GT' }]
            : [];
        case 'getRelatedProduct':
          return filters?.M_Product_ID === 7001
            ? [
                {
                  RelatedProduct_ID: '7101',
                  M_Product_ID: '7001',
                  Name: 'Gabah Kering',
                  Value: 'GK',
                },
                {
                  RelatedProduct_ID: '7102',
                  M_Product_ID: '7001',
                  Name: 'Gabah Basah',
                  Value: 'GB2',
                },
                {
                  RelatedProduct_ID: '7103',
                  M_Product_ID: '7001',
                  Name: 'Gabah Hampa',
                  Value: 'GH',
                },
              ]
            : [];
        default:
          throw new Error(`unexpected ${serviceType}`);
      }
    },
    async composite() {
      throw new Error('no writes here');
    },
  };
  return {
    client,
    calls,
    notaNo: (n: number) => `N${n}-${tag}`,
    notaId: (n: number) => 900000 + n,
  };
}

describe.skipIf(!url)('turus API', () => {
  let db: Db;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const tag = `T${randomInt(1e6, 9e6)}`;
  const orgId = randomInt(2e9, 2.1e9);
  const erp = fakeErp(orgId, tag);
  const ids = { site: '', other: '', noAccount: '', t1: '', t2: '' };
  const clerk = {
    op: `user_op_${tag}`,
    op2: `user_o2_${tag}`,
    admin: `user_ad_${tag}`,
    stranger: `user_st_${tag}`,
    lonely: `user_lo_${tag}`,
  };

  const req = (method: 'GET' | 'POST', path: string, who: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: bearer(who),
      ...(payload && { payload }),
    });

  /** 20 + 12 + 5 sacks of 50 kg = 1,000 / 600 / 250 kg. */
  const turusBody = (n: number, extra: object = {}) => ({
    notaNo: erp.notaNo(n),
    warehouseId: 3001,
    kgPerSack: 50,
    rombongan: 'Rombongan 1',
    truckType: 'Default Truck',
    lines: [
      { parentProductId: 7001, productId: 7102, sackCount: 12 },
      { parentProductId: 7001, productId: 7101, sackCount: 20 },
      { parentProductId: 7001, productId: 7103, sackCount: 5 },
    ],
    ...extra,
  });

  beforeAll(async () => {
    await runMigrations(url!);
    ({ db, pool } = createDb(url!, 6));
    const [site, other, noAccount] = await db
      .insert(sites)
      .values([
        { code: tag, name: `Test ${tag}`, erpOrgId: orgId },
        { code: `${tag}X`, name: `Other ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) },
        { code: `${tag}N`, name: `No ERP ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) },
      ])
      .returning({ id: sites.id });
    ids.site = site!.id;
    ids.other = other!.id;
    ids.noAccount = noAccount!.id;
    const [t1, t2] = await db
      .insert(terminals)
      .values([
        { siteId: ids.site, code: 'T01', name: 'Terminal 1' },
        { siteId: ids.site, code: 'T02', name: 'Terminal 2' },
      ])
      .returning({ id: terminals.id });
    ids.t1 = t1!.id;
    ids.t2 = t2!.id;
    await db.insert(appUsers).values([
      { clerkUserId: clerk.op, name: 'Operator Satu', role: 'operator' },
      { clerkUserId: clerk.op2, name: 'Operator Dua', role: 'operator' },
      { clerkUserId: clerk.admin, name: 'Admin', role: 'admin' },
      { clerkUserId: clerk.stranger, name: 'Operator Lain', role: 'operator' },
      { clerkUserId: clerk.lonely, name: 'Operator Tanpa ERP', role: 'operator' },
    ]);

    const masterKey = randomBytes(32);
    const actor = { appUserId: null, clerkUserId: 'test' };
    const account = {
      username: 'erp_user',
      password: 'x',
      clientId: 1,
      roleId: 1,
      orgId: 0,
      warehouseId: null,
      lang: 'en_US',
      isActive: true,
    };
    await saveAccount(db, masterKey, 'staging', ids.site, account, actor);
    await saveAccount(db, masterKey, 'staging', ids.other, account, actor);

    const auth = fakeAuth({
      [clerk.op]: session(clerk.op, 'operator', { siteCode: tag }),
      [clerk.op2]: session(clerk.op2, 'operator', { siteCode: tag }),
      [clerk.admin]: session(clerk.admin, 'admin', { siteCode: tag }),
      [clerk.stranger]: session(clerk.stranger, 'operator', { siteCode: `${tag}X` }),
      [clerk.lonely]: session(clerk.lonely, 'operator', { siteCode: `${tag}N` }),
    });
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: url,
      ERP_CRED_MASTER_KEY: masterKey.toString('base64'),
    });
    app = await buildApp({ env, pool, db, auth, erpClient: erp.client });
  });

  afterAll(async () => {
    if (!db) return;
    const siteIds = [ids.site, ids.other, ids.noAccount].filter(Boolean);
    const headers = await db
      .select({ id: turusHeader.id })
      .from(turusHeader)
      .where(inArray(turusHeader.siteId, siteIds));
    if (headers.length) {
      const hIds = headers.map((h) => h.id);
      await db.delete(turusDetail).where(inArray(turusDetail.turusId, hIds));
      await db.delete(turusHeader).where(inArray(turusHeader.id, hIds));
    }
    await db
      .update(terminals)
      .set({ assignedUserId: null, assignedAt: null, isActive: false })
      .where(inArray(terminals.siteId, siteIds));
    await db.delete(erpAccounts).where(inArray(erpAccounts.siteId, siteIds));
    await db
      .update(appUsers)
      .set({ isActive: false })
      .where(inArray(appUsers.clerkUserId, Object.values(clerk)));
    await db.update(sites).set({ isActive: false }).where(inArray(sites.id, siteIds));
    await pool.end();
  });

  it('errors share one shape: { error, code, fields? }', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/turus' });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.json()).toEqual({ error: 'Unauthorized', code: 'unauthorized' });
    const missing = await req('GET', '/nope', clerk.op);
    expect(missing.json()).toEqual({ error: 'Not Found', code: 'not_found' });
    const badJson = await app.inject({
      method: 'POST',
      url: '/api/v1/turus',
      headers: { ...bearer(clerk.op), 'content-type': 'application/json' },
      payload: '{ not json',
    });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json().code).toBe('invalid_request');
    expect(badJson.body).not.toMatch(/at .*\.(ts|js):\d+/); // no stack trace
  });

  it('master data comes from the ERP with the site account', async () => {
    const notas = await req('GET', '/master/notas', clerk.op);
    expect(notas.statusCode).toBe(200);
    expect(notas.json().notas).toHaveLength(7);
    expect(notas.json().notas[0]).toMatchObject({
      notaNo: erp.notaNo(1),
      grossKg: '37000.00',
      tareKg: '11880.00',
      nettoKg: '25120.00',
      weighingDone: true,
    });
    expect(notas.json().notas[2]).toMatchObject({
      weighingDone: false,
      nettoKg: null,
      duplicate: false,
    });

    const detail = await req('GET', `/master/notas/${erp.notaNo(1)}`, clerk.op);
    expect(detail.json()).toMatchObject({ supplierName: 'Supplier Test A', hasActiveTurus: false });
    expect((await req('GET', '/master/notas/UNKNOWN', clerk.op)).statusCode).toBe(404);

    expect((await req('GET', '/master/warehouses', clerk.op)).json().warehouses).toEqual([
      { id: 3001, code: 'GA', name: 'Gudang A' },
    ]);
    expect((await req('GET', '/master/products/7001/grades', clerk.op)).json().grades).toHaveLength(
      3,
    );
    expect((await req('GET', '/master/truck-types', clerk.op)).json().truckTypes).toHaveLength(1);
    // GABAH or not, for the PR preview (getProducts -> getProductCategory).
    expect((await req('GET', '/master/products/7001/type', clerk.op)).json()).toEqual({
      productId: 7001,
      productType: 'gabah',
    });
    expect((await req('GET', '/master/products/7999/type', clerk.op)).json().productType).toBe(
      null,
    );

    // Cached: a second notas call does not hit the ERP again.
    const before = erp.calls.filter((c) => c === 'getListTimbangan').length;
    await req('GET', '/master/notas', clerk.op);
    expect(erp.calls.filter((c) => c === 'getListTimbangan').length).toBe(before);
  });

  it('a site without an ERP account gets a clear 503, never a fallback user', async () => {
    const res = await req('GET', '/master/notas', clerk.lonely);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      error: `Akun ERP untuk site ${tag}N belum diatur`,
      code: 'erp_account_missing',
    });
  });

  it('terminals: one user per terminal; only an admin releases one', async () => {
    expect((await req('POST', '/turus', clerk.op, turusBody(1))).json().code).toBe('no_terminal');

    const assign = await req('POST', `/terminals/${ids.t1}/assign`, clerk.op);
    expect(assign.statusCode).toBe(200);
    const taken = await req('POST', `/terminals/${ids.t1}/assign`, clerk.op2);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('terminal_taken');
    // Release is admin only: not another operator, and not the holder either.
    expect((await req('POST', `/terminals/${ids.t1}/release`, clerk.op2)).statusCode).toBe(403);
    expect((await req('POST', `/terminals/${ids.t1}/release`, clerk.op)).statusCode).toBe(403);

    const list = await req('GET', '/terminals', clerk.op2);
    expect(list.json().terminals).toEqual([
      expect.objectContaining({
        code: 'T01',
        free: false,
        mine: false,
        assignedTo: { name: 'Operator Satu' },
      }),
      expect.objectContaining({ code: 'T02', free: true, mine: false }),
    ]);

    // Another site's terminal does not exist for this user.
    expect((await req('POST', `/terminals/${ids.t1}/assign`, clerk.stranger)).statusCode).toBe(404);

    // Admin can release anyone's terminal; op takes it back, op2 takes T02.
    expect((await req('POST', `/terminals/${ids.t1}/release`, clerk.admin)).json()).toEqual({
      released: true,
    });
    expect((await req('POST', `/terminals/${ids.t1}/assign`, clerk.op)).statusCode).toBe(200);
    expect((await req('POST', `/terminals/${ids.t2}/assign`, clerk.op2)).statusCode).toBe(200);
    expect((await req('GET', '/me/terminal', clerk.op)).json().terminal).toMatchObject({
      code: 'T01',
    });
  });

  it('saves a turus: server-side totals and selisih; user, site, terminal from the session', async () => {
    const res = await req('POST', '/turus', clerk.op, turusBody(1));
    expect(res.statusCode).toBe(201);
    const t = res.json();
    expect(t.code).toMatch(/^TRS-\d{8}-\d{4}$/);
    expect(t).toMatchObject({
      status: 'waiting',
      // No PR queued until the weighing is done (ICT-16 history shows this).
      erpStatus: null,
      notaNo: erp.notaNo(1),
      supplierName: 'Supplier Test A',
      warehouseName: 'Gudang A',
      truckPlate: 'BN 1000 XX',
      terminalCode: 'T01',
      createdBy: 'Operator Satu',
      totalSacks: 37,
      totalKg: '1850.00',
      nettoKg: '25120.00',
      selisihKg: '-23270.00',
    });
    expect(
      t.lines.map((l: { productName: string; weightKg: string }) => [l.productName, l.weightKg]),
    ).toEqual([
      ['Gabah Basah', '600.00'],
      ['Gabah Kering', '1000.00'],
      ['Gabah Hampa', '250.00'],
    ]);

    // ICT-23: the nota leaves the list and cannot be saved again.
    const notas = (await req('GET', '/master/notas', clerk.op)).json().notas;
    expect(notas.map((n: { notaNo: string }) => n.notaNo)).not.toContain(erp.notaNo(1));
    const again = await req('POST', '/turus', clerk.op2, turusBody(1));
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({
      error: `Nota ${erp.notaNo(1)} sudah disortir`,
      code: 'nota_taken',
    });

    expect((await req('GET', `/turus/${t.code}`, clerk.op2)).json().lines).toHaveLength(3);
    expect((await req('GET', `/turus/${t.code}`, clerk.stranger)).statusCode).toBe(404);
    const list = (await req('GET', `/turus?terminalId=${ids.t1}`, clerk.op)).json().turus;
    expect(list.map((x: { code: string }) => x.code)).toContain(t.code);
  });

  it('ICT-23: two terminals saving the same nota at once → one 201, one 409', async () => {
    const [a, b] = await Promise.all([
      req('POST', '/turus', clerk.op, turusBody(2)),
      req('POST', '/turus', clerk.op2, turusBody(2)),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const loser = a.statusCode === 409 ? a : b;
    expect(loser.json().code).toBe('nota_taken');
    const rows = await db
      .select()
      .from(turusHeader)
      .where(eq(turusHeader.notaId, erp.notaId(2)));
    expect(rows).toHaveLength(1);
  });

  it('refuses what the browser should not decide or send wrong', async () => {
    // Totals, user or site from the browser are rejected outright.
    const sneaky = await req(
      'POST',
      '/turus',
      clerk.op,
      turusBody(4, { totalKg: 1, siteId: ids.other }),
    );
    expect(sneaky.statusCode).toBe(400);
    expect(sneaky.json().fields).toEqual(['(body)']);

    const bad = await req(
      'POST',
      '/turus',
      clerk.op,
      turusBody(4, {
        kgPerSack: 50.555,
        lines: [{ parentProductId: 7001, productId: 7101, sackCount: 0 }],
      }),
    );
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toEqual(expect.arrayContaining(['kgPerSack', 'lines.0.sackCount']));

    const dupGrade = await req(
      'POST',
      '/turus',
      clerk.op,
      turusBody(4, {
        lines: [
          { parentProductId: 7001, productId: 7101, sackCount: 1 },
          { parentProductId: 7001, productId: 7101, sackCount: 2 },
        ],
      }),
    );
    expect(dupGrade.json().fields).toEqual(['lines']);

    const grade = await req(
      'POST',
      '/turus',
      clerk.op,
      turusBody(4, {
        lines: [{ parentProductId: 7001, productId: 9999, sackCount: 1 }],
      }),
    );
    expect(grade.statusCode).toBe(422);
    expect(grade.json()).toMatchObject({ code: 'grade_invalid', fields: ['lines.0.productId'] });

    const wh = await req('POST', '/turus', clerk.op, turusBody(4, { warehouseId: 1 }));
    expect(wh.json()).toMatchObject({ code: 'warehouse_invalid' });

    // Netto 25,120 kg, counted 2 x 26,000 = 52,000 → selisih +26,880, more than the
    // largest line (26,000): its PR line would be -880 kg → 422.
    const refused = await req('POST', '/turus', clerk.op, {
      notaNo: erp.notaNo(4),
      warehouseId: 3001,
      kgPerSack: 500,
      lines: [
        { parentProductId: 7001, productId: 7101, sackCount: 52 }, // 26,000 kg
        { parentProductId: 7001, productId: 7102, sackCount: 52 }, // 26,000 kg → total 52,000
      ],
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'pr_line_not_positive', fields: ['lines'] });
    // Nothing was saved for that nota.
    expect(
      await db
        .select()
        .from(turusHeader)
        .where(eq(turusHeader.notaId, erp.notaId(4))),
    ).toHaveLength(0);

    // A nota not weighed yet saves fine: netto and selisih stay empty.
    const unweighed = await req('POST', '/turus', clerk.op, turusBody(3));
    expect(unweighed.statusCode).toBe(201);
    expect(unweighed.json()).toMatchObject({ nettoKg: null, selisihKg: null });
  });

  it('a nota number held by two ERP notas is shown but refused, never guessed', async () => {
    const notas = (await req('GET', '/master/notas', clerk.op)).json().notas as {
      notaId: number;
      notaNo: string;
      duplicate: boolean;
    }[];
    expect(notas.filter((n) => n.notaNo === erp.notaNo(6))).toEqual([
      expect.objectContaining({ notaId: 900006, duplicate: true }),
      expect.objectContaining({ notaId: 900016, duplicate: true }),
    ]);

    const detail = await req('GET', `/master/notas/${erp.notaNo(6)}`, clerk.op);
    expect(detail.statusCode).toBe(409);
    expect(detail.json().code).toBe('nota_ambiguous');

    const saved = await req('POST', '/turus', clerk.op, turusBody(6));
    expect(saved.statusCode).toBe(409);
    expect(saved.json()).toMatchObject({
      code: 'nota_ambiguous',
      error: expect.stringContaining(erp.notaNo(6)),
    });
  });

  it('cancel frees the nota; a cancelled turus cannot be cancelled again', async () => {
    const created = await req('POST', '/turus', clerk.op, turusBody(5));
    const { code } = created.json();
    expect((await req('POST', `/turus/${code}/cancel`, clerk.op, { reason: 'x' })).statusCode).toBe(
      400,
    );

    const cancelled = await req('POST', `/turus/${code}/cancel`, clerk.op2, {
      reason: 'Salah nota',
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ status: 'cancelled', cancelReason: 'Salah nota' });

    const twice = await req('POST', `/turus/${code}/cancel`, clerk.op, { reason: 'Lagi' });
    expect(twice.json().code).toBe('already_cancelled');

    const notas = (await req('GET', '/master/notas', clerk.op)).json().notas;
    expect(notas.map((n: { notaNo: string }) => n.notaNo)).toContain(erp.notaNo(5));
    expect((await req('POST', '/turus', clerk.op, turusBody(5))).statusCode).toBe(201);
  });

  it('audit rows for turus and terminals say where the request came from (ICT-18)', async () => {
    const rows = await db
      .select({ action: auditLog.action, ip: auditLog.ip, userAgent: auditLog.userAgent })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.siteId, ids.site),
          inArray(auditLog.action, [
            'turus.create',
            'turus.cancel',
            'terminal.assign',
            'terminal.release',
          ]),
        ),
      );
    expect(new Set(rows.map((r) => r.action))).toEqual(
      new Set(['turus.create', 'turus.cancel', 'terminal.assign', 'terminal.release']),
    );
    for (const r of rows) {
      expect(r.ip).toBe('127.0.0.1');
      expect(r.userAgent).toBeTruthy();
    }
  });

  it('publishes OpenAPI docs without a login', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/turus',
        '/api/v1/turus/{code}',
        '/api/v1/turus/{code}/cancel',
        '/api/v1/master/notas',
        '/api/v1/terminals/{terminalId}/assign',
      ]),
    );
    expect(
      doc.paths['/api/v1/turus'].post.requestBody.content['application/json'].schema.required,
    ).toEqual(expect.arrayContaining(['notaNo', 'warehouseId', 'kgPerSack', 'lines']));
  });
});
