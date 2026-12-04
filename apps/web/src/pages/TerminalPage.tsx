import { useState } from 'react';
import { useApiGet, useApiSend } from '../api';
import './sortir.css'; // .sortir layout and .grid table

interface TerminalRow {
  id: string;
  code: string;
  name: string;
  free: boolean;
  mine: boolean;
  assignedAt: string | null;
  assignedTo: { name: string | null } | null;
}

const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Setting Terminal (ICT-14, admin). The choice lives on the server (one terminal per
 * user), not in a cookie. An admin can use a free terminal or free one that is held.
 * The site comes from the user's account (Pengguna), so only this site's terminals show.
 */
export function TerminalPage() {
  const list = useApiGet<{ site: { code: string; name: string }; terminals: TerminalRow[] }>(
    '/api/v1/terminals',
  );
  const send = useApiSend();
  const [busy, setBusy] = useState<string | null>(null);
  /** Terminal whose release waits for a second click. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const act = async (t: TerminalRow, action: 'assign' | 'release') => {
    setBusy(t.id);
    setConfirming(null);
    setMessage(null);
    try {
      await send('POST', `/api/v1/terminals/${t.id}/${action}`);
      setMessage({
        kind: 'ok',
        text: action === 'assign' ? `Anda memakai ${t.code}.` : `${t.code} dilepas.`,
      });
    } catch (e) {
      setMessage({ kind: 'error', text: (e as Error).message });
    } finally {
      setBusy(null);
      list.reload();
    }
  };

  if (list.loading && !list.data) return <p>Memuat…</p>;
  if (list.error || !list.data) {
    return (
      <p role="alert" className="alert alert-error">
        Gagal memuat terminal: {list.error?.message}
      </p>
    );
  }

  return (
    <section className="sortir" aria-labelledby="terminal-title">
      <header className="sortir-head">
        <h1 id="terminal-title">Setting Terminal</h1>
        <p className="muted">
          Site <strong>{list.data.site.name}</strong> · ganti site lewat menu Pengguna
        </p>
      </header>
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`alert ${message.kind === 'error' ? 'alert-error' : 'alert-info'}`}
        >
          {message.text}
        </p>
      )}
      <div className="card">
        <table className="grid">
          <thead>
            <tr>
              <th scope="col">Terminal</th>
              <th scope="col">Dipakai oleh</th>
              <th scope="col" className="num">
                Aksi
              </th>
            </tr>
          </thead>
          <tbody>
            {list.data.terminals.map((t) => (
              <tr key={t.id} className={t.mine ? 'filled' : undefined}>
                <th scope="row">
                  <strong>{t.code}</strong> {t.name}
                </th>
                <td>
                  {t.free ? (
                    <span className="muted">Kosong</span>
                  ) : (
                    <>
                      {t.mine ? 'Anda' : (t.assignedTo?.name ?? '-')}
                      {t.assignedAt && (
                        <span className="muted small"> · sejak {formatDateTime(t.assignedAt)}</span>
                      )}
                    </>
                  )}
                </td>
                <td className="num">
                  {t.free && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void act(t, 'assign')}
                    >
                      Pakai
                    </button>
                  )}
                  {!t.free && confirming !== t.id && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setConfirming(t.id)}
                    >
                      Lepas
                    </button>
                  )}
                  {!t.free && confirming === t.id && (
                    <span className="confirm-inline" role="group" aria-label={`Lepas ${t.code}?`}>
                      <span className="small">
                        Lepas dari {t.mine ? 'Anda' : (t.assignedTo?.name ?? 'pemakainya')}?
                      </span>
                      <button
                        type="button"
                        className="danger"
                        autoFocus
                        disabled={busy !== null}
                        onClick={() => void act(t, 'release')}
                      >
                        Ya, lepas
                      </button>
                      <button type="button" onClick={() => setConfirming(null)}>
                        Batal
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data.terminals.length === 0 && (
          <p className="muted">Belum ada terminal di site ini.</p>
        )}
      </div>
    </section>
  );
}
