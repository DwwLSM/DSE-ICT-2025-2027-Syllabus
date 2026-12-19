import React, { useEffect, useState } from 'react';
import type { AuthUser } from '../../shared/types';
import { api, setCsrfToken } from './api/client';
import { AuthPage } from './pages/AuthPage';
import { StudioShell } from './pages/StudioShell';

export const App: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem('dse-ict-theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('dse-ict-theme', theme);
  }, [theme]);

  useEffect(() => {
    api
      .getAuthState()
      .then((state) => {
        setNeedsBootstrap(state.needsBootstrap);
        setUser(state.user);
        setCsrfToken(state.csrfToken);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const handleAuthenticated = (authedUser: AuthUser, csrfToken: string): void => {
    setCsrfToken(csrfToken);
    setUser(authedUser);
    setNeedsBootstrap(false);
  };

  const handleLogout = async (): Promise<void> => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setCsrfToken(null);
    setUser(null);
  };

  if (loading) {
    return (
      <main className="auth-viewport">
        <div className="muted">Loading HKDSE ICT Studio…</div>
      </main>
    );
  }

  if (!user) {
    return <AuthPage needsBootstrap={needsBootstrap} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <StudioShell
      user={user}
      theme={theme}
      onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      onLogout={() => void handleLogout()}
    />
  );
};
