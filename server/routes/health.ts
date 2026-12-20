/**
 * Health & Readiness Route (`/health`)
 *
 * State Invariants:
 * - Returns HTTP 200 strictly when both SQLite `app.db` and an active validated `ContentSnapshot` are operational.
 * - Exposes zero secrets or user PII.
 *
 * Ownership & Boundaries:
 * - Read-only probe against `AppStore` and `ContentManager`.
 *
 * Concurrency & Performance:
 * - O(1) memory reads + single lightweight PRAGMA check.
 *
 * Non-Goals / Anti-Patterns:
 * - Never triggers external network calls (GitHub sync) during health checks.
 */

import { Router } from 'express';
import type { AppStore } from '../db/appStore.js';
import type { ContentManager } from '../content/contentManager.js';

export function createHealthRouter(store: AppStore, contentManager: ContentManager): Router {
  const router = Router();
  const startedAt = Date.now();

  router.get('/health', (_req, res) => {
    try {
      const snap = contentManager.getSnapshot();
      const verifiedCount = snap.questions.filter((q) => q.status === 'verified').length;
      const journalMode = store.getJournalMode();
      res.status(200).json({
        status: 'ok',
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        dbJournalMode: journalMode,
        contentSource: snap.sourceType,
        activeCommitSha: snap.commitSha,
        questionCount: snap.questions.length,
        verifiedCount,
      });
    } catch (err) {
      res.status(503).json({
        status: 'degraded',
        error: err instanceof Error ? err.message : 'Service not ready',
      });
    }
  });

  return router;
}
