/**
 * Same rules as apps/api/src/auth/roles.ts. Here they only decide what the UI shows;
 * the API enforces them on every request.
 */
export const ROLES = ['operator', 'admin'] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { operator: 1, admin: 2 };

export function parseRole(value: unknown): Role | null {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
    ? (value as Role)
    : null;
}

export function hasRole(role: Role | null, required: Role): boolean {
  return role !== null && RANK[role] >= RANK[required];
}
