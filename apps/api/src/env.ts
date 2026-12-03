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
