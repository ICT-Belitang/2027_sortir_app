import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Works from src/db (tsx) and dist/db (compiled): both are two levels below the app root.
export const migrationsFolder = path.resolve(here, '../../drizzle');

/** Applies pending migrations from ./drizzle. Idempotent; safe on every deploy. */
export async function runMigrations(databaseUrl: string) {
  const { db, pool } = createDb(databaseUrl, 1);
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}
