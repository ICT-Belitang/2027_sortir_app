import { describe, expect, it } from 'vitest';
import {
  buildLines,
  emptyDraft,
  parseNumber,
  requestBody,
  summarize,
  validate,
  type Draft,
  type Grade,
} from './sortir';

const grades: Grade[] = [
  { id: 1, name: 'Kering' },
  { id: 2, name: 'Basah' },
  { id: 3, name: 'Hampa' },
];

/** 20 + 12 + 5 sacks of 50 kg = 1,000 / 600 / 250 kg (the ICT-12 example). */
const draft = (extra: Partial<Draft> = {}): Draft => ({
  ...emptyDraft(),
  notaNo: 'N1',
  parentProductId: 7001,
  warehouseId: 3001,
  sacks: { 1: '20', 2: '12', 3: '5' },
  ...extra,
});

const run = (d: Draft, netto: string | null, type: 'gabah' | 'non_gabah' | null = null) => {
  const grid = buildLines(grades, d);
  const s = summarize(grid.lines, netto, type);
  return { grid, s, errors: validate(d, grid, s) };
};

describe('parseNumber', () => {
  it('accepts Indonesian and plain formats', () => {
    expect(parseNumber('1.250,5')).toBe(1250.5);
    expect(parseNumber('1250.5')).toBe(1250.5);
    expect(parseNumber(' 50 ')).toBe(50);
    expect(parseNumber('12a')).toBeNaN();
    expect(parseNumber('')).toBeNaN();
  });
});

describe('sortir screen rules', () => {
  it('rows start at the default kg per sack and can be changed', () => {
    const { lines } = buildLines(grades, draft({ kgs: { 2: '45' } }));
    expect(lines.map((l) => [l.name, l.kgPerSack, l.cents])).toEqual([
      ['Kering', 50, 100_000],
      ['Basah', 45, 54_000],
      ['Hampa', 50, 25_000],
    ]);
  });

  it('selisih > 0: largest line reduced, PR = netto', () => {
    const { s, errors } = run(draft(), '1800');
    expect(s.totalCents).toBe(185_000);
    expect(s.selisihCents).toBe(5_000);
    expect(s.preview.map((p) => [p.name, p.prCents])).toEqual([
      ['Kering', 95_000],
      ['Basah', 60_000],
      ['Hampa', 25_000],
    ]);
    expect(s.prTotalCents).toBe(180_000);
    expect(errors).toEqual([]);
  });

  it('selisih < 0: GABAH adds to the largest line; not GABAH keeps the count', () => {
    expect(run(draft(), '1920', 'gabah').s.prTotalCents).toBe(192_000);
    expect(run(draft(), '1920', 'non_gabah').s.prTotalCents).toBe(185_000);
    const unknown = run(draft(), '1920', null).s;
    expect(unknown.needsCategory).toBe(true);
  });

  it('weighing not done: no netto, no selisih, PR = count', () => {
    const { s } = run(draft(), null);
    expect(s.selisihCents).toBeNull();
    expect(s.prTotalCents).toBe(185_000);
  });

  it('blocks saving when a PR line would be 0 kg or less', () => {
    const { s, errors } = run(draft(), '700');
    expect(s.problem).toMatch(/^Berat baris pertama tidak boleh nol atau negatif/);
    expect(errors.map((e) => e.field)).toContain('lines');
  });

  it('reports every missing or wrong field', () => {
    const { errors } = run(
      {
        ...emptyDraft(),
        zakTolak: '-1',
        sacks: { 1: '2,5', 2: '3' },
        kgs: { 2: '0' },
      },
      null,
    );
    expect(errors.map((e) => e.field)).toEqual([
      'nota',
      'product',
      'warehouse',
      'zakTolak',
      'sacks-1',
      'kg-2',
    ]);
  });

  it('needs at least one grade with sacks', () => {
    const { errors } = run(draft({ sacks: { 1: '0', 2: '' } }), '1800');
    expect(errors).toEqual([{ field: 'lines', message: 'Isi jumlah zak minimal pada satu grade' }]);
  });

  it('builds the API body, sending kg per sack only where it differs', () => {
    const d = draft({ kgs: { 3: '40' }, rombongan: '  R1 ', zakTolak: '2' });
    expect(requestBody(d, buildLines(grades, d).lines)).toEqual({
      notaNo: 'N1',
      warehouseId: 3001,
      kgPerSack: 50,
      zakTolak: 2,
      rombongan: 'R1',
      truckType: 'Default Truck',
      lines: [
        { parentProductId: 7001, productId: 1, sackCount: 20 },
        { parentProductId: 7001, productId: 2, sackCount: 12 },
        { parentProductId: 7001, productId: 3, sackCount: 5, kgPerSack: 40 },
      ],
    });
  });
});
