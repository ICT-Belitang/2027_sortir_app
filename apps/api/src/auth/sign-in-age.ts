/**
 * Every sign-in lasts one working day: it ends 8 hours after signing in, or when the date
 * changes in WIB (Asia/Jakarta), whichever comes first. The web app signs the user out at
 * that moment; the API refuses older sessions with 401 `sign_in_expired`.
 * Same rule as apps/web/src/auth/sign-in-age.ts.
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
 * When the user signed in, from Clerk's default `fva` session claim: minutes since the
 * first factor (the password) was last verified. Null when the claim is missing or -1.
 */
export function signedInAtFromClaims(
  claims: Record<string, unknown> | null | undefined,
  now: Date,
): Date | null {
  const fva = claims?.fva;
  const minutes = Array.isArray(fva) ? fva[0] : undefined;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return null;
  return new Date(now.getTime() - minutes * 60_000);
}
