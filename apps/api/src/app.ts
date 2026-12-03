import Fastify, { type FastifyError } from 'fastify';
import type pg from 'pg';
import { createClerkAuth, type AuthProvider } from './auth/provider.js';
import type { Db } from './db/client.js';
import type { Env } from './env.js';
import { apiRoutes } from './routes/api.js';
import { clerkWebhookRoutes } from './routes/clerk-webhook.js';
import { healthRoutes } from './routes/health.js';

export interface AppDeps {
  env: Env;
  pool: pg.Pool;
  db: Db;
  /** Defaults to Clerk from env. Pass a fake in tests, or null for "not configured". */
  auth?: AuthProvider | null;
}

export async function buildApp({ env, pool, db, ...deps }: AppDeps) {
  const auth = 'auth' in deps ? (deps.auth ?? null) : createClerkAuth(env);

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

  if (!auth) app.log.warn('Clerk keys are not set: every /api route will answer 503');

  await app.register(healthRoutes, { pool });
  await app.register(clerkWebhookRoutes, {
    db,
    signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET,
  });
  await app.register(apiRoutes, { db, auth });
  return app;
}
