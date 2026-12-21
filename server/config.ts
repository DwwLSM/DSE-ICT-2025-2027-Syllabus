/**
 * Runtime Configuration Loader
 *
 * State Invariants:
 * - Returned `AppConfig` has validated numeric bounds, resolved absolute paths, and non-empty `sessionSecret`.
 * - In production (`NODE_ENV === 'production'`), refuses to start if `SESSION_SECRET` is missing or weak (< 24 chars).
 * - Never embeds hardcoded default admin credentials or OAuth secrets.
 * - Optional integrations (Google OAuth, AdSense) degrade gracefully when unconfigured rather than crashing boot.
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
 * - Do not log or serialize secrets (`sessionSecret`, `githubToken`, `googleClientSecret`, `bootstrapAdminPassword`).
 */

import crypto from 'node:crypto';
import path from 'node:path';
import type { AdProviderType, PublicClientConfig } from '../shared/types.js';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  appBaseUrl: string | null;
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
  site: {
    title: string;
    subtitle: string;
    brandMark: string;
    defaultTheme: 'light' | 'dark';
  };
  authGoogle: {
    enabled: boolean;
    clientId: string | null;
    clientSecret: string | null;
    callbackUrl: string | null;
  };
  ads: {
    enabled: boolean;
    provider: AdProviderType;
    adsenseClientId: string | null;
    adsenseSlotLeft: string | null;
    adsenseSlotRight: string | null;
    sponsorLabel: string | null;
    sponsorHeadline: string | null;
    sponsorUrl: string | null;
    adsTxtContent: string | null;
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid integer configuration value "${raw}" (expected ${min}..${max})`);
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

function parseAdProvider(raw: string | undefined): AdProviderType {
  const val = (raw ?? 'placeholder').trim().toLowerCase();
  if (val === 'placeholder' || val === 'adsense' || val === 'sponsor' || val === 'none') {
    return val;
  }
  throw new Error(`Invalid AD_PROVIDER "${raw}". Expected placeholder, adsense, sponsor, or none.`);
}

function cleanOptionalUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): AppConfig {
  const rawEnv = env.NODE_ENV ?? 'development';
  const nodeEnv: AppConfig['nodeEnv'] =
    rawEnv === 'production' || rawEnv === 'test' ? rawEnv : 'development';

  const port = parsePositiveInt(env.PORT, 3000, 0, 65535);
  const appBaseUrl = cleanOptionalUrl(env.APP_BASE_URL);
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

  const cookieSecure = parseBoolean(env.COOKIE_SECURE, false);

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

  const siteTitle = env.SITE_TITLE?.trim() || 'HKDSE ICT Studio';
  const siteSubtitle = env.SITE_SUBTITLE?.trim() || '2025–2027 Syllabus';
  const siteBrandMark = env.SITE_BRAND_MARK?.trim().slice(0, 6) || 'ICT';
  const defaultTheme: 'light' | 'dark' =
    env.DEFAULT_THEME?.trim().toLowerCase() === 'dark' ? 'dark' : 'light';

  // Optional Google Sign-In (enabled by default, degrades gracefully when credentials absent)
  const googleEnabled = parseBoolean(env.AUTH_GOOGLE_ENABLED, true);
  const googleClientId = env.GOOGLE_CLIENT_ID?.trim() || null;
  const googleClientSecret = env.GOOGLE_CLIENT_SECRET?.trim() || null;
  const googleCallbackUrl = cleanOptionalUrl(env.GOOGLE_CALLBACK_URL);

  // Provider-agnostic Ad Slot config (defaults to tasteful reserved placeholders)
  const adsEnabled = parseBoolean(env.ADS_ENABLED, true);
  const adProvider = parseAdProvider(env.AD_PROVIDER);
  const adsenseClientId = env.ADSENSE_CLIENT_ID?.trim() || null;
  const adsenseSlotLeft = env.ADSENSE_SLOT_LEFT?.trim() || null;
  const adsenseSlotRight = env.ADSENSE_SLOT_RIGHT?.trim() || null;
  const sponsorLabel = env.AD_SPONSOR_LABEL?.trim() || null;
  const sponsorHeadline = env.AD_SPONSOR_HEADLINE?.trim() || null;
  const sponsorUrl = cleanOptionalUrl(env.AD_SPONSOR_URL);
  const adsTxtContent = env.ADS_TXT_CONTENT?.trim() ? env.ADS_TXT_CONTENT.replace(/\\n/g, '\n') : null;

  return {
    nodeEnv,
    port,
    appBaseUrl,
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
    site: {
      title: siteTitle,
      subtitle: siteSubtitle,
      brandMark: siteBrandMark,
      defaultTheme,
    },
    authGoogle: {
      enabled: googleEnabled,
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      callbackUrl: googleCallbackUrl,
    },
    ads: {
      enabled: adsEnabled,
      provider: adProvider,
      adsenseClientId,
      adsenseSlotLeft,
      adsenseSlotRight,
      sponsorLabel,
      sponsorHeadline,
      sponsorUrl,
      adsTxtContent,
    },
  };
}

export function isGoogleAuthConfigured(config: AppConfig): boolean {
  return (
    config.authGoogle.enabled &&
    Boolean(config.authGoogle.clientId) &&
    Boolean(config.authGoogle.clientSecret)
  );
}

export function buildPublicClientConfig(config: AppConfig): PublicClientConfig {
  const sponsor =
    config.ads.sponsorLabel || config.ads.sponsorHeadline
      ? {
          label: config.ads.sponsorLabel ?? 'Education Partner',
          headline: config.ads.sponsorHeadline ?? 'Supporting Hong Kong ICT learners.',
          url: config.ads.sponsorUrl,
        }
      : null;

  return {
    site: {
      title: config.site.title,
      subtitle: config.site.subtitle,
      brandMark: config.site.brandMark,
      defaultTheme: config.site.defaultTheme,
    },
    auth: {
      googleEnabled: config.authGoogle.enabled,
      googleConfigured: isGoogleAuthConfigured(config),
    },
    ads: {
      enabled: config.ads.enabled,
      provider: config.ads.provider,
      adsenseClientId: config.ads.adsenseClientId,
      slots: {
        left: config.ads.adsenseSlotLeft,
        right: config.ads.adsenseSlotRight,
      },
      sponsor,
    },
  };
}
