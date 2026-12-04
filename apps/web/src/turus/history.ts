/**
 * Turus history (ICT-16): one plain status per row from the turus status and its PR
 * posting (outbox) status, and whether it can still be cancelled. Kept free of React.
 */

export type TurusStatus = 'waiting' | 'ready' | 'posted' | 'cancelled';
export type ErpStatus = 'pending' | 'processing' | 'failed' | 'needs_check' | 'dead' | 'posted';

export interface TurusRow {
  code: string;
  status: TurusStatus;
  erpStatus: ErpStatus | null;
  erpAttempts: number | null;
  erpLastError: string | null;
  prNo: string | null;
}

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface StatusView {
  label: string;
  tone: Tone;
  /** Extra line under the label: PR number or what is happening. */
  detail: string | null;
}

export function statusView(t: TurusRow): StatusView {
  switch (t.status) {
    case 'cancelled':
      return { label: 'Dibatalkan', tone: 'neutral', detail: null };
    case 'waiting':
      return {
        label: 'Menunggu timbang',
        tone: 'info',
        detail: 'PR dibuat setelah timbangan selesai',
      };
    case 'posted':
      return { label: 'PR terposting', tone: 'success', detail: t.prNo };
    case 'ready':
      switch (t.erpStatus) {
        case 'failed':
          return {
            label: 'Gagal kirim PR',
            tone: 'warning',
            detail: `Dicoba lagi otomatis (percobaan ${t.erpAttempts ?? 0})`,
          };
        case 'needs_check':
          return { label: 'Dicek ke ERP', tone: 'warning', detail: 'Memastikan PR belum dibuat' };
        case 'dead':
          return { label: 'Gagal kirim PR', tone: 'danger', detail: 'Perlu admin (ERP Sync)' };
        case 'processing':
          return { label: 'Mengirim PR', tone: 'info', detail: null };
        default:
          return { label: 'Siap kirim PR', tone: 'info', detail: null };
      }
  }
}

/** Mirrors the server: only before the PR exists or is being sent. */
export function canCancel(t: TurusRow): boolean {
  if (t.status !== 'waiting' && t.status !== 'ready') return false;
  if (t.prNo) return false;
  return t.erpStatus !== 'processing' && t.erpStatus !== 'posted';
}

export const STATUS_FILTERS: { value: '' | TurusStatus; label: string }[] = [
  { value: '', label: 'Semua status' },
  { value: 'waiting', label: 'Menunggu timbang' },
  { value: 'ready', label: 'Siap / kirim PR' },
  { value: 'posted', label: 'PR terposting' },
  { value: 'cancelled', label: 'Dibatalkan' },
];
