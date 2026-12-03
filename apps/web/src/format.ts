const kgFormat = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** 1850 -> "1.850 kg" (Indonesian grouping). */
export function formatKg(value: number | string): string {
  const n = typeof value === 'string' ? Number(value) : value;
  return `${kgFormat.format(n)} kg`;
}
