import React, { useEffect, useState } from 'react';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '../../../shared/types';
import { api } from '../api/client';

export interface AuthPageProps {
  needsBootstrap: boolean;
  onAuthenticated: (user: AuthUser, csrfToken: string) => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({ needsBootstrap, onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [classCode, setClassCode] = useState('');
  const [classes, setClasses] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
          <span className="brand-mark">ICT</span>
          <div>
            <span>HKDSE ICT Studio</span>
            <span className="brand-sub">2025–2027 Syllabus · SQL &amp; Core Practice</span>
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
      </div>
    </main>
  );
};
