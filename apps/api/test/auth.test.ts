/**
 * Auth rules (ICT-9) that need no database: role hierarchy, session claims, and the
 * /api guard refusing requests before any handler runs.
 */
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hasRole, parseRole } from '../src/auth/roles.js';
import { sessionUserFromClaims } from '../src/auth/session.js';
import type { Db } from '../src/db/client.js';
import { loadEnv } from '../src/env.js';
import { bearer, fakeAuth, session } from './fake-auth.js';

const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost:5432/db' });
const noDb = { pool: {} as pg.Pool, db: {} as Db };

describe('hasRole', () => {
  it('is hierarchical: admins pass operator checks, operators fail admin checks', () => {
    expect(hasRole({ role: 'operator' }, 'operator')).toBe(true);
    expect(hasRole({ role: 'admin' }, 'operator')).toBe(true);
    expect(hasRole({ role: 'admin' }, 'admin')).toBe(true);
    expect(hasRole({ role: 'operator' }, 'admin')).toBe(false);
  });

  it('refuses users without a role', () => {
    expect(hasRole({ role: null }, 'operator')).toBe(false);
    expect(hasRole(null, 'operator')).toBe(false);
  });

  it('only accepts known role names', () => {
    expect(parseRole('admin')).toBe('admin');
    expect(parseRole('Admin')).toBeNull();
    expect(parseRole('superuser')).toBeNull();
    expect(parseRole(undefined)).toBeNull();
  });
});

describe('sessionUserFromClaims', () => {
  it('reads role and site', () => {
    expect(sessionUserFromClaims('user_1', { role: 'admin', site: 'BPR1' })).toEqual({
      clerkUserId: 'user_1',
      role: 'admin',
      siteCode: 'BPR1',
    });
  });

  it('treats missing claims and junk as no role / no site', () => {
    expect(sessionUserFromClaims('u', {})).toMatchObject({ role: null, siteCode: null });
    expect(sessionUserFromClaims('u', { role: '', site: '' })).toMatchObject({
      role: null,
      siteCode: null,
    });
  });
});

describe('/api guard', () => {
  const auth = fakeAuth({
    operator: session('user_op', 'operator'),
    'no-role': session('user_nr', null),
  });

  it('answers 503 when Clerk is not configured, instead of letting anyone in', async () => {
    const app = await buildApp({ env, ...noDb, auth: null });
    const res = await app.inject({ method: 'GET', url: '/api/me', headers: bearer('operator') });
    expect(res.statusCode).toBe(503);
  });

  it('answers 401 without a session', async () => {
    const app = await buildApp({ env, ...noDb, auth });
    for (const url of ['/api/me', '/api/admin/users']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
      const bad = await app.inject({ method: 'GET', url, headers: bearer('forged') });
      expect(bad.statusCode).toBe(401);
    }
  });

  it('answers 403 to a signed-in user without a role', async () => {
    const app = await buildApp({ env, ...noDb, auth });
    const res = await app.inject({ method: 'GET', url: '/api/me', headers: bearer('no-role') });
    expect(res.statusCode).toBe(403);
  });

  it('refuses operators on admin-only endpoints', async () => {
    const app = await buildApp({ env, ...noDb, auth });
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: bearer('operator'),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'Forbidden', code: 'forbidden' });
  });

  it('answers 503 on the webhook when no signing secret is set', async () => {
    const app = await buildApp({ env, ...noDb, auth });
    const res = await app.inject({ method: 'POST', url: '/api/webhooks/clerk', payload: {} });
    expect(res.statusCode).toBe(503);
  });
});
