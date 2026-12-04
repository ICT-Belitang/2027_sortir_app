/**
 * Sortir screen logic (ICT-15), kept free of React so it can be unit-tested.
 * The PR rules are the server's own (apps/api/src/turus/weights.ts): one source of truth,
 * so the preview here is exactly what the posting job will send.
 */
import {
  kgString,
  prLineProblem,
  prLineWeights,
  toCents,
  totals,
  type Cents,
  type CountedLine,
  type ProductType,
} from '../../../api/src/turus/weights';

export { kgString, type Cents, type ProductType };

/** Default kg per sack choices, as in the legacy app. */
export const KG_PER_SACK_OPTIONS = [10, 20, 30, 40, 50, 60, 70, 100] as const;

export interface Grade {
  id: number;
  name: string;
}

/** Everything the operator typed; saved as the browser draft. Numbers stay strings
 * while typing so a half-typed value is never lost or reformatted. */
export interface Draft {
  notaNo: string;
  parentProductId: number | null;
  warehouseId: number | null;
  kgPerSack: number;
  rombongan: string;
  truckType: string;
  zakTolak: string;
  /** Per grade id. */
  sacks: Record<string, string>;
  kgs: Record<string, string>;
}

export const emptyDraft = (): Draft => ({
  notaNo: '',
  parentProductId: null,
  warehouseId: null,
  kgPerSack: 50,
  rombongan: '',
  truckType: 'Default Truck',
  zakTolak: '0',
  sacks: {},
  kgs: {},
});

export interface Line {
  gradeId: number;
  name: string;
  sackCount: number;
  kgPerSack: number;
  cents: Cents;
}

export interface FieldError {
  /** Matches an input id on the screen, so the error summary can link to it. */
  field: string;
  message: string;
}

const isBlank = (s: string | undefined) => s === undefined || s.trim() === '';

/** "1.250,5" or "1250.5" -> 1250.5; NaN when it is not a number. Forgiving input. */
export function parseNumber(s: string): number {
  const t = s.trim().replace(/\s/g, '');
  if (t === '') return NaN;
  // Indonesian style: dots group thousands, comma is the decimal mark.
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return /^-?\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
}

const twoDecimals = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** Lines with sacks (rows left empty or 0 are not lines) and the errors in the grid. */
export function buildLines(grades: Grade[], d: Draft) {
  const lines: Line[] = [];
  const errors: FieldError[] = [];
  for (const g of grades) {
    const key = String(g.id);
    const sackText = d.sacks[key];
    if (isBlank(sackText)) continue;
    const sacks = parseNumber(sackText!);
    if (!Number.isInteger(sacks) || sacks < 0 || sacks > 100_000) {
      errors.push({
        field: `sacks-${g.id}`,
        message: `${g.name}: jumlah zak harus bilangan bulat 0 atau lebih`,
      });
      continue;
    }
    if (sacks === 0) continue;
    const kgText = d.kgs[key];
    const kg = isBlank(kgText) ? d.kgPerSack : parseNumber(kgText!);
    if (!(kg > 0) || kg > 1000 || !twoDecimals(kg)) {
      errors.push({
        field: `kg-${g.id}`,
        message: `${g.name}: berat per zak harus lebih dari 0 kg (paling banyak 2 desimal)`,
      });
      continue;
    }
    lines.push({
      gradeId: g.id,
      name: g.name,
      sackCount: sacks,
      kgPerSack: kg,
      cents: sacks * toCents(kg),
    });
  }
  return { lines, errors };
}

export interface PreviewLine {
  gradeId: number;
  name: string;
  countedCents: Cents;
  prCents: Cents;
}

export interface Summary {
  totalSacks: number;
  totalCents: Cents;
  nettoCents: Cents | null;
  selisihCents: Cents | null;
  /** PR lines in posting order (largest first), after the selisih rule. */
  preview: PreviewLine[];
  prTotalCents: Cents;
  /** Selisih < 0 and the ERP has not said GABAH or not: the PR waits for it. */
  needsCategory: boolean;
  /** Message when a PR line would be 0 kg or less: saving is blocked. */
  problem: string | null;
}

export function summarize(
  lines: Line[],
  nettoKg: string | null,
  productType: ProductType | null,
): Summary {
  const counted: CountedLine[] = lines.map((l) => ({
    sackCount: l.sackCount,
    kgPerSack: toCents(l.kgPerSack),
  }));
  const nettoCents = nettoKg === null ? null : toCents(Number(nettoKg));
  const t = totals(counted, nettoCents);
  const needsCategory = t.selisihKg !== null && t.selisihKg < 0 && productType === null;
  const ordered = lines.length
    ? prLineWeights(counted, t.selisihKg, productType ?? 'non_gabah')
    : [];
  const preview = ordered.map(({ index, qtyKg }) => ({
    gradeId: lines[index]!.gradeId,
    name: lines[index]!.name,
    countedCents: lines[index]!.cents,
    prCents: qtyKg,
  }));
  const problem = lines.length ? prLineProblem(counted, t.selisihKg) : null;
  return {
    totalSacks: t.totalSacks,
    totalCents: t.totalKg,
    nettoCents,
    selisihCents: t.selisihKg,
    preview,
    prTotalCents: preview.reduce((s, p) => s + p.prCents, 0),
    needsCategory,
    problem: problem
      ? 'Berat baris pertama tidak boleh nol atau negatif. Periksa jumlah zak / berat per zak. ' +
        `(${problem})`
      : null,
  };
}

/** Everything that blocks saving, in screen order, for the error summary. */
export function validate(d: Draft, grid: ReturnType<typeof buildLines>, s: Summary): FieldError[] {
  const errors: FieldError[] = [];
  if (!d.notaNo) errors.push({ field: 'nota', message: 'Pilih nota timbang' });
  if (!d.parentProductId) errors.push({ field: 'product', message: 'Pilih item' });
  if (!d.warehouseId) errors.push({ field: 'warehouse', message: 'Pilih gudang' });
  const zak = parseNumber(d.zakTolak);
  if (!isBlank(d.zakTolak) && (!Number.isInteger(zak) || zak < 0)) {
    errors.push({ field: 'zakTolak', message: 'Zak tolak harus bilangan bulat 0 atau lebih' });
  }
  errors.push(...grid.errors);
  if (grid.errors.length === 0 && grid.lines.length === 0) {
    errors.push({ field: 'lines', message: 'Isi jumlah zak minimal pada satu grade' });
  }
  if (s.problem) errors.push({ field: 'lines', message: s.problem });
  return errors;
}

/** The POST /api/v1/turus body. Only call when validate() found nothing. */
export function requestBody(d: Draft, lines: Line[]) {
  return {
    notaNo: d.notaNo,
    warehouseId: d.warehouseId!,
    kgPerSack: d.kgPerSack,
    zakTolak: isBlank(d.zakTolak) ? 0 : parseNumber(d.zakTolak),
    ...(d.rombongan.trim() ? { rombongan: d.rombongan.trim() } : {}),
    truckType: d.truckType,
    lines: lines.map((l) => ({
      parentProductId: d.parentProductId!,
      productId: l.gradeId,
      sackCount: l.sackCount,
      // Only send it when the row differs from the default.
      ...(l.kgPerSack !== d.kgPerSack ? { kgPerSack: l.kgPerSack } : {}),
    })),
  };
}

/** True when the draft holds anything worth keeping. */
export function hasInput(d: Draft): boolean {
  return (
    d.notaNo !== '' || Object.values(d.sacks).some((v) => !isBlank(v)) || d.rombongan.trim() !== ''
  );
}
