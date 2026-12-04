/**
 * The iDempiere services Turus uses (ICT-10), with the same filters as the legacy
 * messagingserver (routes/turusOps.js, server.js). Rows are read by column name, never
 * by position, and validated into typed objects (rows.ts).
 */
import type { ErpClient } from './client.js';
import type { CompositeOperation, ErpLogin } from './envelope.js';
import {
  toNotaInfo,
  toNotas,
  toNotaStatus,
  toPrNumbers,
  toProductCategories,
  toProductDetails,
  toProducts,
  toRelatedProducts,
  toVendors,
  toWarehouses,
} from './rows.js';

export interface PrLine {
  /** Parent product (M_Product_ID). */
  productId: number;
  /** Sub-product / grade (RelatedProduct_ID). */
  relatedProductId: number;
  sacks: number;
  /** Line weight in kg, already adjusted for selisih. Must be > 0. */
  qtyKg: number;
}

export interface PrInput {
  orgId: number;
  /** BPR_Timbangan_ID of the nota timbang. */
  timbanganId: number;
  bpartnerId: number;
  warehouseId: number;
  /** Document date, YYYY-MM-DD (Asia/Jakarta). */
  dateDoc: string;
  zakTolak: number;
  lines: PrLine[];
  /** Per-environment ERP ids (legacy: user 1000006, doc type 1000088, price list 1000005). */
  userId: number;
  docTypeId: number;
  priceListId: number;
}

export function erpServices(client: ErpClient) {
  return {
    /** Nota timbang (type BELI) for an org. */
    listTimbangan: async (login: ErpLogin, orgId: number) =>
      toNotas(
        await client.query(login, 'getListTimbangan', { AD_Org_ID: orgId, TypeTimbang: 'BELI' }),
      ),

    /**
     * Details of a nota: supplier, vehicle, product, weights. Looked up by nota number
     * only (as the ERP service works), so callers must check `timbanganId`/org.
     */
    getTimbangInfo: async (login: ErpLogin, notaNo: string) =>
      toNotaInfo(await client.query(login, 'getTimbangInfo', { Value: notaNo })),

    /** Weighing status of a nota; `weighingDone` decides when a turus is ready. */
    getTimbangan: async (login: ErpLogin, notaNo: string) =>
      toNotaStatus(await client.query(login, 'getTimbangan', { Value: notaNo })),

    getWarehouses: async (login: ErpLogin, orgId: number) =>
      toWarehouses(await client.query(login, 'getWarehouses', { IsActive: 'Y', AD_Org_ID: orgId })),

    /** Parent products that have related (sub-)products. */
    getProductHasRltd: async (login: ErpLogin) =>
      toProducts(await client.query(login, 'getProductHasRltd')),

    /** One product (any, not only parents) with its M_Product_Category_ID. */
    getProduct: async (login: ErpLogin, productId: number) =>
      toProductDetails(await client.query(login, 'getProducts', { M_Product_ID: productId })),

    /** One product category (name decides GABAH or not), by M_Product_Category_ID. */
    getProductCategory: async (login: ErpLogin, categoryId: number) =>
      toProductCategories(
        await client.query(login, 'getProductCategory', { M_Product_Category_ID: categoryId }),
      ),

    /** Related products (grades), for one parent or all of them. */
    getRelatedProduct: async (login: ErpLogin, productId?: number) =>
      toRelatedProducts(
        await client.query(login, 'getRelatedProduct', { M_Product_ID: productId }),
      ),

    getVendors: async (login: ErpLogin) => toVendors(await client.query(login, 'getVendors')),

    /** The PR already made for a nota (BPR_Timbangan_ID); empty when there is none. */
    getPrNumber: async (login: ErpLogin, timbanganId: number) =>
      toPrNumbers(await client.query(login, 'getPRNumber', { BPR_Timbangan_ID: timbanganId })),

    /** Creates and completes one PR in a single composite call. Never retried. */
    createPrBahanBaku: async (login: ErpLogin, pr: PrInput) => {
      const steps = await client.composite(login, prOperations(pr));
      return { requisitionId: steps[0]?.recordId ?? null, steps };
    },
  };
}

export type ErpServices = ReturnType<typeof erpServices>;

/** createPRBahanBaku + one createPRBahanBakuLine per line + completePRBahanBaku. */
export function prOperations(pr: PrInput): CompositeOperation[] {
  if (pr.lines.length === 0) throw new Error('A PR needs at least one line');
  for (const l of pr.lines) {
    // Decision 2026-12-03: a PR line weight can never be zero or negative.
    if (!(l.qtyKg > 0)) throw new Error(`PR line weight must be > 0 (got ${l.qtyKg})`);
    if (!(l.sacks > 0)) throw new Error(`PR line sacks must be > 0 (got ${l.sacks})`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pr.dateDoc)) throw new Error('dateDoc must be YYYY-MM-DD');
  // iDempiere timestamp columns only accept "yyyy-mm-dd hh:mm:ss".
  const timestamp = `${pr.dateDoc} 00:00:00`;

  return [
    {
      kind: 'create',
      serviceType: 'createPRBahanBaku',
      fields: {
        AD_User_ID: pr.userId,
        AD_Org_ID: pr.orgId,
        C_DocType_ID: pr.docTypeId,
        DateRequired: timestamp,
        DateDoc: timestamp,
        C_BPartner_ID: pr.bpartnerId,
        M_Warehouse_ID: pr.warehouseId,
        M_PriceList_ID: pr.priceListId,
        IsSOTrx: 'N',
        BPR_Timbangan_ID: pr.timbanganId,
        ZakTolakan: pr.zakTolak,
      },
    },
    ...pr.lines.map((l): CompositeOperation => ({
      kind: 'create',
      serviceType: 'createPRBahanBakuLine',
      fields: {
        M_Requisition_ID: '@M_Requisition.M_Requisition_ID',
        AD_Org_ID: '@M_Requisition.AD_Org_ID',
        C_BPartner_ID: '@M_Requisition.C_BPartner_ID',
        M_Product_ID: l.productId,
        RelatedProduct_ID: l.relatedProductId,
        QtyPack: l.sacks,
        Qty: l.qtyKg,
      },
    })),
    {
      kind: 'docAction',
      serviceType: 'completePRBahanBaku',
      recordIdVariable: '@M_Requisition.M_Requisition_ID',
      docAction: 'CO',
    },
  ];
}
