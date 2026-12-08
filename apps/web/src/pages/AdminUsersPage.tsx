import { useUser } from '@clerk/react';
import { useState } from 'react';
import { ApiError, useApiGet, useApiSend } from '../api';
import { formatDateTime } from '../format';
import './riwayat.css';
import './sortir.css'; // .sortir layout and .grid table

interface AppUser {
  id: string;
  clerkUserId: string;
  name: string;
  email: string | null;
  nik: string | null;
  role: 'admin' | 'operator' | null;
  siteCode: string | null;
  isActive: boolean;
  lastSyncedAt: string | null;
}

interface Edit {
  role: 'admin' | 'operator';
  siteCode: string;
}

/**
 * Pengguna (ICT-16, admin): role and site of every user. Changes are saved in Clerk
 * (the source of truth) and mirrored here. New users are created in the Clerk Dashboard.
 */
export function AdminUsersPage() {
  const { user: me } = useUser();
  const users = useApiGet<{ users: AppUser[] }>('/api/v1/admin/users');
  const sites = useApiGet<{ sites: { code: string; name: string }[] }>('/api/v1/sites');
  const send = useApiSend();
  const [editing, setEditing] = useState<{ id: string; value: Edit } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const save = async (u: AppUser, value: Edit) => {
    const body: { role?: string; siteCode?: string | null } = {};
    if (value.role !== u.role) body.role = value.role;
    if (value.siteCode !== (u.siteCode ?? '')) body.siteCode = value.siteCode || null;
    if (!Object.keys(body).length) {
      setEditing(null);
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await send('PATCH', `/api/v1/admin/users/${u.id}`, body);
      setMessage({
        kind: 'ok',
        text: `${u.name} disimpan. Berlaku saat ${u.name} memuat ulang halaman (paling lama ±1 menit).`,
      });
      setEditing(null);
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setBusy(false);
      users.reload();
    }
  };

  if (users.loading && !users.data) return <p className="muted">Memuat…</p>;
  if (users.error || !users.data) {
    return (
      <p role="alert" className="alert alert-error">
        Gagal memuat pengguna: {users.error?.message}
      </p>
    );
  }

  const inactive = users.data.users.filter((u) => !u.isActive).length;
  const shown = users.data.users.filter((u) => showInactive || u.isActive);

  return (
    <section className="sortir" aria-labelledby="users-title">
      <header className="page-head">
        <h1 id="users-title">Pengguna</h1>
        <div className="filters">
          <span className="muted small">
            Pengguna baru dibuat di Clerk Dashboard; peran dan site diatur di sini.
          </span>
          {inactive > 0 && (
            <label className="check">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
              />
              Tampilkan nonaktif ({inactive})
            </label>
          )}
        </div>
      </header>
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`alert ${message.kind === 'error' ? 'alert-error' : 'alert-info'}`}
        >
          {message.text}
        </p>
      )}
      <div className="card flush table-scroll">
        <table className="grid history">
          <thead>
            <tr>
              <th scope="col">Nama</th>
              <th scope="col">NIK</th>
              <th scope="col">Peran</th>
              <th scope="col">Site</th>
              <th scope="col">Aktif</th>
              <th scope="col" className="num">
                Aksi
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((u) => {
              const isMe = u.clerkUserId === me?.id;
              const edit = editing?.id === u.id ? editing.value : null;
              const set = (v: Partial<Edit>) => setEditing({ id: u.id, value: { ...edit!, ...v } });
              return (
                <tr key={u.id}>
                  <th scope="row">
                    {u.name}
                    {isMe && <span className="muted small"> (Anda)</span>}
                    <span className="muted small block">{u.email ?? '-'}</span>
                  </th>
                  <td>{u.nik ?? '-'}</td>
                  <td>
                    {edit ? (
                      <>
                        <label className="visually-hidden" htmlFor={`role-${u.id}`}>
                          Peran {u.name}
                        </label>
                        <select
                          id={`role-${u.id}`}
                          value={edit.role}
                          onChange={(e) => set({ role: e.target.value as Edit['role'] })}
                        >
                          <option value="operator">Operator</option>
                          {/* An admin cannot demote themselves (the server refuses too). */}
                          <option value="admin">Admin</option>
                        </select>
                        {isMe && edit.role === 'operator' && (
                          <span className="field-error block">
                            Anda tidak bisa menurunkan peran sendiri.
                          </span>
                        )}
                      </>
                    ) : u.role === 'admin' ? (
                      'Admin'
                    ) : u.role === 'operator' ? (
                      'Operator'
                    ) : (
                      <span className="muted">Belum ada</span>
                    )}
                  </td>
                  <td>
                    {edit ? (
                      <>
                        <label className="visually-hidden" htmlFor={`site-${u.id}`}>
                          Site {u.name}
                        </label>
                        <select
                          id={`site-${u.id}`}
                          value={edit.siteCode}
                          onChange={(e) => set({ siteCode: e.target.value })}
                        >
                          <option value="">Tanpa site</option>
                          {sites.data?.sites.map((s) => (
                            <option key={s.code} value={s.code}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </>
                    ) : (
                      (u.siteCode ?? <span className="muted">-</span>)
                    )}
                  </td>
                  <td>
                    {u.isActive ? 'Ya' : 'Tidak'}
                    {u.lastSyncedAt && (
                      <span className="muted small block">
                        sinkron {formatDateTime(u.lastSyncedAt)}
                      </span>
                    )}
                  </td>
                  <td className="num">
                    {edit ? (
                      <span className="confirm-inline">
                        <button
                          type="button"
                          className="primary"
                          disabled={busy || (isMe && edit.role === 'operator')}
                          onClick={() => void save(u, edit)}
                        >
                          Simpan
                        </button>
                        <button type="button" onClick={() => setEditing(null)}>
                          Batal
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || editing !== null}
                        onClick={() => {
                          setMessage(null);
                          setEditing({
                            id: u.id,
                            value: { role: u.role ?? 'operator', siteCode: u.siteCode ?? '' },
                          });
                        }}
                      >
                        Ubah
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
