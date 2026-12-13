/** Test doubles for the Clerk provider: the bearer token names a canned session user. */
import type { AuthProvider } from '../src/auth/provider.js';
import type { SessionUser } from '../src/auth/session.js';
import type { ClerkUserFields } from '../src/auth/user-sync.js';

export function fakeAuth(
  sessions: Record<string, SessionUser>,
  users: Record<string, ClerkUserFields> = {},
): AuthProvider {
  return {
    async register() {},
    authenticate(req) {
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      return (token && sessions[token]) || null;
    },
    async fetchUser(id) {
      const u = users[id];
      if (!u) throw new Error(`fake Clerk: no user ${id}`);
      return u;
    },
    async updateAccess(id, access) {
      const u = users[id];
      if (!u) throw new Error(`fake Clerk: no user ${id}`);
      users[id] = { ...u, publicMetadata: { ...u.publicMetadata, ...access } };
      return users[id];
    },
  };
}

export const session = (
  clerkUserId: string,
  role: SessionUser['role'],
  extra: Partial<SessionUser> = {},
): SessionUser => ({ clerkUserId, role, siteCode: null, signedInAt: null, ...extra });

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
