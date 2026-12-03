import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptPassword, encryptPassword, parseMasterKey } from '../src/erp/credentials.js';
import { loadEnv } from '../src/env.js';

describe('ERP password encryption (AES-256-GCM)', () => {
  const key = randomBytes(32);
  const site = randomUUID();

  it('round-trips, with a fresh IV each time and no clear text in the ciphertext', () => {
    const a = encryptPassword(key, 'Rahasia-123', site, 'staging');
    const b = encryptPassword(key, 'Rahasia-123', site, 'staging');
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.enc.equals(b.enc)).toBe(false);
    expect(a.enc.toString('utf8')).not.toContain('Rahasia');
    expect(decryptPassword(key, a, site, 'staging')).toBe('Rahasia-123');
  });

  it('fails on a wrong key, another row (site/environment) or tampered data', () => {
    const secret = encryptPassword(key, 'Rahasia-123', site, 'staging');
    const fail = /could not be decrypted/;
    expect(() => decryptPassword(randomBytes(32), secret, site, 'staging')).toThrow(fail);
    expect(() => decryptPassword(key, secret, randomUUID(), 'staging')).toThrow(fail);
    expect(() => decryptPassword(key, secret, site, 'production')).toThrow(fail);
    const tampered = { ...secret, enc: Buffer.from(secret.enc) };
    tampered.enc[0]! ^= 1;
    expect(() => decryptPassword(key, tampered, site, 'staging')).toThrow(fail);
  });

  it('accepts only a 32-byte base64 master key, and env errors never show the value', () => {
    const good = randomBytes(32).toString('base64');
    expect(parseMasterKey(good)).toHaveLength(32);
    expect(() => parseMasterKey(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
    expect(() => parseMasterKey('not base64 !!')).toThrow(/32 bytes/);

    const short = randomBytes(16).toString('base64');
    expect(() =>
      loadEnv({ DATABASE_URL: 'postgres://u:p@localhost/db', ERP_CRED_MASTER_KEY: short }),
    ).toThrow(/^Invalid environment configuration: ERP_CRED_MASTER_KEY$/);
  });
});
