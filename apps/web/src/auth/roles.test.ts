import { describe, expect, it } from 'vitest';
import { hasRole, parseRole } from './roles';

describe('web role rules', () => {
  it('admins pass operator checks, operators fail admin checks', () => {
    expect(hasRole('admin', 'operator')).toBe(true);
    expect(hasRole('operator', 'operator')).toBe(true);
    expect(hasRole('operator', 'admin')).toBe(false);
    expect(hasRole(null, 'operator')).toBe(false);
  });

  it('ignores unknown role values from metadata', () => {
    expect(parseRole('admin')).toBe('admin');
    expect(parseRole('root')).toBeNull();
    expect(parseRole(undefined)).toBeNull();
  });
});
