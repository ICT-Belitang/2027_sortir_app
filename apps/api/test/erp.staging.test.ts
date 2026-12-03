/**
 * Integration tests against the staging iDempiere (ICT-10). Skipped unless ERP_BASE_URL,
 * ERP_TEST_USER and ERP_TEST_PASSWORD are set (they are read from the repo .env).
 *
 * ERP_RECORD_FIXTURES=1 also saves trimmed raw responses to test/fixtures/erp, which
 * erp-fixtures.test.ts replays offline in CI.
 * ERP_TEST_WRITES=1 also creates and completes a real PR on staging: see the last test.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createErpClient } from '../src/erp/client.js';
import type { ErpLogin } from '../src/erp/envelope.js';
import { erpServices } from '../src/erp/services.js';

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const configured = !!(env.ERP_BASE_URL && env.ERP_TEST_USER && env.ERP_TEST_PASSWORD);
const fixtureDir = fileURLToPath(new URL('./fixtures/erp/', import.meta.url));
const FIXTURE_ROWS = 3;

/** Keeps the first rows of a raw query response, with RowCount adjusted. */
function trim(body: unknown): unknown {
  const wtd = (body as { WindowTabData?: Record<string, unknown> }).WindowTabData;
  const dataSet = wtd?.DataSet as { DataRow?: unknown } | string | undefined;
  if (!wtd || !dataSet || typeof dataSet === 'string' || !Array.isArray(dataSet.DataRow)) {
    return body;
  }
  const rows = dataSet.DataRow.slice(0, FIXTURE_ROWS);
  return {
    WindowTabData: { ...wtd, RowCount: rows.length, DataSet: { ...dataSet, DataRow: rows } },
  };
}

/**
 * Replaces supplier names, supplier codes and vehicle plates with placeholders, so no
 * real business partner data lands in the repo. Ids, weights and products stay.
 */
function scrub(body: unknown, serviceType: string): unknown {
  let supplier = 0;
  let plate = 0;
  const vendors = serviceType === 'getVendors';
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const f = node as { '@column'?: string; val?: unknown };
    if (typeof f.val === 'string' && f.val.trim() !== '') {
      const col = f['@column'];
      if (col === 'BPR_NoKendaraan') f.val = `BN ${1000 + plate++} XX`;
      else if (col === 'supplier' || (vendors && col === 'Name')) {
        f.val = `Supplier Test ${String.fromCharCode(65 + supplier++)}`;
      } else if (vendors && col === 'Value') f.val = `V-TEST-${supplier}`;
    }
    Object.values(node).forEach(visit);
  };
  const copy = structuredClone(body);
  visit(copy);
  return copy;
}

/** fetch that saves each query_data response under fixtures/erp/<serviceType>[-suffix].json. */
function recordingFetch(suffix: () => string): typeof fetch {
  return async (input, init) => {
    const res = await fetch(input, init);
    if (env.ERP_RECORD_FIXTURES !== '1' || !String(input).includes('query_data')) return res;
    const body = await res.clone().json();
    const req = JSON.parse(String(init?.body)) as {
      ModelCRUDRequest: { ModelCRUD: { serviceType: string } };
    };
    mkdirSync(fixtureDir, { recursive: true });
    const serviceType = req.ModelCRUDRequest.ModelCRUD.serviceType;
    writeFileSync(
      `${fixtureDir}${serviceType}${suffix()}.json`,
      `${JSON.stringify(scrub(trim(body), serviceType), null, 2)}\n`,
    );
    return res;
  };
}

describe.skipIf(!configured)('iDempiere staging (integration)', () => {
  const login: ErpLogin = {
    user: env.ERP_TEST_USER!,
    password: env.ERP_TEST_PASSWORD!,
    clientId: Number(env.ERP_TEST_CLIENT_ID ?? 1000003),
    roleId: Number(env.ERP_TEST_ROLE_ID ?? 1000006),
    orgId: 0,
    warehouseId: 0,
  };
  const siteOrg = Number(env.ERP_TEST_SITE_ORG_ID ?? 1000003);
  // Staging may have no open nota for the site; this org must have at least one.
  const notaOrg = Number(env.ERP_TEST_NOTA_ORG_ID ?? siteOrg);
  let suffix = '';
  // A skipped describe body still runs during collection (CI has no ERP_BASE_URL), so
  // fall back to a placeholder; no call is ever made with it.
  const erp = erpServices(
    createErpClient({
      baseUrl: env.ERP_BASE_URL || 'https://erp.invalid/',
      fetch: recordingFetch(() => suffix),
    }),
  );
  const withSuffix = async <T>(s: string, run: () => Promise<T>) => {
    suffix = s;
    try {
      return await run();
    } finally {
      suffix = '';
    }
  };

  it('getListTimbangan: lists BELI notas for an org (empty list parses too)', async () => {
    const forSite = await withSuffix('-site', () => erp.listTimbangan(login, siteOrg));
    expect(Array.isArray(forSite)).toBe(true);

    const notas = await erp.listTimbangan(login, notaOrg);
    expect(notas.length).toBeGreaterThan(0);
    for (const n of notas) {
      expect(n).toMatchObject({ orgId: notaOrg, type: 'BELI' });
      expect(n.timbanganId).toBeGreaterThan(0);
      expect(n.notaNo).not.toBe('');
    }
  });

  it('getTimbangInfo and getTimbangan: look up one nota by number', async () => {
    const [nota] = await erp.listTimbangan(login, notaOrg);
    const info = await erp.getTimbangInfo(login, nota!.notaNo);
    const match = info.find((i) => i.timbanganId === nota!.timbanganId);
    expect(match).toMatchObject({ notaNo: nota!.notaNo, bpartnerId: nota!.bpartnerId });
    expect(match!.startedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    if (match!.weighingDone) expect(match!.nettoKg).toBe(match!.grossKg! - match!.tareKg!);

    const status = await erp.getTimbangan(login, nota!.notaNo);
    expect(status.length).toBeGreaterThan(0);
    expect(status[0]).toMatchObject({ notaNo: nota!.notaNo, grossKg: nota!.grossKg });

    const unknown = await withSuffix('-unknown', () =>
      erp.getTimbangInfo(login, 'NO-SUCH-NOTA-ICT10'),
    );
    expect(unknown).toEqual([]);
  });

  it('getWarehouses: active warehouses of the site', async () => {
    const warehouses = await erp.getWarehouses(login, siteOrg);
    expect(warehouses.length).toBeGreaterThan(0);
    for (const w of warehouses) expect(w.orgId).toBe(siteOrg);
  });

  it('getVendors: suppliers', async () => {
    const vendors = await erp.getVendors(login);
    expect(vendors.length).toBeGreaterThan(0);
    expect(vendors[0]!.bpartnerId).toBeGreaterThan(0);
  });

  it('getProductHasRltd and getRelatedProduct: products and their grades', async () => {
    const products = await erp.getProductHasRltd(login);
    expect(products.length).toBeGreaterThan(0);

    const all = await withSuffix('-all', () => erp.getRelatedProduct(login));
    expect(all.length).toBeGreaterThan(0);

    const parent = products.find((p) => all.some((r) => r.productId === p.productId))!;
    const grades = await erp.getRelatedProduct(login, parent.productId);
    expect(grades.length).toBeGreaterThan(0);
    for (const g of grades) expect(g.productId).toBe(parent.productId);
  });

  // Creates and COMPLETES a real PR on staging: run only on purpose (ERP_TEST_WRITES=1).
  it.runIf(env.ERP_TEST_WRITES === '1')(
    'createPrBahanBaku: creates and completes a PR for a nota (staging write)',
    async () => {
      const [nota] = (await erp.listTimbangan(login, notaOrg)).filter((n) => n.weighingDone);
      expect(nota, `no fully weighed BELI nota in org ${notaOrg}`).toBeDefined();
      const [warehouse] = await erp.getWarehouses(login, notaOrg);
      expect(warehouse, `no active warehouse in org ${notaOrg}`).toBeDefined();
      let [grade] = await erp.getRelatedProduct(login, nota!.productId);
      if (!grade) [grade] = await erp.getRelatedProduct(login);

      // The PR date must be in an open Purchase Requisition period on staging.
      const dateDoc =
        env.ERP_TEST_PR_DATE ||
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
      const result = await erp.createPrBahanBaku(login, {
        orgId: notaOrg,
        timbanganId: nota!.timbanganId,
        bpartnerId: nota!.bpartnerId,
        warehouseId: warehouse!.warehouseId,
        dateDoc,
        zakTolak: 0,
        lines: [
          {
            productId: grade!.productId,
            relatedProductId: grade!.relatedProductId,
            sacks: 1,
            qtyKg: Math.min(100, nota!.nettoKg ?? 100),
          },
        ],
        userId: Number(env.ERP_TEST_USER_ID ?? 1000006),
        docTypeId: Number(env.ERP_TEST_DOCTYPE_ID ?? 1000088),
        priceListId: Number(env.ERP_TEST_PRICELIST_ID ?? 1000005),
      });
      console.warn(
        `staging PR created: M_Requisition_ID=${result.requisitionId} for nota ${nota!.notaNo}`,
      );
      expect(result.requisitionId).toBeGreaterThan(0);
      expect(result.steps).toHaveLength(3); // header, one line, complete
    },
    // Several ERP calls; the composite alone can take well over 5 s on staging.
    120_000,
  );

  it('rejects a login that does not exist (no real account is touched)', async () => {
    await expect(
      withSuffix('-login-error', () =>
        erp.getVendors({ ...login, user: 'no_such_user_ict10', password: 'x' }),
      ),
    ).rejects.toMatchObject({ kind: 'login' });
  });
});
