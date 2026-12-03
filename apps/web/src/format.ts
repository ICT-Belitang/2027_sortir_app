const kgFormat = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const dateTimeFormat = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** ISO timestamp -> "3 Des 2026, 15.10" in Asia/Jakarta; "-" when empty. */
export function formatDateTime(iso: string | null | undefined): string {
  return iso ? dateTimeFormat.format(new Date(iso)) : '-';
}

/** 1850 -> "1.850 kg" (Indonesian grouping). */
export function formatKg(value: number | string): string {
  const n = typeof value === 'string' ? Number(value) : value;
  return `${kgFormat.format(n)} kg`;
}
