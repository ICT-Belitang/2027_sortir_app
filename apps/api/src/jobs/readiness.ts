/**
 * Readiness job (ICT-12): for each waiting turus, ask the ERP whether weighing is done
 * (getTimbangan, with the site's own account). When it is: store netto and selisih from
 * the ERP, mark the turus ready and queue one outbox row for the PR.
 * Replaces the legacy 2-second job in server.js.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { auditLog, erpOutbox, turusDetail, turusHeader } from '../db/schema.js';
import { ErpAccountMissingError, loginForSite } from '../erp/accounts.js';
import type { ErpLogin } from '../erp/envelope.js';
import { centsOf, kgString, toCents } from '../turus/weights.js';
import { ALERT, type JobDeps } from './deps.js';

const BATCH = 100;

export async function runReadiness(deps: JobDeps) {
  const { db, erp, log } = deps;
  const now = deps.now ?? (() => new Date());
  const result = { checked: 0, ready: 0, notWeighed: 0, skipped: 0, ambiguous: 0 };
  if (!erp.services || !erp.masterKey) return result;
  const services = erp.services;
  const masterKey = erp.masterKey;

  const waiting = await db
    .select({
      id: turusHeader.id,
      code: turusHeader.code,
      siteId: turusHeader.siteId,
      notaId: turusHeader.notaId,
      notaNo: turusHeader.notaNo,
      totalKg: turusHeader.totalKg,
    })
    .from(turusHeader)
    .where(
      and(
        eq(turusHeader.status, 'waiting'),
        deps.onlySites && inArray(turusHeader.siteId, deps.onlySites),
      ),
    )
    .orderBy(asc(turusHeader.createdAt))
    .limit(BATCH);

  // One login per site per pass; null when the site has no ERP account.
  const logins = new Map<string, ErpLogin | null>();
  const loginFor = async (siteId: string) => {
    if (!logins.has(siteId)) {
      try {
        logins.set(siteId, (await loginForSite(db, masterKey, erp.environment, siteId)).login);
      } catch (err) {
        if (!(err instanceof ErpAccountMissingError)) throw err;
        log.warn({ ...ALERT, siteId }, err.message);
        logins.set(siteId, null);
      }
    }
    return logins.get(siteId)!;
  };

  for (const t of waiting) {
    result.checked++;
    try {
      const login = await loginFor(t.siteId);
      if (!login) {
        result.skipped++;
        continue;
      }
      // getTimbangan has no BPR_Timbangan_ID: with two notas of one number we cannot tell
      // whose netto it is, so the turus waits (an admin fixes the number in the ERP).
      const matches = (await services.getTimbangan(login, t.notaNo)).filter(
        (s) => s.notaNo === t.notaNo,
      );
      if (matches.length > 1) {
        result.ambiguous++;
        log.warn({ turus: t.code, notaNo: t.notaNo }, 'nota number is not unique in the ERP');
        continue;
      }
      const [status] = matches;
      if (!status?.weighingDone || status.nettoKg === null) {
        result.notWeighed++;
        continue;
      }

      const nettoCents = toCents(status.nettoKg);
      const selisihCents = centsOf(t.totalKg) - nettoCents;
      const productType = await productTypeOf(deps, login, t.id);

      await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(turusHeader)
          .set({
            status: 'ready',
            readyAt: now(),
            nettoKg: kgString(nettoCents),
            selisihKg: kgString(selisihCents),
            productType,
          })
          // Only if nobody cancelled it meanwhile.
          .where(and(eq(turusHeader.id, t.id), eq(turusHeader.status, 'waiting')))
          .returning({ id: turusHeader.id });
        if (!updated) return;
        await tx
          .insert(erpOutbox)
          .values({ turusId: t.id, siteId: t.siteId, nextAttemptAt: now() })
          .onConflictDoNothing({ target: erpOutbox.turusId });
        await tx.insert(auditLog).values({
          actorClerkId: 'system',
          action: 'turus.ready',
          entityType: 'turus',
          entityId: t.code,
          siteId: t.siteId,
          changes: {
            nettoKg: kgString(nettoCents),
            selisihKg: kgString(selisihCents),
            productType,
          },
        });
        result.ready++;
      });
    } catch (err) {
      // One bad nota must not stop the others; it is tried again next pass.
      result.skipped++;
      log.warn({ err, turus: t.code }, 'readiness check failed');
    }
  }
  return result;
}

/** GABAH or not from the turus' item (all lines share one item category). */
export async function productTypeOf(deps: JobDeps, login: ErpLogin, turusId: string) {
  if (!deps.productTypes) return null;
  const [line] = await deps.db
    .select({ parent: turusDetail.parentProductId })
    .from(turusDetail)
    .where(and(eq(turusDetail.turusId, turusId), sql`${turusDetail.parentProductId} IS NOT NULL`))
    .orderBy(asc(turusDetail.lineNo))
    .limit(1);
  return line?.parent ? deps.productTypes.typeOf(login, line.parent) : null;
}
