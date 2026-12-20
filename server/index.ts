/**
 * Process Entrypoint
 *
 * State Invariants:
 * - Loads configuration, initializes `PlatformRuntime`, starts HTTP server, and registers SIGINT/SIGTERM graceful shutdown handlers.
 *
 * Ownership & Boundaries:
 * - Sole module that calls `app.listen()` and touches `process.exit()`.
 *
 * Concurrency & Performance:
 * - Single-process Node server serving both REST API and static frontend bundle.
 *
 * Non-Goals / Anti-Patterns:
 * - Keep business logic out of this file.
 */

import { isGoogleAuthConfigured, loadConfig } from './config.js';
import { createPlatformRuntime } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const runtime = await createPlatformRuntime({ config });

  const server = runtime.app.listen(config.port, () => {
    const snap = runtime.contentManager.getSnapshot();
    const googleStatus = !config.authGoogle.enabled
      ? 'disabled'
      : isGoogleAuthConfigured(config)
        ? 'active'
        : 'enabled-unconfigured (fallback to local auth)';
    console.log(
      `[HKDSE ICT Platform] Listening on http://0.0.0.0:${config.port} ` +
        `(source=${snap.sourceType}, questions=${snap.questions.length}, googleAuth=${googleStatus}, ads=${config.ads.enabled ? config.ads.provider : 'off'}, db=${config.dbPath})`,
    );
  });

  const shutdown = (signal: string): void => {
    console.log(`[HKDSE ICT Platform] Received ${signal}, shutting down cleanly...`);
    server.close(() => {
      runtime.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[HKDSE ICT Platform] Fatal startup error:', err);
  process.exit(1);
});
