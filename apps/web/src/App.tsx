import { SignIn, useAuth, UserButton, useUser } from '@clerk/react';
import { Link, Navigate, Outlet, Route, Routes } from 'react-router';
import { hasRole, parseRole, type Role } from './auth/roles';
import { AdminErpAccountsPage } from './pages/AdminErpAccountsPage';
import { AdminErpSyncPage } from './pages/AdminErpSyncPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { HomePage } from './pages/HomePage';
import { RiwayatPage } from './pages/RiwayatPage';
import { SortirPage } from './pages/SortirPage';
import { TerminalPage } from './pages/TerminalPage';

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
            <Route path="terminal" element={<TerminalPage />} />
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
  if (!isLoaded) return <p style={styles.page}>Memuat…</p>;
  if (!isSignedIn) return <Navigate to="/sign-in" replace />;
  if (!hasRole(userRole, role)) {
    return (
      <main style={styles.page}>
        <h1>Tidak ada akses</h1>
        <p>
          Akun Anda belum diberi peran {role === 'admin' ? 'admin' : 'operator'}. Hubungi admin ICT.
        </p>
        <UserButton />
      </main>
    );
  }
  return <Outlet />;
}

function Layout() {
  const role = useRole();
  return (
    <div style={{ fontFamily: 'system-ui, sans-serif' }}>
      <header style={styles.header}>
        <Link to="/" style={{ fontWeight: 600, color: 'inherit', textDecoration: 'none' }}>
          <span style={{ whiteSpace: 'nowrap' }}>Turus Sortir v2</span>
        </Link>
        <nav
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
            gap: '8px 16px',
            alignItems: 'center',
            whiteSpace: 'nowrap',
          }}
        >
          <Link to="/sortir">Sortir</Link>
          <Link to="/riwayat">Riwayat</Link>
          {hasRole(role, 'admin') && (
            <>
              <Link to="/terminal">Terminal</Link>
              <Link to="/admin/erp-sync">ERP Sync</Link>
              <Link to="/admin/users">Pengguna</Link>
              <Link to="/admin/erp-accounts">Akun ERP</Link>
            </>
          )}
          <UserButton />
        </nav>
      </header>
      <main style={styles.page}>
        <Outlet />
      </main>
    </div>
  );
}

function SignInPage() {
  return (
    <main style={{ ...styles.page, display: 'grid', placeItems: 'center', minHeight: '80vh' }}>
      <SignIn routing="path" path="/sign-in" />
    </main>
  );
}

const styles = {
  page: { fontFamily: 'system-ui, sans-serif', padding: 32 },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
    padding: '12px 32px',
    borderBottom: '1px solid #ddd',
  },
} as const;
