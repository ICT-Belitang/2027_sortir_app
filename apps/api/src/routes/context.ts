/**
 * Who is calling (ICT-11): the app user, their site and their terminal, taken from the
 * verified session and the database, never from the request body.
 */
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { AuthProvider } from '../auth/provider.js';
import type { Role } from '../auth/roles.js';
import { upsertAppUser } from '../auth/user-sync.js';
import type { Db } from '../db/client.js';
import { appUsers, sites, terminals } from '../db/schema.js';
import { HttpError } from '../http/errors.js';

export interface CallerSite {
  id: string;
  code: string;
  name: string;
  erpOrgId: number;
}

export interface Caller {
  userId: string;
  clerkUserId: string;
  name: string;
  role: Role;
  /** Null for a user without a (valid, active) site claim. */
  site: CallerSite | null;
  terminal: { id: string; code: string; siteId: string } | null;
}

export function contextResolver(db: Db, auth: AuthProvider | null) {
  const findUser = async (clerkUserId: string) =>
    (
      await db
        .select({ id: appUsers.id, name: appUsers.name, isActive: appUsers.isActive })
        .from(appUsers)
        .where(eq(appUsers.clerkUserId, clerkUserId))
    )[0];

  /** The caller, mirroring them into app_users on first use. */
  return async function caller(req: FastifyRequest): Promise<Caller> {
    const session = req.user!;
    let user = await findUser(session.clerkUserId);
    if (!user && auth) {
      await upsertAppUser(db, await auth.fetchUser(session.clerkUserId));
      user = await findUser(session.clerkUserId);
    }
    if (!user || !user.isActive) {
      throw new HttpError(403, 'user_inactive', 'Akun Anda tidak aktif. Hubungi admin ICT.');
    }

    const [site] = session.siteCode
      ? await db
          .select({ id: sites.id, code: sites.code, name: sites.name, erpOrgId: sites.erpOrgId })
          .from(sites)
          .where(and(eq(sites.code, session.siteCode), eq(sites.isActive, true)))
      : [];

    const [terminal] = await db
      .select({ id: terminals.id, code: terminals.code, siteId: terminals.siteId })
      .from(terminals)
      .where(eq(terminals.assignedUserId, user.id));

    return {
      userId: user.id,
      clerkUserId: session.clerkUserId,
      name: user.name,
      role: session.role!,
      site: site ?? null,
      terminal: terminal ?? null,
    };
  };
}

export type CallerResolver = ReturnType<typeof contextResolver>;

/** The caller's site, or 403 when their account has none. */
export function requireSite(c: Caller): CallerSite {
  if (!c.site) {
    throw new HttpError(403, 'no_site', 'Akun Anda belum diberi site. Hubungi admin ICT.');
  }
  return c.site;
}
