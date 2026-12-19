/**
 * Google OAuth 2.0 / OIDC PKCE Helper
 *
 * State Invariants:
 * - Every authorization request generates fresh cryptographic `state`, `nonce`, and PKCE `codeVerifier` (`S256`).
 * - Transaction parameters are HMAC-SHA256 signed into a short-lived (10 min) `HttpOnly; SameSite=Lax` cookie and verified with constant-time comparison on callback.
 * - OIDC claims (`iss`, `aud`, `exp`, `nonce`, `sub`) are verified strictly against `GOOGLE_CLIENT_ID` before trusting identity.
 *
 * Ownership & Boundaries:
 * - Pure protocol helper with injectable `fetchImpl` so OAuth success/failure/CSRF paths are 100% deterministically testable offline.
 * - Never writes to `app.db` or logs `clientSecret`.
 *
 * Concurrency & Performance:
 * - Stateless across requests (transaction sealed in signed cookie); zero server-side OAuth state table needed.
 *
 * Non-Goals / Anti-Patterns:
 * - Never skip `state` or `nonce` verification on callback.
 * - Never accept an `id_token` whose `aud` does not match `GOOGLE_CLIENT_ID`.
 */

import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import { timingSafeStringEqual } from './auth.js';

export const OAUTH_COOKIE_NAME = 'dse_ict_oauth';
const OAUTH_TX_TTL_MS = 10 * 60 * 1000;

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const VALID_GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export interface OAuthTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  expiresAt: number;
}

export interface VerifiedGoogleIdentity {
  googleSub: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function createOAuthTransaction(redirectUri: string): {
  tx: OAuthTransaction;
  codeChallenge: string;
} {
  const state = base64UrlEncode(crypto.randomBytes(24));
  const nonce = base64UrlEncode(crypto.randomBytes(24));
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(crypto.createHash('sha256').update(codeVerifier).digest());

  return {
    tx: {
      state,
      nonce,
      codeVerifier,
      redirectUri,
      expiresAt: Date.now() + OAUTH_TX_TTL_MS,
    },
    codeChallenge,
  };
}

export function sealOAuthTransaction(tx: OAuthTransaction, secret: string): string {
  const payload = base64UrlEncode(Buffer.from(JSON.stringify(tx), 'utf8'));
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function unsealOAuthTransaction(rawCookie: string | undefined, secret: string): OAuthTransaction | null {
  if (!rawCookie) return null;
  const dot = rawCookie.indexOf('.');
  if (dot <= 0 || dot === rawCookie.length - 1) return null;

  const payload = rawCookie.slice(0, dot);
  const providedSig = rawCookie.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  if (!timingSafeStringEqual(providedSig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(payload).toString('utf8')) as OAuthTransaction;
    if (
      !parsed ||
      typeof parsed.state !== 'string' ||
      typeof parsed.nonce !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.redirectUri !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildGoogleAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', params.state);
  url.searchParams.set('nonce', params.nonce);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return JSON.parse(base64UrlDecode(parts[1]).toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function exchangeGoogleCodeForIdentity(params: {
  code: string;
  tx: OAuthTransaction;
  config: AppConfig;
  fetchImpl?: typeof fetch;
}): Promise<VerifiedGoogleIdentity> {
  const { clientId, clientSecret } = params.config.authGoogle;
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth is not configured.');
  }

  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: params.tx.redirectUri,
    code_verifier: params.tx.codeVerifier,
  });

  const tokenRes = await fetchFn(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!tokenRes.ok) {
    throw new Error(`Google token exchange failed (HTTP ${tokenRes.status}).`);
  }

  const tokenJson = (await tokenRes.json()) as {
    id_token?: unknown;
    access_token?: unknown;
  };

  if (typeof tokenJson.id_token !== 'string' || !tokenJson.id_token) {
    throw new Error('Google token response did not include an OIDC id_token.');
  }

  // Because id_token is received directly over TLS from Google's token endpoint
  // in an authenticated back-channel POST (OIDC Core §3.1.3.7), validating iss/aud/exp/nonce
  // guarantees token authenticity without extra JWKS latency.
  const claims = decodeJwtPayload(tokenJson.id_token);
  if (!claims) {
    throw new Error('Malformed OIDC id_token from Google.');
  }

  const iss = typeof claims.iss === 'string' ? claims.iss : '';
  const aud = typeof claims.aud === 'string' ? claims.aud : '';
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  const nonce = typeof claims.nonce === 'string' ? claims.nonce : '';
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;

  if (!VALID_GOOGLE_ISSUERS.has(iss)) {
    throw new Error('Invalid OIDC issuer in Google id_token.');
  }
  if (aud !== clientId) {
    throw new Error('OIDC audience mismatch in Google id_token.');
  }
  if (!sub) {
    throw new Error('Missing subject (sub) claim in Google id_token.');
  }
  if (!timingSafeStringEqual(nonce, params.tx.nonce)) {
    throw new Error('OIDC nonce mismatch in Google id_token.');
  }
  if (exp * 1000 <= Date.now() - 60_000) {
    throw new Error('Google id_token has expired.');
  }

  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null;
  const rawName =
    typeof claims.name === 'string' && claims.name.trim().length > 0
      ? claims.name.trim()
      : email?.split('@')[0] ?? 'ICT Learner';
  const rawPicture = typeof claims.picture === 'string' && claims.picture.startsWith('https://')
    ? claims.picture
    : null;

  return {
    googleSub: sub,
    email,
    displayName: rawName,
    avatarUrl: rawPicture,
  };
}
