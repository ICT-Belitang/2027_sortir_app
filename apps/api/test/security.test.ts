/**
 * ICT-18: every endpoint refuses a missing or forged session (401) and the wrong role
 * (403). The routes are collected from the app itself, so a route added later is
 * checked too; a new public route has to be added to PUBLIC on purpose.
 */
import type { RouteOptions } from 'fastify';
import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { loadEnv } from '../src/env.js';
import { bearer, fakeAuth, session } from './fake-auth.js';

const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost:5432/db' });
// No database: the guard must answer before any handler (or query) runs.
const noDb = { pool: {} as pg.Pool, db: {} as Db };

/** Reachable without a Clerk session, each for a reason. */
const PUBLIC: Record<string, string> = {
  'GET /health': 'liveness, no data',
  'GET /health/ready': 'readiness, no data',
  'POST /api/webhooks/clerk': 'Clerk signs it; checked with CLERK_WEBHOOK_SIGNING_SECRET',
  'GET /api/v1/openapi.json': 'describes the API, holds no data',
};

interface Route {
  method: string;
  url: string;
  minRole: string;
}

const auth = fakeAuth({
  operator: session('user_op', 'operator', { siteCode: 'BPR1' }),
  'no-role': session('user_nr', null),
});

/** A concrete URL for a route pattern; the guard answers before params are read. */
const concrete = (url: string) =>
  url.replace(/:(\w+)/g, (_m, name: string) =>
    /id$/i.test(name) ? '00000000-0000-4000-8000-000000000000' : 'TRS-20261204-0001',
  );

const key = (r: Route) => `${r.method === 'HEAD' ? 'GET' : r.method} ${r.url}`;

describe('every endpoint (ICT-18)', () => {
  const routes: Route[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp({
      env,
      ...noDb,
      auth,
      onRoute: (r: RouteOptions) => {
        const methods = Array.isArray(r.method) ? r.method : [r.method];
        const minRole = (r.config as { minRole?: string } | undefined)?.minRole ?? 'operator';
        for (const method of methods) routes.push({ method, url: r.url, minRole });
      },
    });
    await app.ready();
  });

  const guarded = () => routes.filter((r) => !(key(r) in PUBLIC));
  const call = (r: Route, headers: Record<string, string> = {}) =>
    app.inject({
      method: r.method as 'GET',
      url: concrete(r.url),
      headers,
      ...(['POST', 'PUT', 'PATCH'].includes(r.method) ? { payload: {} } : {}),
    });

  it('found the whole API, and every public route is one we know', () => {
    expect(guarded().length).toBeGreaterThan(20);
    const publicKeys = new Set(routes.filter((r) => key(r) in PUBLIC).map(key));
    expect([...publicKeys].sort()).toEqual(Object.keys(PUBLIC).sort());
  });

  it('401 without a session and with a forged token', async () => {
    const failures: string[] = [];
    for (const r of guarded()) {
      for (const headers of [{}, bearer('forged')]) {
        const res = await call(r, headers);
        if (res.statusCode !== 401) failures.push(`${r.method} ${r.url} -> ${res.statusCode}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('403 for a signed-in user without a role', async () => {
    const failures: string[] = [];
    for (const r of guarded()) {
      const res = await call(r, bearer('no-role'));
      if (res.statusCode !== 403) failures.push(`${r.method} ${r.url} -> ${res.statusCode}`);
    }
    expect(failures).toEqual([]);
  });

  it('403 for an operator on every admin route', async () => {
    const admin = guarded().filter((r) => r.minRole === 'admin');
    expect(admin.length).toBeGreaterThan(5);
    const failures: string[] = [];
    for (const r of admin) {
      const res = await call(r, bearer('operator'));
      if (res.statusCode !== 403) failures.push(`${r.method} ${r.url} -> ${res.statusCode}`);
    }
    expect(failures).toEqual([]);
  });

  it('every route under /admin is admin-only', () => {
    const loose = guarded()
      .filter((r) => r.url.includes('/admin/') && r.minRole !== 'admin')
      .map(key);
    expect(loose).toEqual([]);
  });

  it('refuses before reading the body: broken or large JSON still gets 401', async () => {
    const broken = await app.inject({
      method: 'POST',
      url: '/api/v1/turus',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(broken.statusCode).toBe(401);
    const large = await app.inject({
      method: 'POST',
      url: '/api/v1/turus',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ pad: 'x'.repeat(900_000) }),
    });
    expect(large.statusCode).toBe(401);
  });

  it('error bodies never echo internals', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/turus' });
    expect(res.json()).toEqual({ error: 'Unauthorized', code: 'unauthorized' });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('API answers are never cached', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/me', headers: bearer('operator') });
    expect(res.headers['cache-control']).toBe('no-store');
    const refused = await app.inject({ method: 'GET', url: '/api/v1/turus' });
    expect(refused.headers['cache-control']).toBe('no-store');
  });
});
