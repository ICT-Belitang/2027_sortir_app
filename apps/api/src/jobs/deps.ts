/**
 * What the background jobs (ICT-12) need.
 *
 * Decisions 2026-12-03:
 *  - GABAH or not comes from the ERP product category: getProducts gives the product's
 *    M_Product_Category_ID, getProductCategory its name (erp/product-types.ts).
 *    Only turus with selisih < 0 need it: for selisih >= 0 the PR is the same either way.
 *    While the ERP does not say, those turus wait.
 *  - Before sending a PR, and before resending one whose outcome is unknown, the job
 *    asks the ERP whether it exists: getTimbangInfo (nota number → BPR_Timbangan_ID),
 *    then getPRNumber (erp/pr-lookup.ts).
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import type { ErpLogin } from '../erp/envelope.js';
import type { ErpRuntime } from '../routes/erp-accounts.js';
import type { ProductType } from '../turus/weights.js';

export interface ProductTypeSource {
  /** GABAH or not for an ERP product (M_Product_ID); null when the ERP does not say. */
  typeOf(login: ErpLogin, productId: number): Promise<ProductType | null>;
}

export interface PrLookup {
  /**
   * The PR already made for a nota, or null; throws if it cannot tell. The ERP searches
   * by nota number, which is not always unique, so the stored BPR_Timbangan_ID picks the row.
   */
  findByNota(
    login: ErpLogin,
    notaNo: string,
    notaId: number,
  ): Promise<{ prNo: string; prId: number | null } | null>;
}

export interface JobSettings {
  maxAttempts: number;
  staleAfterMs: number;
  /** Per-environment ERP ids on every PR. */
  pr: { userId: number; docTypeId: number; priceListId: number };
}

export interface JobDeps {
  db: Db;
  erp: ErpRuntime;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  settings: JobSettings;
  productTypes: ProductTypeSource | null;
  prLookup: PrLookup | null;
  /** Identifies this process in erp_outbox.locked_by. */
  workerId: string;
  /** Limit the jobs to these sites (a per-site rollout, or tests). Default: all sites. */
  onlySites?: string[];
  now?: () => Date;
}

/** First retry after 1 minute, doubling, at most 1 hour. */
export function backoffMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

/**
 * Put on every log line that needs a person to act (ICT-17). On the server a CloudWatch
 * metric filter matches `{ $.alert = "erp_posting" }` and an alarm sends an email; see
 * deploy/README.md. Plain retries (status 'failed') are left out: they heal themselves.
 */
export const ALERT = { alert: 'erp_posting' } as const;
