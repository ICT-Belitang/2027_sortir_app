import { useAuth } from '@clerk/react';
import { useEffect, useState } from 'react';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`API ${status}${code ? ` (${code})` : ''}`);
  }
}

/** GET a JSON endpoint with the Clerk session token. Re-runs when `path` changes. */
export function useApiGet<T>(path: string) {
  const { getToken } = useAuth();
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
  }, [path, getToken]);

  return state;
}
