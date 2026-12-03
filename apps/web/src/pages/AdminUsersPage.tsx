import { ApiError, useApiGet } from '../api';

interface AppUser {
  id: string;
  name: string;
  email: string | null;
  nik: string | null;
  role: 'admin' | 'operator';
  siteCode: string | null;
  isActive: boolean;
}

/** Admin only: users mirrored from Clerk. Create and edit users in the Clerk Dashboard. */
export function AdminUsersPage() {
  const { data, error, loading } = useApiGet<{ users: AppUser[] }>('/api/admin/users');

  if (loading) return <p>Memuat…</p>;
  if (error instanceof ApiError && error.status === 403) {
    return <p role="alert">Halaman ini hanya untuk admin.</p>;
  }
  if (error || !data) return <p role="alert">Gagal memuat pengguna ({error?.message}).</p>;

  return (
    <>
      <h1>Pengguna</h1>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr style={{ textAlign: 'left' }}>
            <th>Nama</th>
            <th>NIK</th>
            <th>Email</th>
            <th>Peran</th>
            <th>Site</th>
            <th>Aktif</th>
          </tr>
        </thead>
        <tbody>
          {data.users.map((u) => (
            <tr key={u.id} style={{ borderTop: '1px solid #eee' }}>
              <td>{u.name}</td>
              <td>{u.nik ?? '-'}</td>
              <td>{u.email ?? '-'}</td>
              <td>{u.role}</td>
              <td>{u.siteCode ?? '-'}</td>
              <td>{u.isActive ? 'Ya' : 'Tidak'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
