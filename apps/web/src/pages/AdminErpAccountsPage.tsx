import { useState, type FormEvent } from 'react';
import { ApiError, ApiRequestError, useApiGet, useApiSend } from '../api';
import { formatDateTime } from '../format';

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

const statusLabel: Record<Status, { text: string; color: string }> = {
  active: { text: 'Aktif', color: '#1a7f37' },
  not_set: { text: 'Belum diatur', color: '#9a6700' },
  inactive: { text: 'Nonaktif', color: '#57606a' },
  test_failed: { text: 'Tes gagal', color: '#cf222e' },
};

const base = '/api/v1/admin/erp-accounts';

/** Admin only (ICT-24): the iDempiere login each site uses for every ERP call. */
export function AdminErpAccountsPage() {
  const { data, error, loading, reload } = useApiGet<ListResponse>(base);
  const send = useApiSend();
  const [editing, setEditing] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  if (loading && !data) return <p>Memuat…</p>;
  if (error instanceof ApiError && error.status === 403) {
    return <p role="alert">Halaman ini hanya untuk admin.</p>;
  }
  if (error || !data) return <p role="alert">Gagal memuat akun ERP ({error?.message}).</p>;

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
    <>
      <h1>Akun ERP per Site</h1>
      <p>
        Lingkungan ERP: <strong>{data.environment}</strong>. Setiap site memakai akun iDempiere
        sendiri untuk semua panggilan ERP. Site tanpa akun aktif tidak bisa mengambil data atau
        memposting PR.
      </p>
      {!data.keyConfigured && (
        <p role="alert" style={styles.warn}>
          ERP_CRED_MASTER_KEY belum diatur di server: akun tidak bisa disimpan atau dites.
        </p>
      )}
      {notice && (
        <p role="status" style={{ ...styles.notice, color: notice.ok ? '#1a7f37' : '#cf222e' }}>
          {notice.text}
        </p>
      )}

      <table style={styles.table}>
        <thead>
          <tr style={{ textAlign: 'left' }}>
            <th>Site</th>
            <th>Org ERP</th>
            <th>Username ERP</th>
            <th>Status</th>
            <th>Tes terakhir</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.accounts.map((s) => (
            <tr key={s.siteId} style={styles.row}>
              <td>
                {s.siteCode} <span style={{ color: '#57606a' }}>{s.siteName}</span>
              </td>
              <td>{s.erpOrgId}</td>
              <td>{s.account?.username ?? '-'}</td>
              <td style={{ color: statusLabel[s.status].color, fontWeight: 600 }}>
                {statusLabel[s.status].text}
              </td>
              <td title={s.account?.lastVerifyResult ?? undefined}>
                {formatDateTime(s.account?.lastVerifiedAt)}
              </td>
              <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                <button type="button" onClick={() => setEditing(s.siteId)}>
                  {s.account ? 'Ubah' : 'Atur'}
                </button>{' '}
                <button
                  type="button"
                  disabled={!s.account?.passwordSet || !data.keyConfigured || testing !== null}
                  onClick={() => void test(s)}
                >
                  {testing === s.siteId ? 'Mengetes…' : 'Test koneksi'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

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
    </>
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
    <label style={styles.label}>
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
    <form onSubmit={(e) => void submit(e)} style={styles.form} autoComplete="off">
      <h2 style={{ marginTop: 0 }}>
        Akun ERP {site.siteCode} ({site.siteName})
      </h2>
      <label style={styles.label}>
        Username
        <input
          required
          maxLength={60}
          autoComplete="off"
          value={form.username}
          onChange={(e) => set('username')(e.target.value)}
        />
      </label>
      <label style={styles.label}>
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
        <div style={styles.grid}>
          {num('clientId')}
          {num('roleId')}
          {num('orgId')}
          {num('warehouseId', true)}
          <label style={styles.label}>
            {fieldLabels.lang}
            <input required value={form.lang} onChange={(e) => set('lang')(e.target.value)} />
          </label>
        </div>
      </details>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={form.isActive}
          onChange={(e) => set('isActive')(e.target.checked)}
        />
        Aktif
      </label>
      {err && (
        <p role="alert" style={{ color: '#cf222e', margin: 0 }}>
          {err}
        </p>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" disabled={saving || disabled}>
          {saving ? 'Menyimpan…' : 'Simpan'}
        </button>
        <button type="button" onClick={onCancel}>
          Batal
        </button>
      </div>
    </form>
  );
}

const styles = {
  table: { borderCollapse: 'collapse', width: '100%' },
  row: { borderTop: '1px solid #eee', height: 40 },
  warn: { background: '#fff8c5', padding: '8px 12px', borderRadius: 6 },
  notice: { background: '#f6f8fa', padding: '8px 12px', borderRadius: 6 },
  form: {
    display: 'grid',
    gap: 12,
    maxWidth: 520,
    marginTop: 24,
    padding: 16,
    border: '1px solid #ddd',
    borderRadius: 8,
  },
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 },
  label: { display: 'grid', gap: 4 },
} as const;
