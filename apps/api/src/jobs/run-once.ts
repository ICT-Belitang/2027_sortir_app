/**
 * Runs one readiness pass and one PR posting pass, prints the counts and exits.
 * `pnpm --filter @turus/api jobs:once`. Posts real PRs to the ERP_BASE_URL in .env.
 */
import { buildApp } from '../app.js';
import { createDb } from '../db/client.js';
import { loadEnv } from '../env.js';
import { jobDeps, runJobsOnce } from './worker.js';

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL, 2);
const app = await buildApp({ env, pool, db, auth: null });
const log = {
  info: (o: object, m?: string) => console.warn(m ?? '', JSON.stringify(o)),
  warn: (o: object, m?: string) => console.warn('WARN', m ?? '', JSON.stringify(o)),
  error: (o: object, m?: string) =>
    console.error('ERROR', m ?? '', String((o as { err?: unknown }).err ?? '')),
} as unknown as Parameters<typeof jobDeps>[3];
try {
  const result = await runJobsOnce(jobDeps(db, app.erpRuntime, env, log));
  console.warn(JSON.stringify(result, null, 2));
} finally {
  await app.close();
  await pool.end();
}
