/**
 * Turus weights, computed by the server (ICT-11) in whole hundredths of a kg ("cents")
 * so sums never pick up floating-point noise. numeric(12,2) columns take `kgString()`.
 *
 * PR line rules (ICT-12, legacy server.js):
 *   - Lines are sorted by weight (sacks x kg per sack), largest first.
 *   - Selisih = counted total - weighbridge netto.
 *   - selisih > 0: the first line is reduced by it (both GABAH and not GABAH).
 *   - selisih < 0: GABAH: the first line is increased by |selisih|; not GABAH: no change.
 *   - A PR line can never be 0 kg or less (decision 2026-12-03): such a turus is refused.
 */

export type Cents = number;

/** 12.5 -> 1250. Callers validate that kg has at most 2 decimals. */
export const toCents = (kg: number): Cents => Math.round(kg * 100);

/** 1250 -> "12.50", for numeric(12,2) columns and API output. */
export function kgString(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** "12.50" (numeric from node-postgres) -> 1250. */
export const centsOf = (numeric: string): Cents => toCents(Number(numeric));

/** True when kg has at most 2 decimals (what numeric(12,2) can store exactly). */
export const hasTwoDecimals = (kg: number) => Math.abs(kg * 100 - Math.round(kg * 100)) < 1e-6;

export interface CountedLine {
  sackCount: number;
  kgPerSack: Cents;
}

export const lineCents = (l: CountedLine): Cents => l.sackCount * l.kgPerSack;

export function totals(lines: CountedLine[], nettoKg: Cents | null) {
  const totalKg = lines.reduce((sum, l) => sum + lineCents(l), 0);
  const totalSacks = lines.reduce((sum, l) => sum + l.sackCount, 0);
  return { totalKg, totalSacks, selisihKg: nettoKg === null ? null : totalKg - nettoKg };
}

export type ProductType = 'gabah' | 'non_gabah';

/**
 * PR line weights in posting order (largest first), with the selisih applied to the
 * first line. `index` points back at the input line.
 */
export function prLineWeights(
  lines: CountedLine[],
  selisihKg: Cents | null,
  productType: ProductType,
): { index: number; qtyKg: Cents }[] {
  const sorted = lines
    .map((l, index) => ({ index, qtyKg: lineCents(l) }))
    // Stable: equal weights keep their input order.
    .sort((a, b) => b.qtyKg - a.qtyKg);
  const first = sorted[0];
  if (first && selisihKg) {
    if (selisihKg > 0) first.qtyKg -= selisihKg;
    else if (productType === 'gabah') first.qtyKg += -selisihKg;
  }
  return sorted;
}

/**
 * The refusal reason when the PR would get a line of 0 kg or less, else null.
 * Only selisih > 0 lowers a line, and that rule is the same for GABAH and not GABAH,
 * so this check does not need the product type.
 */
export function prLineProblem(lines: CountedLine[], selisihKg: Cents | null): string | null {
  if (lines.length === 0) return 'Turus harus memiliki minimal satu baris';
  const [first] = prLineWeights(lines, selisihKg, 'non_gabah');
  if (first && first.qtyKg <= 0) {
    return (
      `Selisih ${kgString(selisihKg!)} kg lebih besar dari baris terbesar ` +
      `(${kgString(first.qtyKg + selisihKg!)} kg): baris PR akan ${kgString(first.qtyKg)} kg. ` +
      'Periksa jumlah zak atau berat per zak.'
    );
  }
  return null;
}
