/**
 * Seed for the sites BPR 1, 2, 3 and 15. Idempotent: re-running updates names and
 * leaves existing rows and terminal assignments alone.
 * Terminal codes are placeholders: adjust them to the real weighbridge PCs before go-live.
 */
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { sites, terminals } from './schema.js';

/** ERP org ids as in the legacy server.js site switch. */
export const seedSites = [
  { code: 'BPR1', name: 'BPR 1', erpOrgId: 1000003, isActive: true },
  { code: 'BPR2', name: 'BPR 2', erpOrgId: 1000004, isActive: true },
  { code: 'BPR3', name: 'BPR 3', erpOrgId: 1000005, isActive: true },
  { code: 'BPR15', name: 'BPR 15', erpOrgId: 1000020, isActive: true },
];

/** Three placeholder terminals per site (T01-T03). */
export const seedTerminals = seedSites.flatMap((s) =>
  [1, 2, 3].map((n) => ({
    siteCode: s.code,
    code: `T0${n}`,
    name: `${s.name} - Terminal ${n}`,
  })),
);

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
