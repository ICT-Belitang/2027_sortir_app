import { describe, expect, it } from 'vitest';
import { signInExpired } from '../src/auth/sign-in-age.js';

// WIB is UTC+7: midnight WIB is 17:00 UTC.
const at = (iso: string) => new Date(iso);

describe('signInExpired', () => {
  it('ends a sign-in after 8 hours on the same day', () => {
    const signedIn = at('2026-12-14T00:00:00Z'); // 07:00 WIB
    expect(signInExpired(signedIn, at('2026-12-14T07:59:00Z'))).toBe(false); // 14:59 WIB
    expect(signInExpired(signedIn, at('2026-12-14T08:00:00Z'))).toBe(true); // 15:00 WIB
  });

  it('ends a sign-in when the WIB date changes, even within 8 hours', () => {
    const signedIn = at('2026-12-14T14:00:00Z'); // 21:00 WIB
    expect(signInExpired(signedIn, at('2026-12-14T16:59:00Z'))).toBe(false); // 23:59 WIB
    expect(signInExpired(signedIn, at('2026-12-14T17:00:00Z'))).toBe(true); // 00:00 WIB
  });

  it('uses the WIB date, not the UTC date', () => {
    // 06:00 and 13:00 WIB on 14 Dec fall on different UTC dates but the same WIB date.
    expect(signInExpired(at('2026-12-13T23:00:00Z'), at('2026-12-14T06:00:00Z'))).toBe(false);
  });
});
