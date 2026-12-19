/**
 * Runtime Configuration Loader
 *
 * State Invariants:
 * - Returned `AppConfig` has validated numeric bounds, resolved absolute paths, and non-empty `sessionSecret`.
 * - In production (`NODE_ENV === 'production'`), refuses to start if `SESSION_SECRET` is missing or weak (< 24 chars).
 * - Never embeds hardcoded default admin credentials.
 *
 * Ownership & Boundaries:
 * - Sole module that reads `process.env` and translates environment strings into typed domain config.
 * - Pure function `loadConfig(env)` allows deterministic testing without mutating `process.env`.
 *
 * Concurrency & Performance:
 * - Evaluated once at process boot; returned object is immutable by convention.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not perform filesystem I/O, DB connections, or network probes here.
 * - Do not log or serialize secrets (`sessionSecret`, `githubToken`, `bootstrapAdminPassword`).
 */

import crypto from 'node:crypto';
import path from 'node:path';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  dataDir: string;
  dbPath: string;
  sessionSecret: string;
  cookieSecure: boolean;
  sessionTtlMs: number;
  contentSource: 'local' | 'github';
  contentDir: string;
  githubRepo: string | null;
  githubRef: string;
  githubToken: string | null;
  githubApiBaseUrl: string;
  sqlTimeoutMs: number;
  sqlMaxRows: number;
  bootstrapAdmin: {
    username: string;
    password: string;
    displayName: string;
  } | null;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid integer configuration value "${raw}" (expected ${min}..${max})`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): AppConfig {
  const rawEnv = env.NODE_ENV ?? 'development';
  const nodeEnv: AppConfig['nodeEnv'] =
    rawEnv === 'production' || rawEnv === 'test' ? rawEnv : 'development';

  const port = parsePositiveInt(env.PORT, 3000, 0, 65535);
  const dataDir = path.resolve(cwd, env.DATA_DIR && env.DATA_DIR.trim() !== '' ? env.DATA_DIR : './data');
  const dbPath = path.join(dataDir, 'app.db');

  let sessionSecret = env.SESSION_SECRET?.trim() ?? '';
  if (nodeEnv === 'production') {
    if (sessionSecret.length < 24 || sessionSecret.includes('replace-with')) {
      throw new Error(
        'SESSION_SECRET must be set to a random string of at least 24 characters in production.',
      );
    }
  } else if (sessionSecret.length < 16) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
  }

  const cookieSecure =
    env.COOKIE_SECURE !== undefined
      ? env.COOKIE_SECURE.toLowerCase() === 'true'
      : false;

  const rawSource = (env.CONTENT_SOURCE ?? 'local').trim().toLowerCase();
  if (rawSource !== 'local' && rawSource !== 'github') {
    throw new Error(`Invalid CONTENT_SOURCE "${rawSource}". Expected "local" or "github".`);
  }

  const contentDir = path.resolve(
    cwd,
    env.CONTENT_DIR && env.CONTENT_DIR.trim() !== '' ? env.CONTENT_DIR : './fixtures/golden-content',
  );

  const githubRepo = env.CONTENT_REPO?.trim() || null;
  const githubRef = env.CONTENT_REF?.trim() || 'main';
  const githubToken = env.CONTENT_GITHUB_TOKEN?.trim() || null;
  const githubApiBaseUrl = (env.CONTENT_GITHUB_API_BASE?.trim() || 'https://api.github.com').replace(/\/+$/, '');

  const sqlTimeoutMs = parsePositiveInt(env.SQL_TIMEOUT_MS, 1000, 100, 10000);
  const sqlMaxRows = parsePositiveInt(env.SQL_MAX_ROWS, 500, 10, 5000);

  const bootUser = env.BOOTSTRAP_ADMIN_USERNAME?.trim();
  const bootPass = env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
  const bootName = env.BOOTSTRAP_ADMIN_NAME?.trim() || 'School Administrator';
  const bootstrapAdmin =
    bootUser && bootPass
      ? { username: bootUser, password: bootPass, displayName: bootName }
      : null;

  return {
    nodeEnv,
    port,
    dataDir,
    dbPath,
    sessionSecret,
    cookieSecure,
    sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    contentSource: rawSource,
    contentDir,
    githubRepo,
    githubRef,
    githubToken,
    githubApiBaseUrl,
    sqlTimeoutMs,
    sqlMaxRows,
    bootstrapAdmin,
  };
}
