import React, { useEffect, useState } from 'react';
import type { AuthUser, PublicClientConfig } from '../../shared/types';
import { api, setCsrfToken } from './api/client';
import { AuthPage } from './pages/AuthPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { StudioShell } from './pages/StudioShell';

function getNormalizedBase(): string {
  const raw =
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.BASE_URL ?? '/';
  if (raw === '/' || raw === '') return '';
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

function getAppRelativePath(): string {
  const base = getNormalizedBase();
  const full = window.location.pathname;
  if (base && full.startsWith(base)) {
    const rest = full.slice(base.length);
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  return full || '/';
}

function toBrowserUrl(appPath: string): string {
  const base = getNormalizedBase();
  const clean = appPath.startsWith('/') ? appPath : `/${appPath}`;
  return `${base}${clean}` || '/';
}

export const App: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicClientConfig | null>(null);
  const [routePath, setRoutePath] = useState<string>(() => {
    // Support GitHub Pages 404.html SPA redirect (?p=/privacy)
    const params = new URLSearchParams(window.location.search);
    const redirected = params.get('p');
    if (redirected && redirected.startsWith('/')) {
      window.history.replaceState({}, '', toBrowserUrl(redirected));
      return redirected;
    }
    return getAppRelativePath();
  });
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
  }, [theme]);

  useEffect(() => {
    const onPopState = (): void => setRoutePath(getAppRelativePath());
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
        if (
          window.localStorage.getItem('dse-ict-theme') === null &&
          state.publicConfig?.site?.defaultTheme
        ) {
          setTheme(state.publicConfig.site.defaultTheme);
        }
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const navigate = (nextPath: string): void => {
    const targetUrl = toBrowserUrl(nextPath);
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({}, '', targetUrl);
    }
    setRoutePath(nextPath);
  };

  const handleAuthenticated = (authedUser: AuthUser, csrfToken: string): void => {
    setCsrfToken(csrfToken);
    setUser(authedUser);
    setNeedsBootstrap(false);
  };

  const handleToggleTheme = (): void => {
    setTheme((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      window.localStorage.setItem('dse-ict-theme', next);
      return next;
    });
  };

  const handleLogout = async (): Promise<void> => {
    if (!api.capabilities.supportsAuth) return;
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

  if (routePath === '/privacy' || routePath === '/privacy/') {
    return (
      <PrivacyPage
        publicConfig={publicConfig}
        staticMode={api.capabilities.mode === 'static'}
        onBack={() => navigate('/')}
      />
    );
  }

  if (!user && api.capabilities.supportsAuth) {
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

  if (!user) {
    return (
      <main className="auth-viewport">
        <div className="muted">Initializing local study session…</div>
      </main>
    );
  }

  return (
    <StudioShell
      user={user}
      publicConfig={publicConfig}
      theme={theme}
      onToggleTheme={handleToggleTheme}
      onOpenPrivacy={() => navigate('/privacy')}
      onLogout={() => void handleLogout()}
    />
  );
};
