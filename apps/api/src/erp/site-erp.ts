/**
 * ERP reads on behalf of a site (ICT-11): each call logs in with that site's own account
 * (ICT-24) and is cached for a short time. Errors become HTTP errors with a clear code:
 *   503 erp_account_missing   the site has no active ERP account (no fallback user)
 *   503 erp_not_configured    ERP_BASE_URL or ERP_CRED_MASTER_KEY is not set
 *   502 erp_error             the ERP answered with an error or not at all
 */
import type { Db } from '../db/client.js';
import { HttpError } from '../http/errors.js';
import type { ErpRuntime } from '../routes/erp-accounts.js';
import { ErpAccountMissingError, loginForSite } from './accounts.js';
import { ErpError } from './errors.js';
import { erpProductTypes } from './product-types.js';
import type { ErpServices } from './services.js';

/** Seconds each lookup is cached. Notas change often; master data rarely. */
export const CACHE_TTL = {
  notas: 15,
  nota: 15,
  masterData: 600,
} as const;

interface Entry {
  expires: number;
  value: Promise<unknown>;
}

export function createSiteErp(db: Db, erp: ErpRuntime, now = () => Date.now()) {
  const cache = new Map<string, Entry>();

  /** Runs `fn` with the site's services and login; caches the result under `key`. */
  async function cached<T>(
    siteId: string,
    key: string,
    ttlSeconds: number,
    fn: (services: ErpServices, login: Awaited<ReturnType<typeof loginForSite>>) => Promise<T>,
  ): Promise<T> {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value as Promise<T>;

    if (!erp.services || !erp.masterKey) {
      throw new HttpError(503, 'erp_not_configured', 'Koneksi ERP belum diatur di server');
    }
    const services = erp.services;
    const masterKey = erp.masterKey;
    const value = (async () => {
      try {
        return await fn(services, await loginForSite(db, masterKey, erp.environment, siteId));
      } catch (err) {
        if (err instanceof ErpAccountMissingError) {
          throw new HttpError(503, 'erp_account_missing', err.message);
        }
        if (err instanceof ErpError) {
          throw new HttpError(502, 'erp_error', `ERP tidak dapat diakses: ${err.message}`);
        }
        throw err;
      }
    })();
    cache.set(key, { expires: now() + ttlSeconds * 1000, value });
    // Never keep a failure: the next call tries again.
    value.catch(() => cache.delete(key));
    // Keep the map small: drop expired entries now and then.
    if (cache.size > 500) {
      for (const [k, e] of cache) if (e.expires <= now()) cache.delete(k);
    }
    return value;
  }

  const env = erp.environment;
  return {
    /** BELI notas of the site (before removing ones that already have a turus). */
    notas: (siteId: string) =>
      cached(siteId, `${env}:notas:${siteId}`, CACHE_TTL.notas, (s, l) =>
        s.listTimbangan(l.login, l.erpOrgId),
      ),
    notaInfo: (siteId: string, notaNo: string) =>
      cached(siteId, `${env}:nota:${notaNo}`, CACHE_TTL.nota, (s, l) =>
        s.getTimbangInfo(l.login, notaNo),
      ),
    warehouses: (siteId: string) =>
      cached(siteId, `${env}:warehouses:${siteId}`, CACHE_TTL.masterData, (s, l) =>
        s.getWarehouses(l.login, l.erpOrgId),
      ),
    suppliers: (siteId: string) =>
      cached(siteId, `${env}:suppliers`, CACHE_TTL.masterData, (s, l) => s.getVendors(l.login)),
    products: (siteId: string) =>
      cached(siteId, `${env}:products`, CACHE_TTL.masterData, (s, l) =>
        s.getProductHasRltd(l.login),
      ),
    grades: (siteId: string, productId: number) =>
      cached(siteId, `${env}:grades:${productId}`, CACHE_TTL.masterData, (s, l) =>
        s.getRelatedProduct(l.login, productId),
      ),
    /** GABAH or not for an item (ICT-12 rule); null while the ERP does not say. */
    productType: (siteId: string, productId: number) =>
      cached(siteId, `${env}:ptype:${productId}`, CACHE_TTL.masterData, (s, l) =>
        erpProductTypes(s).typeOf(l.login, productId),
      ),
    /** Drops cached notas of a site, e.g. after a turus was saved. */
    forgetNotas: (siteId: string) => cache.delete(`${env}:notas:${siteId}`),
  };
}

export type SiteErp = ReturnType<typeof createSiteErp>;
