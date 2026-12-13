/**
 * Every sign-in lasts one working day: it ends 8 hours after signing in, or when the date
 * changes in WIB (Asia/Jakarta), whichever comes first. Same rule as
 * apps/api/src/auth/sign-in-age.ts, which also refuses older sessions on every request.
 */
export const MAX_SIGN_IN_AGE_MS = 8 * 60 * 60 * 1000;

const wibDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function signInExpired(signedInAt: Date, now: Date): boolean {
  return (
    now.getTime() - signedInAt.getTime() >= MAX_SIGN_IN_AGE_MS ||
    wibDate.format(signedInAt) !== wibDate.format(now)
  );
}

/**
 * When the user signed in, from the session token's `fva` claim (minutes since the
 * password was last verified). Null when the token can't be read or doesn't say.
 * Only for the UI: the API checks the verified token itself.
 */
export function signedInAtFromToken(token: string, now: Date): Date | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))) as {
      fva?: unknown;
    };
    const minutes = Array.isArray(claims.fva) ? (claims.fva[0] as unknown) : undefined;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return null;
    return new Date(now.getTime() - minutes * 60_000);
  } catch {
    return null;
  }
}
