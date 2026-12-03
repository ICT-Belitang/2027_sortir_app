/**
 * Encryption of ERP passwords at rest (ICT-24): AES-256-GCM with ERP_CRED_MASTER_KEY.
 * Each ciphertext is bound to its row (site + environment) through the GCM additional
 * data, so an encrypted password copied onto another site's row will not decrypt.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Bump when the master key is rotated (all rows re-encrypted, see key_version). */
export const CURRENT_KEY_VERSION = 1;

export interface EncryptedPassword {
  enc: Buffer;
  iv: Buffer;
  tag: Buffer;
}

/** The base64 master key from the environment; must decode to exactly 32 bytes. */
export function parseMasterKey(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32 || key.toString('base64') !== base64.replace(/\s/g, '')) {
    throw new Error('ERP_CRED_MASTER_KEY must be 32 bytes, base64 encoded');
  }
  return key;
}

const aad = (siteId: string, environment: string) =>
  Buffer.from(`erp_accounts:${siteId}:${environment}`, 'utf8');

export function encryptPassword(
  key: Buffer,
  password: string,
  siteId: string,
  environment: string,
): EncryptedPassword {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(siteId, environment));
  const enc = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return { enc, iv, tag: cipher.getAuthTag() };
}

/** Throws (without any detail of the secret) when the key, row binding or data is wrong. */
export function decryptPassword(
  key: Buffer,
  { enc, iv, tag }: EncryptedPassword,
  siteId: string,
  environment: string,
): string {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad(siteId, environment));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('ERP password could not be decrypted (wrong master key or damaged row)');
  }
}
