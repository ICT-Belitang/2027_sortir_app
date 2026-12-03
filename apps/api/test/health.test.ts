import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { loadEnv } from '../src/env.js';

const env = loadEnv({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
});

const fakePool = (ok: boolean) =>
  ({
    query: async () => {
      if (!ok) throw new Error('connection refused');
      return { rows: [{ '?column?': 1 }] };
    },
  }) as unknown as pg.Pool;

describe('health routes', () => {
  it('GET /health is always ok', async () => {
    const app = await buildApp({ env, pool: fakePool(false), db: {} as Db, auth: null });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /health/ready reports the database without leaking the error', async () => {
    const up = await buildApp({ env, pool: fakePool(true), db: {} as Db, auth: null });
    expect((await up.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);

    const down = await buildApp({ env, pool: fakePool(false), db: {} as Db, auth: null });
    const res = await down.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain('connection refused');
  });
});

describe('loadEnv', () => {
  it('names missing fields without printing values', () => {
    expect(() => loadEnv({ DATABASE_URL: 'mysql://secret@x/y' })).toThrow(
      /Invalid environment configuration: DATABASE_URL/,
    );
    expect(() => loadEnv({ DATABASE_URL: 'mysql://secret@x/y' })).not.toThrow(/secret/);
  });
});
