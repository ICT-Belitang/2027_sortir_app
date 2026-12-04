import { Link } from 'react-router';
import { useApiGet } from '../api';

interface Me {
  name: string | null;
  nik: string | null;
  role: 'admin' | 'operator' | null;
  site: string | null;
}

/** Home: profile and the way into the Sortir screen. */
export function HomePage() {
  const { data, error, loading } = useApiGet<Me>('/api/me');

  if (loading) return <p>Memuat…</p>;
  if (error || !data) return <p role="alert">Gagal memuat profil ({error?.message}).</p>;

  return (
    <>
      <h1>Selamat datang, {data.name}</h1>
      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 16px' }}>
        <dt>Peran</dt>
        <dd style={{ margin: 0 }}>{data.role}</dd>
        <dt>Site</dt>
        <dd style={{ margin: 0 }}>{data.site ?? '-'}</dd>
        <dt>NIK</dt>
        <dd style={{ margin: 0 }}>{data.nik ?? '-'}</dd>
      </dl>
      <p>
        <Link to="/sortir">Mulai sortir →</Link>
      </p>
    </>
  );
}
