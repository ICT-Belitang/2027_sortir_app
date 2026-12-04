import { describe, expect, it } from 'vitest';
import { canCancel, statusView, type TurusRow } from './history';

const row = (extra: Partial<TurusRow>): TurusRow => ({
  code: 'TRS-20261204-0001',
  status: 'waiting',
  erpStatus: null,
  erpAttempts: null,
  erpLastError: null,
  prNo: null,
  ...extra,
});

describe('turus history status', () => {
  it('names each stage the operator cares about', () => {
    expect(statusView(row({})).label).toBe('Menunggu timbang');
    expect(statusView(row({ status: 'ready', erpStatus: 'pending' })).label).toBe('Siap kirim PR');
    expect(statusView(row({ status: 'ready', erpStatus: 'processing' })).label).toBe('Mengirim PR');
    expect(statusView(row({ status: 'ready', erpStatus: 'failed', erpAttempts: 2 }))).toEqual({
      label: 'Gagal kirim PR',
      tone: 'warning',
      detail: 'Dicoba lagi otomatis (percobaan 2)',
    });
    expect(statusView(row({ status: 'ready', erpStatus: 'dead' })).tone).toBe('danger');
    expect(statusView(row({ status: 'posted', erpStatus: 'posted', prNo: 'PR.X.1' }))).toEqual({
      label: 'PR terposting',
      tone: 'success',
      detail: 'PR.X.1',
    });
    expect(statusView(row({ status: 'cancelled' })).label).toBe('Dibatalkan');
  });

  it('can cancel only before the PR exists or is being sent', () => {
    expect(canCancel(row({}))).toBe(true);
    expect(canCancel(row({ status: 'ready', erpStatus: 'pending' }))).toBe(true);
    expect(canCancel(row({ status: 'ready', erpStatus: 'dead' }))).toBe(true);
    expect(canCancel(row({ status: 'ready', erpStatus: 'processing' }))).toBe(false);
    expect(canCancel(row({ status: 'posted', erpStatus: 'posted', prNo: 'PR.X.1' }))).toBe(false);
    expect(canCancel(row({ status: 'cancelled' }))).toBe(false);
  });
});
