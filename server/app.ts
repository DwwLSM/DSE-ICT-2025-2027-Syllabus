/**
 * Express Application Factory & Lifecycle Composition
 *
 * State Invariants:
 * - Wires security headers, JSON parsing, signed session extraction, API routes, and static SPA fallback in deterministic order.
 * - Bootstraps initial admin strictly from `config.bootstrapAdmin` ONLY when `store.getUserCount() === 0`.
 * - Returns `{ app, store, contentManager, sandbox, close }` so integration tests can mount cleanly without binding a TCP port.
 *
 * Ownership & Boundaries:
 * - Composition root for the backend runtime; owns clean teardown (`close()`).
 *
 * Concurrency & Performance:
 * - Single-process HTTP + static asset serving with strict body size caps (256 KB).
 *
 * Non-Goals / Anti-Patterns:
 * - Do not call `app.listen()` inside `createApp()`; port binding lives exclusively in `server/index.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Express } from 'express';
import type { AppConfig } from './config.js';
import { buildPublicClientConfig, isGoogleAuthConfigured } from './config.js';
import { ContentManager } from './content/contentManager.js';
import { GitHubContentSource } from './content/githubSource.js';
import { LocalContentSource } from './content/localSource.js';
import type { ContentSource } from './content/types.js';
import { AppStore } from './db/appStore.js';
import { createAdminRouter } from './routes/admin.js';
import { createAnalyticsRouter } from './routes/analytics.js';
import { createAuthRouter } from './routes/auth.js';
import { createContentRouter } from './routes/content.js';
import { createHealthRouter } from './routes/health.js';
import { createPracticeRouter } from './routes/practice.js';
import { SqlSandboxRunner } from './sandbox/sqlSandboxRunner.js';
import { hashPassword } from './security/auth.js';
import { attachSessionMiddleware } from './security/middleware.js';

export interface PlatformRuntime {
  app: Express;
  store: AppStore;
  contentManager: ContentManager;
  sandbox: SqlSandboxRunner;
  close: () => void;
}

export interface CreatePlatformOptions {
  config: AppConfig;
  fetchImpl?: typeof fetch;
  clientDistDir?: string;
}

export async function createPlatformRuntime(options: CreatePlatformOptions): Promise<PlatformRuntime> {
  const { config } = options;

  const store = new AppStore(config.dbPath);
  const sandbox = new SqlSandboxRunner({
    timeoutMs: config.sqlTimeoutMs,
    maxRows: config.sqlMaxRows,
  });

  // Optional env-based first-run admin bootstrap (never hardcoded)
  if (config.bootstrapAdmin && store.getUserCount() === 0) {
    const passwordHash = await hashPassword(config.bootstrapAdmin.password);
    store.createUser({
      username: config.bootstrapAdmin.username,
      displayName: config.bootstrapAdmin.displayName,
      passwordHash,
      role: 'admin',
      classId: null,
    });
  }

  const localFallback = new LocalContentSource(config.contentDir, sandbox);
  const fallbackSchemaPath = path.join(config.contentDir, 'schemas', 'question.schema.json');

  let primarySource: ContentSource;
  if (config.contentSource === 'github') {
    primarySource = new GitHubContentSource({
      repo: config.githubRepo ?? '',
      ref: config.githubRef,
      token: config.githubToken,
      apiBaseUrl: config.githubApiBaseUrl,
      dataDir: config.dataDir,
      sandbox,
      fallbackSchemaPath,
      fetchImpl: options.fetchImpl,
    });
  } else {
    primarySource = localFallback;
  }

  const contentManager = new ContentManager({
    primarySource,
    fallbackLocalSource: config.contentSource === 'github' ? localFallback : null,
    store,
  });

  await contentManager.initialize();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const adsenseActive =
    config.ads.enabled &&
    config.ads.provider === 'adsense' &&
    Boolean(config.ads.adsenseClientId);
  const googleActive = isGoogleAuthConfigured(config);

  const scriptSrc = adsenseActive
    ? "'self' https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net"
    : "'self'";
  const imgSrc = ["'self'", 'data:'];
  if (googleActive) imgSrc.push('https://lh3.googleusercontent.com');
  if (adsenseActive) imgSrc.push('https://pagead2.googlesyndication.com', 'https://googleads.g.doubleclick.net');
  const frameSrc = adsenseActive
    ? "frame-src 'self' https://googleads.g.doubleclick.net https://tpc.googlesyndication.com;"
    : "frame-src 'none';";
  const connectSrc = adsenseActive
    ? "'self' https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net"
    : "'self'";

  const cspHeader = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc.join(' ')}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    frameSrc.replace(/;$/, ''),
    "frame-ancestors 'none'",
  ].join('; ');

  // Baseline security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', cspHeader);
    next();
  });

  app.use(express.json({ limit: '256kb' }));
  app.use(attachSessionMiddleware(store, config.sessionSecret));

  app.use('/', createHealthRouter(store, contentManager));

  // Public runtime client config (OAuth availability + decoupled ad-slot config)
  app.get('/api/config/public', (_req, res) => {
    res.json(buildPublicClientConfig(config));
  });

  // AdSense / ad-network domain verification file
  app.get('/ads.txt', (_req, res) => {
    if (config.ads.adsTxtContent) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.status(200).send(`${config.ads.adsTxtContent.trimEnd()}\n`);
      return;
    }
    const diskAdsTxt = path.join(config.dataDir, 'ads.txt');
    if (fs.existsSync(diskAdsTxt)) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.status(200).send(fs.readFileSync(diskAdsTxt, 'utf8'));
      return;
    }
    res.status(404).type('text/plain').send('ads.txt is not configured on this instance.\n');
  });

  app.use('/api/auth', createAuthRouter(store, config, options.fetchImpl));
  app.use('/api/content', createContentRouter(contentManager, store, sandbox));
  app.use('/api/practice', createPracticeRouter(contentManager, store, sandbox, config));
  app.use('/api/analytics', createAnalyticsRouter(contentManager, store));
  app.use('/api/admin', createAdminRouter(contentManager, store));

  // Unknown /api/* routes return clean JSON 404 instead of SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Serve compiled Vite SPA bundle when present
  const clientDir = options.clientDistDir ?? path.resolve(process.cwd(), 'dist', 'client');
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir, { index: false }));
    app.get('{*splat}', (_req, res) => {
      res.sendFile(path.join(clientDir, 'index.html'));
    });
  }

  // Centralized error boundary
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      const message =
        config.nodeEnv === 'production'
          ? 'An unexpected server error occurred.'
          : err instanceof Error
            ? err.message
            : 'Internal server error.';
      res.status(500).json({ error: message });
    },
  );

  return {
    app,
    store,
    contentManager,
    sandbox,
    close: () => {
      store.close();
    },
  };
}
