import { buildApp } from './app.js';
import { createDb } from './db/client.js';
import { loadEnv } from './env.js';
import { jobDeps, startJobs } from './jobs/worker.js';

const env = loadEnv();
const { db, pool } = createDb(env.DATABASE_URL);
const app = await buildApp({ env, pool, db });

// ICT-12: readiness check and PR posting, only where JOBS_ENABLED=true.
const jobs = env.JOBS_ENABLED
  ? startJobs(jobDeps(db, app.erpRuntime, env, app.log.child({ job: 'erp' })), env.JOBS_INTERVAL_MS)
  : null;
app.log.info(
  { jobs: !!jobs, environment: env.ERP_ENVIRONMENT },
  jobs ? 'ERP jobs started' : 'ERP jobs are off (JOBS_ENABLED=false)',
);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  // Let a running PR post finish, so it is not cut off mid-way.
  await jobs?.stop();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: env.API_HOST, port: env.API_PORT });
