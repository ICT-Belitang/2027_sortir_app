import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

  // Clerk (ICT-9). Optional so the stack still starts without them (CI smoke test),
  // but every /api route then answers 503 instead of letting anyone in.
  CLERK_PUBLISHABLE_KEY: optionalSecret(/^pk_(test|live)_/),
  CLERK_SECRET_KEY: optionalSecret(/^sk_(test|live)_/),
  CLERK_WEBHOOK_SIGNING_SECRET: optionalSecret(/^whsec_/),

  // iDempiere (ICT-10). HTTPS only; per-site logins come from erp_accounts (ICT-24).
  ERP_ENVIRONMENT: z.enum(['staging', 'production']).default('staging'),
  ERP_BASE_URL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.url({ protocol: /^https$/ }).optional(),
  ),
  ERP_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  /** ERP ids on every PR (legacy hard-coded these). Check them per environment. */
  ERP_PR_USER_ID: z.coerce.number().int().positive().default(1000006),
  ERP_PR_DOCTYPE_ID: z.coerce.number().int().positive().default(1000088),
  ERP_PR_PRICELIST_ID: z.coerce.number().int().positive().default(1000005),

  // Background jobs (ICT-12): readiness check and PR posting. Off unless enabled, so a
  // dev server never posts PRs by surprise.
  JOBS_ENABLED: z
    .enum(['true', 'false', '1', '0', ''])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  JOBS_INTERVAL_MS: z.coerce.number().int().min(1000).default(15_000),
  /** Clear ERP refusals are retried this many times, then the row is dead. */
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(5),
  /** A row 'processing' longer than this was cut off mid-post: it goes to needs_check. */
  OUTBOX_STALE_AFTER_MS: z.coerce.number().int().min(60_000).default(300_000),
  /**
   * Encrypts the per-site ERP passwords in erp_accounts (ICT-24): 32 random bytes,
   * base64. Only in the server's .env, never in git or the database. Without it the
   * ERP account endpoints answer 503 and no ERP call can be made.
   */
  ERP_CRED_MASTER_KEY: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .refine((s) => Buffer.from(s, 'base64').length === 32, 'must be 32 bytes, base64')
      .optional(),
  ),
});

/** Empty string counts as unset, so `KEY=` in .env behaves like a missing key. */
function optionalSecret(format: RegExp) {
  return z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(format).optional());
}

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Print field names only, never values (they can contain secrets).
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return parsed.data;
}
