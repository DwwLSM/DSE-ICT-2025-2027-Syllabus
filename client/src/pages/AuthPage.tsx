import React, { useEffect, useState } from 'react';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import type { AuthUser, PublicClientConfig } from '../../../shared/types';
import { api } from '../api/client';

export interface AuthPageProps {
  needsBootstrap: boolean;
  publicConfig: PublicClientConfig | null;
  initialError?: string | null;
  onAuthenticated: (user: AuthUser, csrfToken: string) => void;
  onOpenPrivacy: () => void;
}

const GoogleMark: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3a7.2 7.2 0 0 1-10.72-3.78H1.35v3.09A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.34 14.31A7.22 7.22 0 0 1 4.96 12c0-.8.14-1.58.38-2.31V6.6H1.35a12 12 0 0 0 0 10.8l3.99-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.35 6.6l3.99 3.09A7.18 7.18 0 0 1 12 4.77z"
    />
  </svg>
);

export const AuthPage: React.FC<AuthPageProps> = ({
  needsBootstrap,
  publicConfig,
  initialError = null,
  onAuthenticated,
  onOpenPrivacy,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [classCode, setClassCode] = useState('');
  const [classes, setClasses] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const showGoogleSignIn =
    !needsBootstrap &&
    Boolean(publicConfig?.auth.googleEnabled && publicConfig?.auth.googleConfigured);

  useEffect(() => {
    if (!needsBootstrap) {
      api
        .getPublicClasses()
        .then((res) => setClasses(res.classes))
        .catch(() => {});
    }
  }, [needsBootstrap]);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (needsBootstrap) {
        const res = await api.bootstrapAdmin({ username, displayName, password });
        onAuthenticated(res.user, res.csrfToken);
      } else if (mode === 'login') {
        const res = await api.login({ username, password });
        onAuthenticated(res.user, res.csrfToken);
      } else {
        const res = await api.registerStudent({
          username,
          displayName,
          password,
          classCode: classCode || undefined,
        });
        onAuthenticated(res.user, res.csrfToken);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-viewport">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">{publicConfig?.site.brandMark ?? 'ICT'}</span>
          <div>
            <span>{publicConfig?.site.title ?? 'HKDSE ICT Studio'}</span>
            <span className="brand-sub">{publicConfig?.site.subtitle ?? '2025–2027 Syllabus'}</span>
          </div>
        </div>

        {needsBootstrap ? (
          <>
            <h1>First-Run Administrator Setup</h1>
            <p className="lead">
              Create the initial school administrator account. This setup screen locks automatically once created.
            </p>
            <div className="banner" style={{ marginBottom: 18 }}>
              <div className="banner-title">
                <ShieldCheck size={16} /> No Default Passwords
              </div>
              <p className="banner-detail" style={{ marginBottom: 0 }}>
                Credentials are hashed with salted scrypt and stored locally in <code>/data/app.db</code>.
              </p>
            </div>
          </>
        ) : (
          <>
            <h1>{mode === 'login' ? 'Sign in to your studio' : 'Create a student account'}</h1>
            <p className="lead">
              {mode === 'login'
                ? 'Resume your SQL sandbox, trace tables, and syllabus mastery log.'
                : 'Register with your school username to track HKDSE ICT mastery.'}
            </p>

            {showGoogleSignIn && (
              <div className="stack-sm" style={{ marginBottom: 16 }}>
                <a href="/api/auth/google" className="btn google-btn">
                  <GoogleMark /> Continue with Google
                </a>
                <div className="auth-divider">
                  <span>or use local school account</span>
                </div>
              </div>
            )}

            <div className="segmented">
              <button
                type="button"
                className={mode === 'login' ? 'active' : ''}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
              >
                Sign In
              </button>
              <button
                type="button"
                className={mode === 'register' ? 'active' : ''}
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
              >
                Student Register
              </button>
            </div>
          </>
        )}

        <form className="auth-form" onSubmit={(e) => void handleSubmit(e)}>
          <div>
            <label className="field-label" htmlFor="auth-username">
              Username
            </label>
            <input
              id="auth-username"
              className="input"
              autoComplete="username"
              placeholder={needsBootstrap ? 'e.g. ict_admin' : 'e.g. s260101'}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>

          {(needsBootstrap || mode === 'register') && (
            <div>
              <label className="field-label" htmlFor="auth-display-name">
                Display Name
              </label>
              <input
                id="auth-display-name"
                className="input"
                placeholder={needsBootstrap ? 'ICT Department Admin' : 'Chan Tai Man'}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            </div>
          )}

          {!needsBootstrap && mode === 'register' && classes.length > 0 && (
            <div>
              <label className="field-label" htmlFor="auth-class">
                Class (optional)
              </label>
              <select
                id="auth-class"
                className="select"
                value={classCode}
                onChange={(e) => setClassCode(e.target.value)}
              >
                <option value="">Select class…</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code} — {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="field-label" htmlFor="auth-password">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              className="input"
              autoComplete={mode === 'login' && !needsBootstrap ? 'current-password' : 'new-password'}
              placeholder="At least 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
            />
          </div>

          {error && (
            <div className="banner banner-fail">
              <div className="banner-title">
                <AlertCircle size={15} /> {error}
              </div>
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy
              ? 'Please wait…'
              : needsBootstrap
                ? 'Initialize Administrator Account'
                : mode === 'login'
                  ? 'Sign In'
                  : 'Create Student Account'}
          </button>
        </form>

        <div className="auth-footer">
          <button type="button" className="ad-subtle-link" onClick={onOpenPrivacy}>
            Privacy Policy &amp; Cookie Notice
          </button>
        </div>
      </div>
    </main>
  );
};
