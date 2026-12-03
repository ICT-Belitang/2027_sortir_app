import Fastify, { type FastifyError } from 'fastify';
import type pg from 'pg';
import type { Env } from './env.js';
import { healthRoutes } from './routes/health.js';

export interface AppDeps {
  env: Env;
  pool: pg.Pool;
}

export async function buildApp({ env, pool }: AppDeps) {
  const app = Fastify({
    logger:
      env.NODE_ENV === 'test'
        ? false
        : {
            level: env.LOG_LEVEL,
            redact: ['req.headers.authorization', 'req.headers.cookie'],
          },
    trustProxy: true,
  });

  // Never leak internal error details to clients (legacy issue, ICT-6).
  app.setErrorHandler<FastifyError>((err, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    reply.status(status).send({
      error: status >= 500 ? 'Internal Server Error' : err.message,
    });
  });

  await app.register(healthRoutes, { pool });
  return app;
}
