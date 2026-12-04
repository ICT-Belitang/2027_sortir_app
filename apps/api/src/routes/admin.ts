/**
 * Admin endpoints (ICT-13): the ERP sync monitor, retry, and user access.
 * Replaces the legacy turus_error_logs table, which nobody could see without SQL.
 * Every route needs the admin role; every change is written to audit_log.
 */
import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AuthProvider } from '../auth/provider.js';
import { ROLES } from '../auth/roles.js';
import { upsertAppUser } from '../auth/user-sync.js';
import type { Db } from '../db/client.js';
import { appUsers, auditLog, erpOutbox, sites, turusHeader } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import type { ApiDocs } from '../http/openapi.js';
import { actorOf, auditActor } from './actor.js';

const OUTBOX_STATUSES = [
  'pending',
  'processing',
  'posted',
  'failed',
  'needs_check',
  'dead',
] as const;
/** Rows an admin may send again. The posting job still asks the ERP for an existing PR
 * before it sends, so a retry can never make a second PR. */
const RETRYABLE = ['failed', 'needs_check', 'dead'] as const;

const admin = { config: { minRole: 'admin' as const } };
const tag = 'Admin';

const SyncQuery = z.strictObject({
  status: z.enum(OUTBOX_STATUSES).optional(),
  site: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const IdParams = z.object({ id: z.uuid() });
const RetryBody = z.strictObject({
  reason: z.string().trim().min(3, 'Alasan minimal 3 karakter').max(500),
});
const AccessBody = z
  .strictObject({
    role: z.enum(ROLES).optional(),
    /** sites.code, or null to take the site away. */
    siteCode: z.string().trim().min(1).nullable().optional(),
  })
  .refine((b) => b.role !== undefined || b.siteCode !== undefined, {
    message: 'Isi role atau siteCode',
  });

const syncColumns = {
  id: erpOutbox.id,
  status: erpOutbox.status,
  attempts: erpOutbox.attempts,
  nextAttemptAt: erpOutbox.nextAttemptAt,
  lockedBy: erpOutbox.lockedBy,
  lastError: erpOutbox.lastError,
  lastErrorAt: erpOutbox.lastErrorAt,
  prNo: erpOutbox.prNo,
  prId: erpOutbox.prId,
  postedAt: erpOutbox.postedAt,
  createdAt: erpOutbox.createdAt,
  updatedAt: erpOutbox.updatedAt,
  turusCode: turusHeader.code,
  turusStatus: turusHeader.status,
  notaNo: turusHeader.notaNo,
  totalKg: turusHeader.totalKg,
  nettoKg: turusHeader.nettoKg,
  selisihKg: turusHeader.selisihKg,
  siteCode: sites.code,
};

const userColumns = {
  id: appUsers.id,
  clerkUserId: appUsers.clerkUserId,
  name: appUsers.name,
  email: appUsers.email,
  nik: appUsers.nik,
  role: appUsers.role,
  siteCode: sites.code,
  isActive: appUsers.isActive,
  lastSyncedAt: appUsers.lastSyncedAt,
};

export const adminRoutes: FastifyPluginAsync<{
  db: Db;
  auth: AuthProvider | null;
  docs: ApiDocs;
}> = async (app, { db, auth, docs }) => {
  const siteByCode = async (code: string) =>
    (await db.select().from(sites).where(eq(sites.code, code)))[0];

  // --- ERP sync monitor -------------------------------------------------------------

  docs.add({
    method: 'get',
    path: '/api/v1/admin/erp-sync',
    summary: 'Status posting PR ke ERP: jumlah per status dan daftar baris',
    tag,
    minRole: 'admin',
    query: SyncQuery,
  });
  app.get('/api/v1/admin/erp-sync', admin, async (req) => {
    const q = parse(SyncQuery, req.query);
    let siteId: string | undefined;
    if (q.site) {
      const site = await siteByCode(q.site);
      if (!site) throw new HttpError(404, 'site_not_found', 'Site tidak ditemukan');
      siteId = site.id;
    }
    const inSite = siteId ? eq(erpOutbox.siteId, siteId) : undefined;

    const byStatus = await db
      .select({ status: erpOutbox.status, n: count() })
      .from(erpOutbox)
      .where(inSite)
      .groupBy(erpOutbox.status);
    const [waiting] = await db
      .select({ n: count() })
      .from(turusHeader)
      .where(
        and(eq(turusHeader.status, 'waiting'), siteId ? eq(turusHeader.siteId, siteId) : undefined),
      );
    const counts: Record<string, number> = { waiting: waiting?.n ?? 0 };
    for (const s of OUTBOX_STATUSES) counts[s] = 0;
    for (const r of byStatus) counts[r.status] = r.n;

    const where: (SQL | undefined)[] = [inSite];
    if (q.status) where.push(eq(erpOutbox.status, q.status));
    const rows = await db
      .select(syncColumns)
      .from(erpOutbox)
      .innerJoin(turusHeader, eq(erpOutbox.turusId, turusHeader.id))
      .innerJoin(sites, eq(erpOutbox.siteId, sites.id))
      .where(and(...where))
      .orderBy(desc(erpOutbox.updatedAt))
      .limit(q.limit);
    return { counts, rows };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/admin/erp-sync/:id',
    summary: 'Satu baris posting PR: error terakhir dan data yang dikirim',
    tag,
    minRole: 'admin',
    params: IdParams,
    responses: { 404: 'Baris tidak ditemukan' },
  });
  app.get('/api/v1/admin/erp-sync/:id', admin, async (req) => {
    const { id } = parse(IdParams, req.params);
    const [row] = await db
      .select({ ...syncColumns, payload: erpOutbox.payload })
      .from(erpOutbox)
      .innerJoin(turusHeader, eq(erpOutbox.turusId, turusHeader.id))
      .innerJoin(sites, eq(erpOutbox.siteId, sites.id))
      .where(eq(erpOutbox.id, id));
    if (!row) throw new HttpError(404, 'not_found', 'Baris posting tidak ditemukan');
    return { row };
  });

  docs.add({
    method: 'post',
    path: '/api/v1/admin/erp-sync/:id/retry',
    summary: 'Kirim ulang PR yang gagal, perlu dicek, atau mati (cek PR di ERP dulu)',
    tag,
    minRole: 'admin',
    params: IdParams,
    body: RetryBody,
    responses: { 404: 'Baris tidak ditemukan', 409: 'Status baris tidak bisa dikirim ulang' },
  });
  app.post('/api/v1/admin/erp-sync/:id/retry', admin, async (req) => {
    const { id } = parse(IdParams, req.params);
    const { reason } = parse(RetryBody, req.body);
    const actor = await actorOf(db, req);

    return db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          status: erpOutbox.status,
          attempts: erpOutbox.attempts,
          lastError: erpOutbox.lastError,
          siteId: erpOutbox.siteId,
          turusCode: turusHeader.code,
          turusStatus: turusHeader.status,
        })
        .from(erpOutbox)
        .innerJoin(turusHeader, eq(erpOutbox.turusId, turusHeader.id))
        .where(eq(erpOutbox.id, id))
        .for('update', { of: erpOutbox });
      if (!current) throw new HttpError(404, 'not_found', 'Baris posting tidak ditemukan');
      if (!(RETRYABLE as readonly string[]).includes(current.status)) {
        throw new HttpError(
          409,
          'not_retryable',
          `Baris berstatus ${current.status}; hanya failed, needs_check atau dead yang bisa dikirim ulang`,
        );
      }
      if (current.turusStatus !== 'ready') {
        throw new HttpError(
          409,
          'not_retryable',
          `Turus ${current.turusCode} berstatus ${current.turusStatus}, bukan ready`,
        );
      }

      const [row] = await tx
        .update(erpOutbox)
        .set({
          status: 'pending',
          // A fresh set of attempts; the last error stays visible until the next one.
          attempts: 0,
          nextAttemptAt: new Date(),
          lockedAt: null,
          lockedBy: null,
        })
        .where(and(eq(erpOutbox.id, id), inArray(erpOutbox.status, [...RETRYABLE])))
        .returning({ id: erpOutbox.id, status: erpOutbox.status });
      await tx.insert(auditLog).values({
        ...auditActor(actor),
        action: 'erp_outbox.retry',
        entityType: 'turus',
        entityId: current.turusCode,
        siteId: current.siteId,
        changes: {
          status: { from: current.status, to: 'pending' },
          attempts: { from: current.attempts, to: 0 },
          lastError: current.lastError,
          reason,
        },
      });
      req.log.info({ outbox: id, from: current.status }, 'PR posting retried by admin');
      return { row };
    });
  });

  // --- Users ---------------------------------------------------------------------------

  docs.add({
    method: 'get',
    path: '/api/v1/admin/users',
    summary: 'Semua pengguna (dari Clerk), dengan role dan site',
    tag,
    minRole: 'admin',
  });
  app.get('/api/v1/admin/users', admin, async () => ({
    users: await db
      .select(userColumns)
      .from(appUsers)
      .leftJoin(sites, eq(appUsers.homeSiteId, sites.id))
      .orderBy(appUsers.name),
  }));

  docs.add({
    method: 'patch',
    path: '/api/v1/admin/users/:id',
    summary: 'Ubah role atau site pengguna (disimpan di Clerk)',
    tag,
    minRole: 'admin',
    params: IdParams,
    body: AccessBody,
    responses: {
      404: 'Pengguna atau site tidak ditemukan',
      409: 'Tidak bisa menurunkan role sendiri',
      502: 'Clerk menolak perubahan',
    },
  });
  app.patch('/api/v1/admin/users/:id', admin, async (req) => {
    const { id } = parse(IdParams, req.params);
    const body = parse(AccessBody, req.body);

    const [user] = await db
      .select(userColumns)
      .from(appUsers)
      .leftJoin(sites, eq(appUsers.homeSiteId, sites.id))
      .where(eq(appUsers.id, id));
    if (!user) throw new HttpError(404, 'user_not_found', 'Pengguna tidak ditemukan');
    if (body.siteCode) {
      const site = await siteByCode(body.siteCode);
      if (!site?.isActive) throw new HttpError(404, 'site_not_found', 'Site tidak ditemukan');
    }
    // Keeps at least the admin making the change: no locking yourself out.
    if (user.clerkUserId === req.user!.clerkUserId && body.role === 'operator') {
      throw new HttpError(409, 'cannot_demote_self', 'Anda tidak bisa menurunkan role sendiri');
    }

    const access: { role?: string; site?: string | null } = {};
    if (body.role !== undefined) access.role = body.role;
    if (body.siteCode !== undefined) access.site = body.siteCode;

    let updated;
    try {
      updated = await auth!.updateAccess(user.clerkUserId, access);
    } catch (err) {
      req.log.error({ err, user: user.clerkUserId }, 'Clerk metadata update failed');
      throw new HttpError(502, 'clerk_error', 'Clerk menolak perubahan; coba lagi');
    }
    // Mirror now instead of waiting for the webhook.
    const { unknownSite } = await upsertAppUser(db, updated);
    if (unknownSite) req.log.warn({ site: unknownSite }, 'Clerk user has an unknown site code');

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (body.role !== undefined && body.role !== user.role) {
      changes.role = { from: user.role, to: body.role };
    }
    if (body.siteCode !== undefined && body.siteCode !== user.siteCode) {
      changes.site = { from: user.siteCode, to: body.siteCode };
    }
    await db.insert(auditLog).values({
      ...auditActor(await actorOf(db, req)),
      action: 'user.access',
      entityType: 'user',
      entityId: user.clerkUserId,
      changes,
    });

    const [row] = await db
      .select(userColumns)
      .from(appUsers)
      .leftJoin(sites, eq(appUsers.homeSiteId, sites.id))
      .where(eq(appUsers.id, id));
    // The user's session token carries the old role/site for up to about a minute.
    return { user: row };
  });
};
