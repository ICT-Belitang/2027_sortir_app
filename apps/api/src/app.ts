import Fastify, { type FastifyError } from 'fastify';
import type pg from 'pg';
import { createClerkAuth, type AuthProvider } from './auth/provider.js';
import type { Db } from './db/client.js';
import type { Env } from './env.js';
import { createErpClient, type ErpClient } from './erp/client.js';
import { parseMasterKey } from './erp/credentials.js';
import { erpServices } from './erp/services.js';
import { apiRoutes } from './routes/api.js';
import { clerkWebhookRoutes } from './routes/clerk-webhook.js';
import { healthRoutes } from './routes/health.js';

export interface AppDeps {
  env: Env;
  pool: pg.Pool;
  db: Db;
  /** Defaults to Clerk from env. Pass a fake in tests, or null for "not configured". */
  auth?: AuthProvider | null;
  /** Defaults to a client for ERP_BASE_URL (null when unset). Pass a fake in tests. */
  erpClient?: ErpClient | null;
}

export async function buildApp({ env, pool, db, ...deps }: AppDeps) {
  const auth = 'auth' in deps ? (deps.auth ?? null) : createClerkAuth(env);
  const erpClient =
    'erpClient' in deps
      ? (deps.erpClient ?? null)
      : env.ERP_BASE_URL
        ? createErpClient({ baseUrl: env.ERP_BASE_URL, timeoutMs: env.ERP_TIMEOUT_MS })
        : null;
  const erp = {
    environment: env.ERP_ENVIRONMENT,
    masterKey: env.ERP_CRED_MASTER_KEY ? parseMasterKey(env.ERP_CRED_MASTER_KEY) : null,
    services: erpClient && erpServices(erpClient),
  };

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
  if (!erp.masterKey) app.log.warn('ERP_CRED_MASTER_KEY is not set: no ERP call can be made');

  await app.register(healthRoutes, { pool });
  await app.register(clerkWebhookRoutes, {
    db,
    signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET,
  });
  await app.register(apiRoutes, { db, auth, erp });
  return app;
}
