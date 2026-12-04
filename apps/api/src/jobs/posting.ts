/**
 * PR posting job (ICT-12): sends one createPRBahanBaku composite per outbox row, with
 * the site's own ERP account, and never creates a duplicate PR.
 *
 * How a row moves (erp_outbox.status):
 *   pending/failed --claim (FOR UPDATE SKIP LOCKED)--> processing
 *   processing --payload saved, then sent--> posted              (ERP answered OK)
 *                                       --> failed / dead        (ERP clearly refused: a
 *                                                                 composite is one ERP
 *                                                                 transaction, nothing kept)
 *                                       --> needs_check          (no clear answer: timeout,
 *                                                                 network, odd response)
 *   processing for too long (process died):
 *     payload NULL  --> pending      (it was never sent)
 *     payload set   --> needs_check  (it may have been sent)
 * With a PR lookup (deps.prLookup: getTimbangInfo → getPRNumber):
 *   - right before sending, a PR already in the ERP is taken as posted, nothing is sent;
 *   - needs_check rows are settled once LOOKUP_DELAY_MS has passed (so an ERP
 *     transaction still running has finished): PR found → posted, none → sent again.
 * Without one, needs_check rows wait for an admin.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { auditLog, erpOutbox, sites, turusDetail, turusHeader } from '../db/schema.js';
import { ErpAccountMissingError, loginForSite } from '../erp/accounts.js';
import type { ErpLogin } from '../erp/envelope.js';
import { ErpError } from '../erp/errors.js';
import type { PrInput } from '../erp/services.js';
import {
  centsOf,
  prLineProblem,
  prLineWeights,
  type CountedLine,
  type ProductType,
} from '../turus/weights.js';
import { ALERT, backoffMs, type JobDeps } from './deps.js';
import { productTypeOf } from './readiness.js';

const BATCH = 5;
/** Waiting for something outside our control (ERP account, product category). */
const WAIT_MS = 10 * 60_000;
/** How long after an unclear post the PR lookup may decide it was not made. */
const LOOKUP_DELAY_MS = 2 * 60_000;

/** "2026-12-03" in Asia/Jakarta. */
const jakartaDate = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(d);

type Outcome =
  | { kind: 'posted'; prNo: string; prId: number | null }
  | { kind: 'wait'; reason: string }
  | { kind: 'dead'; reason: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'unknown'; reason: string };

export async function runPosting(deps: JobDeps) {
  const { db, log } = deps;
  const now = deps.now ?? (() => new Date());
  const result = {
    recovered: 0,
    checked: 0,
    posted: 0,
    failed: 0,
    needsCheck: 0,
    dead: 0,
    waiting: 0,
  };
  if (!deps.erp.services || !deps.erp.masterKey) return result;

  result.recovered = await recoverStale(deps);
  if (deps.prLookup) result.checked = await resolveNeedsCheck(deps);

  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: erpOutbox.id })
      .from(erpOutbox)
      .where(
        and(
          inArray(erpOutbox.status, ['pending', 'failed']),
          lte(erpOutbox.nextAttemptAt, now()),
          inSites(deps),
        ),
      )
      .orderBy(asc(erpOutbox.nextAttemptAt))
      .limit(BATCH)
      .for('update', { skipLocked: true });
    if (due.length === 0) return [];
    return tx
      .update(erpOutbox)
      .set({ status: 'processing', lockedAt: now(), lockedBy: deps.workerId, payload: null })
      .where(
        inArray(
          erpOutbox.id,
          due.map((d) => d.id),
        ),
      )
      .returning({
        id: erpOutbox.id,
        turusId: erpOutbox.turusId,
        siteId: erpOutbox.siteId,
        attempts: erpOutbox.attempts,
      });
  });

  for (const row of claimed) {
    let outcome: Outcome;
    let attempts = row.attempts;
    try {
      outcome = await postOne(deps, row, () => {
        attempts++;
      });
    } catch (err) {
      log.error({ ...ALERT, err, outbox: row.id }, 'PR posting failed unexpectedly');
      // Nothing sent yet: try again later. Maybe sent: treat as unknown, to be safe.
      outcome =
        attempts === row.attempts
          ? {
              kind: 'wait',
              reason: 'Kesalahan internal sebelum mengirim; dicoba lagi, periksa log server',
            }
          : { kind: 'unknown', reason: 'Kesalahan internal saat posting; periksa log server' };
    }
    await finish(deps, row, attempts, outcome);
    if (outcome.kind === 'posted') result.posted++;
    else if (outcome.kind === 'refused' && attempts >= deps.settings.maxAttempts) result.dead++;
    else if (outcome.kind === 'refused') result.failed++;
    else if (outcome.kind === 'unknown') result.needsCheck++;
    else if (outcome.kind === 'dead') result.dead++;
    else result.waiting++;
  }
  return result;
}

/** Builds and sends the PR for one claimed row. Calls `sending()` right before sending. */
async function postOne(
  deps: JobDeps,
  row: { id: string; turusId: string; siteId: string },
  sending: () => void,
): Promise<Outcome> {
  const { db, erp, settings } = deps;
  const [t] = await db.select().from(turusHeader).where(eq(turusHeader.id, row.turusId));
  if (!t || t.status !== 'ready') {
    return { kind: 'dead', reason: `Turus berstatus ${t?.status ?? 'hilang'}, bukan ready` };
  }
  const lines = await db
    .select()
    .from(turusDetail)
    .where(eq(turusDetail.turusId, t.id))
    .orderBy(asc(turusDetail.lineNo));
  if (lines.some((l) => l.parentProductId === null)) {
    return { kind: 'dead', reason: 'Baris turus tanpa item induk (M_Product_ID)' };
  }
  const counted: CountedLine[] = lines.map((l) => ({
    sackCount: l.sackCount,
    kgPerSack: centsOf(l.kgPerSack),
  }));
  const selisih = t.selisihKg === null ? null : centsOf(t.selisihKg);

  // Decision 2026-12-03: a PR line can never be 0 kg or less.
  const problem = prLineProblem(counted, selisih);
  if (problem) return { kind: 'dead', reason: problem };

  let login: ErpLogin;
  try {
    login = (await loginForSite(db, erp.masterKey!, erp.environment, t.siteId)).login;
  } catch (err) {
    if (err instanceof ErpAccountMissingError) return { kind: 'wait', reason: err.message };
    throw err;
  }

  // Never a second PR: if the ERP already has one for this nota, take it.
  if (deps.prLookup) {
    const existing = await deps.prLookup.findByNota(login, t.notaNo, t.notaId);
    if (existing) return { kind: 'posted', ...existing };
  }

  // GABAH matters only when counted < netto (selisih < 0).
  let productType: ProductType | null = t.productType;
  if (selisih !== null && selisih < 0 && !productType) {
    productType = await productTypeOf(deps, login, t.id);
    if (!productType) {
      return { kind: 'wait', reason: 'Menunggu kategori produk (GABAH atau bukan) dari ERP' };
    }
    await db.update(turusHeader).set({ productType }).where(eq(turusHeader.id, t.id));
  }

  const ordered = prLineWeights(counted, selisih, productType ?? 'non_gabah');
  const pr: PrInput = {
    orgId: (await siteOrg(deps, t.siteId))!,
    timbanganId: t.notaId,
    bpartnerId: t.supplierId,
    warehouseId: t.warehouseId,
    dateDoc: jakartaDate(t.createdAt),
    zakTolak: t.zakTolak,
    lines: ordered.map(({ index, qtyKg }) => ({
      productId: lines[index]!.parentProductId!,
      relatedProductId: lines[index]!.productId,
      sacks: lines[index]!.sackCount,
      qtyKg: qtyKg / 100,
    })),
    userId: settings.pr.userId,
    docTypeId: settings.pr.docTypeId,
    priceListId: settings.pr.priceListId,
  };

  // From here on the PR may reach the ERP: save what we send first (no password in it).
  sending();
  await db
    .update(erpOutbox)
    .set({ payload: pr, attempts: sql`${erpOutbox.attempts} + 1` })
    .where(eq(erpOutbox.id, row.id));

  try {
    const { steps } = await erp.services!.createPrBahanBaku(login, pr);
    const header = steps[0];
    const prNo =
      header?.output.DocumentNo ??
      Object.values(header?.output ?? {}).find((v) => v) ??
      (header?.recordId ? String(header.recordId) : null);
    if (!prNo) return { kind: 'unknown', reason: 'ERP menjawab sukses tanpa nomor PR' };
    return { kind: 'posted', prNo, prId: header?.recordId ?? null };
  } catch (err) {
    if (err instanceof ErpError && (err.kind === 'service' || err.kind === 'login')) {
      return { kind: 'refused', reason: err.message };
    }
    const reason = err instanceof Error ? err.message : String(err);
    return { kind: 'unknown', reason: `Hasil posting tidak pasti: ${reason}` };
  }
}

/** The deps.onlySites filter for erp_outbox, or no filter. */
const inSites = (deps: JobDeps) => deps.onlySites && inArray(erpOutbox.siteId, deps.onlySites);

async function siteOrg(deps: JobDeps, siteId: string) {
  const [s] = await deps.db
    .select({ erpOrgId: sites.erpOrgId })
    .from(sites)
    .where(eq(sites.id, siteId));
  return s?.erpOrgId;
}

/** Writes the outcome of one row; on success also marks the turus posted. */
async function finish(
  deps: JobDeps,
  row: { id: string; turusId: string; siteId: string },
  attempts: number,
  outcome: Outcome,
) {
  const { db, settings, log } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const unlock = { lockedAt: null, lockedBy: null };

  await db.transaction(async (tx) => {
    if (outcome.kind === 'posted') {
      await tx
        .update(erpOutbox)
        .set({
          ...unlock,
          status: 'posted',
          prNo: outcome.prNo,
          prId: outcome.prId,
          postedAt: now,
          lastError: null,
        })
        .where(eq(erpOutbox.id, row.id));
      const [t] = await tx
        .update(turusHeader)
        .set({ status: 'posted', prNo: outcome.prNo, prId: outcome.prId, postedAt: now })
        .where(eq(turusHeader.id, row.turusId))
        .returning({ code: turusHeader.code });
      await tx.insert(auditLog).values({
        actorClerkId: 'system',
        action: 'turus.posted',
        entityType: 'turus',
        entityId: t?.code ?? row.turusId,
        siteId: row.siteId,
        changes: { prNo: outcome.prNo, prId: outcome.prId },
      });
      log.info({ turus: t?.code, prNo: outcome.prNo }, 'PR posted');
      return;
    }

    const error = { lastError: outcome.reason.slice(0, 1000), lastErrorAt: now };
    if (outcome.kind === 'wait') {
      // Not an attempt: nothing was sent.
      await tx
        .update(erpOutbox)
        .set({
          ...unlock,
          ...error,
          status: 'pending',
          nextAttemptAt: new Date(now.getTime() + WAIT_MS),
        })
        .where(eq(erpOutbox.id, row.id));
    } else if (outcome.kind === 'refused' && attempts < settings.maxAttempts) {
      await tx
        .update(erpOutbox)
        .set({
          ...unlock,
          ...error,
          status: 'failed',
          nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)),
        })
        .where(eq(erpOutbox.id, row.id));
    } else {
      const status = outcome.kind === 'unknown' ? 'needs_check' : 'dead';
      await tx
        .update(erpOutbox)
        .set({ ...unlock, ...error, status })
        .where(eq(erpOutbox.id, row.id));
      log.warn(
        { ...ALERT, outbox: row.id, status, reason: outcome.reason },
        'PR posting needs attention',
      );
    }
  });
}

/** Rows a dead process left in 'processing'. */
async function recoverStale(deps: JobDeps) {
  const now = (deps.now ?? (() => new Date()))();
  const before = new Date(now.getTime() - deps.settings.staleAfterMs);
  const stale = and(
    eq(erpOutbox.status, 'processing'),
    lt(erpOutbox.lockedAt, before),
    inSites(deps),
  );
  const unlock = { lockedAt: null, lockedBy: null, lastErrorAt: now };
  // Never sent: safe to try again.
  const neverSent = await deps.db
    .update(erpOutbox)
    .set({
      ...unlock,
      status: 'pending',
      lastError: 'Proses terhenti sebelum mengirim; dicoba lagi',
    })
    .where(and(stale, isNull(erpOutbox.payload)))
    .returning({ id: erpOutbox.id });
  // Maybe sent: an admin (or the PR lookup) must check the ERP first.
  const maybeSent = await deps.db
    .update(erpOutbox)
    .set({
      ...unlock,
      status: 'needs_check',
      lastError: 'Proses terhenti saat posting; PR mungkin sudah ada di ERP. Periksa iDempiere.',
    })
    .where(and(stale, isNotNull(erpOutbox.payload)))
    .returning({ id: erpOutbox.id });
  for (const r of maybeSent)
    deps.log.warn({ ...ALERT, outbox: r.id }, 'stale PR post moved to needs_check');
  return neverSent.length + maybeSent.length;
}

/** With a PR lookup service: settle needs_check rows by asking the ERP. */
async function resolveNeedsCheck(deps: JobDeps) {
  const now = deps.now ?? (() => new Date());
  const rows = await deps.db
    .select({
      id: erpOutbox.id,
      turusId: erpOutbox.turusId,
      siteId: erpOutbox.siteId,
      notaNo: turusHeader.notaNo,
      notaId: turusHeader.notaId,
      attempts: erpOutbox.attempts,
    })
    .from(erpOutbox)
    .innerJoin(turusHeader, eq(erpOutbox.turusId, turusHeader.id))
    .where(
      and(
        eq(erpOutbox.status, 'needs_check'),
        lt(erpOutbox.lastErrorAt, new Date(now().getTime() - LOOKUP_DELAY_MS)),
        inSites(deps),
      ),
    )
    .limit(BATCH);
  for (const r of rows) {
    try {
      const { login } = await loginForSite(
        deps.db,
        deps.erp.masterKey!,
        deps.erp.environment,
        r.siteId,
      );
      const found = await deps.prLookup!.findByNota(login, r.notaNo, r.notaId);
      if (found) await finish(deps, r, r.attempts, { kind: 'posted', ...found });
      else {
        await deps.db
          .update(erpOutbox)
          .set({
            status: 'pending',
            nextAttemptAt: now(),
            lastError: 'PR tidak ada di ERP; dikirim ulang',
          })
          .where(and(eq(erpOutbox.id, r.id), eq(erpOutbox.status, 'needs_check')));
      }
    } catch (err) {
      deps.log.warn({ err, outbox: r.id }, 'PR lookup failed; row stays in needs_check');
    }
  }
  return rows.length;
}
