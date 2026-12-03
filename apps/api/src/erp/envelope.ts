/**
 * iDempiere ADInterface REST envelopes: request builders and Zod-validated response
 * parsing. The JSON is an XML-to-JSON conversion, so anything that can repeat comes
 * back as a single object when there is one and as an array when there are more.
 * `asArray` makes both cases the same, which the legacy code got wrong (ICT-23).
 */
import { z } from 'zod';
import { ErpError } from './errors.js';

/** iDempiere login for one call. Per-site values come from erp_accounts (ICT-24) or env. */
export interface ErpLogin {
  user: string;
  password: string;
  clientId: number;
  roleId: number;
  orgId: number;
  warehouseId: number;
  lang?: string;
}

export type ErpValue = string | number | boolean;
/** Column → value filters or data for one DataRow. Undefined entries are left out. */
export type ErpFields = Record<string, ErpValue | undefined>;
/** One result row, keyed by column name. Values are strings as the ERP sends them. */
export type ErpRow = Record<string, string | null>;

const asArray = <T>(v: T | T[] | undefined | null): T[] =>
  v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];

const many = <T extends z.ZodType>(item: T) => z.union([item, z.array(item)]).optional();

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export function loginBlock(login: ErpLogin) {
  return {
    user: login.user,
    pass: login.password,
    lang: login.lang ?? 'en_US',
    ClientID: String(login.clientId),
    RoleID: String(login.roleId),
    OrgID: String(login.orgId),
    WarehouseID: String(login.warehouseId),
    stage: '9',
  };
}

export function dataRow(fields: ErpFields) {
  const field = Object.entries(fields)
    .filter((e): e is [string, ErpValue] => e[1] !== undefined)
    .map(([column, val]) => ({ '@column': column, val: String(val) }));
  return field.length ? { DataRow: { field } } : {};
}

export function queryRequest(login: ErpLogin, serviceType: string, filters: ErpFields = {}) {
  return {
    ModelCRUDRequest: {
      ModelCRUD: { serviceType, ...dataRow(filters) },
      ADLoginRequest: loginBlock(login),
    },
  };
}

export type CompositeOperation =
  | { kind: 'create'; serviceType: string; fields: ErpFields }
  | { kind: 'docAction'; serviceType: string; recordIdVariable: string; docAction: string };

export function compositeRequest(login: ErpLogin, operations: CompositeOperation[]) {
  return {
    CompositeRequest: {
      ADLoginRequest: loginBlock(login),
      serviceType: 'composite',
      operations: {
        operation: operations.map((op) =>
          op.kind === 'create'
            ? {
                TargetPort: 'createData',
                ModelCRUD: { serviceType: op.serviceType, ...dataRow(op.fields) },
              }
            : {
                TargetPort: 'setDocAction',
                ModelSetDocAction: {
                  serviceType: op.serviceType,
                  recordIDVariable: op.recordIdVariable,
                  docAction: op.docAction,
                },
              },
        ),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** Field values: scalars as-is; null, nil markers and nested objects become null. */
const fieldValue = z
  .unknown()
  .transform((v): string | null =>
    typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : null,
  );

const fieldSchema = z.looseObject({ '@column': z.string(), val: fieldValue.optional() });
const rowSchema = z.looseObject({ field: many(fieldSchema) });

const queryResponseSchema = z.looseObject({
  WindowTabData: z.looseObject({
    Error: z.string().optional(),
    RowCount: z.coerce.number().optional(),
    // An empty result comes back as `"DataSet": ""` instead of an object.
    DataSet: z.union([z.looseObject({ DataRow: many(rowSchema) }), z.string()]).nullish(),
  }),
});

const LOGIN_ERROR = /^error login/i;

function serviceError(message: string) {
  return LOGIN_ERROR.test(message.trim())
    ? new ErpError(`ERP login failed: ${message}`, 'login', false)
    : new ErpError(`ERP service error: ${message}`, 'service', false);
}

/** Rows of a query_data response, always as an array, keyed by column name. */
export function parseQueryResponse(body: unknown): ErpRow[] {
  const parsed = queryResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new ErpError('ERP query response has an unexpected shape', 'invalid_response', false);
  }
  const data = parsed.data.WindowTabData;
  if (data.Error) throw serviceError(data.Error);

  const dataSet = typeof data.DataSet === 'object' ? data.DataSet : undefined;
  const rows = asArray(dataSet?.DataRow).map((row) =>
    Object.fromEntries(asArray(row.field).map((f) => [f['@column'], f.val ?? null])),
  );
  if (data.RowCount !== undefined && data.RowCount !== rows.length) {
    throw new ErpError(
      `ERP RowCount ${data.RowCount} does not match ${rows.length} rows`,
      'invalid_response',
      false,
    );
  }
  return rows;
}

const outputFieldSchema = z.looseObject({
  '@column': z.string().optional(),
  '@value': fieldValue.optional(),
});

const standardResponseSchema = z.looseObject({
  '@IsError': z.union([z.boolean(), z.string()]).optional(),
  '@RecordID': z.coerce.number().optional(),
  Error: z.string().optional(),
  outputFields: z.looseObject({ outputField: many(outputFieldSchema) }).nullish(),
});

const compositeResponseSchema = z.looseObject({
  CompositeResponses: z.looseObject({
    CompositeResponse: z.looseObject({ StandardResponse: many(standardResponseSchema) }),
  }),
});

export interface CompositeStep {
  recordId: number | null;
  /** Output columns the service returned, e.g. DocumentNo. */
  output: Record<string, string | null>;
}

/** One step per operation, in order. Throws if any step reports an error. */
export function parseCompositeResponse(body: unknown): CompositeStep[] {
  const parsed = compositeResponseSchema.safeParse(body);
  if (!parsed.success) {
    // Login failures come back as a top-level error object instead of CompositeResponses.
    const err = z
      .looseObject({ CompositeResponses: z.unknown().optional(), Error: z.string() })
      .safeParse(body);
    if (err.success) throw serviceError(err.data.Error);
    throw new ErpError('ERP composite response has an unexpected shape', 'invalid_response', false);
  }
  const steps = asArray(parsed.data.CompositeResponses.CompositeResponse.StandardResponse);
  const failed = steps.find((s) => s.Error || s['@IsError'] === true || s['@IsError'] === 'true');
  if (failed) throw serviceError(failed.Error ?? 'unknown error');

  return steps.map((s) => ({
    recordId: s['@RecordID'] ?? null,
    output: Object.fromEntries(
      asArray(s.outputFields?.outputField)
        .filter((o) => o['@column'])
        .map((o) => [o['@column']!, o['@value'] ?? null]),
    ),
  }));
}
