import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { appUsers } from '../db/schema.js';

/** Who did it, for audit_log rows written by /api routes. */
export async function actorOf(db: Db, req: FastifyRequest) {
  const clerkUserId = req.user!.clerkUserId;
  const [row] = await db
    .select({ id: appUsers.id })
    .from(appUsers)
    .where(eq(appUsers.clerkUserId, clerkUserId));
  return {
    appUserId: row?.id ?? null,
    clerkUserId,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export type Actor = Awaited<ReturnType<typeof actorOf>>;

/** Where the request came from, for audit_log rows (the client IP comes from nginx). */
export const auditRequest = (req: FastifyRequest) => ({
  ip: req.ip,
  userAgent: req.headers['user-agent'] ?? null,
});

/** The audit_log columns that say who acted. */
export const auditActor = (a: Actor) => ({
  actorUserId: a.appUserId,
  actorClerkId: a.clerkUserId,
  ip: a.ip,
  userAgent: a.userAgent ?? null,
});
