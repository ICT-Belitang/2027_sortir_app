/**
 * Typed views of the ERP rows, validated with Zod. Column names are the ones staging
 * returns (recorded 2026-12-03, see test/fixtures/erp). Weights are kg.
 */
import { z } from 'zod';
import type { ErpRow } from './envelope.js';
import { ErpError } from './errors.js';

const id = z.coerce.number().int().positive();
const text = z.string().trim().min(1);
const optText = z
  .string()
  .nullable()
  .transform((s) => (s && s.trim() !== '' ? s.trim() : null));
/** An id column the ERP may leave out, send empty, or 0: null then. */
const optId = z
  .string()
  .nullish()
  .transform((s) => {
    const n = Number(s?.trim() || NaN);
    return Number.isInteger(n) && n > 0 ? n : null;
  });
/** Weight in kg; empty, missing or non-numeric becomes null (weighing not done). */
const optKg = z
  .string()
  .nullable()
  .transform((s) => {
    if (s === null || s.trim() === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  });
/** "YYYY-MM-DD HH:mm:ss" in Asia/Jakarta, as the ERP sends it. */
const erpDateTime = optText.refine(
  (s) => s === null || /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s),
  {
    message: 'not an ERP date-time',
  },
);

/** Netto = gross − tare, only when both weights are known and tare > 0. */
function weighing(grossKg: number | null, tareKg: number | null) {
  const done = grossKg !== null && tareKg !== null && tareKg > 0;
  return { grossKg, tareKg, nettoKg: done ? grossKg - tareKg : null, weighingDone: done };
}

const notaSchema = z
  .looseObject({
    BPR_Timbangan_ID: id,
    Value: text,
    AD_Org_ID: id,
    C_BPartner_ID: id,
    M_Product_ID: id,
    BPR_NoKendaraan: optText,
    TimbangIsi: optKg,
    TimbangKosong: optKg,
    TypeTimbang: text,
  })
  .transform((r) => ({
    timbanganId: r.BPR_Timbangan_ID,
    notaNo: r.Value,
    orgId: r.AD_Org_ID,
    bpartnerId: r.C_BPartner_ID,
    productId: r.M_Product_ID,
    vehicleNo: r.BPR_NoKendaraan,
    type: r.TypeTimbang,
    ...weighing(r.TimbangIsi, r.TimbangKosong),
  }));

const notaInfoSchema = z
  .looseObject({
    BPR_Timbangan_ID: id,
    Value: text,
    C_BPartner_ID: id,
    supplier: optText,
    M_Product_ID: id,
    Product: optText,
    BPR_NoKendaraan: optText,
    StartDate: erpDateTime,
    TimbangIsi: optKg,
    TimbangKosong: optKg,
    TypeTimbang: text,
  })
  .transform((r) => ({
    timbanganId: r.BPR_Timbangan_ID,
    notaNo: r.Value,
    bpartnerId: r.C_BPartner_ID,
    supplierName: r.supplier,
    productId: r.M_Product_ID,
    productName: r.Product,
    vehicleNo: r.BPR_NoKendaraan,
    startedAt: r.StartDate,
    type: r.TypeTimbang,
    ...weighing(r.TimbangIsi, r.TimbangKosong),
  }));

const notaStatusSchema = z
  .looseObject({ Value: text, TimbangIsi: optKg, TimbangKosong: optKg })
  .transform((r) => ({ notaNo: r.Value, ...weighing(r.TimbangIsi, r.TimbangKosong) }));

const warehouseSchema = z
  .looseObject({ M_Warehouse_ID: id, Name: text, Value: optText, AD_Org_ID: id })
  .transform((r) => ({
    warehouseId: r.M_Warehouse_ID,
    name: r.Name,
    code: r.Value,
    orgId: r.AD_Org_ID,
  }));

const vendorSchema = z
  .looseObject({ C_BPartner_ID: id, Name: text, Value: optText })
  .transform((r) => ({ bpartnerId: r.C_BPartner_ID, name: r.Name, code: r.Value }));

const productSchema = z
  .looseObject({ M_Product_ID: id, Name: text, Value: optText })
  .transform((r) => ({ productId: r.M_Product_ID, name: r.Name, code: r.Value }));

/** getProducts: one product with its category (getProductHasRltd has no category). */
const productDetailSchema = z
  .looseObject({ M_Product_ID: id, Name: text, Value: optText, M_Product_Category_ID: optId })
  .transform((r) => ({
    productId: r.M_Product_ID,
    name: r.Name,
    code: r.Value,
    categoryId: r.M_Product_Category_ID,
  }));

const productCategorySchema = z
  .looseObject({ M_Product_Category_ID: id, Name: text, Value: optText })
  .transform((r) => ({ categoryId: r.M_Product_Category_ID, name: r.Name, code: r.Value }));

/** getPRNumber: the PR (M_Requisition) made for a nota timbang. */
const prNumberSchema = z
  .looseObject({ DocumentNo: text, M_Requisition_ID: optId })
  .transform((r) => ({ prNo: r.DocumentNo, prId: r.M_Requisition_ID }));

const relatedProductSchema = z
  .looseObject({ RelatedProduct_ID: id, M_Product_ID: id, Name: text, Value: optText })
  .transform((r) => ({
    relatedProductId: r.RelatedProduct_ID,
    productId: r.M_Product_ID,
    name: r.Name,
    code: r.Value,
  }));

export type Nota = z.output<typeof notaSchema>;
export type NotaInfo = z.output<typeof notaInfoSchema>;
export type NotaStatus = z.output<typeof notaStatusSchema>;
export type Warehouse = z.output<typeof warehouseSchema>;
export type Vendor = z.output<typeof vendorSchema>;
export type Product = z.output<typeof productSchema>;
export type RelatedProduct = z.output<typeof relatedProductSchema>;
export type ProductDetail = z.output<typeof productDetailSchema>;
export type PrNumber = z.output<typeof prNumberSchema>;
export type ProductCategory = z.output<typeof productCategorySchema>;

function mapper<S extends z.ZodType>(schema: S, service: string) {
  return (rows: ErpRow[]): z.output<S>[] =>
    rows.map((row, i) => {
      const parsed = schema.safeParse(row);
      if (!parsed.success) {
        const cols = parsed.error.issues.map((x) => x.path.join('.')).join(', ');
        throw new ErpError(
          `${service} row ${i}: unexpected value in ${cols}`,
          'invalid_response',
          false,
        );
      }
      return parsed.data;
    });
}

export const toNotas = mapper(notaSchema, 'getListTimbangan');
export const toNotaInfo = mapper(notaInfoSchema, 'getTimbangInfo');
export const toNotaStatus = mapper(notaStatusSchema, 'getTimbangan');
export const toWarehouses = mapper(warehouseSchema, 'getWarehouses');
export const toVendors = mapper(vendorSchema, 'getVendors');
export const toProducts = mapper(productSchema, 'getProductHasRltd');
export const toProductDetails = mapper(productDetailSchema, 'getProducts');
export const toPrNumbers = mapper(prNumberSchema, 'getPRNumber');
export const toProductCategories = mapper(productCategorySchema, 'getProductCategory');
export const toRelatedProducts = mapper(relatedProductSchema, 'getRelatedProduct');
