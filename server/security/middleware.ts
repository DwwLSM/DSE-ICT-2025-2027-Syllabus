/**
 * Authentication, CSRF & RBAC Express Middleware
 *
 * State Invariants:
 * - Attaches `req.authUser` and `req.sessionRecord` strictly from validated signed cookies backed by non-expired rows in `app.db`.
 * - Every state-mutating authenticated request (`POST`, `PUT`, `PATCH`, `DELETE`) requires a valid `X-CSRF-Token` header matching the active session.
 * - Role guards (`requireRole`) fail closed with HTTP 401 (unauthenticated) or 403 (insufficient role).
 *
 * Ownership & Boundaries:
 * - Reads sessions via `AppStore`; never creates or mutates user records.
 *
 * Concurrency & Performance:
 * - Single indexed SQLite lookup per request.
 *
 * Non-Goals / Anti-Patterns:
 * - Never trust client-supplied role headers or unsigned cookies.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AuthUser, UserRole } from '../../shared/types.js';
import type { AppStore, StoredSessionRow } from '../db/appStore.js';
import {
  parseCookies,
  SESSION_COOKIE_NAME,
  timingSafeStringEqual,
  verifySignedSessionCookie,
} from './auth.js';

declare module 'express-serve-static-core' {
  interface Request {
    authUser?: AuthUser;
    sessionRecord?: StoredSessionRow;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function attachSessionMiddleware(store: AppStore, sessionSecret: string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    const sessionId = verifySignedSessionCookie(rawCookie, sessionSecret);
    if (!sessionId) {
      next();
      return;
    }

    const found = store.getValidSession(sessionId);
    if (found) {
      req.authUser = found.user;
      req.sessionRecord = found.session;
    }
    next();
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser || !req.sessionRecord) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  next();
}

export function requireCsrf(req: Request, res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }
  if (!req.sessionRecord) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const headerToken = req.header('x-csrf-token');
  if (!timingSafeStringEqual(headerToken, req.sessionRecord.csrf_token)) {
    res.status(403).json({ error: 'Invalid or missing CSRF token. Please refresh and try again.' });
    return;
  }
  next();
}

export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowed.has(req.authUser.role)) {
      res.status(403).json({ error: 'You do not have permission to access this resource.' });
      return;
    }
    next();
  };
}

export function setSessionCookie(
  res: Response,
  signedValue: string,
  maxAgeMs: number,
  secure: boolean,
): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedValue)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
