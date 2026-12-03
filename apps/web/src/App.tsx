import { useEffect, useState } from 'react';
import { formatKg } from './format';

type ApiState = 'checking' | 'ok' | 'down';

/** Placeholder shell. Clerk sign-in, routing and screens come in ICT-14. */
export function App() {
  const [api, setApi] = useState<ApiState>('checking');

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/health/ready', { signal: ctrl.signal })
      .then((r) => setApi(r.ok ? 'ok' : 'down'))
      .catch(() => {
        if (!ctrl.signal.aborted) setApi('down');
      });
    return () => ctrl.abort();
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 32 }}>
      <h1>Turus Sortir v2</h1>
      <p>
        API: <strong>{api}</strong>
      </p>
      <p style={{ color: '#666' }}>Contoh format berat: {formatKg(1850)}</p>
    </main>
  );
}
