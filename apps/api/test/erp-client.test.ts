/**
 * iDempiere client (ICT-10) without the network: envelopes, single-vs-array rows,
 * error detection, timeouts and retry rules.
 */
import { describe, expect, it, vi } from 'vitest';
import { createErpClient } from '../src/erp/client.js';
import {
  compositeRequest,
  parseQueryResponse,
  queryRequest,
  type ErpLogin,
} from '../src/erp/envelope.js';
import { ErpError } from '../src/erp/errors.js';
import { prOperations, type PrInput } from '../src/erp/services.js';

const login: ErpLogin = {
  user: 'TurusTest',
  password: 'not-a-real-password',
  clientId: 1000003,
  roleId: 1000006,
  orgId: 0,
  warehouseId: 0,
};

const row = (fields: Record<string, string>) => ({
  field: Object.entries(fields).map(([c, v]) => ({ '@column': c, val: v })),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const client = (fetchImpl: typeof fetch, extra = {}) =>
  createErpClient({
    baseUrl: 'https://erp.example.test/',
    fetch: fetchImpl,
    sleep: async () => {},
    ...extra,
  });

describe('request envelopes', () => {
  it('builds a query_data request with string values and the login block', () => {
    expect(queryRequest(login, 'getWarehouses', { IsActive: 'Y', AD_Org_ID: 1000003 })).toEqual({
      ModelCRUDRequest: {
        ModelCRUD: {
          serviceType: 'getWarehouses',
          DataRow: {
            field: [
              { '@column': 'IsActive', val: 'Y' },
              { '@column': 'AD_Org_ID', val: '1000003' },
            ],
          },
        },
        ADLoginRequest: {
          user: 'TurusTest',
          pass: 'not-a-real-password',
          lang: 'en_US',
          ClientID: '1000003',
          RoleID: '1000006',
          OrgID: '0',
          WarehouseID: '0',
          stage: '9',
        },
      },
    });
  });

  it('leaves out DataRow when there are no filters, and skips undefined filters', () => {
    const req = queryRequest(login, 'getRelatedProduct', { M_Product_ID: undefined });
    expect(req.ModelCRUDRequest.ModelCRUD).toEqual({ serviceType: 'getRelatedProduct' });
  });

  it('builds a composite request: header, lines, then complete', () => {
    const pr: PrInput = {
      orgId: 1000003,
      timbanganId: 5551,
      bpartnerId: 1000100,
      warehouseId: 1000200,
      dateDoc: '2026-12-03',
      zakTolak: 2,
      userId: 1000006,
      docTypeId: 1000088,
      priceListId: 1000005,
      lines: [
        { productId: 10, relatedProductId: 11, sacks: 20, qtyKg: 950 },
        { productId: 10, relatedProductId: 12, sacks: 12, qtyKg: 600 },
      ],
    };
    const ops = compositeRequest(login, prOperations(pr)).CompositeRequest.operations.operation;
    expect(
      ops.map((o) => (o.ModelCRUD ? o.ModelCRUD.serviceType : o.ModelSetDocAction?.serviceType)),
    ).toEqual([
      'createPRBahanBaku',
      'createPRBahanBakuLine',
      'createPRBahanBakuLine',
      'completePRBahanBaku',
    ]);
    // iDempiere rejects a bare date for timestamp columns (seen on staging).
    expect(ops[0]).toMatchObject({
      ModelCRUD: {
        DataRow: {
          field: expect.arrayContaining([
            { '@column': 'DateDoc', val: '2026-12-03 00:00:00' },
            { '@column': 'DateRequired', val: '2026-12-03 00:00:00' },
          ]),
        },
      },
    });
    expect(ops[1]).toMatchObject({
      TargetPort: 'createData',
      ModelCRUD: {
        DataRow: {
          field: expect.arrayContaining([
            { '@column': 'M_Requisition_ID', val: '@M_Requisition.M_Requisition_ID' },
            { '@column': 'Qty', val: '950' },
            { '@column': 'QtyPack', val: '20' },
          ]),
        },
      },
    });
    expect(ops[3]).toEqual({
      TargetPort: 'setDocAction',
      ModelSetDocAction: {
        serviceType: 'completePRBahanBaku',
        recordIDVariable: '@M_Requisition.M_Requisition_ID',
        docAction: 'CO',
      },
    });
  });

  it('refuses PRs with zero/negative lines, no lines or a bad date', () => {
    const base: PrInput = {
      orgId: 1,
      timbanganId: 1,
      bpartnerId: 1,
      warehouseId: 1,
      dateDoc: '2026-12-03',
      zakTolak: 0,
      userId: 1,
      docTypeId: 1,
      priceListId: 1,
      lines: [{ productId: 1, relatedProductId: 2, sacks: 1, qtyKg: 50 }],
    };
    expect(() => prOperations({ ...base, lines: [] })).toThrow(/at least one line/);
    expect(() => prOperations({ ...base, lines: [{ ...base.lines[0]!, qtyKg: 0 }] })).toThrow(
      /> 0/,
    );
    expect(() => prOperations({ ...base, lines: [{ ...base.lines[0]!, qtyKg: -150 }] })).toThrow(
      /> 0/,
    );
    expect(() => prOperations({ ...base, dateDoc: '03/12/2026' })).toThrow(/YYYY-MM-DD/);
  });
});

describe('parseQueryResponse', () => {
  it('handles one row (object) and many rows (array) the same way', () => {
    const one = {
      WindowTabData: { RowCount: 1, DataSet: { DataRow: row({ M_Warehouse_ID: '1', Name: 'A' }) } },
    };
    const two = {
      WindowTabData: {
        RowCount: 2,
        DataSet: {
          DataRow: [
            row({ M_Warehouse_ID: '1', Name: 'A' }),
            row({ M_Warehouse_ID: '2', Name: 'B' }),
          ],
        },
      },
    };
    expect(parseQueryResponse(one)).toEqual([{ M_Warehouse_ID: '1', Name: 'A' }]);
    expect(parseQueryResponse(two)).toEqual([
      { M_Warehouse_ID: '1', Name: 'A' },
      { M_Warehouse_ID: '2', Name: 'B' },
    ]);
  });

  it('handles a row with a single field and an empty result', () => {
    expect(
      parseQueryResponse({
        WindowTabData: { RowCount: 1, DataSet: { DataRow: { field: { '@column': 'X', val: 7 } } } },
      }),
    ).toEqual([{ X: '7' }]);
    expect(parseQueryResponse({ WindowTabData: { RowCount: 0, DataSet: {} } })).toEqual([]);
    expect(parseQueryResponse({ WindowTabData: { RowCount: 0 } })).toEqual([]);
    // What staging really sends for no rows.
    expect(
      parseQueryResponse({
        WindowTabData: { '@NumRows': 0, DataSet: '', RowCount: 0, Success: true },
      }),
    ).toEqual([]);
  });

  it('maps missing or non-scalar values to null', () => {
    expect(
      parseQueryResponse({
        WindowTabData: {
          RowCount: 1,
          DataSet: {
            DataRow: { field: [{ '@column': 'A' }, { '@column': 'B', val: { nil: true } }] },
          },
        },
      }),
    ).toEqual([{ A: null, B: null }]);
  });

  it('turns ERP errors into typed errors (they arrive as HTTP 200)', () => {
    const login = () =>
      parseQueryResponse({ WindowTabData: { Error: 'Error login - User invalid' } });
    expect(login).toThrow(ErpError);
    expect(login).toThrow(expect.objectContaining({ kind: 'login', retryable: false }));
    expect(() => parseQueryResponse({ WindowTabData: { Error: 'No such service' } })).toThrow(
      expect.objectContaining({ kind: 'service' }),
    );
  });

  it('rejects responses that are not the expected shape or whose RowCount is off', () => {
    expect(() => parseQueryResponse({ hello: 'world' })).toThrow(
      expect.objectContaining({ kind: 'invalid_response' }),
    );
    expect(() =>
      parseQueryResponse({ WindowTabData: { RowCount: 2, DataSet: { DataRow: row({ A: '1' }) } } }),
    ).toThrow(/RowCount/);
  });
});

describe('createErpClient', () => {
  it('refuses a non-https base URL', () => {
    expect(() => createErpClient({ baseUrl: 'http://108.137.95.190:8080/' })).toThrow(/https/);
  });

  it('posts to the query_data and composite_operation endpoints', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: URL | RequestInfo) => {
      calls.push(String(url));
      return String(url).includes('composite')
        ? json({
            CompositeResponses: { CompositeResponse: { StandardResponse: { '@RecordID': 42 } } },
          })
        : json({ WindowTabData: { RowCount: 0 } });
    }) as unknown as typeof fetch;
    const c = client(fetchImpl, { baseUrl: 'https://erp.example.test' });
    await c.query(login, 'getVendors');
    await c.composite(login, [{ kind: 'create', serviceType: 'x', fields: {} }]);
    expect(calls).toEqual([
      'https://erp.example.test/ADInterface/services/rest/model_adservice/query_data',
      'https://erp.example.test/ADInterface/services/rest/composite_service/composite_operation',
    ]);
  });

  it('retries reads on 5xx and network errors with growing backoff, then succeeds', async () => {
    const waits: number[] = [];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 503))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(
        json({ WindowTabData: { RowCount: 1, DataSet: { DataRow: row({ A: '1' }) } } }),
      );
    const c = client(fetchImpl as unknown as typeof fetch, {
      sleep: async (ms: number) => void waits.push(ms),
      backoffMs: 100,
    });
    await expect(c.query(login, 'getVendors')).resolves.toEqual([{ A: '1' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([100, 200]);
  });

  it('gives up on reads after the retry budget', async () => {
    const fetchImpl = vi.fn(async () => json({}, 502)) as unknown as typeof fetch;
    await expect(
      client(fetchImpl, { readRetries: 2 }).query(login, 'getVendors'),
    ).rejects.toMatchObject({
      kind: 'http',
      status: 502,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not retry login or service errors', async () => {
    const fetchImpl = vi.fn(async () =>
      json({ WindowTabData: { Error: 'Error login - User invalid' } }),
    ) as unknown as typeof fetch;
    await expect(client(fetchImpl).query(login, 'getVendors')).rejects.toMatchObject({
      kind: 'login',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never retries writes, even on 5xx or timeout', async () => {
    const fetchImpl = vi.fn(async () => json({}, 503)) as unknown as typeof fetch;
    await expect(
      client(fetchImpl).composite(login, [{ kind: 'create', serviceType: 'x', fields: {} }]),
    ).rejects.toMatchObject({ kind: 'http', retryable: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('times out slow calls', async () => {
    const fetchImpl = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      })) as typeof fetch;
    await expect(
      client(fetchImpl, { timeoutMs: 20, readRetries: 0 }).query(login, 'getVendors'),
    ).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('reports composite step errors and returns record ids', async () => {
    const ok = vi.fn(async () =>
      json({
        CompositeResponses: {
          CompositeResponse: {
            StandardResponse: [
              {
                '@RecordID': 1000123,
                outputFields: { outputField: { '@column': 'DocumentNo', '@value': 'PR-001' } },
              },
              { '@RecordID': 1000124 },
            ],
          },
        },
      }),
    ) as unknown as typeof fetch;
    await expect(client(ok).composite(login, [])).resolves.toEqual([
      { recordId: 1000123, output: { DocumentNo: 'PR-001' } },
      { recordId: 1000124, output: {} },
    ]);

    const bad = vi.fn(async () =>
      json({
        CompositeResponses: {
          CompositeResponse: { StandardResponse: { '@IsError': true, Error: 'Qty must be > 0' } },
        },
      }),
    ) as unknown as typeof fetch;
    await expect(client(bad).composite(login, [])).rejects.toMatchObject({ kind: 'service' });
  });
});
