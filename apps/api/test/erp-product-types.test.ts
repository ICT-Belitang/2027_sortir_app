import { describe, expect, it } from 'vitest';
import type { ErpLogin } from '../src/erp/envelope.js';
import { erpProductTypes } from '../src/erp/product-types.js';
import { toProductCategories, toProductDetails } from '../src/erp/rows.js';

const login = { clientId: 1 } as ErpLogin;

/** getProducts rows as staging sends them (2026-12-03), with made-up ids and names. */
const products: Record<string, string | null>[] = [
  {
    M_Product_ID: '7001',
    Name: 'GABAH TEST',
    C_UOM_ID: '1',
    Value: 'G',
    M_Product_Category_ID: '1000069',
  },
  { M_Product_ID: '7002', Name: 'BERAS TEST', Value: 'B', M_Product_Category_ID: '1000049' },
  { M_Product_ID: '7003', Name: 'NO CATEGORY', Value: 'N', M_Product_Category_ID: '' },
  { M_Product_ID: '7004', Name: 'UNKNOWN CAT', Value: 'U', M_Product_Category_ID: '1000099' },
];
const categories: Record<number, string> = { 1000069: 'GABAH 64', 1000049: 'BERAS' };

function fakeServices() {
  const calls = { products: [] as number[], categories: [] as number[] };
  return {
    calls,
    services: {
      getProduct: async (_l: ErpLogin, productId: number) => {
        calls.products.push(productId);
        return toProductDetails(products.filter((p) => p.M_Product_ID === String(productId)));
      },
      getProductCategory: async (_l: ErpLogin, categoryId: number) => {
        calls.categories.push(categoryId);
        const name = categories[categoryId];
        return toProductCategories(
          name ? [{ M_Product_Category_ID: String(categoryId), Name: name, Value: 'X' }] : [],
        );
      },
    },
  };
}

describe('product type from the ERP category', () => {
  it('GABAH when the category name contains GABAH, else non_gabah', async () => {
    const types = erpProductTypes(fakeServices().services);
    expect(await types.typeOf(login, 7001)).toBe('gabah');
    expect(await types.typeOf(login, 7002)).toBe('non_gabah');
  });

  it('asks getProducts for the product, then getProductCategory for its category', async () => {
    const { services, calls } = fakeServices();
    await erpProductTypes(services).typeOf(login, 7001);
    expect(calls).toEqual({ products: [7001], categories: [1000069] });
  });

  it('null (wait) when the ERP does not say', async () => {
    const types = erpProductTypes(fakeServices().services);
    expect(await types.typeOf(login, 7003)).toBeNull(); // empty M_Product_Category_ID
    expect(await types.typeOf(login, 7004)).toBeNull(); // category not found
    expect(await types.typeOf(login, 9999)).toBeNull(); // product not found
  });

  it('caches products and categories for 10 minutes', async () => {
    let t = 0;
    const { services, calls } = fakeServices();
    const types = erpProductTypes(services, () => t);
    await types.typeOf(login, 7001);
    await types.typeOf(login, 7001);
    expect(calls).toEqual({ products: [7001], categories: [1000069] });
    t += 11 * 60_000;
    await types.typeOf(login, 7001);
    expect(calls).toEqual({ products: [7001, 7001], categories: [1000069, 1000069] });
  });
});
