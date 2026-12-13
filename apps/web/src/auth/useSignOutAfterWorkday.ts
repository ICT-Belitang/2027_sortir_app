import { useAuth } from '@clerk/react';
import { useEffect } from 'react';
import { signedInAtFromToken, signInExpired } from './sign-in-age';

const CHECK_EVERY_MS = 60_000;

/**
 * Signs the user out 8 hours after signing in, or when the date changes in WIB. Checks
 * every minute, and again when the tab comes back into view (a PC left on overnight).
 */
export function useSignOutAfterWorkday() {
  const { isSignedIn, getToken, signOut } = useAuth();

  useEffect(() => {
    if (!isSignedIn) return;
    let stopped = false;
    const check = async () => {
      const token = await getToken().catch(() => null);
      if (stopped || !token) return;
      const now = new Date();
      const signedInAt = signedInAtFromToken(token, now);
      if (signedInAt && signInExpired(signedInAt, now)) {
        stopped = true;
        await signOut({ redirectUrl: '/sign-in?expired=1' });
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [isSignedIn, getToken, signOut]);
}
