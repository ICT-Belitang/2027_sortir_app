import { useAuth } from '@clerk/react';
import { useCallback, useEffect, useState } from 'react';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`API ${status}${code ? ` (${code})` : ''}`);
  }
}

/** Error body from the API: a message and, for 400s, the names of the bad fields. */
export interface ApiErrorBody {
  error?: string;
  code?: string;
  fields?: string[];
}

export class ApiRequestError extends ApiError {
  constructor(
    status: number,
    readonly body: ApiErrorBody,
  ) {
    super(status, body.code);
    this.message = body.error ?? `API ${status}`;
  }
}

/** Returns a function that sends JSON (PUT/POST/…) with the Clerk session token. */
export function useApiSend() {
  const { getToken } = useAuth();
  return useCallback(
    async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const token = await getToken();
      const res = await fetch(path, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const json = (await res.json().catch(() => ({}))) as unknown;
      if (!res.ok) throw new ApiRequestError(res.status, json as ApiErrorBody);
      return json as T;
    },
    [getToken],
  );
}

/**
 * GET a JSON endpoint with the Clerk session token. Re-runs when `path` changes or
 * `reload()` is called. A null `path` fetches nothing (e.g. until a choice is made).
 */
export function useApiGet<T>(path: string | null) {
  const { getToken } = useAuth();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // The result remembers which request it answers, so "loading" is derived, never set.
  const key = path === null ? null : `${version}:${path}`;
  const [result, setResult] = useState<{
    key: string;
    path: string;
    data?: T;
    error?: ApiError | Error;
  } | null>(null);

  useEffect(() => {
    if (path === null || key === null) return;
    const ctrl = new AbortController();
    (async () => {
      const token = await getToken();
      const res = await fetch(path, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as ApiErrorBody;
        throw new ApiRequestError(res.status, body);
      }
      setResult({ key, path, data: (await res.json()) as T });
    })().catch((error: unknown) => {
      if (ctrl.signal.aborted) return;
      setResult({ key, path, error: error instanceof Error ? error : new Error(String(error)) });
    });
    return () => ctrl.abort();
  }, [path, key, getToken]);

  const current = key !== null && result?.key === key;
  return {
    // Keep showing the last data while a reload runs (no flicker), but only for the same path.
    data: result?.path === path ? result.data : undefined,
    error: current ? result?.error : undefined,
    loading: key !== null && !current,
    reload,
  };
}
