/**
 * Authentication, Registration & First-Run Bootstrap Routes
 *
 * State Invariants:
 * - First-run admin bootstrap (`/api/auth/bootstrap`) permanently locks once 1+ user exists in `app.db`.
 * - Public registration always assigns role `'student'`; privilege escalation via request body is structurally ignored.
 * - Login/bootstrap/register issue fresh random session IDs + per-session CSRF tokens and signed `HttpOnly; SameSite=Lax` cookies.
 *
 * Ownership & Boundaries:
 * - Coordinates `AppStore` and `server/security/auth.ts`; applies auth rate limiting.
 *
 * Concurrency & Performance:
 * - Uses async `scrypt` password hashing so concurrent logins do not stall the event loop.
 *
 * Non-Goals / Anti-Patterns:
 * - Never reveal whether a username exists on failed login (uniform invalid-credentials error).
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AuthStateResponse, AuthUser } from '../../shared/types.js';
import type { AppConfig } from '../config.js';
import { buildPublicClientConfig, isGoogleAuthConfigured } from '../config.js';
import type { AppStore } from '../db/appStore.js';
import {
  generateRandomToken,
  hashPassword,
  parseCookies,
  signSessionId,
  timingSafeStringEqual,
  verifyPassword,
} from '../security/auth.js';
import {
  buildGoogleAuthorizationUrl,
  createOAuthTransaction,
  exchangeGoogleCodeForIdentity,
  OAUTH_COOKIE_NAME,
  sealOAuthTransaction,
  unsealOAuthTransaction,
} from '../security/googleOAuth.js';
import {
  clearSessionCookie,
  requireAuth,
  requireCsrf,
  setSessionCookie,
} from '../security/middleware.js';
import { createRateLimiter } from '../security/rateLimit.js';

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

function validateCredentials(username: unknown, password: unknown): string | null {
  if (typeof username !== 'string' || !USERNAME_RE.test(username.trim())) {
    return 'Username must be 3–32 characters using letters, digits, dots, underscores, or hyphens.';
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return 'Password must be between 8 and 128 characters.';
  }
  return null;
}

export function createAuthRouter(
  store: AppStore,
  config: AppConfig,
  fetchImpl?: typeof fetch,
): Router {
  const router = Router();

  const authLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: config.nodeEnv === 'test' ? 200 : 25,
    message: 'Too many authentication attempts. Please wait a few minutes and try again.',
  });

  function issueSession(res: Response, user: AuthUser): { user: AuthUser; csrfToken: string } {
    store.purgeExpiredSessions();
    const sessionId = generateRandomToken(32);
    const csrfToken = generateRandomToken(32);
    const expiresAt = new Date(Date.now() + config.sessionTtlMs).toISOString();
    store.createSession(sessionId, user.id, csrfToken, expiresAt);
    const signed = signSessionId(sessionId, config.sessionSecret);
    setSessionCookie(res, signed, config.sessionTtlMs, config.cookieSecure);
    return { user, csrfToken };
  }

  router.get('/me', (req, res) => {
    const needsBootstrap = store.getUserCount() === 0;
    const payload: AuthStateResponse = {
      needsBootstrap,
      user: req.authUser ?? null,
      csrfToken: req.sessionRecord?.csrf_token ?? null,
      publicConfig: buildPublicClientConfig(config),
    };
    res.json(payload);
  });

  function resolveGoogleCallbackUrl(req: Request): string {
    if (config.authGoogle.callbackUrl) return config.authGoogle.callbackUrl;
    if (config.appBaseUrl) return `${config.appBaseUrl}/api/auth/google/callback`;
    const host = req.get('host') ?? `localhost:${config.port}`;
    return `${req.protocol}://${host}/api/auth/google/callback`;
  }

  function setOAuthCookie(res: Response, sealed: string): void {
    const parts = [
      `${OAUTH_COOKIE_NAME}=${encodeURIComponent(sealed)}`,
      'Path=/api/auth/google',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=600',
    ];
    if (config.cookieSecure) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  function clearOAuthCookie(res: Response): void {
    const parts = [
      `${OAUTH_COOKIE_NAME}=`,
      'Path=/api/auth/google',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (config.cookieSecure) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  router.get('/google', authLimiter, (req, res) => {
    if (!config.authGoogle.enabled) {
      res.status(404).json({ error: 'Google Sign-In is disabled on this server.' });
      return;
    }
    if (!isGoogleAuthConfigured(config) || !config.authGoogle.clientId) {
      res.status(503).json({
        error: 'Google Sign-In is enabled but GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured.',
      });
      return;
    }

    const redirectUri = resolveGoogleCallbackUrl(req);
    const { tx, codeChallenge } = createOAuthTransaction(redirectUri);
    const sealed = sealOAuthTransaction(tx, config.sessionSecret);
    setOAuthCookie(res, sealed);

    const authUrl = buildGoogleAuthorizationUrl({
      clientId: config.authGoogle.clientId,
      redirectUri,
      state: tx.state,
      nonce: tx.nonce,
      codeChallenge,
    });
    res.redirect(302, authUrl);
  });

  router.get('/google/callback', authLimiter, async (req, res) => {
    if (!config.authGoogle.enabled || !isGoogleAuthConfigured(config)) {
      res.status(404).json({ error: 'Google Sign-In is unavailable.' });
      return;
    }

    const oauthError = typeof req.query.error === 'string' ? req.query.error : null;
    if (oauthError) {
      clearOAuthCookie(res);
      res.redirect(302, `/?authError=${encodeURIComponent('Google sign-in was cancelled or denied.')}`);
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const cookies = parseCookies(req.headers.cookie);
    const tx = unsealOAuthTransaction(cookies[OAUTH_COOKIE_NAME], config.sessionSecret);
    clearOAuthCookie(res);

    if (!code || !state || !tx || !timingSafeStringEqual(state, tx.state)) {
      res.status(400).json({ error: 'Invalid or expired Google OAuth state. Please try signing in again.' });
      return;
    }

    try {
      const identity = await exchangeGoogleCodeForIdentity({
        code,
        tx,
        config,
        fetchImpl,
      });

      const user = store.upsertGoogleUser({
        googleSub: identity.googleSub,
        email: identity.email,
        displayName: identity.displayName,
        avatarUrl: identity.avatarUrl,
      });

      issueSession(res, user);
      res.redirect(302, '/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google authentication failed.';
      res.redirect(302, `/?authError=${encodeURIComponent(msg)}`);
    }
  });

  router.get('/classes', (_req, res) => {
    const classes = store.listClasses().map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      academicYear: c.academicYear,
    }));
    res.json({ classes });
  });

  router.post('/bootstrap', authLimiter, async (req, res) => {
    if (store.getUserCount() > 0) {
      res.status(409).json({ error: 'Initial administrator setup has already been completed.' });
      return;
    }

    const { username, password, displayName } = req.body as {
      username?: unknown;
      password?: unknown;
      displayName?: unknown;
    };
    const errMsg = validateCredentials(username, password);
    if (errMsg) {
      res.status(400).json({ error: errMsg });
      return;
    }

    const cleanName =
      typeof displayName === 'string' && displayName.trim().length >= 2
        ? displayName.trim().slice(0, 64)
        : String(username).trim();

    const passwordHash = await hashPassword(String(password));
    const user = store.createUser({
      username: String(username).trim(),
      displayName: cleanName,
      passwordHash,
      role: 'admin',
      classId: null,
    });

    const session = issueSession(res, user);
    res.status(201).json(session);
  });

  router.post('/register', authLimiter, async (req, res) => {
    if (store.getUserCount() === 0) {
      res.status(409).json({ error: 'Please complete first-run administrator setup before registering students.' });
      return;
    }

    const { username, password, displayName, classCode } = req.body as {
      username?: unknown;
      password?: unknown;
      displayName?: unknown;
      classCode?: unknown;
    };

    const errMsg = validateCredentials(username, password);
    if (errMsg) {
      res.status(400).json({ error: errMsg });
      return;
    }

    const cleanUsername = String(username).trim();
    if (store.findUserByUsername(cleanUsername)) {
      res.status(409).json({ error: 'That username is already registered.' });
      return;
    }

    let classId: number | null = null;
    if (typeof classCode === 'string' && classCode.trim() !== '') {
      const foundClass = store.findClassByCode(classCode);
      if (!foundClass) {
        res.status(400).json({ error: `Class code "${classCode.trim()}" was not found.` });
        return;
      }
      classId = foundClass.id;
    }

    const cleanName =
      typeof displayName === 'string' && displayName.trim().length >= 2
        ? displayName.trim().slice(0, 64)
        : cleanUsername;

    const passwordHash = await hashPassword(String(password));
    const user = store.createUser({
      username: cleanUsername,
      displayName: cleanName,
      passwordHash,
      role: 'student',
      classId,
    });

    const session = issueSession(res, user);
    res.status(201).json(session);
  });

  router.post('/login', authLimiter, async (req, res) => {
    const { username, password } = req.body as { username?: unknown; password?: unknown };
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const userRow = store.findUserByUsername(username);
    if (!userRow) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const valid = await verifyPassword(password, userRow.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const session = issueSession(res, store.toAuthUser(userRow));
    res.json(session);
  });

  router.post('/logout', requireAuth, requireCsrf, (req, res) => {
    if (req.sessionRecord) {
      store.deleteSession(req.sessionRecord.id);
    }
    clearSessionCookie(res, config.cookieSecure);
    res.json({ ok: true });
  });

  return router;
}
