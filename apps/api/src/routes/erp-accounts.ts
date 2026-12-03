/**
 * Admin endpoints for the per-site ERP logins (ICT-24). Registered inside apiRoutes, so
 * the session check applies; every route here also needs the admin role.
 * Request bodies are never logged or echoed back: they can contain an ERP password.
 */
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appUsers, sites } from '../db/schema.js';
import {
  ErpAccountMissingError,
  listAccounts,
  loginForSite,
  PasswordRequiredError,
  recordVerifyResult,
  saveAccount,
  type ErpEnvironment,
} from '../erp/accounts.js';
import { ErpError } from '../erp/errors.js';
import type { ErpServices } from '../erp/services.js';

export interface ErpRuntime {
  environment: ErpEnvironment;
  /** Null when ERP_CRED_MASTER_KEY is not set: saving and testing answer 503. */
  masterKey: Buffer | null;
  /** Null when ERP_BASE_URL is not set: testing answers 503. */
  services: ErpServices | null;
}

const Params = z.object({ siteId: z.uuid() });

const AccountBody = z.strictObject({
  username: z.string().trim().min(1).max(60),
  /** Empty or missing keeps the stored password. */
  password: z.string().max(200).optional(),
  clientId: z.number().int().positive().default(1000003),
  roleId: z.number().int().positive().default(1000006),
  orgId: z.number().int().min(0).default(0),
  warehouseId: z.number().int().min(0).nullable().default(null),
  lang: z
    .string()
    .regex(/^[a-z]{2}_[A-Z]{2}$/)
    .default('en_US'),
  isActive: z.boolean().default(true),
});

/** 400 naming the bad fields only, never their values. */
function badRequest(reply: FastifyReply, error: z.ZodError) {
  const fields = [...new Set(error.issues.map((i) => i.path.join('.') || '(body)'))];
  return reply.code(400).send({ error: 'Invalid request', fields });
}

const admin = { config: { minRole: 'admin' as const } };

export const erpAccountRoutes: FastifyPluginAsync<{ db: Db; erp: ErpRuntime }> = async (
  app,
  { db, erp },
) => {
  const base = '/api/v1/admin/erp-accounts';

  const siteExists = async (siteId: string) =>
    (await db.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId))).length > 0;

  const actorOf = async (req: FastifyRequest) => {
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
  };

  app.get(base, admin, async () => ({
    environment: erp.environment,
    keyConfigured: !!erp.masterKey,
    accounts: await listAccounts(db, erp.environment),
  }));

  app.put(`${base}/:siteId`, admin, async (req, reply) => {
    const params = Params.safeParse(req.params);
    if (!params.success) return badRequest(reply, params.error);
    const body = AccountBody.safeParse(req.body);
    if (!body.success) return badRequest(reply, body.error);
    if (!erp.masterKey) {
      return reply.code(503).send({ error: 'ERP_CRED_MASTER_KEY belum diatur di server' });
    }
    if (!(await siteExists(params.data.siteId))) {
      return reply.code(404).send({ error: 'Site tidak ditemukan' });
    }

    try {
      const result = await saveAccount(
        db,
        erp.masterKey,
        erp.environment,
        params.data.siteId,
        body.data,
        await actorOf(req),
      );
      return reply.code(result.created ? 201 : 200).send(result);
    } catch (err) {
      if (err instanceof PasswordRequiredError) {
        return reply.code(400).send({ error: err.message, fields: ['password'] });
      }
      throw err;
    }
  });

  /** Logs in with the stored account and runs a harmless read (getWarehouses). */
  app.post(`${base}/:siteId/test`, admin, async (req, reply) => {
    const params = Params.safeParse(req.params);
    if (!params.success) return badRequest(reply, params.error);
    if (!erp.masterKey) {
      return reply.code(503).send({ error: 'ERP_CRED_MASTER_KEY belum diatur di server' });
    }
    if (!erp.services) return reply.code(503).send({ error: 'ERP_BASE_URL belum diatur' });
    const { siteId } = params.data;
    if (!(await siteExists(siteId))) return reply.code(404).send({ error: 'Site tidak ditemukan' });

    let ok: boolean;
    let message: string;
    try {
      const { login, erpOrgId } = await loginForSite(db, erp.masterKey, erp.environment, siteId);
      const warehouses = await erp.services.getWarehouses(login, erpOrgId);
      ok = true;
      message = `ok: login berhasil, ${warehouses.length} gudang aktif`;
    } catch (err) {
      if (err instanceof ErpAccountMissingError) {
        return reply.code(409).send({ error: err.message });
      }
      ok = false;
      // ErpError messages come from the ERP ("Error login - User invalid", timeouts);
      // anything else could be internal, so it is only logged.
      if (err instanceof ErpError) message = `failed: ${err.message}`;
      else {
        req.log.error({ err }, 'ERP account test failed');
        message = 'failed: kesalahan internal';
      }
    }
    await recordVerifyResult(db, erp.environment, siteId, message);
    return { ok, message, testedAt: new Date().toISOString() };
  });
};
