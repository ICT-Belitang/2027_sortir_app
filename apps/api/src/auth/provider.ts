import { createClerkClient } from '@clerk/backend';
import { clerkPlugin, getAuth } from '@clerk/fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Env } from '../env.js';
import { sessionUserFromClaims, type SessionUser } from './session.js';
import { fromBackendUser, type ClerkUserFields } from './user-sync.js';

/** What the API needs from the identity provider. Tests pass a fake. */
export interface AuthProvider {
  /** Adds request-level session verification to the given scope. */
  register(app: FastifyInstance): Promise<void>;
  /** The verified session user, or null when there is no valid session. */
  authenticate(req: FastifyRequest): SessionUser | null;
  /** Loads a user from Clerk, for the first-call sync into app_users. */
  fetchUser(clerkUserId: string): Promise<ClerkUserFields>;
  /**
   * Sets publicMetadata.role / publicMetadata.site in Clerk (deep merge; other keys stay)
   * and returns the updated user (ICT-13). Session tokens pick it up within about a minute.
   */
  updateAccess(
    clerkUserId: string,
    access: { role?: string; site?: string | null },
  ): Promise<ClerkUserFields>;
}

/** Clerk-backed provider, or null when the Clerk keys are not configured. */
export function createClerkAuth(env: Env): AuthProvider | null {
  const { CLERK_SECRET_KEY: secretKey, CLERK_PUBLISHABLE_KEY: publishableKey } = env;
  if (!secretKey || !publishableKey) return null;

  const client = createClerkClient({ secretKey, publishableKey });
  return {
    async register(app) {
      await app.register(clerkPlugin, {
        secretKey,
        publishableKey,
        // Verify the session before the body is read, so the /api guard (also onRequest)
        // can refuse anonymous requests without parsing their payload (ICT-18).
        hookName: 'onRequest',
        // Only accept session tokens issued to our own web origins.
        ...(env.CORS_ORIGINS.length ? { authorizedParties: env.CORS_ORIGINS } : {}),
      });
    },
    authenticate(req) {
      const auth = getAuth(req);
      if (!auth.isAuthenticated) return null;
      return sessionUserFromClaims(auth.userId, auth.sessionClaims as Record<string, unknown>);
    },
    async fetchUser(clerkUserId) {
      return fromBackendUser(await client.users.getUser(clerkUserId));
    },
    async updateAccess(clerkUserId, access) {
      return fromBackendUser(
        await client.users.updateUserMetadata(clerkUserId, { publicMetadata: access }),
      );
    },
  };
}
