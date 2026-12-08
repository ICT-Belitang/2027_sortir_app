import { useRef, useState } from 'react';
import { ApiError, useApiGet, useApiSend } from '../api';
import { formatDateTime, formatKg } from '../format';
import {
  canCancel,
  STATUS_FILTERS,
  statusView,
  type TurusRow,
  type TurusStatus,
} from '../turus/history';
import './riwayat.css';
import './sortir.css'; // .sortir layout and .grid table

interface Turus extends TurusRow {
  createdAt: string;
  createdBy: string;
  terminalCode: string | null;
  notaNo: string;
  supplierName: string;
  truckPlate: string | null;
  warehouseName: string;
  rombongan: string | null;
  totalSacks: number;
  totalKg: string;
  nettoKg: string | null;
  selisihKg: string | null;
  zakTolak: number;
  postedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

interface TurusDetail extends Turus {
  lines: {
    lineNo: number;
    productName: string;
    sackCount: number;
    kgPerSack: string;
    weightKg: string;
  }[];
}

const signedKg = (v: string | null) =>
  v === null ? '–' : Number(v) > 0 ? `+${formatKg(v)}` : formatKg(v);
/** Same colours as the Sortir screen: amber when counted over the netto, blue under. */
const selisihClass = (v: string | null) =>
  `num selisih-cell${v === null || Number(v) === 0 ? '' : Number(v) > 0 ? ' over' : ' under'}`;

/**
 * Riwayat turus (ICT-16): this terminal's or the whole site's turus, newest first, with
 * the PR status. A turus can be cancelled until its PR is created or being sent.
 */
export function RiwayatPage() {
  const me = useApiGet<{ terminal: { id: string; code: string } | null }>('/api/v1/me/terminal');
  const [scope, setScope] = useState<'terminal' | 'site'>('terminal');
  const [status, setStatus] = useState<'' | TurusStatus>('');
  const [openCode, setOpenCode] = useState<string | null>(null);

  const terminal = me.data?.terminal ?? null;
  const effectiveScope = terminal ? scope : 'site';
  const params = new URLSearchParams({ limit: '200' });
  if (status) params.set('status', status);
  if (effectiveScope === 'terminal' && terminal) params.set('terminalId', terminal.id);
  const list = useApiGet<{ turus: Turus[] }>(
    me.loading && !me.data ? null : `/api/v1/turus?${params}`,
  );

  return (
    <section className="sortir" aria-labelledby="riwayat-title">
      <header className="page-head">
        <h1 id="riwayat-title">Riwayat turus</h1>
        <div className="filters">
          <div className="segmented" role="group" aria-label="Tampilkan">
            <button
              type="button"
              aria-pressed={effectiveScope === 'terminal'}
              disabled={!terminal}
              onClick={() => setScope('terminal')}
            >
              Terminal {terminal?.code ?? '-'}
            </button>
            <button
              type="button"
              aria-pressed={effectiveScope === 'site'}
              onClick={() => setScope('site')}
            >
              Semua di site
            </button>
          </div>
          <label className="visually-hidden" htmlFor="status-filter">
            Status
          </label>
          <select
            id="status-filter"
            value={status}
            onChange={(e) => setStatus(e.target.value as '' | TurusStatus)}
          >
            {STATUS_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <button type="button" onClick={list.reload} disabled={list.loading}>
            Muat ulang
          </button>
        </div>
      </header>

      {list.error && (
        <p role="alert" className="alert alert-error">
          Gagal memuat riwayat: {list.error.message}
        </p>
      )}

      <div className="card flush table-scroll">
        {list.loading && !list.data ? (
          <p className="muted">Memuat…</p>
        ) : !list.data?.turus.length ? (
          <p className="muted empty">Belum ada turus{status ? ' dengan status ini' : ''}.</p>
        ) : (
          <table className="grid history">
            <thead>
              <tr>
                <th scope="col">Kode</th>
                <th scope="col">Waktu</th>
                <th scope="col">Nota / supplier</th>
                <th scope="col">Terminal</th>
                <th scope="col" className="num">
                  Total
                </th>
                <th scope="col" className="num">
                  Selisih
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.turus.map((t) => {
                const v = statusView(t);
                return (
                  <tr key={t.code}>
                    <th scope="row">
                      <button type="button" className="link" onClick={() => setOpenCode(t.code)}>
                        {t.code}
                      </button>
                    </th>
                    <td className="nowrap">{formatDateTime(t.createdAt)}</td>
                    <td>
                      {t.notaNo}
                      <span className="muted small block">{t.supplierName}</span>
                    </td>
                    <td>
                      {t.terminalCode ?? '-'}
                      <span className="muted small block">{t.createdBy}</span>
                    </td>
                    <td className="num">{formatKg(t.totalKg)}</td>
                    <td className={selisihClass(t.selisihKg)}>{signedKg(t.selisihKg)}</td>
                    <td>
                      <span className={`badge badge-${v.tone}`}>{v.label}</span>
                      {v.detail && <span className="muted small block">{v.detail}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {openCode && (
        <TurusDialog code={openCode} onClose={() => setOpenCode(null)} onChanged={list.reload} />
      )}
    </section>
  );
}

/** One turus with its lines; cancel with a reason while allowed. */
function TurusDialog({
  code,
  onClose,
  onChanged,
}: {
  code: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const detail = useApiGet<TurusDetail>(`/api/v1/turus/${code}`);
  const send = useApiSend();
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Opened as a modal as soon as it mounts (focus trap, Escape closes).
  const attach = (el: HTMLDialogElement | null) => {
    ref.current = el;
    if (el && !el.open) el.showModal();
  };

  const cancel = async () => {
    if (reason.trim().length < 3) {
      setError('Tulis alasan pembatalan (minimal 3 huruf).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await send('POST', `/api/v1/turus/${code}/cancel`, { reason: reason.trim() });
      setCancelling(false);
      detail.reload();
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Gagal membatalkan: ${(e as Error).message}`);
      detail.reload();
    } finally {
      setBusy(false);
    }
  };

  const t = detail.data;
  const v = t && statusView(t);

  return (
    <dialog ref={attach} className="confirm wide" aria-labelledby="turus-title" onClose={onClose}>
      <h2 id="turus-title">Turus {code}</h2>
      {detail.loading && !t && <p>Memuat…</p>}
      {detail.error && (
        <p role="alert" className="alert alert-error">
          {detail.error.message}
        </p>
      )}
      {t && v && (
        <>
          <p className="dialog-status">
            <span className={`badge badge-${v.tone}`}>{v.label}</span>{' '}
            {v.detail && <span className="muted small">{v.detail}</span>}
          </p>
          {t.status === 'ready' && t.erpLastError && (
            <p className="alert alert-warning small">Error terakhir: {t.erpLastError}</p>
          )}
          {t.status === 'cancelled' && (
            <p className="alert alert-info small">
              Dibatalkan {formatDateTime(t.cancelledAt)}: {t.cancelReason}
            </p>
          )}
          <dl className="totals">
            <dt>Nota</dt>
            <dd>{t.notaNo}</dd>
            <dt>Supplier</dt>
            <dd>{t.supplierName}</dd>
            <dt>Kendaraan</dt>
            <dd>{t.truckPlate ?? '-'}</dd>
            <dt>Gudang</dt>
            <dd>{t.warehouseName}</dd>
            {t.rombongan && (
              <>
                <dt>Rombongan</dt>
                <dd>{t.rombongan}</dd>
              </>
            )}
            <dt>Dibuat</dt>
            <dd>
              {formatDateTime(t.createdAt)} · {t.createdBy} · {t.terminalCode ?? '-'}
            </dd>
          </dl>
          <table className="grid">
            <thead>
              <tr>
                <th scope="col">Grade</th>
                <th scope="col" className="num">
                  Zak
                </th>
                <th scope="col" className="num">
                  Kg / zak
                </th>
                <th scope="col" className="num">
                  Berat
                </th>
              </tr>
            </thead>
            <tbody>
              {t.lines.map((l) => (
                <tr key={l.lineNo}>
                  <td>{l.productName}</td>
                  <td className="num">{l.sackCount}</td>
                  <td className="num">{formatKg(l.kgPerSack)}</td>
                  <td className="num">{formatKg(l.weightKg)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="totals">
            <dt>Total</dt>
            <dd className="num">
              {t.totalSacks} zak · {formatKg(t.totalKg)}
            </dd>
            <dt>Netto timbangan</dt>
            <dd className="num">{t.nettoKg ? formatKg(t.nettoKg) : '–'}</dd>
            <dt>Selisih</dt>
            <dd className={selisihClass(t.selisihKg)}>{signedKg(t.selisihKg)}</dd>
            <dt>Zak tolak</dt>
            <dd className="num">{t.zakTolak}</dd>
          </dl>

          {error && (
            <p role="alert" className="alert alert-error">
              {error}
            </p>
          )}
          {cancelling && (
            <div className="field">
              <label htmlFor="cancel-reason">Alasan pembatalan</label>
              <textarea
                id="cancel-reason"
                rows={2}
                maxLength={200}
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <span className="muted small">
                Nota {t.notaNo} bisa disortir lagi setelah dibatalkan.
              </span>
            </div>
          )}
        </>
      )}
      <div className="actions">
        {t && canCancel(t) && !cancelling && (
          <button type="button" className="danger" onClick={() => setCancelling(true)}>
            Batalkan turus
          </button>
        )}
        {cancelling && (
          <button type="button" className="danger" disabled={busy} onClick={() => void cancel()}>
            {busy ? 'Membatalkan…' : 'Ya, batalkan'}
          </button>
        )}
        <button type="button" onClick={() => ref.current?.close()}>
          Tutup
        </button>
      </div>
    </dialog>
  );
}
