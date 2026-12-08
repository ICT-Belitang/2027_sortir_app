/**
 * Turus (sack tally) endpoints (ICT-11). Replaces legacy saveturus, cancelturus,
 * getturus, getturusbyterminal, getturusbyid and getturushdrs.
 *
 * The server, not the browser, decides: user, site and terminal (from the session),
 * supplier and truck (from the nota), names (from the ERP), totals and selisih.
 */
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { hasRole } from '../auth/roles.js';
import type { Db } from '../db/client.js';
import {
  appUsers,
  auditLog,
  erpOutbox,
  terminals,
  turusDetail,
  turusHeader,
} from '../db/schema.js';
import type { SiteErp } from '../erp/site-erp.js';
import { HttpError, parse } from '../http/errors.js';
import type { ApiDocs } from '../http/openapi.js';
import {
  hasTwoDecimals,
  kgString,
  prLineProblem,
  toCents,
  totals,
  type CountedLine,
} from '../turus/weights.js';
import { auditRequest } from './actor.js';
import { requireSite, type Caller, type CallerResolver } from './context.js';
import { notaAmbiguous, TRUCK_TYPES } from './master.js';

const id = z.number().int().positive();
/** Kg per sack: > 0, at most 2 decimals, at most 1,000 kg. */
const kgPerSack = z.number().positive().max(1000).refine(hasTwoDecimals, 'at most 2 decimals');

const LineBody = z.strictObject({
  /** Item (M_Product_ID) from /master/products. */
  parentProductId: id,
  /** Grade (RelatedProduct_ID) from /master/products/{id}/grades. */
  productId: id,
  sackCount: z.number().int().positive().max(100_000),
  /** Defaults to the header's kgPerSack. */
  kgPerSack: kgPerSack.optional(),
});

const CreateBody = z.strictObject({
  notaNo: z.string().trim().min(1).max(60),
  warehouseId: id,
  kgPerSack,
  zakTolak: z.number().int().min(0).max(100_000).default(0),
  rombongan: z.string().trim().max(100).optional(),
  truckType: z
    .string()
    .refine((t) => TRUCK_TYPES.some((x) => x.name === t), 'unknown truck type')
    .optional(),
  lines: z
    .array(LineBody)
    .min(1)
    .max(50)
    .refine((ls) => new Set(ls.map((l) => l.productId)).size === ls.length, 'duplicate grade'),
});

const CodeParams = z.object({ code: z.string().regex(/^TRS-\d{8}-\d{4,}$/) });
const CancelBody = z.strictObject({ reason: z.string().trim().min(3).max(200) });
const ListQuery = z.object({
  status: z.enum(['waiting', 'ready', 'posted', 'cancelled']).optional(),
  /** Only turus of this terminal (must be in your site). */
  terminalId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(300).default(100),
});

/** True for the "one active turus per nota" unique index (ICT-23). */
function isNotaTaken(err: unknown): boolean {
  for (let e = err as { code?: string; constraint?: string; cause?: unknown } | undefined; e;) {
    if (e.code === '23505' && e.constraint === 'turus_header_active_nota_uq') return true;
    e = e.cause as typeof e;
  }
  return false;
}

const notaTaken = (notaNo: string) =>
  new HttpError(409, 'nota_taken', `Nota ${notaNo} sudah disortir`);

const headerColumns = {
  id: turusHeader.id,
  code: turusHeader.code,
  status: turusHeader.status,
  siteId: turusHeader.siteId,
  terminalId: turusHeader.terminalId,
  terminalCode: terminals.code,
  createdBy: appUsers.name,
  createdAt: turusHeader.createdAt,
  notaId: turusHeader.notaId,
  notaNo: turusHeader.notaNo,
  supplierId: turusHeader.supplierId,
  supplierName: turusHeader.supplierName,
  warehouseId: turusHeader.warehouseId,
  warehouseName: turusHeader.warehouseName,
  rombongan: turusHeader.rombongan,
  truckType: turusHeader.truckType,
  truckPlate: turusHeader.truckPlate,
  kgPerSack: turusHeader.kgPerSack,
  totalSacks: turusHeader.totalSacks,
  totalKg: turusHeader.totalKg,
  nettoKg: turusHeader.nettoKg,
  selisihKg: turusHeader.selisihKg,
  zakTolak: turusHeader.zakTolak,
  productType: turusHeader.productType,
  readyAt: turusHeader.readyAt,
  prNo: turusHeader.prNo,
  postedAt: turusHeader.postedAt,
  cancelledAt: turusHeader.cancelledAt,
  cancelReason: turusHeader.cancelReason,
  /** PR posting (ICT-16 history): null until weighing is done and the PR is queued. */
  erpStatus: erpOutbox.status,
  erpAttempts: erpOutbox.attempts,
  erpLastError: erpOutbox.lastError,
};

export const turusRoutes: FastifyPluginAsync<{
  db: Db;
  siteErp: SiteErp;
  caller: CallerResolver;
  docs: ApiDocs;
}> = async (app, { db, siteErp, caller, docs }) => {
  const tag = 'Turus';

  const selectHeaders = (where: SQL | undefined) =>
    db
      .select(headerColumns)
      .from(turusHeader)
      .leftJoin(terminals, eq(turusHeader.terminalId, terminals.id))
      .innerJoin(appUsers, eq(turusHeader.createdBy, appUsers.id))
      .leftJoin(erpOutbox, eq(erpOutbox.turusId, turusHeader.id))
      .where(where);

  /** Header + lines; 404 unless the caller's site owns it (admins see every site). */
  async function loadTurus(c: Caller, code: string) {
    const [header] = await selectHeaders(eq(turusHeader.code, code));
    if (!header || (header.siteId !== c.site?.id && !hasRole(c, 'admin'))) {
      throw new HttpError(404, 'turus_not_found', `Turus ${code} tidak ditemukan`);
    }
    const lines = await db
      .select({
        lineNo: turusDetail.lineNo,
        parentProductId: turusDetail.parentProductId,
        parentProductName: turusDetail.parentProductName,
        productId: turusDetail.productId,
        productName: turusDetail.productName,
        sackCount: turusDetail.sackCount,
        kgPerSack: turusDetail.kgPerSack,
        weightKg: turusDetail.weightKg,
      })
      .from(turusDetail)
      .where(eq(turusDetail.turusId, header.id))
      .orderBy(asc(turusDetail.lineNo));
    return { ...header, lines };
  }

  docs.add({
    method: 'post',
    path: '/api/v1/turus',
    summary: 'Simpan turus baru untuk satu nota (header dan baris dalam satu transaksi)',
    tag,
    minRole: 'operator',
    body: CreateBody,
    responses: {
      201: 'Turus tersimpan',
      404: 'Nota tidak ditemukan di site ini',
      409: 'Nota sudah disortir, nomor nota ganda di ERP, atau belum memakai terminal',
      422: 'Baris PR akan 0 kg atau kurang, atau gudang/grade tidak valid',
      502: 'ERP error',
      503: 'Akun ERP site belum diatur',
    },
  });
  app.post('/api/v1/turus', async (req, reply) => {
    const body = parse(CreateBody, req.body);
    const c = await caller(req);
    const site = requireSite(c);
    if (!c.terminal || c.terminal.siteId !== site.id) {
      throw new HttpError(409, 'no_terminal', 'Pilih terminal terlebih dahulu');
    }

    // The nota must be a BELI nota of this site, not taken yet.
    const same = (await siteErp.notas(site.id)).filter((n) => n.notaNo === body.notaNo);
    if (same.length > 1) throw notaAmbiguous(body.notaNo);
    const [nota] = same;
    if (!nota) {
      throw new HttpError(404, 'nota_not_found', `Nota ${body.notaNo} tidak ditemukan di site ini`);
    }
    const [active] = await db
      .select({ id: turusHeader.id })
      .from(turusHeader)
      .where(
        and(
          eq(turusHeader.siteId, site.id),
          eq(turusHeader.notaId, nota.timbanganId),
          inArray(turusHeader.status, ['waiting', 'ready', 'posted']),
        ),
      );
    if (active) throw notaTaken(nota.notaNo);

    const info = (await siteErp.notaInfo(site.id, nota.notaNo)).find(
      (i) => i.timbanganId === nota.timbanganId,
    );
    const supplierName =
      info?.supplierName ??
      (await siteErp.suppliers(site.id)).find((s) => s.bpartnerId === nota.bpartnerId)?.name;
    if (!supplierName) {
      throw new HttpError(422, 'supplier_unknown', 'Supplier nota tidak ditemukan di ERP');
    }

    const warehouse = (await siteErp.warehouses(site.id)).find(
      (w) => w.warehouseId === body.warehouseId,
    );
    if (!warehouse) {
      throw new HttpError(422, 'warehouse_invalid', 'Gudang tidak ada di site ini', [
        'warehouseId',
      ]);
    }

    // Names come from the ERP; each grade must belong to its item.
    const products = await siteErp.products(site.id);
    const lines = await Promise.all(
      body.lines.map(async (l, i) => {
        const parent = products.find((p) => p.productId === l.parentProductId);
        const grade = parent
          ? (await siteErp.grades(site.id, l.parentProductId)).find(
              (g) => g.relatedProductId === l.productId,
            )
          : undefined;
        if (!parent || !grade) {
          throw new HttpError(422, 'grade_invalid', `Item/grade baris ${i + 1} tidak valid`, [
            `lines.${i}.${parent ? 'productId' : 'parentProductId'}`,
          ]);
        }
        return {
          lineNo: i + 1,
          productId: grade.relatedProductId,
          productName: grade.name,
          parentProductId: parent.productId,
          parentProductName: parent.name,
          sackCount: l.sackCount,
          kgPerSack: toCents(l.kgPerSack ?? body.kgPerSack),
        };
      }),
    );

    const counted: CountedLine[] = lines;
    const nettoCents = nota.weighingDone && nota.nettoKg !== null ? toCents(nota.nettoKg) : null;
    const sum = totals(counted, nettoCents);
    const problem = prLineProblem(counted, sum.selisihKg);
    if (problem) throw new HttpError(422, 'pr_line_not_positive', problem, ['lines']);

    let code: string;
    try {
      code = await db.transaction(async (tx) => {
        const [h] = await tx
          .insert(turusHeader)
          .values({
            siteId: site.id,
            terminalId: c.terminal!.id,
            createdBy: c.userId,
            notaId: nota.timbanganId,
            notaNo: nota.notaNo,
            supplierId: nota.bpartnerId,
            supplierName,
            warehouseId: warehouse.warehouseId,
            warehouseName: warehouse.name,
            rombongan: body.rombongan || null,
            truckType: body.truckType ?? null,
            truckPlate: nota.vehicleNo,
            kgPerSack: kgString(toCents(body.kgPerSack)),
            totalSacks: sum.totalSacks,
            totalKg: kgString(sum.totalKg),
            nettoKg: nettoCents === null ? null : kgString(nettoCents),
            selisihKg: sum.selisihKg === null ? null : kgString(sum.selisihKg),
            zakTolak: body.zakTolak,
          })
          .returning({ id: turusHeader.id, code: turusHeader.code });
        await tx
          .insert(turusDetail)
          .values(lines.map((l) => ({ ...l, turusId: h!.id, kgPerSack: kgString(l.kgPerSack) })));
        await tx.insert(auditLog).values({
          actorUserId: c.userId,
          actorClerkId: c.clerkUserId,
          ...auditRequest(req),
          action: 'turus.create',
          entityType: 'turus',
          entityId: h!.code,
          siteId: site.id,
          changes: {
            notaNo: nota.notaNo,
            lines: lines.length,
            totalSacks: sum.totalSacks,
            totalKg: kgString(sum.totalKg),
          },
        });
        return h!.code;
      });
    } catch (err) {
      // Another terminal saved the same nota a moment ago.
      if (isNotaTaken(err)) throw notaTaken(nota.notaNo);
      throw err;
    }
    siteErp.forgetNotas(site.id);
    return reply.code(201).send(await loadTurus(c, code));
  });

  docs.add({
    method: 'get',
    path: '/api/v1/turus',
    summary: 'Daftar turus site Anda, terbaru dulu',
    tag,
    minRole: 'operator',
    query: ListQuery,
  });
  app.get('/api/v1/turus', async (req) => {
    const q = parse(ListQuery, req.query);
    const site = requireSite(await caller(req));
    const where = and(
      eq(turusHeader.siteId, site.id),
      q.status ? eq(turusHeader.status, q.status) : undefined,
      q.terminalId ? eq(turusHeader.terminalId, q.terminalId) : undefined,
    );
    const turus = await selectHeaders(where).orderBy(desc(turusHeader.createdAt)).limit(q.limit);
    return { turus };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/turus/:code',
    summary: 'Satu turus dengan barisnya',
    tag,
    minRole: 'operator',
    params: CodeParams,
    responses: { 404: 'Turus tidak ditemukan' },
  });
  app.get('/api/v1/turus/:code', async (req) => {
    const { code } = parse(CodeParams, req.params);
    return loadTurus(await caller(req), code);
  });

  docs.add({
    method: 'post',
    path: '/api/v1/turus/:code/cancel',
    summary: 'Batalkan turus yang belum diposting ke ERP; notanya bisa disortir lagi',
    tag,
    minRole: 'operator',
    params: CodeParams,
    body: CancelBody,
    responses: {
      404: 'Turus tidak ditemukan',
      409: 'Sudah dibatalkan, atau PR sudah/sedang diposting',
    },
  });
  app.post('/api/v1/turus/:code/cancel', async (req) => {
    const { code } = parse(CodeParams, req.params);
    const { reason } = parse(CancelBody, req.body);
    const c = await caller(req);
    const current = await loadTurus(c, code);

    await db.transaction(async (tx) => {
      const [h] = await tx
        .select({ id: turusHeader.id, status: turusHeader.status, prNo: turusHeader.prNo })
        .from(turusHeader)
        .where(eq(turusHeader.id, current.id))
        .for('update');
      if (h!.status === 'cancelled') {
        throw new HttpError(409, 'already_cancelled', `Turus ${code} sudah dibatalkan`);
      }
      if (h!.status === 'posted' || h!.prNo) {
        throw new HttpError(409, 'already_posted', `PR turus ${code} sudah dibuat di ERP`);
      }
      const [outbox] = await tx
        .select({ id: erpOutbox.id, status: erpOutbox.status })
        .from(erpOutbox)
        .where(eq(erpOutbox.turusId, h!.id))
        .for('update');
      if (outbox && (outbox.status === 'processing' || outbox.status === 'posted')) {
        throw new HttpError(409, 'posting_in_progress', `PR turus ${code} sedang diposting`);
      }
      if (outbox) await tx.delete(erpOutbox).where(eq(erpOutbox.id, outbox.id));

      await tx
        .update(turusHeader)
        .set({
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: c.userId,
          cancelReason: reason,
        })
        .where(eq(turusHeader.id, h!.id));
      await tx.insert(auditLog).values({
        actorUserId: c.userId,
        actorClerkId: c.clerkUserId,
        ...auditRequest(req),
        action: 'turus.cancel',
        entityType: 'turus',
        entityId: code,
        siteId: current.siteId,
        changes: { status: { from: h!.status, to: 'cancelled' }, reason },
      });
    });
    siteErp.forgetNotas(current.siteId);
    return loadTurus(c, code);
  });
};
