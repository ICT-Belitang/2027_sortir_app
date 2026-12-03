/**
 * Replays real staging responses (recorded by erp.staging.test.ts with
 * ERP_RECORD_FIXTURES=1) through the parser and typed row mappers. Runs offline in CI.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseQueryResponse } from '../src/erp/envelope.js';
import {
  toNotaInfo,
  toNotas,
  toNotaStatus,
  toProducts,
  toRelatedProducts,
  toVendors,
  toWarehouses,
} from '../src/erp/rows.js';

const fixture = (name: string) =>
  parseQueryResponse(
    JSON.parse(readFileSync(new URL(`./fixtures/erp/${name}.json`, import.meta.url), 'utf8')),
  );

describe('recorded staging responses', () => {
  it('getListTimbangan: notas with weights and netto', () => {
    const notas = toNotas(fixture('getListTimbangan'));
    expect(notas.length).toBeGreaterThan(1); // the array case
    for (const n of notas) {
      expect(n.type).toBe('BELI');
      expect(n.weighingDone).toBe(true);
      expect(n.nettoKg).toBe(n.grossKg! - n.tareKg!);
    }
  });

  it('getListTimbangan for a site with no open nota: DataSet is an empty string', () => {
    expect(toNotas(fixture('getListTimbangan-site'))).toEqual([]);
  });

  it('getTimbangInfo: one row (the single-object case) with supplier and start date', () => {
    const [info, ...rest] = toNotaInfo(fixture('getTimbangInfo'));
    expect(rest).toEqual([]);
    expect(info!.supplierName).toBeTruthy();
    expect(info!.startedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(toNotaInfo(fixture('getTimbangInfo-unknown'))).toEqual([]);
  });

  it('getTimbangan: weighing status', () => {
    const [status] = toNotaStatus(fixture('getTimbangan'));
    expect(status!.weighingDone).toBe(true);
  });

  it('master data: warehouses, vendors, products and grades', () => {
    expect(toWarehouses(fixture('getWarehouses'))[0]!.warehouseId).toBeGreaterThan(0);
    expect(toVendors(fixture('getVendors')).length).toBeGreaterThan(0);
    expect(toProducts(fixture('getProductHasRltd')).length).toBeGreaterThan(0);
    const grades = toRelatedProducts(fixture('getRelatedProduct'));
    expect(new Set(grades.map((g) => g.productId)).size).toBe(1);
    expect(toRelatedProducts(fixture('getRelatedProduct-all')).length).toBeGreaterThan(0);
  });

  it('a login error is a typed login error', () => {
    expect(() => fixture('getVendors-login-error')).toThrow(
      expect.objectContaining({ kind: 'login' }),
    );
  });
});

describe('row mappers', () => {
  it('a nota without a tare weight (missing or 0) is not done and has no netto', () => {
    const row = {
      BPR_Timbangan_ID: '1',
      Value: 'N1',
      AD_Org_ID: '1000003',
      C_BPartner_ID: '2',
      M_Product_ID: '3',
      BPR_NoKendaraan: null,
      TimbangIsi: '37000',
      TimbangKosong: null,
      TypeTimbang: 'BELI',
    };
    const [missing, zero] = toNotas([row, { ...row, TimbangKosong: '0' }]);
    expect(missing).toMatchObject({ weighingDone: false, nettoKg: null, tareKg: null });
    expect(zero).toMatchObject({ weighingDone: false, nettoKg: null, tareKg: 0 });
  });

  it('rejects rows with missing ids instead of reading the wrong column', () => {
    expect(() => toVendors([{ C_BPartner_ID: null, Name: 'X', Value: null }])).toThrow(
      /getVendors row 0: unexpected value in C_BPartner_ID/,
    );
  });
});
