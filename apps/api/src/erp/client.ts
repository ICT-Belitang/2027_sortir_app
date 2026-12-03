/**
 * Transport for the iDempiere ADInterface REST services: HTTPS only, a timeout on every
 * call, and retry with backoff for reads. Writes are never retried here: a timed-out
 * write may have been applied, so the outbox (ICT-12) owns that decision.
 */
import {
  compositeRequest,
  parseCompositeResponse,
  parseQueryResponse,
  queryRequest,
  type CompositeOperation,
  type CompositeStep,
  type ErpFields,
  type ErpLogin,
  type ErpRow,
} from './envelope.js';
import { ErpError } from './errors.js';

export interface ErpClientOptions {
  /** e.g. https://stagingbpr.berasraja.com/ */
  baseUrl: string;
  timeoutMs?: number;
  /** Extra attempts for reads after the first (default 2, so 3 attempts in all). */
  readRetries?: number;
  /** First backoff delay; doubles each retry (default 500 ms). */
  backoffMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface ErpClient {
  query(login: ErpLogin, serviceType: string, filters?: ErpFields): Promise<ErpRow[]>;
  composite(login: ErpLogin, operations: CompositeOperation[]): Promise<CompositeStep[]>;
}

const QUERY_PATH = 'ADInterface/services/rest/model_adservice/query_data';
const COMPOSITE_PATH = 'ADInterface/services/rest/composite_service/composite_operation';

export function createErpClient(opts: ErpClientOptions): ErpClient {
  const base = new URL(opts.baseUrl.endsWith('/') ? opts.baseUrl : `${opts.baseUrl}/`);
  if (base.protocol !== 'https:') throw new Error('ERP base URL must use https');

  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const readRetries = opts.readRetries ?? 2;
  const backoffMs = opts.backoffMs ?? 500;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  async function post(path: string, body: unknown, isWrite: boolean): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(new URL(path, base), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new ErpError(
        timedOut ? `ERP call timed out after ${timeoutMs} ms` : 'ERP is unreachable',
        timedOut ? 'timeout' : 'network',
        !isWrite,
      );
    }
    if (!res.ok) {
      throw new ErpError(
        `ERP answered HTTP ${res.status}`,
        'http',
        !isWrite && res.status >= 500,
        res.status,
      );
    }
    try {
      return await res.json();
    } catch {
      throw new ErpError('ERP answered with invalid JSON', 'invalid_response', false, res.status);
    }
  }

  return {
    async query(login, serviceType, filters = {}) {
      const body = queryRequest(login, serviceType, filters);
      for (let attempt = 0; ; attempt++) {
        try {
          return parseQueryResponse(await post(QUERY_PATH, body, false));
        } catch (err) {
          if (!(err instanceof ErpError) || !err.retryable || attempt >= readRetries) throw err;
          await sleep(backoffMs * 2 ** attempt);
        }
      }
    },

    async composite(login, operations) {
      return parseCompositeResponse(
        await post(COMPOSITE_PATH, compositeRequest(login, operations), true),
      );
    },
  };
}
