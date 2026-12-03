import { verifyWebhook } from '@clerk/backend/webhooks';
import type { FastifyPluginAsync } from 'fastify';
import { deactivateAppUser, fromUserJSON, upsertAppUser } from '../auth/user-sync.js';
import type { Db } from '../db/client.js';

const SIGNATURE_HEADERS = ['svix-id', 'svix-timestamp', 'svix-signature'] as const;

/**
 * Clerk → app_users mirror. Public route: it is authenticated by the webhook signature,
 * which is checked against the raw body (re-serialised JSON would not match).
 */
export const clerkWebhookRoutes: FastifyPluginAsync<{ db: Db; signingSecret?: string }> = async (
  app,
  { db, signingSecret },
) => {
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string', bodyLimit: 512 * 1024 },
    (_req, body, done) => done(null, body),
  );

  app.post('/api/webhooks/clerk', async (req, reply) => {
    if (!signingSecret) return reply.code(503).send({ error: 'Webhook is not configured' });

    const headers = new Headers();
    for (const name of SIGNATURE_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }

    let evt;
    try {
      evt = await verifyWebhook(
        new Request('http://localhost/api/webhooks/clerk', {
          method: 'POST',
          headers,
          body: typeof req.body === 'string' ? req.body : '',
        }),
        { signingSecret },
      );
    } catch {
      req.log.warn('Clerk webhook rejected: bad or missing signature');
      return reply.code(400).send({ error: 'Invalid webhook' });
    }

    switch (evt.type) {
      case 'user.created':
      case 'user.updated': {
        const { row, unknownSite } = await upsertAppUser(db, fromUserJSON(evt.data));
        if (unknownSite) req.log.warn({ site: unknownSite }, 'Clerk user has an unknown site code');
        req.log.info({ clerkUserId: row.clerkUserId, type: evt.type }, 'app_users synced');
        break;
      }
      case 'user.deleted':
        if (evt.data.id) await deactivateAppUser(db, evt.data.id);
        break;
      default:
        break; // Other events are not subscribed; ignore them if they arrive.
    }
    return { received: true };
  });
};
