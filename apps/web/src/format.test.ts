import { describe, expect, it } from 'vitest';
import { formatKg } from './format';

describe('formatKg', () => {
  it('uses Indonesian grouping and decimals', () => {
    expect(formatKg(1850)).toBe('1.850 kg');
    expect(formatKg('1070.5')).toBe('1.070,5 kg');
  });
});
