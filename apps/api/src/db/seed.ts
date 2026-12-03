/** CLI: pnpm db:seed  (reads DATABASE_URL) */
import { createDb } from './client.js';
import { seed, seedSites, seedTerminals } from './seeding.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (see .env.example)');
  process.exit(1);
}

const { db, pool } = createDb(url, 1);
try {
  await seed(db);
  console.warn(`Seeded ${seedSites.length} site(s) and ${seedTerminals.length} terminal(s).`);
} catch (err) {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
