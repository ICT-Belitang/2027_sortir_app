/**
 * Seed for the sites BPR 1, 2, 3 and 15. Idempotent: re-running updates names and
 * leaves existing rows alone.
 */
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { sites } from './schema.js';

/** ERP org ids as in the legacy server.js site switch. */
export const seedSites = [
  { code: 'BPR1', name: 'BPR 1', erpOrgId: 1000003, isActive: true },
  { code: 'BPR2', name: 'BPR 2', erpOrgId: 1000004, isActive: true },
  { code: 'BPR3', name: 'BPR 3', erpOrgId: 1000005, isActive: true },
  { code: 'BPR15', name: 'BPR 15', erpOrgId: 1000020, isActive: true },
];

export async function seed(db: Db) {
  await db.transaction(async (tx) => {
    for (const s of seedSites) {
      await tx
        .insert(sites)
        .values(s)
        .onConflictDoUpdate({
          target: sites.code,
          set: { name: s.name, erpOrgId: s.erpOrgId, updatedAt: sql`now()` },
        });
    }
  });
}
