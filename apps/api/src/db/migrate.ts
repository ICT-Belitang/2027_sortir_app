/** CLI: pnpm db:migrate  (reads DATABASE_URL) */
import { runMigrations } from './run-migrations.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (see .env.example)');
  process.exit(1);
}

try {
  await runMigrations(url);
  console.warn('Migrations applied.');
} catch (err) {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) console.error('Cause:', cause.message);
  process.exit(1);
}
