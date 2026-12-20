import { Suspense, lazy } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HashRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { ProtectedRoute } from '@/components/layout/ProtectedRoute';
import { useAuthStore, type User, type UserRole } from '@/stores/useAuthStore';

/**
 * Mirrors the route shape of App.tsx (HashRouter, lazy pages, ProtectedRoute,
 * catch-all) so a react-router upgrade that changes redirects, hash URLs or
 * navigation to a code-split page is caught without starting Electron.
 */
const LazyCaisse = lazy(async () => ({ default: () => <p>page caisse</p> }));

function Home() {
  const navigate = useNavigate();
  return <button onClick={() => navigate('/caisse')}>aller en caisse</button>;
}

function renderAt(hash: string) {
  window.location.hash = hash;
  return render(
    <HashRouter>
      <Suspense fallback={<p>chargement</p>}>
        <Routes>
          <Route path="/login" element={<p>page login</p>} />
          <Route path="/" element={<ProtectedRoute><Home /></ProtectedRoute>} />
          <Route path="/caisse" element={<ProtectedRoute allowedRoles={['gérant', 'caissier']}><LazyCaisse /></ProtectedRoute>} />
          <Route path="/rapports" element={<ProtectedRoute allowedRoles={['gérant']}><p>page rapports</p></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </HashRouter>,
  );
}

function signIn(role: UserRole) {
  const currentUser: User = { id: 'u1', prenom: 'Awa', nom: 'Test', role, pin: 'x', hashAlgo: 'pbkdf2', color: '#0d9488' };
  useAuthStore.setState({ isAuthenticated: true, currentUser });
}

describe('routage par hash', () => {
  beforeEach(() => {
    useAuthStore.setState({ isAuthenticated: false, currentUser: null });
  });

  it('renvoie un visiteur non connecté vers #/login', async () => {
    renderAt('#/caisse');
    expect(await screen.findByText('page login')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/login');
  });

  it('renvoie une route inconnue vers #/login', async () => {
    renderAt('#/inconnue');
    expect(await screen.findByText('page login')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/login');
  });

  it("renvoie un caissier hors d'une page réservée au gérant", async () => {
    signIn('caissier');
    renderAt('#/rapports');
    expect(await screen.findByText('aller en caisse')).toBeInTheDocument();
    expect(screen.queryByText('page rapports')).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/');
  });

  it('ouvre une page chargée à la demande, puis revient au login à la déconnexion', async () => {
    signIn('gérant');
    renderAt('#/');
    await userEvent.click(await screen.findByText('aller en caisse'));
    expect(await screen.findByText('page caisse')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/caisse');

    act(() => useAuthStore.setState({ isAuthenticated: false, currentUser: null }));
    expect(await screen.findByText('page login')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/login');
  });
});
