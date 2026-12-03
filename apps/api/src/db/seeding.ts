/**
 * Seed for the BPR 1 pilot (ERP org 1000003). Idempotent: re-running updates names
 * and leaves existing rows and terminal assignments alone.
 * Terminal codes are placeholders: adjust them to the real weighbridge PCs before go-live.
 */
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { sites, terminals } from './schema.js';

export const seedSites = [{ code: 'BPR1', name: 'BPR 1', erpOrgId: 1000003, isActive: true }];

export const seedTerminals = [
  { siteCode: 'BPR1', code: 'T01', name: 'BPR 1 - Terminal 1' },
  { siteCode: 'BPR1', code: 'T02', name: 'BPR 1 - Terminal 2' },
  { siteCode: 'BPR1', code: 'T03', name: 'BPR 1 - Terminal 3' },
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

    const siteRows = await tx.select({ id: sites.id, code: sites.code }).from(sites);
    const siteIdByCode = new Map(siteRows.map((r) => [r.code, r.id]));

    for (const t of seedTerminals) {
      const siteId = siteIdByCode.get(t.siteCode);
      if (!siteId) throw new Error(`Seed: unknown site ${t.siteCode}`);
      await tx
        .insert(terminals)
        .values({ siteId, code: t.code, name: t.name })
        .onConflictDoUpdate({
          target: [terminals.siteId, terminals.code],
          set: { name: t.name, updatedAt: sql`now()` },
        });
    }
  });
}
