import { describe, expect, it } from 'vitest';
import {
  hasTwoDecimals,
  kgString,
  prLineProblem,
  prLineWeights,
  toCents,
  totals,
  type CountedLine,
} from '../src/turus/weights.js';

// ICT-12 worked example: 1,000 / 600 / 250 kg, counted total 1,850 kg. Input order is
// shuffled to check the largest line is the one adjusted.
const lines: CountedLine[] = [
  { sackCount: 12, kgPerSack: toCents(50) }, //   600 kg
  { sackCount: 20, kgPerSack: toCents(50) }, // 1,000 kg
  { sackCount: 5, kgPerSack: toCents(50) }, //    250 kg
];
const prTotal = (ls: { qtyKg: number }[]) => kgString(ls.reduce((s, l) => s + l.qtyKg, 0));

describe('turus totals', () => {
  it('sums sacks and kg exactly, and selisih = counted - netto', () => {
    expect(totals(lines, toCents(1800))).toEqual({
      totalKg: toCents(1850),
      totalSacks: 37,
      selisihKg: toCents(50),
    });
    expect(totals(lines, null).selisihKg).toBeNull();
    // No float noise: 3 x 33.33 is exactly 99.99.
    expect(kgString(totals([{ sackCount: 3, kgPerSack: toCents(33.33) }], null).totalKg)).toBe(
      '99.99',
    );
    expect(kgString(-7000)).toBe('-70.00');
  });

  it('accepts kg with at most 2 decimals', () => {
    expect(hasTwoDecimals(50)).toBe(true);
    expect(hasTwoDecimals(49.95)).toBe(true);
    expect(hasTwoDecimals(0.1 + 0.2)).toBe(true); // 0.30000000000000004
    expect(hasTwoDecimals(49.955)).toBe(false);
  });
});

describe('PR line rules (ICT-12 table)', () => {
  const cases = [
    // netto, GABAH first line, GABAH total, not GABAH first line, not GABAH total
    [1800, '950.00', '1800.00', '950.00', '1800.00'],
    [1850, '1000.00', '1850.00', '1000.00', '1850.00'],
    [1920, '1070.00', '1920.00', '1000.00', '1850.00'],
  ] as const;

  it.each(cases)('netto %d kg', (netto, gFirst, gTotal, nFirst, nTotal) => {
    const { selisihKg } = totals(lines, toCents(netto));
    const gabah = prLineWeights(lines, selisihKg, 'gabah');
    const other = prLineWeights(lines, selisihKg, 'non_gabah');
    expect(gabah[0]).toEqual({ index: 1, qtyKg: toCents(Number(gFirst)) });
    expect(prTotal(gabah)).toBe(gTotal);
    expect(other[0]!.qtyKg).toBe(toCents(Number(nFirst)));
    expect(prTotal(other)).toBe(nTotal);
    // Posting order: largest first.
    expect(gabah.map((l) => l.index)).toEqual([1, 0, 2]);
    expect(prLineProblem(lines, selisihKg)).toBeNull();
  });

  it('netto unknown: no change', () => {
    expect(prLineWeights(lines, null, 'gabah')[0]!.qtyKg).toBe(toCents(1000));
  });

  it('refuses a turus whose first PR line would be 0 kg or less (netto 700, input error)', () => {
    const { selisihKg } = totals(lines, toCents(700));
    expect(selisihKg).toBe(toCents(1150));
    expect(prLineWeights(lines, selisihKg, 'gabah')[0]!.qtyKg).toBe(toCents(-150));
    expect(prLineProblem(lines, selisihKg)).toMatch(/akan -150.00 kg/);
    // Exactly zero is refused too.
    expect(prLineProblem(lines, toCents(1000))).toMatch(/akan 0.00 kg/);
    expect(prLineProblem([], null)).toMatch(/minimal satu baris/);
  });
});
