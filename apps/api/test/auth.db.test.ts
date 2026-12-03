/**
 * Auth + app_users mirror (ICT-9) against a real database.
 * Needs TEST_DATABASE_URL; skipped when it is not set. Rows created here are removed.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type pg from 'pg';
import { Webhook } from 'standardwebhooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/run-migrations.js';
import { appUsers, sites } from '../src/db/schema.js';
import { loadEnv } from '../src/env.js';
import { bearer, fakeAuth, session } from './fake-auth.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('auth and app_users mirror', () => {
  let db: Db;
  let pool: pg.Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const tag = `A${randomInt(1e6, 9e6)}`;
  const ids = { op: `user_op_${tag}`, admin: `user_ad_${tag}`, hook: `user_wh_${tag}` };
  const signingSecret = `whsec_${randomBytes(24).toString('base64')}`;

  const userJSON = (id: string, publicMetadata: Record<string, unknown>) => ({
    object: 'user',
    id,
    first_name: 'Budi',
    last_name: 'Santoso',
    username: `budi_${tag.toLowerCase()}`,
    primary_email_address_id: 'idn_1',
    email_addresses: [{ id: 'idn_1', email_address: `budi.${tag.toLowerCase()}@example.test` }],
    public_metadata: publicMetadata,
    banned: false,
    locked: false,
  });

  const sendWebhook = (type: string, data: unknown, secret = signingSecret) => {
    const payload = JSON.stringify({ type, object: 'event', data, timestamp: Date.now() });
    const msgId = `msg_${randomUUID()}`;
    const ts = new Date();
    return app.inject({
      method: 'POST',
      url: '/api/webhooks/clerk',
      headers: {
        'content-type': 'application/json',
        'svix-id': msgId,
        'svix-timestamp': String(Math.floor(ts.getTime() / 1000)),
        'svix-signature': new Webhook(secret).sign(msgId, ts, payload),
      },
      payload,
    });
  };

  const rowFor = async (clerkUserId: string) =>
    (await db.select().from(appUsers).where(eq(appUsers.clerkUserId, clerkUserId)))[0];

  beforeAll(async () => {
    await runMigrations(url!);
    ({ db, pool } = createDb(url!, 4));
    await db
      .insert(sites)
      .values({ code: tag, name: `Test ${tag}`, erpOrgId: randomInt(2e9, 2.1e9) });

    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: url,
      CLERK_WEBHOOK_SIGNING_SECRET: signingSecret,
    });
    const auth = fakeAuth(
      {
        operator: session(ids.op, 'operator', { siteCode: tag }),
        admin: session(ids.admin, 'admin', { siteCode: tag }),
      },
      {
        [ids.op]: {
          id: ids.op,
          firstName: 'Ani',
          lastName: null,
          username: 'ani',
          email: null,
          publicMetadata: { role: 'operator', site: tag, nik: `NIK${tag}` },
          banned: false,
          locked: false,
        },
        [ids.admin]: {
          id: ids.admin,
          firstName: 'Admin',
          lastName: 'ICT',
          username: null,
          email: 'admin@example.test',
          publicMetadata: { role: 'admin', site: tag },
          banned: false,
          locked: false,
        },
      },
    );
    app = await buildApp({ env, pool, db, auth });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(appUsers).where(inArray(appUsers.clerkUserId, Object.values(ids)));
    await db.delete(sites).where(eq(sites.code, tag));
    await pool.end();
  });

  it('an operator signs in: /api/me works and mirrors them into app_users', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me', headers: bearer('operator') });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Ani',
      role: 'operator',
      site: tag,
      nik: `NIK${tag}`,
    });

    const row = await rowFor(ids.op);
    expect(row).toMatchObject({ role: 'operator', isActive: true });
    expect(row?.homeSiteId).not.toBeNull();
  });

  it('an admin can use operator endpoints and admin-only endpoints', async () => {
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: bearer('admin') });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ role: 'admin', site: tag });

    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: bearer('admin'),
    });
    expect(list.statusCode).toBe(200);
    const users = list.json().users as { clerkUserId: string; siteCode: string | null }[];
    expect(users.find((u) => u.clerkUserId === ids.op)).toMatchObject({ siteCode: tag });
  });

  it('webhook: user.created, user.updated and user.deleted keep app_users in step', async () => {
    const created = await sendWebhook(
      'user.created',
      userJSON(ids.hook, { role: 'operator', site: tag }),
    );
    expect(created.statusCode).toBe(200);
    expect(await rowFor(ids.hook)).toMatchObject({
      name: 'Budi Santoso',
      email: `budi.${tag.toLowerCase()}@example.test`,
      role: 'operator',
      isActive: true,
    });

    await sendWebhook('user.updated', userJSON(ids.hook, { role: 'admin', site: tag }));
    expect(await rowFor(ids.hook)).toMatchObject({ role: 'admin', isActive: true });

    await sendWebhook('user.deleted', { object: 'user', id: ids.hook, deleted: true });
    expect(await rowFor(ids.hook)).toMatchObject({ isActive: false });
  });

  it('webhook: a user without a valid role is mirrored as inactive', async () => {
    await sendWebhook('user.updated', userJSON(ids.hook, { role: 'superuser' }));
    expect(await rowFor(ids.hook)).toMatchObject({ isActive: false, homeSiteId: null });
  });

  it('webhook: rejects a bad signature and changes nothing', async () => {
    const before = await rowFor(ids.hook);
    const other = `whsec_${randomBytes(24).toString('base64')}`;
    const res = await sendWebhook('user.updated', userJSON(ids.hook, { role: 'admin' }), other);
    expect(res.statusCode).toBe(400);
    expect(await rowFor(ids.hook)).toEqual(before);

    const unsigned = await app.inject({
      method: 'POST',
      url: '/api/webhooks/clerk',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ type: 'user.updated', data: userJSON(ids.hook, {}) }),
    });
    expect(unsigned.statusCode).toBe(400);
  });
});
