import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { AuthProvider } from '../auth/provider.js';
import { hasRole, type Role } from '../auth/roles.js';
import type { SessionUser } from '../auth/session.js';
import { upsertAppUser } from '../auth/user-sync.js';
import type { Db } from '../db/client.js';
import { appUsers, sites } from '../db/schema.js';
import { erpAccountRoutes, type ErpRuntime } from './erp-accounts.js';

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
}> = async (app, { db, auth, erp }) => {
  app.decorateRequest('user', null);
  if (auth) await auth.register(app);

  app.addHook('preHandler', async (req, reply) => {
    // Fail closed: without Clerk keys nobody gets in.
    if (!auth) return reply.code(503).send({ error: 'Authentication is not configured' });

    const user = auth.authenticate(req);
    if (!user) return reply.code(401).send({ error: 'Unauthorized' });
    req.user = user;

    const minRole = req.routeOptions.config.minRole ?? 'operator';
    if (!hasRole(user, minRole)) return reply.code(403).send({ error: 'Forbidden' });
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

  /** Admin only: everyone mirrored from Clerk. */
  app.get('/api/admin/users', { config: { minRole: 'admin' } }, async () => {
    const users = await db
      .select(userColumns)
      .from(appUsers)
      .leftJoin(sites, eq(appUsers.homeSiteId, sites.id))
      .orderBy(appUsers.name);
    return { users };
  });

  // Child plugin: inherits the auth hook above.
  await app.register(erpAccountRoutes, { db, erp });
};
