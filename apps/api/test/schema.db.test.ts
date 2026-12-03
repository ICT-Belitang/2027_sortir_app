/**
 * Database tests for the sortirapp schema (ICT-8, ICT-23).
 * Needs TEST_DATABASE_URL pointing at a PostgreSQL 18 database you can write to.
 * Skipped when it is not set. Every row created here is removed afterwards.
 */
import { randomInt } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/run-migrations.js';
import { appUsers, sites, turusDetail, turusHeader } from '../src/db/schema.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('sortirapp schema', () => {
  let db: Db;
  let pool: pg.Pool;
  let siteId: string;
  let userId: string;
  const headerIds: string[] = [];
  const tag = `T${randomInt(1e6, 9e6)}`;

  const pgCode = (err: unknown) => {
    let e: unknown = err;
    while (e && typeof e === 'object') {
      if ('code' in e && typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
      e = 'cause' in e ? e.cause : undefined;
    }
    return undefined;
  };

  const newHeader = (notaId: number) => ({
    siteId,
    createdBy: userId,
    notaId,
    notaNo: `NT-${notaId}`,
    supplierId: 1000100,
    supplierName: 'Supplier Test',
    warehouseId: 1000200,
    warehouseName: 'Gudang Test',
    kgPerSack: '50',
  });

  const insertHeader = async (notaId: number) => {
    const [row] = await db.insert(turusHeader).values(newHeader(notaId)).returning();
    if (!row) throw new Error('insert returned nothing');
    headerIds.push(row.id);
    return row;
  };

  beforeAll(async () => {
    await runMigrations(url!);
    ({ db, pool } = createDb(url!, 4));
    const [site] = await db
      .insert(sites)
      .values({ code: tag, name: `Test ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) })
      .returning();
    const [user] = await db
      .insert(appUsers)
      .values({ clerkUserId: `user_${tag}`, name: 'Operator Test', homeSiteId: site!.id })
      .returning();
    siteId = site!.id;
    userId = user!.id;
  });

  afterAll(async () => {
    if (!db) return;
    if (headerIds.length) await db.delete(turusHeader).where(inArray(turusHeader.id, headerIds));
    await db.delete(appUsers).where(eq(appUsers.id, userId));
    await db.delete(sites).where(eq(sites.id, siteId));
    await pool.end();
  });

  it('generates uuidv7 ids and TRS-YYYYMMDD-nnnn codes', async () => {
    const a = await insertHeader(randomInt(1e8, 2e8));
    const b = await insertHeader(randomInt(2e8, 3e8));
    expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    expect(a.code).toMatch(/^TRS-\d{8}-\d{4,}$/);
    const seq = (c: string) => Number(c.split('-')[2]);
    expect(seq(b.code)).toBe(seq(a.code) + 1);
    expect(a.status).toBe('waiting');
  });

  it('allows only one active turus per nota (ICT-23)', async () => {
    const notaId = randomInt(3e8, 4e8);
    const first = await insertHeader(notaId);
    await expect(insertHeader(notaId)).rejects.toSatisfy((e) => pgCode(e) === '23505');

    // Cancelling frees the nota for a new turus.
    await db
      .update(turusHeader)
      .set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: userId })
      .where(eq(turusHeader.id, first.id));
    const second = await insertHeader(notaId);
    expect(second.notaId).toBe(notaId);
  });

  it('two parallel saves for the same nota: one wins, one gets a unique violation', async () => {
    const notaId = randomInt(4e8, 5e8);
    const results = await Promise.allSettled([insertHeader(notaId), insertHeader(notaId)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(pgCode((failed[0] as PromiseRejectedResult).reason)).toBe('23505');
  });

  it('refuses to cancel a turus that already has a PR', async () => {
    const h = await insertHeader(randomInt(5e8, 6e8));
    await db
      .update(turusHeader)
      .set({ status: 'posted', prNo: 'PR-0001', postedAt: new Date(), readyAt: new Date() })
      .where(eq(turusHeader.id, h.id));
    await expect(
      db
        .update(turusHeader)
        .set({ status: 'cancelled', cancelledAt: new Date() })
        .where(eq(turusHeader.id, h.id)),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('computes line weight and rejects zero sacks or zero kg per sack', async () => {
    const h = await insertHeader(randomInt(6e8, 7e8));
    const [line] = await db
      .insert(turusDetail)
      .values({
        turusId: h.id,
        lineNo: 1,
        productId: 1,
        productName: 'GKP Super',
        sackCount: 20,
        kgPerSack: '50.25',
      })
      .returning();
    expect(line!.weightKg).toBe('1005.00');

    const bad = { turusId: h.id, productName: 'X', kgPerSack: '50', sackCount: 1 };
    await expect(
      db.insert(turusDetail).values({ ...bad, lineNo: 2, productId: 2, sackCount: 0 }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
    await expect(
      db.insert(turusDetail).values({ ...bad, lineNo: 3, productId: 3, kgPerSack: '0' }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('rejects a header with kg per sack of 0', async () => {
    await expect(
      db.insert(turusHeader).values({ ...newHeader(randomInt(7e8, 8e8)), kgPerSack: '0' }),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('keeps audit_log append-only', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO audit_log (action, entity_type) VALUES ('test', 'test') RETURNING id`,
      );
      await expect(
        client.query(`UPDATE audit_log SET action = 'x' WHERE id = $1`, [rows[0]!.id]),
      ).rejects.toThrow(/append-only/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
