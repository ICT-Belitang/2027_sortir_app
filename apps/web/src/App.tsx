import { SignIn, useAuth, UserButton, useUser } from '@clerk/react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useSearchParams } from 'react-router';
import { hasRole, parseRole, type Role } from './auth/roles';
import { useSignOutAfterWorkday } from './auth/useSignOutAfterWorkday';
import { AdminErpAccountsPage } from './pages/AdminErpAccountsPage';
import { AdminErpSyncPage } from './pages/AdminErpSyncPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { HomePage } from './pages/HomePage';
import { RiwayatPage } from './pages/RiwayatPage';
import { SortirPage } from './pages/SortirPage';

/** Routes. Sign-up has no route: users are created by an admin in Clerk (ICT-9). */
export function App() {
  return (
    <Routes>
      {/* Splat route: Clerk's SignIn uses nested paths (factor-two, etc.). */}
      <Route path="/sign-in/*" element={<SignInPage />} />
      <Route element={<RequireRole role="operator" />}>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="sortir" element={<SortirPage />} />
          <Route path="riwayat" element={<RiwayatPage />} />
          <Route element={<RequireRole role="admin" />}>
            <Route path="admin/users" element={<AdminUsersPage />} />
            <Route path="admin/erp-accounts" element={<AdminErpAccountsPage />} />
            <Route path="admin/erp-sync" element={<AdminErpSyncPage />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function useRole(): Role | null {
  const { user } = useUser();
  return parseRole(user?.publicMetadata.role);
}

/** Signed out → sign-in page. Signed in without the role → "no access". */
function RequireRole({ role }: { role: Role }) {
  const { isLoaded, isSignedIn } = useAuth();
  const userRole = useRole();
  if (!isLoaded) return <p className="page muted">Memuat…</p>;
  if (!isSignedIn) return <Navigate to="/sign-in" replace />;
  if (!hasRole(userRole, role)) {
    return (
      <main className="page-center">
        <section className="card no-access">
          <h1>Tidak ada akses</h1>
          <p>
            Akun Anda belum diberi peran {role === 'admin' ? 'admin' : 'operator'}. Hubungi admin
            ICT.
          </p>
          <UserButton />
        </section>
      </main>
    );
  }
  return <Outlet />;
}

function Layout() {
  const role = useRole();
  useSignOutAfterWorkday();
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              T
            </span>
            Turus Sortir
          </Link>
          <nav className="app-nav" aria-label="Menu utama">
            <NavLink to="/sortir">Sortir</NavLink>
            <NavLink to="/riwayat">Riwayat</NavLink>
            {hasRole(role, 'admin') && (
              <>
                <span className="nav-sep" aria-hidden="true" />
                <NavLink to="/admin/erp-sync">ERP Sync</NavLink>
                <NavLink to="/admin/users">Pengguna</NavLink>
                <NavLink to="/admin/erp-accounts">Akun ERP</NavLink>
              </>
            )}
          </nav>
          <div className="app-user">
            <UserButton />
          </div>
        </div>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  );
}

function SignInPage() {
  const [params] = useSearchParams();
  return (
    <main className="page-center">
      {params.get('expired') === '1' && (
        <p className="card sign-in-expired" role="status">
          Sesi berakhir: login berlaku sampai 8 jam atau sampai ganti hari. Silakan masuk lagi.
        </p>
      )}
      <SignIn routing="path" path="/sign-in" />
    </main>
  );
}
