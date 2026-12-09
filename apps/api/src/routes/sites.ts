/**
 * Sites (ICT-11). Replaces legacy getsites. Terminals were dropped on 2026-12-09: a
 * terminal was only a label an operator picked, not tied to a PC, so it is gone.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { Db } from '../db/client.js';
import { sites } from '../db/schema.js';
import type { ApiDocs } from '../http/openapi.js';
import type { CallerResolver } from './context.js';

export const siteRoutes: FastifyPluginAsync<{
  db: Db;
  caller: CallerResolver;
  docs: ApiDocs;
}> = async (app, { db, caller, docs }) => {
  const tag = 'Site';

  docs.add({
    method: 'get',
    path: '/api/v1/sites',
    summary: 'Site aktif',
    tag,
    minRole: 'operator',
  });
  app.get('/api/v1/sites', async () => ({
    sites: await db
      .select({ id: sites.id, code: sites.code, name: sites.name })
      .from(sites)
      .where(eq(sites.isActive, true))
      .orderBy(asc(sites.code)),
  }));

  docs.add({
    method: 'get',
    path: '/api/v1/me/site',
    summary: 'Site Anda (null bila akun belum diberi site)',
    tag,
    minRole: 'operator',
  });
  app.get('/api/v1/me/site', async (req) => {
    const c = await caller(req);
    return { site: c.site && { id: c.site.id, code: c.site.code, name: c.site.name } };
  });
};
