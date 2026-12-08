import { useState, type FormEvent } from 'react';
import { ApiError, ApiRequestError, useApiGet, useApiSend } from '../api';
import { formatDateTime } from '../format';
import './riwayat.css';
import './sortir.css'; // .sortir layout and .grid table

type Status = 'active' | 'not_set' | 'inactive' | 'test_failed';

interface Account {
  username: string;
  passwordSet: boolean;
  clientId: number;
  roleId: number;
  orgId: number;
  warehouseId: number | null;
  lang: string;
  isActive: boolean;
  lastVerifiedAt: string | null;
  lastVerifyResult: string | null;
}

interface SiteAccount {
  siteId: string;
  siteCode: string;
  siteName: string;
  erpOrgId: number;
  status: Status;
  account: Account | null;
}

interface ListResponse {
  environment: 'staging' | 'production';
  keyConfigured: boolean;
  accounts: SiteAccount[];
}

const statusLabel: Record<Status, { text: string; tone: string }> = {
  active: { text: 'Aktif', tone: 'success' },
  not_set: { text: 'Belum diatur', tone: 'warning' },
  inactive: { text: 'Nonaktif', tone: 'neutral' },
  test_failed: { text: 'Tes gagal', tone: 'danger' },
};

const base = '/api/v1/admin/erp-accounts';

/** Admin only (ICT-24): the iDempiere login each site uses for every ERP call. */
export function AdminErpAccountsPage() {
  const { data, error, loading, reload } = useApiGet<ListResponse>(base);
  const send = useApiSend();
  const [editing, setEditing] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  if (loading && !data) return <p className="muted">Memuat…</p>;
  if (error instanceof ApiError && error.status === 403) {
    return (
      <p role="alert" className="alert alert-error">
        Halaman ini hanya untuk admin.
      </p>
    );
  }
  if (error || !data) {
    return (
      <p role="alert" className="alert alert-error">
        Gagal memuat akun ERP ({error?.message}).
      </p>
    );
  }

  const test = async (s: SiteAccount) => {
    setTesting(s.siteId);
    setNotice(null);
    try {
      const r = await send<{ ok: boolean; message: string }>('POST', `${base}/${s.siteId}/test`);
      setNotice({ ok: r.ok, text: `${s.siteCode}: ${r.message}` });
    } catch (e) {
      setNotice({ ok: false, text: `${s.siteCode}: ${(e as Error).message}` });
    } finally {
      setTesting(null);
      reload();
    }
  };

  const editingSite = data.accounts.find((s) => s.siteId === editing);

  return (
    <section className="sortir" aria-labelledby="erp-accounts-title">
      <header className="page-head">
        <h1 id="erp-accounts-title">Akun ERP per Site</h1>
        <p className="chip">
          Lingkungan ERP: <strong>{data.environment}</strong>
        </p>
      </header>
      <p className="muted page-lead">
        Setiap site memakai akun iDempiere sendiri untuk semua panggilan ERP. Site tanpa akun aktif
        tidak bisa mengambil data atau memposting PR.
      </p>
      {!data.keyConfigured && (
        <p role="alert" className="alert alert-warning">
          ERP_CRED_MASTER_KEY belum diatur di server: akun tidak bisa disimpan atau dites.
        </p>
      )}
      {notice && (
        <p role="status" className={`alert ${notice.ok ? 'alert-success' : 'alert-error'}`}>
          {notice.text}
        </p>
      )}

      <div className="card flush table-scroll">
        <table className="grid">
          <thead>
            <tr>
              <th scope="col">Site</th>
              <th scope="col">Org ERP</th>
              <th scope="col">Username ERP</th>
              <th scope="col">Status</th>
              <th scope="col">Tes terakhir</th>
              <th scope="col" className="num">
                Aksi
              </th>
            </tr>
          </thead>
          <tbody>
            {data.accounts.map((s) => (
              <tr key={s.siteId}>
                <th scope="row">
                  {s.siteCode} <span className="muted">{s.siteName}</span>
                </th>
                <td>{s.erpOrgId}</td>
                <td>{s.account?.username ?? '-'}</td>
                <td>
                  <span className={`badge badge-${statusLabel[s.status].tone}`}>
                    {statusLabel[s.status].text}
                  </span>
                </td>
                <td title={s.account?.lastVerifyResult ?? undefined}>
                  {formatDateTime(s.account?.lastVerifiedAt)}
                </td>
                <td className="num">
                  <span className="confirm-inline">
                    <button type="button" onClick={() => setEditing(s.siteId)}>
                      {s.account ? 'Ubah' : 'Atur'}
                    </button>
                    <button
                      type="button"
                      disabled={!s.account?.passwordSet || !data.keyConfigured || testing !== null}
                      onClick={() => void test(s)}
                    >
                      {testing === s.siteId ? 'Mengetes…' : 'Test koneksi'}
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editingSite && (
        <AccountForm
          key={editingSite.siteId}
          site={editingSite}
          disabled={!data.keyConfigured}
          onCancel={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            setNotice({ ok: true, text });
            reload();
          }}
          save={(body) => send('PUT', `${base}/${editingSite.siteId}`, body)}
        />
      )}
    </section>
  );
}

interface FormProps {
  site: SiteAccount;
  disabled: boolean;
  onCancel: () => void;
  onSaved: (text: string) => void;
  save: (body: object) => Promise<unknown>;
}

const fieldLabels: Record<string, string> = {
  username: 'Username',
  password: 'Password',
  clientId: 'Client ID',
  roleId: 'Role ID',
  orgId: 'Org login',
  warehouseId: 'Warehouse login',
  lang: 'Bahasa',
};

function AccountForm({ site, disabled, onCancel, onSaved, save }: FormProps) {
  const a = site.account;
  const [form, setForm] = useState({
    username: a?.username ?? '',
    password: '',
    clientId: String(a?.clientId ?? 1000003),
    roleId: String(a?.roleId ?? 1000006),
    orgId: String(a?.orgId ?? 0),
    warehouseId: a?.warehouseId == null ? '' : String(a.warehouseId),
    lang: a?.lang ?? 'en_US',
    isActive: a?.isActive ?? true,
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await save({
        username: form.username.trim(),
        ...(form.password ? { password: form.password } : {}),
        clientId: Number(form.clientId),
        roleId: Number(form.roleId),
        orgId: Number(form.orgId),
        warehouseId: form.warehouseId === '' ? null : Number(form.warehouseId),
        lang: form.lang,
        isActive: form.isActive,
      });
      onSaved(`Akun ERP ${site.siteCode} disimpan. Jalankan "Test koneksi" untuk memeriksanya.`);
    } catch (e) {
      const fields = e instanceof ApiRequestError ? e.body.fields : undefined;
      setErr(
        fields?.length
          ? `${(e as Error).message}: ${fields.map((f) => fieldLabels[f] ?? f).join(', ')}`
          : (e as Error).message,
      );
    } finally {
      setSaving(false);
      // Never keep a typed password around after a save attempt.
      setForm((f) => ({ ...f, password: '' }));
    }
  };

  const num = (k: 'clientId' | 'roleId' | 'orgId' | 'warehouseId', optional = false) => (
    <label className="stack-label">
      {fieldLabels[k]}
      <input
        inputMode="numeric"
        pattern="[0-9]*"
        required={!optional}
        value={form[k]}
        onChange={(e) => set(k)(e.target.value)}
      />
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="card account-form" autoComplete="off">
      <h2>
        Akun ERP {site.siteCode} ({site.siteName})
      </h2>
      <label className="stack-label">
        Username
        <input
          required
          maxLength={60}
          autoComplete="off"
          value={form.username}
          onChange={(e) => set('username')(e.target.value)}
        />
      </label>
      <label className="stack-label">
        Password
        <input
          type="password"
          // Stops browsers from filling in the admin's own saved password.
          autoComplete="new-password"
          maxLength={200}
          required={!a?.passwordSet}
          placeholder={a?.passwordSet ? '•••••• (kosongkan untuk tetap memakai yang lama)' : ''}
          value={form.password}
          onChange={(e) => set('password')(e.target.value)}
        />
      </label>
      <details>
        <summary>Pengaturan login lanjutan</summary>
        <div className="account-advanced">
          {num('clientId')}
          {num('roleId')}
          {num('orgId')}
          {num('warehouseId', true)}
          <label className="stack-label">
            {fieldLabels.lang}
            <input required value={form.lang} onChange={(e) => set('lang')(e.target.value)} />
          </label>
        </div>
      </details>
      <label className="check">
        <input
          type="checkbox"
          checked={form.isActive}
          onChange={(e) => set('isActive')(e.target.checked)}
        />
        Aktif
      </label>
      {err && (
        <p role="alert" className="alert alert-error">
          {err}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={saving || disabled}>
          {saving ? 'Menyimpan…' : 'Simpan'}
        </button>
        <button type="button" onClick={onCancel}>
          Batal
        </button>
      </div>
    </form>
  );
}
