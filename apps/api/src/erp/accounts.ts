/**
 * Per-site iDempiere logins (ICT-24). Passwords are stored AES-256-GCM encrypted
 * (credentials.ts) and decrypted only in `loginForSite`, right before an ERP call.
 * Nothing in here returns, logs or audits a password.
 */
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { auditLog, erpAccounts, sites } from '../db/schema.js';
import { CURRENT_KEY_VERSION, decryptPassword, encryptPassword } from './credentials.js';
import type { ErpLogin } from './envelope.js';

export type ErpEnvironment = 'staging' | 'production';

/** Thrown when a site has no usable ERP account. There is no fallback user. */
export class ErpAccountMissingError extends Error {
  constructor(readonly siteCode: string) {
    super(`Akun ERP untuk site ${siteCode} belum diatur`);
  }
}

export type AccountStatus = 'active' | 'not_set' | 'inactive' | 'test_failed';

export interface AccountView {
  siteId: string;
  siteCode: string;
  siteName: string;
  erpOrgId: number;
  status: AccountStatus;
  account: {
    username: string;
    passwordSet: boolean;
    clientId: number;
    roleId: number;
    orgId: number;
    warehouseId: number | null;
    lang: string;
    isActive: boolean;
    lastVerifiedAt: Date | null;
    lastVerifyResult: string | null;
    updatedAt: Date;
  } | null;
}

/** Stored test result: "ok: ..." or "failed: ...". */
const isFailedResult = (r: string | null) => !!r && r.startsWith('failed');

/** Every active site with its account for `environment` (if any), without passwords. */
export async function listAccounts(db: Db, environment: ErpEnvironment): Promise<AccountView[]> {
  const rows = await db
    .select({ site: sites, account: erpAccounts })
    .from(sites)
    .leftJoin(
      erpAccounts,
      and(eq(erpAccounts.siteId, sites.id), eq(erpAccounts.environment, environment)),
    )
    .where(eq(sites.isActive, true))
    .orderBy(asc(sites.code));

  return rows.map(({ site, account: a }) => {
    const passwordSet = !!a?.erpPasswordEnc;
    const status: AccountStatus =
      !a || !passwordSet
        ? 'not_set'
        : !a.isActive
          ? 'inactive'
          : isFailedResult(a.lastVerifyResult)
            ? 'test_failed'
            : 'active';
    return {
      siteId: site.id,
      siteCode: site.code,
      siteName: site.name,
      erpOrgId: site.erpOrgId,
      status,
      account: a && {
        username: a.erpUsername,
        passwordSet,
        clientId: a.clientId,
        roleId: a.roleId,
        orgId: a.orgId,
        warehouseId: a.warehouseId,
        lang: a.lang,
        isActive: a.isActive,
        lastVerifiedAt: a.lastVerifiedAt,
        lastVerifyResult: a.lastVerifyResult,
        updatedAt: a.updatedAt,
      },
    };
  });
}

export interface AccountInput {
  username: string;
  /** Undefined or empty keeps the stored password. Required when creating. */
  password?: string | undefined;
  clientId: number;
  roleId: number;
  /** Login org (legacy logs in with 0; the site's org is used in the service filters). */
  orgId: number;
  warehouseId: number | null;
  lang: string;
  isActive: boolean;
}

export interface Actor {
  appUserId: string | null;
  clerkUserId: string;
  ip?: string | undefined;
  userAgent?: string | undefined;
}

export class PasswordRequiredError extends Error {
  constructor() {
    super('Password wajib diisi untuk akun ERP baru');
  }
}

/**
 * Creates or updates the account of a site for `environment` and writes one audit_log
 * row with the changed fields. The password only appears there as `password: "changed"`.
 */
export async function saveAccount(
  db: Db,
  key: Buffer,
  environment: ErpEnvironment,
  siteId: string,
  input: AccountInput,
  actor: Actor,
): Promise<{ created: boolean; changed: string[] }> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(erpAccounts)
      .where(and(eq(erpAccounts.siteId, siteId), eq(erpAccounts.environment, environment)))
      .for('update');

    const newPassword = input.password ? input.password : undefined;
    if (!current?.erpPasswordEnc && !newPassword) throw new PasswordRequiredError();

    const fields = {
      erpUsername: input.username,
      clientId: input.clientId,
      roleId: input.roleId,
      orgId: input.orgId,
      warehouseId: input.warehouseId,
      lang: input.lang,
      isActive: input.isActive,
    };
    const changes: Record<string, { from: unknown; to: unknown } | 'changed'> = {};
    for (const [name, to] of Object.entries(fields)) {
      const from = current ? current[name as keyof typeof fields] : null;
      if (from !== to) changes[name] = { from, to };
    }

    const secret = newPassword && encryptPassword(key, newPassword, siteId, environment);
    if (secret) changes.password = 'changed';

    const values = {
      ...fields,
      ...(secret && {
        erpPasswordEnc: secret.enc,
        erpPasswordIv: secret.iv,
        erpPasswordTag: secret.tag,
        keyVersion: CURRENT_KEY_VERSION,
      }),
      // A new login has not been tested yet.
      ...((secret || changes.erpUsername || changes.clientId || changes.roleId) && {
        lastVerifiedAt: null,
        lastVerifyResult: null,
      }),
      updatedBy: actor.appUserId,
    };

    if (current) {
      await tx.update(erpAccounts).set(values).where(eq(erpAccounts.id, current.id));
    } else {
      await tx.insert(erpAccounts).values({ siteId, environment, ...values });
    }

    const changed = Object.keys(changes);
    if (changed.length > 0) {
      await tx.insert(auditLog).values({
        actorUserId: actor.appUserId,
        actorClerkId: actor.clerkUserId,
        action: current ? 'erp_account.update' : 'erp_account.create',
        entityType: 'erp_account',
        entityId: `${siteId}:${environment}`,
        siteId,
        changes,
        ip: actor.ip ?? null,
        userAgent: actor.userAgent ?? null,
      });
    }
    return { created: !current, changed };
  });
}

/** Saves the result of a connection test ("ok: ..." / "failed: ..."). */
export async function recordVerifyResult(
  db: Db,
  environment: ErpEnvironment,
  siteId: string,
  result: string,
) {
  await db
    .update(erpAccounts)
    .set({ lastVerifiedAt: new Date(), lastVerifyResult: result.slice(0, 500) })
    .where(and(eq(erpAccounts.siteId, siteId), eq(erpAccounts.environment, environment)));
}

/**
 * The ERP login of a site, with the password decrypted. Use it for the call and drop it;
 * never log it. Throws ErpAccountMissingError when the site has no active account.
 */
export async function loginForSite(
  db: Db,
  key: Buffer,
  environment: ErpEnvironment,
  siteId: string,
): Promise<{ login: ErpLogin; erpOrgId: number; siteCode: string }> {
  const [row] = await db
    .select({ site: sites, account: erpAccounts })
    .from(sites)
    .leftJoin(
      erpAccounts,
      and(eq(erpAccounts.siteId, sites.id), eq(erpAccounts.environment, environment)),
    )
    .where(eq(sites.id, siteId));
  if (!row) throw new Error(`Unknown site ${siteId}`);

  const a = row.account;
  if (!a || !a.isActive || !a.erpPasswordEnc || !a.erpPasswordIv || !a.erpPasswordTag) {
    throw new ErpAccountMissingError(row.site.code);
  }
  const password = decryptPassword(
    key,
    { enc: a.erpPasswordEnc, iv: a.erpPasswordIv, tag: a.erpPasswordTag },
    siteId,
    environment,
  );
  return {
    siteCode: row.site.code,
    erpOrgId: row.site.erpOrgId,
    login: {
      user: a.erpUsername,
      password,
      clientId: a.clientId,
      roleId: a.roleId,
      orgId: a.orgId,
      warehouseId: a.warehouseId ?? 0,
      lang: a.lang,
    },
  };
}
