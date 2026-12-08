import { Link } from 'react-router';
import { useApiGet } from '../api';
import { hasRole } from '../auth/roles';
import './home.css';

interface Me {
  name: string | null;
  nik: string | null;
  role: 'admin' | 'operator' | null;
  site: string | null;
}

/** Home (ICT-14): profile and one card per screen; Setting Terminal for admins only. */
export function HomePage() {
  const { data, error, loading } = useApiGet<Me>('/api/me');

  if (loading) return <p className="muted">Memuat…</p>;
  if (error || !data) {
    return (
      <p role="alert" className="alert alert-error">
        Gagal memuat profil ({error?.message}).
      </p>
    );
  }

  return (
    <>
      <h1>Selamat datang, {data.name}</h1>
      <p className="muted">
        {data.role === 'admin' ? 'Admin' : 'Operator'} · Site {data.site ?? '-'}
        {data.nik && ` · NIK ${data.nik}`}
      </p>
      <ul className="home-cards">
        <li>
          <Link to="/sortir" className="card home-card main">
            <strong>Sortir Gabah / Beras</strong>
            <span className="muted">Input jumlah zak per grade untuk nota timbang.</span>
          </Link>
        </li>
        <li>
          <Link to="/riwayat" className="card home-card">
            <strong>Riwayat</strong>
            <span className="muted">
              Turus terminal ini atau seluruh site, status PR, batalkan.
            </span>
          </Link>
        </li>
        {hasRole(data.role, 'admin') && (
          <>
            <li>
              <Link to="/terminal" className="card home-card">
                <strong>Setting Terminal</strong>
                <span className="muted">Lihat dan lepas terminal yang dipakai di site ini.</span>
              </Link>
            </li>
            <li>
              <Link to="/admin/erp-sync" className="card home-card">
                <strong>ERP Sync</strong>
                <span className="muted">Status posting PR ke ERP dan kirim ulang yang gagal.</span>
              </Link>
            </li>
            <li>
              <Link to="/admin/users" className="card home-card">
                <strong>Pengguna</strong>
                <span className="muted">Atur peran dan site pengguna.</span>
              </Link>
            </li>
          </>
        )}
      </ul>
    </>
  );
}
