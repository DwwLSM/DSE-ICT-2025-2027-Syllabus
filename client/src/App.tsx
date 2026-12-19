import React, { useEffect, useState } from 'react';
import type { AuthUser, PublicClientConfig } from '../../shared/types';
import { api, setCsrfToken } from './api/client';
import { AuthPage } from './pages/AuthPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { StudioShell } from './pages/StudioShell';

export const App: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicClientConfig | null>(null);
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [initialAuthError] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get('authError');
    if (err) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    return err;
  });
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = window.localStorage.getItem('dse-ict-theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('dse-ict-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onPopState = (): void => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    api
      .getAuthState()
      .then((state) => {
        setNeedsBootstrap(state.needsBootstrap);
        setUser(state.user);
        setCsrfToken(state.csrfToken);
        setPublicConfig(state.publicConfig);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const navigate = (nextPath: string): void => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
  };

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

  if (pathname === '/privacy') {
    return <PrivacyPage publicConfig={publicConfig} onBack={() => navigate('/')} />;
  }

  if (!user) {
    return (
      <AuthPage
        needsBootstrap={needsBootstrap}
        publicConfig={publicConfig}
        initialError={initialAuthError}
        onAuthenticated={handleAuthenticated}
        onOpenPrivacy={() => navigate('/privacy')}
      />
    );
  }

  return (
    <StudioShell
      user={user}
      publicConfig={publicConfig}
      theme={theme}
      onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      onOpenPrivacy={() => navigate('/privacy')}
      onLogout={() => void handleLogout()}
    />
  );
};
