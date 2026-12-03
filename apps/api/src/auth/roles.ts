/**
 * Roles are hierarchical: an admin can do everything an operator can, plus the
 * admin-only functions. Always check with `hasRole(user, 'operator')` rather than
 * comparing role names, so admins pass operator checks.
 */
export const ROLES = ['operator', 'admin'] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { operator: 1, admin: 2 };

export function parseRole(value: unknown): Role | null {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
    ? (value as Role)
    : null;
}

export function hasRole(user: { role: Role | null } | null | undefined, required: Role): boolean {
  return !!user?.role && RANK[user.role] >= RANK[required];
}
