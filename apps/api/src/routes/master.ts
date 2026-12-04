/**
 * Master data for the sortir screen (ICT-11), read from the ERP with the caller's site
 * account and cached briefly (site-erp.ts). Replaces legacy /apiturus/v1/get*.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { turusHeader } from '../db/schema.js';
import type { SiteErp } from '../erp/site-erp.js';
import { HttpError, parse } from '../http/errors.js';
import type { ApiDocs } from '../http/openapi.js';
import { kgString, toCents } from '../turus/weights.js';
import { requireSite, type CallerResolver } from './context.js';

/** Legacy getJenisTruk returned this one fixed entry; kept until the ERP has a list. */
export const TRUCK_TYPES = [{ id: 1, name: 'Default Truck' }];

const NotaParams = z.object({ notaNo: z.string().trim().min(1).max(60) });
const ProductParams = z.object({ productId: z.coerce.number().int().positive() });

const kg = (v: number | null) => (v === null ? null : kgString(toCents(v)));

/**
 * The ERP should keep nota numbers unique but does not enforce it. The turus, the PR
 * lookup and the readiness check all find a nota by number, so a number held by two
 * notas is refused instead of guessing which one the operator meant.
 */
export const notaAmbiguous = (notaNo: string) =>
  new HttpError(
    409,
    'nota_ambiguous',
    `Nomor nota ${notaNo} dipakai lebih dari satu nota timbang di ERP. Hubungi admin untuk memperbaikinya.`,
  );

export const duplicateNotaNos = (notas: { notaNo: string }[]) => {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const n of notas) (seen.has(n.notaNo) ? dup : seen).add(n.notaNo);
  return dup;
};

export const masterRoutes: FastifyPluginAsync<{
  db: Db;
  siteErp: SiteErp;
  caller: CallerResolver;
  docs: ApiDocs;
}> = async (app, { db, siteErp, caller, docs }) => {
  const tag = 'Master data';
  const responses = { 502: 'ERP error', 503: 'Akun ERP site belum diatur' };

  /** notaIds of the site that already have an active (not cancelled) turus. */
  const takenNotaIds = async (siteId: string, notaIds: number[]) => {
    if (notaIds.length === 0) return new Set<number>();
    const rows = await db
      .select({ notaId: turusHeader.notaId })
      .from(turusHeader)
      .where(
        and(
          eq(turusHeader.siteId, siteId),
          ne(turusHeader.status, 'cancelled'),
          inArray(turusHeader.notaId, notaIds),
        ),
      );
    return new Set(rows.map((r) => r.notaId));
  };

  docs.add({
    method: 'get',
    path: '/api/v1/master/notas',
    summary: 'Nota timbang (BELI) site ini yang belum punya turus aktif',
    tag,
    minRole: 'operator',
    responses,
  });
  app.get('/api/v1/master/notas', async (req) => {
    const site = requireSite(await caller(req));
    const notas = await siteErp.notas(site.id);
    const duplicates = duplicateNotaNos(notas);
    // ICT-23: a nota with an active turus can't be picked again.
    const taken = await takenNotaIds(
      site.id,
      notas.map((n) => n.timbanganId),
    );
    return {
      notas: notas
        .filter((n) => !taken.has(n.timbanganId))
        .map((n) => ({
          notaId: n.timbanganId,
          notaNo: n.notaNo,
          supplierId: n.bpartnerId,
          productId: n.productId,
          truckPlate: n.vehicleNo,
          grossKg: kg(n.grossKg),
          tareKg: kg(n.tareKg),
          nettoKg: kg(n.nettoKg),
          weighingDone: n.weighingDone,
          // Shown but not selectable on the screen (see notaAmbiguous).
          duplicate: duplicates.has(n.notaNo),
        })),
    };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/notas/:notaNo',
    summary: 'Detail satu nota timbang site ini (supplier, kendaraan, berat)',
    tag,
    minRole: 'operator',
    params: NotaParams,
    responses: {
      404: 'Nota tidak ditemukan di site ini',
      409: 'Nomor nota dipakai lebih dari satu nota di ERP (nota_ambiguous)',
      ...responses,
    },
  });
  app.get('/api/v1/master/notas/:notaNo', async (req) => {
    const { notaNo } = parse(NotaParams, req.params);
    const site = requireSite(await caller(req));
    // The ERP looks notas up by number only: check it belongs to this site.
    const same = (await siteErp.notas(site.id)).filter((n) => n.notaNo === notaNo);
    if (same.length > 1) throw notaAmbiguous(notaNo);
    const [own] = same;
    const info =
      own &&
      (await siteErp.notaInfo(site.id, notaNo)).find((i) => i.timbanganId === own.timbanganId);
    if (!own || !info)
      throw new HttpError(404, 'nota_not_found', 'Nota tidak ditemukan di site ini');
    const taken = await takenNotaIds(site.id, [own.timbanganId]);
    return {
      notaId: info.timbanganId,
      notaNo: info.notaNo,
      supplierId: info.bpartnerId,
      supplierName: info.supplierName,
      productId: info.productId,
      productName: info.productName,
      truckPlate: info.vehicleNo,
      startedAt: info.startedAt,
      grossKg: kg(info.grossKg),
      tareKg: kg(info.tareKg),
      nettoKg: kg(info.nettoKg),
      weighingDone: info.weighingDone,
      hasActiveTurus: taken.size > 0,
    };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/suppliers',
    summary: 'Supplier (vendor ERP)',
    tag,
    minRole: 'operator',
    responses,
  });
  app.get('/api/v1/master/suppliers', async (req) => {
    const site = requireSite(await caller(req));
    const vendors = await siteErp.suppliers(site.id);
    return { suppliers: vendors.map((v) => ({ id: v.bpartnerId, code: v.code, name: v.name })) };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/warehouses',
    summary: 'Gudang aktif site ini',
    tag,
    minRole: 'operator',
    responses,
  });
  app.get('/api/v1/master/warehouses', async (req) => {
    const site = requireSite(await caller(req));
    const rows = await siteErp.warehouses(site.id);
    return { warehouses: rows.map((w) => ({ id: w.warehouseId, code: w.code, name: w.name })) };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/products',
    summary: 'Item gabah/beras yang punya sub-item',
    tag,
    minRole: 'operator',
    responses,
  });
  app.get('/api/v1/master/products', async (req) => {
    const site = requireSite(await caller(req));
    const rows = await siteErp.products(site.id);
    return { products: rows.map((p) => ({ id: p.productId, code: p.code, name: p.name })) };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/products/:productId/grades',
    summary: 'Sub-item (grade) dari satu item',
    tag,
    minRole: 'operator',
    params: ProductParams,
    responses,
  });
  app.get('/api/v1/master/products/:productId/grades', async (req) => {
    const { productId } = parse(ProductParams, req.params);
    const site = requireSite(await caller(req));
    const rows = await siteErp.grades(site.id, productId);
    return {
      grades: rows.map((g) => ({
        id: g.relatedProductId,
        productId: g.productId,
        code: g.code,
        name: g.name,
      })),
    };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/products/:productId/type',
    summary: 'GABAH atau bukan (kategori produk ERP), untuk pratinjau PR',
    tag,
    minRole: 'operator',
    params: ProductParams,
    responses,
  });
  app.get('/api/v1/master/products/:productId/type', async (req) => {
    const { productId } = parse(ProductParams, req.params);
    const site = requireSite(await caller(req));
    // null: the ERP gives no category; the PR then waits only when selisih < 0.
    return { productId, productType: await siteErp.productType(site.id, productId) };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/master/truck-types',
    summary: 'Jenis truk',
    tag,
    minRole: 'operator',
  });
  app.get('/api/v1/master/truck-types', async () => ({ truckTypes: TRUCK_TYPES }));
};
