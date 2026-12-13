import { describe, expect, it } from 'vitest';
import { signedInAtFromToken, signInExpired } from './sign-in-age';

const at = (iso: string) => new Date(iso);
const token = (claims: unknown) =>
  `h.${btoa(JSON.stringify(claims)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;

describe('web sign-in age', () => {
  it('expires after 8 hours, or at midnight WIB (17:00 UTC)', () => {
    expect(signInExpired(at('2026-12-14T00:00:00Z'), at('2026-12-14T07:59:00Z'))).toBe(false);
    expect(signInExpired(at('2026-12-14T00:00:00Z'), at('2026-12-14T08:00:00Z'))).toBe(true);
    expect(signInExpired(at('2026-12-14T14:00:00Z'), at('2026-12-14T17:00:00Z'))).toBe(true);
  });

  it('reads the sign-in time from the token, and nothing from junk', () => {
    const now = at('2026-12-14T03:00:00Z');
    expect(signedInAtFromToken(token({ fva: [30, -1] }), now)).toEqual(at('2026-12-14T02:30:00Z'));
    expect(signedInAtFromToken(token({ fva: [-1, -1] }), now)).toBeNull();
    expect(signedInAtFromToken(token({}), now)).toBeNull();
    expect(signedInAtFromToken('not-a-jwt', now)).toBeNull();
    expect(signedInAtFromToken('a.%%%.b', now)).toBeNull();
  });
});
