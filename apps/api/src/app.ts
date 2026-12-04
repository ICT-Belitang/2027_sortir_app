import Fastify, { type FastifyError, type RouteOptions } from 'fastify';
import type pg from 'pg';
import { createClerkAuth, type AuthProvider } from './auth/provider.js';
import type { Db } from './db/client.js';
import type { Env } from './env.js';
import { createErpClient, type ErpClient } from './erp/client.js';
import { parseMasterKey } from './erp/credentials.js';
import { erpServices } from './erp/services.js';
import { codeForStatus, HttpError, sendError } from './http/errors.js';
import { createApiDocs } from './http/openapi.js';
import { apiRoutes } from './routes/api.js';
import type { ErpRuntime } from './routes/erp-accounts.js';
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
  /** Sees every route as it is added; the security test uses it to check them all (ICT-18). */
  onRoute?: (route: RouteOptions) => void;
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
  if (deps.onRoute) app.addHook('onRoute', deps.onRoute);

  // One error shape everywhere; never leak internal details to clients (ICT-6, ICT-11).
  app.setErrorHandler<FastifyError | HttpError>((err, req, reply) => {
    if (err instanceof HttpError) return sendError(reply, err);
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    return reply.status(status).send({
      error: status >= 500 ? 'Internal Server Error' : err.message,
      code: codeForStatus(status),
    });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: 'Not Found', code: 'not_found' }),
  );

  if (!auth) app.log.warn('Clerk keys are not set: every /api route will answer 503');
  if (!erp.masterKey) app.log.warn('ERP_CRED_MASTER_KEY is not set: no ERP call can be made');

  await app.register(healthRoutes, { pool });
  await app.register(clerkWebhookRoutes, {
    db,
    signingSecret: env.CLERK_WEBHOOK_SIGNING_SECRET,
  });
  const docs = createApiDocs();
  await app.register(apiRoutes, { db, auth, erp, docs });
  // Public: describes the API, holds no data. Built once all routes have added themselves.
  app.get('/api/v1/openapi.json', async () => docs.document());
  // The background jobs (server.ts) use the same ERP client and key.
  app.decorate('erpRuntime', erp);
  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    erpRuntime: ErpRuntime;
  }
}
