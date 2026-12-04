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

  if (loading) return <p>Memuat…</p>;
  if (error || !data) return <p role="alert">Gagal memuat profil ({error?.message}).</p>;

  return (
    <>
      <h1>Selamat datang, {data.name}</h1>
      <p className="muted">
        {data.role === 'admin' ? 'Admin' : 'Operator'} · Site {data.site ?? '-'}
        {data.nik && ` · NIK ${data.nik}`}
      </p>
      <ul className="home-cards">
        <li>
          <Link to="/sortir" className="card home-card">
            <strong>Sortir Gabah / Beras</strong>
            <span className="muted">Input jumlah zak per grade untuk nota timbang.</span>
          </Link>
        </li>
        {hasRole(data.role, 'admin') && (
          <li>
            <Link to="/terminal" className="card home-card">
              <strong>Setting Terminal</strong>
              <span className="muted">Lihat dan lepas terminal yang dipakai di site ini.</span>
            </Link>
          </li>
        )}
      </ul>
    </>
  );
}
