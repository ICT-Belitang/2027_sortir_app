/**
 * Sites and terminals (ICT-11). A terminal is a weighbridge PC; a user works at one
 * terminal at a time and every turus records it. Replaces legacy getsites,
 * getavailableterminals, setsiteandterminal and clearsiteandterminal.
 */
import { and, asc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appUsers, auditLog, sites, terminals } from '../db/schema.js';
import { HttpError, parse } from '../http/errors.js';
import type { ApiDocs } from '../http/openapi.js';
import { auditRequest } from './actor.js';
import { requireSite, type Caller, type CallerResolver } from './context.js';

const TerminalParams = z.object({ terminalId: z.uuid() });

export const terminalRoutes: FastifyPluginAsync<{
  db: Db;
  caller: CallerResolver;
  docs: ApiDocs;
}> = async (app, { db, caller, docs }) => {
  const tag = 'Site dan terminal';

  const terminalView = (c: Caller) => ({
    id: terminals.id,
    code: terminals.code,
    name: terminals.name,
    siteId: terminals.siteId,
    assignedAt: terminals.assignedAt,
    assignedUserId: terminals.assignedUserId,
    assignedUserName: appUsers.name,
    mine: sql<boolean>`coalesce(${terminals.assignedUserId} = ${c.userId}, false)`,
  });

  const audit = (
    req: FastifyRequest,
    c: Caller,
    action: string,
    terminalId: string,
    siteId: string,
    changes: object,
  ) =>
    db.insert(auditLog).values({
      actorUserId: c.userId,
      actorClerkId: c.clerkUserId,
      ...auditRequest(req),
      action,
      entityType: 'terminal',
      entityId: terminalId,
      siteId,
      changes,
    });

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
    path: '/api/v1/terminals',
    summary: 'Terminal di site Anda, dengan siapa yang memakainya',
    tag,
    minRole: 'operator',
    responses: { 403: 'Akun belum diberi site' },
  });
  app.get('/api/v1/terminals', async (req) => {
    const c = await caller(req);
    const site = requireSite(c);
    const rows = await db
      .select(terminalView(c))
      .from(terminals)
      .leftJoin(appUsers, eq(terminals.assignedUserId, appUsers.id))
      .where(and(eq(terminals.siteId, site.id), eq(terminals.isActive, true)))
      .orderBy(asc(terminals.code));
    return {
      site: { id: site.id, code: site.code, name: site.name },
      terminals: rows.map(({ assignedUserId, assignedUserName, ...t }) => ({
        ...t,
        free: assignedUserId === null,
        assignedTo: assignedUserId ? { name: assignedUserName } : null,
      })),
    };
  });

  docs.add({
    method: 'get',
    path: '/api/v1/me/terminal',
    summary: 'Terminal yang sedang Anda pakai',
    tag,
    minRole: 'operator',
  });
  app.get('/api/v1/me/terminal', async (req) => {
    const c = await caller(req);
    return {
      terminal: c.terminal,
      site: c.site && { id: c.site.id, code: c.site.code, name: c.site.name },
    };
  });

  docs.add({
    method: 'post',
    path: '/api/v1/terminals/:terminalId/assign',
    summary: 'Pakai terminal ini (melepas terminal lain yang Anda pakai)',
    tag,
    minRole: 'operator',
    params: TerminalParams,
    responses: {
      404: 'Terminal tidak ada di site Anda',
      409: 'Terminal sedang dipakai orang lain',
    },
  });
  app.post('/api/v1/terminals/:terminalId/assign', async (req) => {
    const { terminalId } = parse(TerminalParams, req.params);
    const c = await caller(req);
    const site = requireSite(c);

    return db.transaction(async (tx) => {
      const [target] = await tx
        .select({ id: terminals.id, code: terminals.code })
        .from(terminals)
        .where(
          and(
            eq(terminals.id, terminalId),
            eq(terminals.siteId, site.id),
            eq(terminals.isActive, true),
          ),
        );
      if (!target)
        throw new HttpError(404, 'terminal_not_found', 'Terminal tidak ada di site Anda');

      // One terminal per user: let go of any other one first.
      await tx
        .update(terminals)
        .set({ assignedUserId: null, assignedAt: null })
        .where(and(eq(terminals.assignedUserId, c.userId), ne(terminals.id, terminalId)));

      // Atomic: only succeeds while the terminal is free (or already ours).
      const [assigned] = await tx
        .update(terminals)
        .set({ assignedUserId: c.userId, assignedAt: new Date() })
        .where(
          and(
            eq(terminals.id, terminalId),
            or(isNull(terminals.assignedUserId), eq(terminals.assignedUserId, c.userId)),
          ),
        )
        .returning({ id: terminals.id, code: terminals.code, assignedAt: terminals.assignedAt });
      if (!assigned) {
        throw new HttpError(
          409,
          'terminal_taken',
          `Terminal ${target.code} sedang dipakai orang lain`,
        );
      }
      await tx.insert(auditLog).values({
        actorUserId: c.userId,
        actorClerkId: c.clerkUserId,
        ...auditRequest(req),
        action: 'terminal.assign',
        entityType: 'terminal',
        entityId: terminalId,
        siteId: site.id,
        changes: { assignedUserId: { to: c.userId } },
      });
      return { terminal: assigned };
    });
  });

  docs.add({
    method: 'post',
    path: '/api/v1/terminals/:terminalId/release',
    summary: 'Lepas terminal (hanya admin, keputusan 2026-12-03)',
    tag,
    minRole: 'admin',
    params: TerminalParams,
    responses: { 404: 'Terminal tidak ditemukan' },
  });
  // Admin only (decided 2026-12-03). An operator moving to another terminal still
  // leaves their old one through /assign.
  app.post(
    '/api/v1/terminals/:terminalId/release',
    { config: { minRole: 'admin' } },
    async (req) => {
      const { terminalId } = parse(TerminalParams, req.params);
      const c = await caller(req);
      const [t] = await db
        .select({
          id: terminals.id,
          siteId: terminals.siteId,
          assignedUserId: terminals.assignedUserId,
        })
        .from(terminals)
        .where(eq(terminals.id, terminalId));
      if (!t) throw new HttpError(404, 'terminal_not_found', 'Terminal tidak ditemukan');
      if (t.assignedUserId === null) return { released: false };
      const [released] = await db
        .update(terminals)
        .set({ assignedUserId: null, assignedAt: null })
        .where(and(eq(terminals.id, terminalId), eq(terminals.assignedUserId, t.assignedUserId)))
        .returning({ id: terminals.id });
      if (released) {
        await audit(req, c, 'terminal.release', terminalId, t.siteId, {
          assignedUserId: { from: t.assignedUserId, to: null },
        });
      }
      return { released: !!released };
    },
  );
};
