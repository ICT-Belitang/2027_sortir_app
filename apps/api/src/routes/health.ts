import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';

export const healthRoutes: FastifyPluginAsync<{ pool: pg.Pool }> = async (app, { pool }) => {
  /** Liveness: the process is up. */
  app.get('/health', async () => ({ status: 'ok' }));

  /** Readiness: the database answers. */
  app.get('/health/ready', async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'error', db: 'unreachable' });
    }
  });
};
