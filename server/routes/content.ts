/**
 * Content Catalog & Dataset Inspector Routes
 *
 * State Invariants:
 * - Students NEVER receive `status: 'draft'` questions even if they pass `?includeDrafts=true`.
 * - Teachers and admins may opt into `draft` preview via `?includeDrafts=true`.
 * - Learner question payloads strip answer keys (`answer`, `reference_sql`, `expected_rows`, `marking_scheme`, `sample_answer`) prior to grading/reveal.
 *
 * Ownership & Boundaries:
 * - Reads exclusively from `ContentManager.getSnapshot()` and per-user stats from `AppStore`.
 * - Dataset schema/sample inspection is memoized per snapshot loadedAt timestamp.
 *
 * Concurrency & Performance:
 * - Hot-path in-memory filtering; dataset inspection cache avoids repeated worker spawns on schema sidebar opens.
 *
 * Non-Goals / Anti-Patterns:
 * - Never mutates content or triggers GitHub syncs.
 */

import { Router } from 'express';
import { filterQuestionSummaries, toLearnerDetail } from '../../shared/contentHelpers.js';
import type { DatasetInspectorPayload } from '../../shared/types.js';
import type { ContentManager } from '../content/contentManager.js';
import type { AppStore } from '../db/appStore.js';
import type { SqlSandboxRunner } from '../sandbox/sqlSandboxRunner.js';
import { requireAuth } from '../security/middleware.js';

export function createContentRouter(
  contentManager: ContentManager,
  store: AppStore,
  sandbox: SqlSandboxRunner,
): Router {
  const router = Router();
  router.use(requireAuth);

  let cachedSnapshotKey = '';
  const datasetCache = new Map<string, DatasetInspectorPayload>();

  router.get('/syllabus', (_req, res) => {
    const snap = contentManager.getSnapshot();
    res.json({ syllabus: snap.syllabus });
  });

  router.get('/questions', (req, res) => {
    const user = req.authUser!;
    const snap = contentManager.getSnapshot();
    const canPreviewDrafts = user.role === 'teacher' || user.role === 'admin';
    const includeDrafts = canPreviewDrafts && String(req.query.includeDrafts ?? '').toLowerCase() === 'true';

    const rawExt = String(req.query.includeExtension ?? '').toLowerCase();
    const includeExtension = rawExt === 'false' ? false : rawExt === 'true' ? true : undefined;

    const stats = store.getUserQuestionStats(user.id);
    const filtered = filterQuestionSummaries(snap.questions, stats, {
      module: typeof req.query.module === 'string' ? req.query.module : undefined,
      syllabus: typeof req.query.syllabus === 'string' ? req.query.syllabus : undefined,
      paper: typeof req.query.paper === 'string' ? req.query.paper : undefined,
      type: typeof req.query.type === 'string' ? req.query.type : undefined,
      difficulty: typeof req.query.difficulty === 'string' ? req.query.difficulty : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      includeDrafts,
      includeExtension,
      syllabusTree: snap.syllabus,
    });

    res.json({ questions: filtered, includeDrafts });
  });

  router.get('/questions/:id', (req, res) => {
    const user = req.authUser!;
    const snap = contentManager.getSnapshot();
    const q = snap.questionsById.get(String(req.params.id));
    if (!q) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }

    const canPreviewDrafts = user.role === 'teacher' || user.role === 'admin';
    if (q.status === 'draft' && !canPreviewDrafts) {
      res.status(404).json({ error: 'Question not found.' });
      return;
    }

    const recentAttempts = store.listRecentAttempts(user.id, q.id, 5);
    res.json({
      question: toLearnerDetail(q),
      recentAttempts,
    });
  });

  router.get('/datasets/:name', async (req, res) => {
    const snap = contentManager.getSnapshot();
    const snapKey = `${snap.loadedAt}:${snap.commitSha ?? ''}`;
    if (cachedSnapshotKey !== snapKey) {
      cachedSnapshotKey = snapKey;
      datasetCache.clear();
    }

    const dsName = String(req.params.name);
    const ds = snap.datasets.get(dsName);
    if (!ds) {
      res.status(404).json({ error: `Dataset "${dsName}" not found.` });
      return;
    }

    const cached = datasetCache.get(dsName);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const inspected = await sandbox.inspectDataset(ds);
      datasetCache.set(dsName, inspected);
      res.json(inspected);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect SQL dataset.',
      });
    }
  });

  return router;
}
