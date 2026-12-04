/**
 * ICT-12 jobs against a real database, with a fake ERP client.
 * Needs TEST_DATABASE_URL; skipped when it is not set.
 *
 * Done-when: restarting the job in the middle of a post never creates a duplicate PR.
 * The jobs run with `onlySites` so they never touch other rows in a shared database.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/run-migrations.js';
import {
  appUsers,
  erpAccounts,
  erpOutbox,
  sites,
  turusDetail,
  turusHeader,
} from '../src/db/schema.js';
import { saveAccount } from '../src/erp/accounts.js';
import type { ErpClient } from '../src/erp/client.js';
import type { CompositeStep, ErpRow } from '../src/erp/envelope.js';
import { ErpError } from '../src/erp/errors.js';
import { erpServices, type PrInput } from '../src/erp/services.js';
import type { JobDeps, ProductTypeSource } from '../src/jobs/deps.js';
import { runPosting } from '../src/jobs/posting.js';
import { runReadiness } from '../src/jobs/readiness.js';

const url = process.env.TEST_DATABASE_URL;
const MIN = 60_000;

/** getTimbangan answers from `weighings`; composite runs `onComposite` and counts calls. */
function fakeErp() {
  const weighings = new Map<string, { gross: number; tare: number | null }>();
  /** Nota numbers the ERP holds twice: getTimbangan answers two rows. */
  const duplicated = new Set<string>();
  const state = {
    compositeCalls: 0,
    onComposite: async (): Promise<CompositeStep[]> => {
      state.prSeq++;
      return [
        { recordId: 5000 + state.prSeq, output: { DocumentNo: `PR.TEST.${state.prSeq}` } },
        { recordId: null, output: {} },
      ];
    },
    prSeq: 0,
  };
  const client: ErpClient = {
    async query(_login, serviceType, filters) {
      if (serviceType !== 'getTimbangan') throw new Error(`unexpected ${serviceType}`);
      const notaNo = String(filters?.Value);
      const w = weighings.get(notaNo);
      if (!w) return [];
      const row: ErpRow = {
        Value: notaNo,
        TimbangIsi: String(w.gross),
        TimbangKosong: w.tare === null ? null : String(w.tare),
      };
      return duplicated.has(notaNo) ? [row, { ...row, TimbangKosong: '100' }] : [row];
    },
    async composite() {
      state.compositeCalls++;
      return state.onComposite();
    },
  };
  return { client, weighings, duplicated, state };
}

/** Lets a test hold a PR post "in flight" and release it later. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  let entered!: () => void;
  const reached = new Promise<void>((r) => (entered = r));
  return { opened, open, reached, entered };
}

describe.skipIf(!url)('ICT-12 jobs', () => {
  let db: Db;
  let pool: pg.Pool;
  const tag = `J${randomInt(1e6, 9e6)}`;
  const orgId = randomInt(2e9, 2.1e9);
  const erp = fakeErp();
  const ids = { site: '', noAccount: '', user: '' };
  let clock = new Date('2026-12-03T03:00:00Z');
  let seq = 0;

  const deps = (extra: Partial<JobDeps> = {}): JobDeps => ({
    db,
    erp: {
      environment: 'staging',
      masterKey,
      services: erpServices(erp.client),
    },
    log: { info: () => {}, warn: () => {}, error: () => {} },
    settings: {
      maxAttempts: 2,
      staleAfterMs: 5 * MIN,
      pr: { userId: 1000006, docTypeId: 1000088, priceListId: 1000005 },
    },
    productTypes: null,
    prLookup: null,
    workerId: 'test-worker',
    onlySites: [ids.site, ids.noAccount],
    now: () => clock,
    ...extra,
  });
  const masterKey = randomBytes(32);

  /**
   * A turus with 20 + 12 + 5 sacks of 50 kg (1,000 / 600 / 250 kg; total 1,850 kg).
   * `ready` gives it a netto and an outbox row, as the readiness job would.
   */
  async function makeTurus(opts: { nettoKg?: number; siteId?: string; ready?: boolean } = {}) {
    const n = ++seq;
    const siteId = opts.siteId ?? ids.site;
    const ready = opts.ready ?? true;
    const netto = opts.nettoKg ?? 1800;
    const [h] = await db
      .insert(turusHeader)
      .values({
        siteId,
        createdBy: ids.user,
        notaId: 800000 + n,
        notaNo: `N${n}-${tag}`,
        supplierId: 5001,
        supplierName: 'Supplier Test',
        warehouseId: 3001,
        warehouseName: 'Gudang Test',
        kgPerSack: '50',
        totalSacks: 37,
        totalKg: '1850',
        zakTolak: 1,
        createdAt: clock,
        ...(ready && {
          status: 'ready' as const,
          readyAt: clock,
          nettoKg: String(netto),
          selisihKg: String(1850 - netto),
        }),
      })
      .returning();
    await db.insert(turusDetail).values(
      [
        [7102, 12],
        [7101, 20],
        [7103, 5],
      ].map(([productId, sackCount], i) => ({
        turusId: h!.id,
        lineNo: i + 1,
        productId: productId!,
        productName: `Grade ${productId}`,
        parentProductId: 7001,
        parentProductName: 'Gabah Test',
        sackCount: sackCount!,
        kgPerSack: '50',
      })),
    );
    if (ready) await db.insert(erpOutbox).values({ turusId: h!.id, siteId, nextAttemptAt: clock });
    return h!;
  }

  const outboxOf = async (turusId: string) =>
    (await db.select().from(erpOutbox).where(eq(erpOutbox.turusId, turusId)))[0]!;
  const turusOf = async (id: string) =>
    (await db.select().from(turusHeader).where(eq(turusHeader.id, id)))[0]!;
  const later = (ms: number) => (clock = new Date(clock.getTime() + ms));

  beforeAll(async () => {
    await runMigrations(url!);
    ({ db, pool } = createDb(url!, 6));
    const [site, noAccount] = await db
      .insert(sites)
      .values([
        { code: tag, name: `Jobs ${tag}`, erpOrgId: orgId },
        { code: `${tag}N`, name: `Jobs no ERP ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) },
      ])
      .returning({ id: sites.id });
    ids.site = site!.id;
    ids.noAccount = noAccount!.id;
    const [u] = await db
      .insert(appUsers)
      .values({ clerkUserId: `user_jobs_${tag}`, name: 'Jobs Test', role: 'operator' })
      .returning({ id: appUsers.id });
    ids.user = u!.id;
    await saveAccount(
      db,
      masterKey,
      'staging',
      ids.site,
      {
        username: 'erp_user',
        password: 'x',
        clientId: 1,
        roleId: 1,
        orgId: 0,
        warehouseId: null,
        lang: 'en_US',
        isActive: true,
      },
      { appUserId: null, clerkUserId: 'test' },
    );
  });

  beforeEach(async () => {
    // Each test starts from an empty queue: park what earlier tests left behind.
    if (db) {
      await db
        .update(erpOutbox)
        .set({ status: 'dead' })
        .where(
          and(
            inArray(erpOutbox.siteId, [ids.site, ids.noAccount]),
            inArray(erpOutbox.status, ['pending', 'failed', 'needs_check']),
          ),
        );
    }
    erp.state.compositeCalls = 0;
    erp.state.onComposite = async () => {
      erp.state.prSeq++;
      return [
        { recordId: 5000 + erp.state.prSeq, output: { DocumentNo: `PR.TEST.${erp.state.prSeq}` } },
      ];
    };
  });

  afterAll(async () => {
    if (!db) return;
    const siteIds = [ids.site, ids.noAccount].filter(Boolean);
    const headers = await db
      .select({ id: turusHeader.id })
      .from(turusHeader)
      .where(inArray(turusHeader.siteId, siteIds));
    if (headers.length) {
      const hIds = headers.map((h) => h.id);
      await db.delete(erpOutbox).where(inArray(erpOutbox.turusId, hIds));
      await db.delete(turusDetail).where(inArray(turusDetail.turusId, hIds));
      // Posted turus have a PR number and stay; the cancel/posted checks allow deleting.
      await db.delete(turusHeader).where(inArray(turusHeader.id, hIds));
    }
    await db.delete(erpAccounts).where(inArray(erpAccounts.siteId, siteIds));
    await db.update(appUsers).set({ isActive: false }).where(eq(appUsers.id, ids.user));
    await db.update(sites).set({ isActive: false }).where(inArray(sites.id, siteIds));
    await pool.end();
  });

  describe('readiness', () => {
    it('marks a weighed turus ready with netto and selisih, and queues one PR', async () => {
      const t = await makeTurus({ ready: false });
      const notWeighed = await makeTurus({ ready: false });
      erp.weighings.set(t.notaNo, { gross: 2000, tare: 200 });
      erp.weighings.set(notWeighed.notaNo, { gross: 2000, tare: null });

      const first = await runReadiness(deps());
      expect(first).toMatchObject({ ready: 1, notWeighed: 1 });
      const after = await turusOf(t.id);
      expect(after).toMatchObject({ status: 'ready', nettoKg: '1800.00', selisihKg: '50.00' });
      expect(after.readyAt).not.toBeNull();
      expect(await outboxOf(t.id)).toMatchObject({ status: 'pending', attempts: 0 });
      expect((await turusOf(notWeighed.id)).status).toBe('waiting');

      // A second pass finds nothing new and queues nothing twice.
      const second = await runReadiness(deps());
      expect(second.ready).toBe(0);
      const rows = await db.select().from(erpOutbox).where(eq(erpOutbox.turusId, t.id));
      expect(rows).toHaveLength(1);
      // Tidy up so the posting tests below start from a clean queue.
      await db.delete(erpOutbox).where(eq(erpOutbox.turusId, t.id));
      await db
        .update(turusHeader)
        .set({ status: 'cancelled', cancelledAt: clock })
        .where(inArray(turusHeader.id, [t.id, notWeighed.id]));
    });

    it('a nota number held twice in the ERP: waits instead of taking a netto', async () => {
      const t = await makeTurus({ ready: false });
      erp.weighings.set(t.notaNo, { gross: 2000, tare: 200 });
      erp.duplicated.add(t.notaNo);
      const r = await runReadiness(deps());
      expect(r).toMatchObject({ ambiguous: 1, ready: 0 });
      expect(await turusOf(t.id)).toMatchObject({ status: 'waiting', nettoKg: null });
      expect(await outboxOf(t.id)).toBeUndefined();
      erp.duplicated.delete(t.notaNo);
      await db
        .update(turusHeader)
        .set({ status: 'cancelled', cancelledAt: clock })
        .where(eq(turusHeader.id, t.id));
    });

    it('skips a site without an ERP account', async () => {
      const t = await makeTurus({ ready: false, siteId: ids.noAccount });
      erp.weighings.set(t.notaNo, { gross: 2000, tare: 200 });
      const r = await runReadiness(deps());
      expect(r.skipped).toBe(1);
      expect((await turusOf(t.id)).status).toBe('waiting');
      await db
        .update(turusHeader)
        .set({ status: 'cancelled', cancelledAt: clock })
        .where(eq(turusHeader.id, t.id));
    });
  });

  describe('posting', () => {
    it('posts one PR with the selisih taken off the largest line', async () => {
      const t = await makeTurus(); // selisih +50
      const r = await runPosting(deps());
      expect(r.posted).toBe(1);
      expect(erp.state.compositeCalls).toBe(1);

      const ob = await outboxOf(t.id);
      expect(ob).toMatchObject({ status: 'posted', attempts: 1, lockedBy: null });
      const payload = ob.payload as PrInput;
      expect(payload.lines.map((l) => [l.relatedProductId, l.qtyKg])).toEqual([
        [7101, 950],
        [7102, 600],
        [7103, 250],
      ]);
      expect(payload).toMatchObject({ orgId, timbanganId: t.notaId, dateDoc: '2026-12-03' });
      const after = await turusOf(t.id);
      expect(after.status).toBe('posted');
      expect(after.prNo).toBe(ob.prNo);
      expect(after.prNo).toMatch(/^PR\.TEST\./);

      // Nothing left to send.
      later(MIN);
      await runPosting(deps());
      expect(erp.state.compositeCalls).toBe(1);
    });

    it('two workers at once send the PR only once (SKIP LOCKED)', async () => {
      const t = await makeTurus();
      const g = gate();
      erp.state.onComposite = async () => {
        g.entered();
        await g.opened;
        return [{ recordId: 6001, output: { DocumentNo: 'PR.TEST.PAR' } }];
      };
      const a = runPosting(deps({ workerId: 'a' }));
      await g.reached;
      const b = await runPosting(deps({ workerId: 'b' }));
      expect(b.posted).toBe(0);
      g.open();
      expect((await a).posted).toBe(1);
      expect(erp.state.compositeCalls).toBe(1);
      expect((await outboxOf(t.id)).status).toBe('posted');
    });

    it('ERP refusal: retried with backoff, then dead after max attempts', async () => {
      const t = await makeTurus();
      erp.state.onComposite = async () => {
        throw new ErpError('Period Closed', 'service', false);
      };
      // ICT-17: only lines that need a person carry the alert tag the server alarm matches.
      const alerts: unknown[] = [];
      const log = {
        info: () => {},
        error: () => {},
        warn: (obj: { alert?: string }) => {
          if (obj.alert === 'erp_posting') alerts.push(obj);
        },
      } as unknown as JobDeps['log'];
      expect((await runPosting(deps({ log }))).failed).toBe(1);
      expect(alerts).toHaveLength(0); // retried by itself: no alert
      let ob = await outboxOf(t.id);
      expect(ob).toMatchObject({ status: 'failed', attempts: 1, lastError: 'Period Closed' });
      expect(ob.nextAttemptAt.getTime()).toBe(clock.getTime() + MIN);

      // Not due yet: nothing sent.
      await runPosting(deps());
      expect(erp.state.compositeCalls).toBe(1);

      later(MIN);
      expect((await runPosting(deps({ log }))).dead).toBe(1);
      expect(alerts).toEqual([
        expect.objectContaining({ alert: 'erp_posting', status: 'dead', reason: 'Period Closed' }),
      ]);
      ob = await outboxOf(t.id);
      expect(ob).toMatchObject({ status: 'dead', attempts: 2 });
      expect((await turusOf(t.id)).status).toBe('ready');
    });

    it('no clear answer (timeout): needs_check, never resent', async () => {
      const t = await makeTurus();
      erp.state.onComposite = async () => {
        throw new ErpError('ERP did not answer within 30000 ms', 'timeout', true);
      };
      expect((await runPosting(deps())).needsCheck).toBe(1);
      const ob = await outboxOf(t.id);
      expect(ob.status).toBe('needs_check');
      expect(ob.payload).not.toBeNull();

      later(2 * 60 * MIN);
      await runPosting(deps());
      expect(erp.state.compositeCalls).toBe(1);
      expect((await outboxOf(t.id)).status).toBe('needs_check');
    });

    it('restart in the middle of a post: the stale row goes to needs_check, not resent', async () => {
      const t = await makeTurus();
      const g = gate();
      erp.state.onComposite = async () => {
        g.entered();
        await g.opened;
        return [{ recordId: 6002, output: { DocumentNo: 'PR.TEST.SLOW' } }];
      };
      // Worker A sends the PR and "dies" (never answers while we look).
      const a = runPosting(deps({ workerId: 'a' }));
      await g.reached;

      // A new process starts within the stale window: it leaves the row alone.
      await runPosting(deps({ workerId: 'b' }));
      expect((await outboxOf(t.id)).status).toBe('processing');

      // And after the stale window: the PR may exist, so it is not resent.
      later(10 * MIN);
      const r = await runPosting(deps({ workerId: 'c' }));
      expect(r.recovered).toBe(1);
      const ob = await outboxOf(t.id);
      expect(ob.status).toBe('needs_check');
      expect(ob.lastError).toMatch(/mungkin sudah ada di ERP/);
      later(60 * MIN);
      await runPosting(deps({ workerId: 'c' }));
      expect(erp.state.compositeCalls).toBe(1);

      // If worker A does come back with the answer, the PR number is kept.
      g.open();
      await a;
      expect(await turusOf(t.id)).toMatchObject({ status: 'posted', prNo: 'PR.TEST.SLOW' });
    });

    it('restart before sending: the stale row is simply tried again, once', async () => {
      const t = await makeTurus();
      // As a process leaves it when it died between claiming and sending.
      await db
        .update(erpOutbox)
        .set({ status: 'processing', lockedAt: clock, lockedBy: 'dead-worker', payload: null })
        .where(eq(erpOutbox.turusId, t.id));
      later(10 * MIN);
      const r = await runPosting(deps());
      expect(r).toMatchObject({ recovered: 1, posted: 1 });
      expect(erp.state.compositeCalls).toBe(1);
      expect((await outboxOf(t.id)).status).toBe('posted');
    });

    it('a PR lookup settles needs_check rows without a second PR', async () => {
      const t = await makeTurus();
      erp.state.onComposite = async () => {
        throw new ErpError('socket hang up', 'network', true);
      };
      await runPosting(deps());
      expect((await outboxOf(t.id)).status).toBe('needs_check');

      const asked: string[] = [];
      const prLookup = {
        findByNota: async (_l: unknown, notaNo: string) => {
          asked.push(notaNo);
          return notaNo === t.notaNo ? { prNo: 'PR.TEST.FOUND', prId: 7007 } : null;
        },
      };
      // Too soon: an ERP transaction may still be running, so it is not asked yet.
      later(MIN);
      expect((await runPosting(deps({ prLookup }))).checked).toBe(0);

      later(2 * MIN);
      const r = await runPosting(deps({ prLookup }));
      expect(r.checked).toBe(1);
      expect(asked).toEqual([t.notaNo]);
      expect(erp.state.compositeCalls).toBe(1);
      expect(await turusOf(t.id)).toMatchObject({ status: 'posted', prNo: 'PR.TEST.FOUND' });
      expect(await outboxOf(t.id)).toMatchObject({ status: 'posted', attempts: 1 });
    });

    it('a PR already in the ERP is taken, not sent again', async () => {
      const t = await makeTurus();
      const prLookup = { findByNota: async () => ({ prNo: 'PR.TEST.EXISTING', prId: 7008 }) };
      expect((await runPosting(deps({ prLookup }))).posted).toBe(1);
      expect(erp.state.compositeCalls).toBe(0);
      expect(await turusOf(t.id)).toMatchObject({ status: 'posted', prNo: 'PR.TEST.EXISTING' });
    });

    it('no PR in the ERP: sent once; lookup failing: nothing sent', async () => {
      const t = await makeTurus();
      const failing = {
        findByNota: async () => {
          throw new ErpError('ERP did not answer', 'timeout', true);
        },
      };
      expect((await runPosting(deps({ prLookup: failing }))).waiting).toBe(1);
      expect(erp.state.compositeCalls).toBe(0);
      expect(await outboxOf(t.id)).toMatchObject({ status: 'pending', attempts: 0 });

      later(10 * MIN);
      const none = { findByNota: async () => null };
      expect((await runPosting(deps({ prLookup: none }))).posted).toBe(1);
      expect(erp.state.compositeCalls).toBe(1);
    });

    it('selisih < 0 waits for the product category, then adds it for GABAH', async () => {
      const t = await makeTurus({ nettoKg: 1900 }); // selisih -50
      expect((await runPosting(deps())).waiting).toBe(1);
      expect(erp.state.compositeCalls).toBe(0);
      let ob = await outboxOf(t.id);
      expect(ob).toMatchObject({ status: 'pending', attempts: 0 });
      expect(ob.lastError).toMatch(/kategori produk/);

      // A broken category service before sending: tried again later, not needs_check.
      later(10 * MIN);
      const broken: ProductTypeSource = {
        typeOf: async () => {
          throw new Error('boom');
        },
      };
      expect((await runPosting(deps({ productTypes: broken }))).waiting).toBe(1);
      expect((await outboxOf(t.id)).status).toBe('pending');

      later(10 * MIN);
      const productTypes: ProductTypeSource = { typeOf: async () => 'gabah' };
      expect((await runPosting(deps({ productTypes }))).posted).toBe(1);
      ob = await outboxOf(t.id);
      expect((ob.payload as PrInput).lines[0]!.qtyKg).toBe(1050);
      expect((await turusOf(t.id)).productType).toBe('gabah');
    });

    it('a PR line of 0 kg or less is never sent', async () => {
      const t = await makeTurus({ nettoKg: 850 }); // selisih +1,000 = the largest line
      expect((await runPosting(deps())).dead).toBe(1);
      expect(erp.state.compositeCalls).toBe(0);
      expect((await outboxOf(t.id)).lastError).toMatch(/baris PR akan 0.00 kg/);
    });

    it('waits, without counting an attempt, while the site has no ERP account', async () => {
      const t = await makeTurus({ siteId: ids.noAccount });
      expect((await runPosting(deps())).waiting).toBe(1);
      expect(erp.state.compositeCalls).toBe(0);
      const ob = await outboxOf(t.id);
      expect(ob).toMatchObject({ status: 'pending', attempts: 0 });
      expect(ob.nextAttemptAt.getTime()).toBe(clock.getTime() + 10 * MIN);
      // Leave nothing due for the other tests.
      await db.update(erpOutbox).set({ status: 'dead' }).where(eq(erpOutbox.id, ob.id));
    });
  });
});
