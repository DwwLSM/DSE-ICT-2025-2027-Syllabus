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
import type {
  DatasetInspectorPayload,
  LearnerQuestionDetail,
  Question,
  QuestionSummary,
} from '../../shared/types.js';
import type { ContentManager } from '../content/contentManager.js';
import type { AppStore } from '../db/appStore.js';
import type { SqlSandboxRunner } from '../sandbox/sqlSandboxRunner.js';
import { requireAuth } from '../security/middleware.js';

function stripMarkdownPreview(prompt: string): string {
  const firstLine = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return firstLine.length > 130 ? `${firstLine.slice(0, 127)}...` : firstLine;
}

function toLearnerDetail(q: Question): LearnerQuestionDetail {
  switch (q.type) {
    case 'mcq':
      return {
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: 'mcq',
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        prompt: q.prompt,
        options: q.options,
      };
    case 'sql_lab':
      return {
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: 'sql_lab',
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        prompt: q.prompt,
        dataset: q.dataset,
        hints: q.hints,
        grading: {
          order_matters: q.grading.order_matters,
          check_column_names: q.grading.check_column_names,
          has_verify_sql: Boolean(q.grading.verify_sql && q.grading.verify_sql.trim() !== ''),
        },
      };
    case 'trace_table':
      return {
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: 'trace_table',
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        prompt: q.prompt,
        code: q.code,
        columns: q.columns,
        expected_row_count: q.expected_rows.length,
      };
    case 'short_structured':
      return {
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: 'short_structured',
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        prompt: q.prompt,
        marks: q.marks,
      };
  }
}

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

    const moduleFilter = typeof req.query.module === 'string' ? req.query.module.trim() : '';
    const syllabusFilter = typeof req.query.syllabus === 'string' ? req.query.syllabus.trim() : '';
    const paperFilter = typeof req.query.paper === 'string' ? req.query.paper.trim() : '';
    const typeFilter = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    const difficultyFilter = typeof req.query.difficulty === 'string' ? req.query.difficulty.trim() : '';
    const searchFilter = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const stats = store.getUserQuestionStats(user.id);

    const filtered: QuestionSummary[] = [];
    for (const q of snap.questions) {
      if (q.status === 'draft' && !includeDrafts) continue;
      if (moduleFilter && !q.syllabus.startsWith(`${moduleFilter}.`) && q.syllabus !== moduleFilter) continue;
      if (syllabusFilter && q.syllabus !== syllabusFilter) continue;
      if (paperFilter && q.paper !== paperFilter) continue;
      if (typeFilter && q.type !== typeFilter) continue;
      if (difficultyFilter && q.difficulty !== difficultyFilter) continue;
      if (
        searchFilter &&
        !q.id.toLowerCase().includes(searchFilter) &&
        !q.prompt.toLowerCase().includes(searchFilter) &&
        !q.syllabus.toLowerCase().includes(searchFilter)
      ) {
        continue;
      }

      const st = stats.get(q.id);
      filtered.push({
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: q.type,
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        promptPreview: stripMarkdownPreview(q.prompt),
        dataset: q.type === 'sql_lab' ? q.dataset : undefined,
        marks: q.type === 'short_structured' ? q.marks : undefined,
        attempted: Boolean(st),
        mastered: Boolean(st?.mastered),
      });
    }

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
