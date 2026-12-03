import { parseRole, type Role } from './roles.js';

/** The signed-in user as seen by the API, built from the verified Clerk session token. */
export interface SessionUser {
  clerkUserId: string;
  /** From the `role` session claim (Clerk publicMetadata.role). Null when missing or unknown. */
  role: Role | null;
  /** From the `site` session claim (Clerk publicMetadata.site), a `sites.code`. */
  siteCode: string | null;
}

/**
 * Reads our custom claims from a verified session token. The Clerk instance adds them
 * under "Customize session token":
 *   { "role": "{{user.public_metadata.role}}", "site": "{{user.public_metadata.site}}" }
 */
export function sessionUserFromClaims(
  clerkUserId: string,
  claims: Record<string, unknown> | null | undefined,
): SessionUser {
  const site = claims?.site;
  return {
    clerkUserId,
    role: parseRole(claims?.role),
    siteCode: typeof site === 'string' && site !== '' ? site : null,
  };
}
