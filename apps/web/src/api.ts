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
  fields?: string[];
}

export class ApiRequestError extends ApiError {
  constructor(
    status: number,
    readonly body: ApiErrorBody,
  ) {
    super(status);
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
 * `reload()` is called.
 */
export function useApiGet<T>(path: string) {
  const { getToken } = useAuth();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const [state, setState] = useState<{ data?: T; error?: ApiError | Error; loading: boolean }>({
    loading: true,
  });

  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      const token = await getToken();
      const res = await fetch(path, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        throw new ApiError(res.status, body.code);
      }
      setState({ data: (await res.json()) as T, loading: false });
    })().catch((error: unknown) => {
      if (ctrl.signal.aborted) return;
      setState({
        error: error instanceof Error ? error : new Error(String(error)),
        loading: false,
      });
    });
    return () => ctrl.abort();
  }, [path, getToken, version]);

  return { ...state, reload };
}
