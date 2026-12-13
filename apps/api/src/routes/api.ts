import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { AuthProvider } from '../auth/provider.js';
import { hasRole, type Role } from '../auth/roles.js';
import type { SessionUser } from '../auth/session.js';
import { signInExpired } from '../auth/sign-in-age.js';
import { upsertAppUser } from '../auth/user-sync.js';
import type { Db } from '../db/client.js';
import { appUsers, sites } from '../db/schema.js';
import { createSiteErp } from '../erp/site-erp.js';
import type { ApiDocs } from '../http/openapi.js';
import { adminRoutes } from './admin.js';
import { contextResolver } from './context.js';
import { erpAccountRoutes, type ErpRuntime } from './erp-accounts.js';
import { masterRoutes } from './master.js';
import { siteRoutes } from './sites.js';
import { turusRoutes } from './turus.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the /api auth hook; always non-null inside /api route handlers. */
    user: SessionUser | null;
  }
  interface FastifyContextConfig {
    /** Lowest role allowed on the route. Defaults to 'operator' (admins pass too). */
    minRole?: Role;
  }
}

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

/** Every route in here needs a signed-in user with at least the route's `minRole`. */
export const apiRoutes: FastifyPluginAsync<{
  db: Db;
  auth: AuthProvider | null;
  erp: ErpRuntime;
  docs: ApiDocs;
}> = async (app, { db, auth, erp, docs }) => {
  app.decorateRequest('user', null);
  if (auth) await auth.register(app);

  // onRequest: refuse before the body is parsed (ICT-18). Runs after Clerk's own
  // onRequest hook, which auth.register added above.
  app.addHook('onRequest', async (req, reply) => {
    // Fail closed: without Clerk keys nobody gets in.
    if (!auth) {
      return reply
        .code(503)
        .send({ error: 'Authentication is not configured', code: 'auth_not_configured' });
    }

    const user = auth.authenticate(req);
    if (!user) return reply.code(401).send({ error: 'Unauthorized', code: 'unauthorized' });
    // One sign-in per working day: 8 hours at most, never past midnight WIB.
    if (user.signedInAt && signInExpired(user.signedInAt, new Date())) {
      return reply.code(401).send({ error: 'Sign-in expired', code: 'sign_in_expired' });
    }
    req.user = user;

    const minRole = req.routeOptions.config.minRole ?? 'operator';
    if (!hasRole(user, minRole)) {
      return reply.code(403).send({ error: 'Forbidden', code: 'forbidden' });
    }
  });

  // Turus and user data must never sit in a browser or proxy cache (ICT-18).
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  const findUser = async (clerkUserId: string) =>
    (
      await db
        .select(userColumns)
        .from(appUsers)
        .leftJoin(sites, eq(appUsers.homeSiteId, sites.id))
        .where(eq(appUsers.clerkUserId, clerkUserId))
    )[0];

  /** The signed-in user. Mirrors them into app_users on first call if the webhook hasn't. */
  app.get('/api/me', async (req) => {
    const session = req.user!;
    let row = await findUser(session.clerkUserId);
    if (!row) {
      const { unknownSite } = await upsertAppUser(db, await auth!.fetchUser(session.clerkUserId));
      if (unknownSite) req.log.warn({ site: unknownSite }, 'Clerk user has an unknown site code');
      row = await findUser(session.clerkUserId);
    }
    return {
      id: row?.id ?? null,
      name: row?.name ?? null,
      email: row?.email ?? null,
      nik: row?.nik ?? null,
      // Permissions come from the session token, which Clerk refreshes about every minute.
      role: session.role,
      site: session.siteCode,
    };
  });

  /** Admin only: everyone mirrored from Clerk. Kept for the web app; same as /api/v1/admin/users. */
  app.get('/api/admin/users', { config: { minRole: 'admin' } }, async () => {
    const users = await db
      .select(userColumns)
      .from(appUsers)
      .leftJoin(sites, eq(appUsers.homeSiteId, sites.id))
      .orderBy(appUsers.name);
    return { users };
  });

  docs.add({
    method: 'get',
    path: '/api/me',
    summary: 'Pengguna yang sedang masuk',
    tag: 'Akun',
    minRole: 'operator',
  });
  docs.add({
    method: 'get',
    path: '/api/admin/users',
    summary: 'Semua pengguna (dari Clerk)',
    tag: 'Admin',
    minRole: 'admin',
  });
  docs.add({
    method: 'get',
    path: '/api/v1/admin/erp-accounts',
    summary: 'Akun ERP per site, tanpa password',
    tag: 'Admin',
    minRole: 'admin',
  });
  docs.add({
    method: 'put',
    path: '/api/v1/admin/erp-accounts/:siteId',
    summary: 'Simpan akun ERP site (password kosong = tetap)',
    tag: 'Admin',
    minRole: 'admin',
  });
  docs.add({
    method: 'post',
    path: '/api/v1/admin/erp-accounts/:siteId/test',
    summary: 'Tes login akun ERP site',
    tag: 'Admin',
    minRole: 'admin',
  });

  // Child plugins: they inherit the auth hook above.
  const caller = contextResolver(db, auth);
  const siteErp = createSiteErp(db, erp);
  await app.register(erpAccountRoutes, { db, erp });
  await app.register(adminRoutes, { db, auth, docs });
  await app.register(masterRoutes, { db, siteErp, caller, docs });
  await app.register(siteRoutes, { db, caller, docs });
  await app.register(turusRoutes, { db, siteErp, caller, docs });
};
