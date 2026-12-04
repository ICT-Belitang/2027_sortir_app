/**
 * GABAH or not for a parent product (ICT-12), from the ERP:
 *   getProducts (filter M_Product_ID)          → M_Product_Category_ID,
 *   getProductCategory (filter M_Product_Category_ID) → category name.
 * GABAH when the category name contains "GABAH" (legacy rule, M_ProductCategory_ERP).
 * Checked on staging 2026-12-03: parent 1000002 → category 1000069 "GABAH 64".
 *
 * Returns null when the ERP does not say (product or category not found, no category
 * id), so the posting job waits instead of guessing.
 */
import type { ProductTypeSource } from '../jobs/deps.js';
import type { ProductType } from '../turus/weights.js';
import type { ErpLogin } from './envelope.js';
import type { ErpServices } from './services.js';

const TTL_MS = 10 * 60_000;

export function erpProductTypes(
  services: Pick<ErpServices, 'getProduct' | 'getProductCategory'>,
  now: () => number = Date.now,
): ProductTypeSource {
  // Master data, so cached: product → category id, category id → name.
  const products = new Map<string, { at: number; categoryId: number | null }>();
  const categories = new Map<string, { at: number; name: string | null }>();
  const fresh = (e: { at: number } | undefined) => !!e && now() - e.at <= TTL_MS;

  async function categoryOf(login: ErpLogin, productId: number) {
    const key = `${login.clientId}:${productId}`;
    const hit = products.get(key);
    if (hit && fresh(hit)) return hit.categoryId;
    const [row] = await services.getProduct(login, productId);
    const categoryId = row?.categoryId ?? null;
    products.set(key, { at: now(), categoryId });
    return categoryId;
  }

  async function categoryName(login: ErpLogin, categoryId: number) {
    const key = `${login.clientId}:${categoryId}`;
    const hit = categories.get(key);
    if (hit && fresh(hit)) return hit.name;
    const [row] = await services.getProductCategory(login, categoryId);
    const name = row?.name ?? null;
    categories.set(key, { at: now(), name });
    return name;
  }

  return {
    async typeOf(login, productId): Promise<ProductType | null> {
      const categoryId = await categoryOf(login, productId);
      if (categoryId === null) return null;
      const name = await categoryName(login, categoryId);
      if (name === null) return null;
      return name.toUpperCase().includes('GABAH') ? 'gabah' : 'non_gabah';
    },
  };
}
