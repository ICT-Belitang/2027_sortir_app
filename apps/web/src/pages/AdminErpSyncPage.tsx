import { useState } from 'react';
import { ApiError, useApiGet, useApiSend } from '../api';
import { formatDateTime, formatKg } from '../format';
import type { ErpStatus } from '../turus/history';
import './riwayat.css';
import './sortir.css'; // .sortir layout and .grid table

interface SyncRow {
  id: string;
  status: ErpStatus;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  lastErrorAt: string | null;
  prNo: string | null;
  postedAt: string | null;
  updatedAt: string;
  turusCode: string;
  turusStatus: string;
  notaNo: string;
  totalKg: string;
  selisihKg: string | null;
  siteCode: string;
}

/** Order and wording of the counters; "waiting" is turus not weighed yet (no PR queued). */
const STATUSES: { key: 'waiting' | ErpStatus; label: string; tone: string }[] = [
  { key: 'waiting', label: 'Menunggu timbang', tone: 'info' },
  { key: 'pending', label: 'Antre kirim', tone: 'info' },
  { key: 'processing', label: 'Sedang dikirim', tone: 'info' },
  { key: 'failed', label: 'Gagal, dicoba lagi', tone: 'warning' },
  { key: 'needs_check', label: 'Dicek ke ERP', tone: 'warning' },
  { key: 'dead', label: 'Gagal, perlu admin', tone: 'danger' },
  { key: 'posted', label: 'Terposting', tone: 'success' },
];
const label = (s: string) => STATUSES.find((x) => x.key === s) ?? { label: s, tone: 'neutral' };
const RETRYABLE: ErpStatus[] = ['failed', 'needs_check', 'dead'];

/**
 * ERP Sync (ICT-16, admin): PR posting per status, the last error of each row, and a
 * retry with a reason. A retry is safe: the job asks the ERP for an existing PR first.
 */
export function AdminErpSyncPage() {
  const sites = useApiGet<{ sites: { code: string; name: string }[] }>('/api/v1/sites');
  const [site, setSite] = useState('');
  const [status, setStatus] = useState<'' | ErpStatus>('');
  const params = new URLSearchParams({ limit: '100' });
  if (site) params.set('site', site);
  if (status) params.set('status', status);
  const sync = useApiGet<{ counts: Record<string, number>; rows: SyncRow[] }>(
    `/api/v1/admin/erp-sync?${params}`,
  );
  const send = useApiSend();
  const [retrying, setRetrying] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const retry = async (row: SyncRow) => {
    if (reason.trim().length < 3) {
      setMessage({ kind: 'error', text: 'Tulis alasan kirim ulang (minimal 3 huruf).' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await send('POST', `/api/v1/admin/erp-sync/${row.id}/retry`, { reason: reason.trim() });
      setMessage({
        kind: 'ok',
        text: `${row.turusCode} masuk antre kirim lagi. Job memeriksa PR yang sudah ada dulu.`,
      });
      setRetrying(null);
      setReason('');
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setBusy(false);
      sync.reload();
    }
  };

  return (
    <section className="sortir" aria-labelledby="sync-title">
      <header className="page-head">
        <h1 id="sync-title">ERP Sync</h1>
        <div className="filters">
          <label className="visually-hidden" htmlFor="sync-site">
            Site
          </label>
          <select id="sync-site" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">Semua site</option>
            {sites.data?.sites.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={sync.reload} disabled={sync.loading}>
            Muat ulang
          </button>
        </div>
      </header>

      {sync.data && (
        <div className="counters" role="group" aria-label="Filter status">
          <button type="button" aria-pressed={status === ''} onClick={() => setStatus('')}>
            Semua
          </button>
          {STATUSES.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`counter counter-${s.tone}`}
              aria-pressed={status === s.key}
              // "waiting" has no outbox rows to list: it is a count only.
              disabled={s.key === 'waiting'}
              onClick={() => setStatus(s.key as ErpStatus)}
            >
              <span className="counter-n">{sync.data?.counts[s.key] ?? 0}</span>
              {s.label}
            </button>
          ))}
        </div>
      )}

      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`alert ${message.kind === 'error' ? 'alert-error' : 'alert-info'}`}
        >
          {message.text}
        </p>
      )}
      {sync.error && (
        <p role="alert" className="alert alert-error">
          Gagal memuat: {sync.error.message}
        </p>
      )}

      <div className="card flush table-scroll">
        {sync.loading && !sync.data ? (
          <p className="muted">Memuat…</p>
        ) : !sync.data?.rows.length ? (
          <p className="muted empty">Tidak ada baris.</p>
        ) : (
          <table className="grid history">
            <thead>
              <tr>
                <th scope="col">Turus</th>
                <th scope="col">Site</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Percobaan
                </th>
                <th scope="col">Error terakhir / PR</th>
                <th scope="col">Diperbarui</th>
                <th scope="col" className="num">
                  Aksi
                </th>
              </tr>
            </thead>
            <tbody>
              {sync.data.rows.map((r) => {
                const l = label(r.status);
                return (
                  <tr key={r.id}>
                    <th scope="row">
                      <span className="nowrap">{r.turusCode}</span>
                      <span className="muted small block">
                        {r.notaNo} · {formatKg(r.totalKg)}
                      </span>
                    </th>
                    <td>{r.siteCode}</td>
                    <td>
                      <span className={`badge badge-${l.tone}`}>{l.label}</span>
                      {(r.status === 'pending' || r.status === 'failed') && (
                        <span className="muted small block">
                          berikutnya {formatDateTime(r.nextAttemptAt)}
                        </span>
                      )}
                    </td>
                    <td className="num">{r.attempts}</td>
                    <td className="error-cell">
                      {r.prNo ? (
                        <strong>{r.prNo}</strong>
                      ) : r.lastError ? (
                        <>
                          {r.lastError}
                          <span className="muted small block">{formatDateTime(r.lastErrorAt)}</span>
                        </>
                      ) : (
                        <span className="muted">-</span>
                      )}
                    </td>
                    <td className="nowrap">{formatDateTime(r.updatedAt)}</td>
                    <td className="num">
                      {RETRYABLE.includes(r.status) &&
                        (retrying === r.id ? (
                          <span className="confirm-inline">
                            <label className="visually-hidden" htmlFor={`reason-${r.id}`}>
                              Alasan kirim ulang {r.turusCode}
                            </label>
                            <input
                              id={`reason-${r.id}`}
                              placeholder="Alasan"
                              autoFocus
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void retry(r);
                                if (e.key === 'Escape') setRetrying(null);
                              }}
                            />
                            <button
                              type="button"
                              className="primary"
                              disabled={busy}
                              onClick={() => void retry(r)}
                            >
                              Kirim ulang
                            </button>
                            <button type="button" onClick={() => setRetrying(null)}>
                              Batal
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setRetrying(r.id);
                              setReason('');
                              setMessage(null);
                            }}
                          >
                            Kirim ulang
                          </button>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
