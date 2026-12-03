/**
 * Mirrors Clerk users into `app_users`. Called by the Clerk webhook and, as a fallback,
 * on a user's first API call (webhooks can't reach a dev PC).
 */
import type { User, UserJSON } from '@clerk/backend';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appUsers, sites } from '../db/schema.js';
import { parseRole } from './roles.js';

/** The Clerk user fields we mirror, from either a webhook payload or the Backend API. */
export interface ClerkUserFields {
  id: string;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  email: string | null;
  publicMetadata: Record<string, unknown>;
  banned: boolean;
  locked: boolean;
}

export function fromUserJSON(u: UserJSON): ClerkUserFields {
  const primary = u.email_addresses.find((e) => e.id === u.primary_email_address_id);
  return {
    id: u.id,
    firstName: u.first_name,
    lastName: u.last_name,
    username: u.username,
    email: primary?.email_address ?? null,
    publicMetadata: u.public_metadata ?? {},
    banned: u.banned,
    locked: u.locked,
  };
}

export function fromBackendUser(u: User): ClerkUserFields {
  return {
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    username: u.username,
    email: u.primaryEmailAddress?.emailAddress ?? null,
    publicMetadata: u.publicMetadata ?? {},
    banned: u.banned,
    locked: u.locked,
  };
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export async function upsertAppUser(db: Db, u: ClerkUserFields) {
  const role = parseRole(u.publicMetadata.role);
  const siteCode = text(u.publicMetadata.site);
  const [site] = siteCode
    ? await db.select({ id: sites.id }).from(sites).where(eq(sites.code, siteCode))
    : [];

  const fields = {
    name:
      [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.username || u.email || u.id,
    email: u.email,
    nik: text(u.publicMetadata.nik),
    // A user without a valid role is mirrored but inactive; the API refuses them anyway.
    role: role ?? 'operator',
    homeSiteId: site?.id ?? null,
    isActive: role !== null && !u.banned && !u.locked,
    lastSyncedAt: sql`now()`,
  };

  const [row] = await db
    .insert(appUsers)
    .values({ clerkUserId: u.id, ...fields })
    .onConflictDoUpdate({ target: appUsers.clerkUserId, set: fields })
    .returning();
  if (!row) throw new Error('app_users upsert returned nothing');
  return { row, unknownSite: siteCode !== null && !site ? siteCode : null };
}

/** Clerk user deleted: keep the row (turus history points at it), mark it inactive. */
export async function deactivateAppUser(db: Db, clerkUserId: string) {
  await db
    .update(appUsers)
    .set({ isActive: false, lastSyncedAt: sql`now()` })
    .where(eq(appUsers.clerkUserId, clerkUserId));
}
