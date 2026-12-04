import { ClerkProvider } from '@clerk/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useNavigate } from 'react-router';
import { App } from './App';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

declare global {
  interface Window {
    /** Written by the web container at start (docker/web-config.sh); empty in dev. */
    __TURUS_CONFIG__?: { clerkPublishableKey?: string };
  }
}

// Runtime config first, so one image serves staging and production; the build-time
// value is the fallback for `pnpm dev` and the local compose stack.
const publishableKey =
  window.__TURUS_CONFIG__?.clerkPublishableKey ||
  (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined);

function ClerkWithRouter() {
  const navigate = useNavigate();
  return (
    <ClerkProvider
      publishableKey={publishableKey!}
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
      signInUrl="/sign-in"
      signInFallbackRedirectUrl="/"
      afterSignOutUrl="/sign-in"
    >
      <App />
    </ClerkProvider>
  );
}

createRoot(root).render(
  <StrictMode>
    {publishableKey ? (
      <BrowserRouter>
        <ClerkWithRouter />
      </BrowserRouter>
    ) : (
      <main style={{ fontFamily: 'system-ui, sans-serif', padding: 32 }}>
        <h1>Turus Sortir v2</h1>
        <p>
          Login belum dikonfigurasi: isi <code>VITE_CLERK_PUBLISHABLE_KEY</code> di{' '}
          <code>.env</code>.
        </p>
      </main>
    )}
  </StrictMode>,
);
