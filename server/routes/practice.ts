/**
 * Interactive Practice & Grading Routes (SQL Lab, MCQ, Trace Table, Structured Self-Check)
 *
 * State Invariants:
 * - All endpoints require authentication + valid session CSRF token on mutations.
 * - SQL execution endpoints enforce per-user rate limits and run exclusively via `SqlSandboxRunner`.
 * - Every graded submission is persisted atomically in `AppStore` before responding.
 * - Draft questions cannot be graded or revealed by student accounts.
 *
 * Ownership & Boundaries:
 * - Thin HTTP adapter gluing `ContentManager`, `SqlSandboxRunner`, pure `graders.ts`, and `AppStore`.
 *
 * Concurrency & Performance:
 * - SQL execution runs off the event loop in isolated `worker_threads`.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not embed grading logic directly in Express handlers.
 */

import { Router } from 'express';
import type {
  FillBlankGradeResponse,
  McqGradeResponse,
  McqOptionKey,
  PythonRevealResponse,
  Question,
  SqlGradeResponse,
  StructuredRevealResponse,
  StructuredSelfCheckResponse,
  TraceGradeResponse,
} from '../../shared/types.js';
import type { AppConfig } from '../config.js';
import type { ContentManager } from '../content/contentManager.js';
import type { AppStore } from '../db/appStore.js';
import {
  evaluateStructuredSelfCheck,
  gradeFillInTheBlank,
  gradeMcq,
  gradeTraceTable,
} from '../grading/graders.js';
import type { SqlSandboxRunner } from '../sandbox/sqlSandboxRunner.js';
import { requireAuth, requireCsrf } from '../security/middleware.js';
import { createRateLimiter } from '../security/rateLimit.js';

const VALID_MCQ_OPTIONS = new Set<McqOptionKey>(['A', 'B', 'C', 'D']);

function resolveVisibleQuestion(
  contentManager: ContentManager,
  questionId: unknown,
  role: string,
): Question | null {
  if (typeof questionId !== 'string' || !questionId.trim()) return null;
  const q = contentManager.getSnapshot().questionsById.get(questionId.trim());
  if (!q) return null;
  if (q.status === 'draft' && role !== 'teacher' && role !== 'admin') return null;
  return q;
}

export function createPracticeRouter(
  contentManager: ContentManager,
  store: AppStore,
  sandbox: SqlSandboxRunner,
  config: AppConfig,
): Router {
  const router = Router();
  router.use(requireAuth);

  const sqlLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: config.nodeEnv === 'test' ? 300 : 40,
    keyGenerator: (req) => `sql:${req.authUser?.id ?? req.ip ?? 'anon'}`,
    message: 'SQL sandbox rate limit reached. Please pause a few seconds before running again.',
  });

  router.get('/attempts', (req, res) => {
    const user = req.authUser!;
    const questionId = typeof req.query.questionId === 'string' ? req.query.questionId.trim() : undefined;
    const attempts = store.listRecentAttempts(user.id, questionId, 25);
    res.json({ attempts });
  });

  router.post('/sql/run', requireCsrf, sqlLimiter, async (req, res) => {
    const user = req.authUser!;
    const { questionId, sql } = req.body as { questionId?: unknown; sql?: unknown };
    if (typeof sql !== 'string') {
      res.status(400).json({ error: 'SQL string is required.' });
      return;
    }

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'sql_lab') {
      res.status(404).json({ error: 'SQL Lab question not found.' });
      return;
    }

    const ds = contentManager.getSnapshot().datasets.get(q.dataset);
    if (!ds) {
      res.status(500).json({ error: `Dataset "${q.dataset}" is unavailable.` });
      return;
    }

    const result = await sandbox.runQuery(ds, sql, q.grading.verify_sql);
    res.json(result);
  });

  router.post('/sql/grade', requireCsrf, sqlLimiter, async (req, res) => {
    const user = req.authUser!;
    const { questionId, sql, revealSolution } = req.body as {
      questionId?: unknown;
      sql?: unknown;
      revealSolution?: unknown;
    };
    if (typeof sql !== 'string') {
      res.status(400).json({ error: 'SQL string is required.' });
      return;
    }

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'sql_lab') {
      res.status(404).json({ error: 'SQL Lab question not found.' });
      return;
    }

    const ds = contentManager.getSnapshot().datasets.get(q.dataset);
    if (!ds) {
      res.status(500).json({ error: `Dataset "${q.dataset}" is unavailable.` });
      return;
    }

    try {
      const outcome = await sandbox.gradeQuestion(ds, q, sql);
      const attemptId = store.recordAttempt({
        userId: user.id,
        questionId: q.id,
        syllabusCode: q.syllabus,
        questionType: 'sql_lab',
        isCorrect: outcome.correct,
        score: outcome.correct ? 1 : 0,
        maxScore: 1,
        payload: { sql },
        feedback: outcome.diagnostic,
      });

      const showModelSolution = outcome.correct || Boolean(revealSolution);
      const payload: SqlGradeResponse = {
        attemptId,
        correct: outcome.correct,
        score: outcome.correct ? 1 : 0,
        maxScore: 1,
        diagnostic: outcome.diagnostic,
        studentResult: outcome.studentResult,
        expectedPreview: outcome.expectedPreview,
        explanation: showModelSolution ? q.explanation : undefined,
        referenceSql: showModelSolution ? q.grading.reference_sql : undefined,
      };
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to grade SQL submission.',
      });
    }
  });

  router.post('/mcq/grade', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId, option } = req.body as { questionId?: unknown; option?: unknown };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'mcq') {
      res.status(404).json({ error: 'MCQ question not found.' });
      return;
    }

    if (typeof option !== 'string' || !VALID_MCQ_OPTIONS.has(option as McqOptionKey)) {
      res.status(400).json({ error: 'Option must be one of A, B, C, or D.' });
      return;
    }

    const result = gradeMcq(q, option as McqOptionKey);
    const attemptId = store.recordAttempt({
      userId: user.id,
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'mcq',
      isCorrect: result.correct,
      score: result.score,
      maxScore: result.maxScore,
      payload: { selectedOption: option },
      feedback: { correctOption: result.correctOption },
    });

    const payload: McqGradeResponse = {
      attemptId,
      ...result,
    };
    res.json(payload);
  });

  router.post('/trace/grade', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId, rows } = req.body as { questionId?: unknown; rows?: unknown };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'trace_table') {
      res.status(404).json({ error: 'Trace table question not found.' });
      return;
    }

    if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r))) {
      res.status(400).json({ error: 'rows must be a 2D array of strings.' });
      return;
    }

    const sanitizedRows = (rows as unknown[][]).map((row) => row.map((cell) => String(cell ?? '')));
    const result = gradeTraceTable(q, sanitizedRows);

    const attemptId = store.recordAttempt({
      userId: user.id,
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'trace_table',
      isCorrect: result.correct,
      score: result.score,
      maxScore: result.maxScore,
      payload: { rows: sanitizedRows },
      feedback: { firstDivergedRow: result.firstDivergedRow },
    });

    const payload: TraceGradeResponse = {
      attemptId,
      ...result,
    };
    res.json(payload);
  });

  router.post('/structured/reveal', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId } = req.body as { questionId?: unknown };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'short_structured') {
      res.status(404).json({ error: 'Short structured question not found.' });
      return;
    }

    const payload: StructuredRevealResponse = {
      questionId: q.id,
      marks: q.marks,
      marking_scheme: q.marking_scheme,
      sample_answer: q.sample_answer,
      common_pitfalls: q.common_pitfalls,
    };
    res.json(payload);
  });

  router.post('/structured/self-check', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId, answerText, checkedIndices, reflection } = req.body as {
      questionId?: unknown;
      answerText?: unknown;
      checkedIndices?: unknown;
      reflection?: unknown;
    };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'short_structured') {
      res.status(404).json({ error: 'Short structured question not found.' });
      return;
    }

    if (!Array.isArray(checkedIndices) || !checkedIndices.every((n) => typeof n === 'number')) {
      res.status(400).json({ error: 'checkedIndices must be an array of numbers.' });
      return;
    }

    const evaluated = evaluateStructuredSelfCheck(q, checkedIndices as number[]);
    const saved = store.recordStructuredSelfAssessment({
      userId: user.id,
      questionId: q.id,
      syllabusCode: q.syllabus,
      answerText: typeof answerText === 'string' ? answerText : '',
      checkedIndices: evaluated.checkedIndices,
      awardedMarks: evaluated.awardedMarks,
      maxMarks: evaluated.maxMarks,
      reflection: typeof reflection === 'string' ? reflection.slice(0, 1000) : '',
    });

    const payload: StructuredSelfCheckResponse = {
      attemptId: saved.attemptId,
      awardedMarks: evaluated.awardedMarks,
      maxMarks: evaluated.maxMarks,
      isCorrect: saved.isCorrect,
    };
    res.json(payload);
  });

  router.post('/fill-blank/grade', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId, answers } = req.body as { questionId?: unknown; answers?: unknown };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'fill_in_the_blank') {
      res.status(404).json({ error: 'Fill-in-the-blank question not found.' });
      return;
    }

    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      res.status(400).json({ error: 'answers must be an object mapping blank IDs to strings.' });
      return;
    }

    const sanitized: Record<string, string> = {};
    for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
      sanitized[k] = typeof v === 'string' ? v : String(v ?? '');
    }

    const result = gradeFillInTheBlank(q, sanitized);
    const attemptId = store.recordAttempt({
      userId: user.id,
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'fill_in_the_blank',
      isCorrect: result.correct,
      score: result.score,
      maxScore: result.maxScore,
      payload: { answers: sanitized },
      feedback: {
        blankResults: result.blankResults.map((b) => ({ id: b.id, matched: b.matched })),
      },
    });

    const payload: FillBlankGradeResponse = {
      attemptId,
      ...result,
    };
    res.json(payload);
  });

  router.post('/python/harness', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId } = req.body as { questionId?: unknown };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'python_lab') {
      res.status(404).json({ error: 'Python Lab question not found.' });
      return;
    }

    res.json({
      questionId: q.id,
      test_cases: q.test_cases,
    });
  });

  router.post('/python/reveal', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId } = req.body as { questionId?: unknown };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'python_lab') {
      res.status(404).json({ error: 'Python Lab question not found.' });
      return;
    }

    const payload: PythonRevealResponse = {
      questionId: q.id,
      reference_solution: q.reference_solution,
      test_cases: q.test_cases,
      explanation: q.explanation,
    };
    res.json(payload);
  });

  router.post('/python/record', requireCsrf, (req, res) => {
    const user = req.authUser!;
    const { questionId, code, mode, passedCount, totalCount, isCorrect, revealSolution } = req.body as {
      questionId?: unknown;
      code?: unknown;
      mode?: unknown;
      passedCount?: unknown;
      totalCount?: unknown;
      isCorrect?: unknown;
      revealSolution?: unknown;
    };

    const q = resolveVisibleQuestion(contentManager, questionId, user.role);
    if (!q || q.type !== 'python_lab') {
      res.status(404).json({ error: 'Python Lab question not found.' });
      return;
    }

    const normalizedMode = mode === 'self_check' ? 'self_check' : 'pyodide';
    const maxScore = Math.max(1, q.test_cases.length);
    const sanitizedCode = typeof code === 'string' ? code.slice(0, 20000) : '';

    let score: number;
    let correct: boolean;
    if (normalizedMode === 'self_check') {
      correct = Boolean(isCorrect);
      score = correct ? maxScore : 0;
    } else {
      const rawPassed = typeof passedCount === 'number' && Number.isFinite(passedCount) ? passedCount : 0;
      const rawTotal = typeof totalCount === 'number' && Number.isFinite(totalCount) && totalCount > 0 ? totalCount : maxScore;
      score = Math.max(0, Math.min(maxScore, Math.round(rawPassed)));
      correct = rawTotal >= maxScore && score === maxScore && Boolean(isCorrect ?? true);
    }

    const attemptId = store.recordAttempt({
      userId: user.id,
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'python_lab',
      isCorrect: correct,
      score,
      maxScore,
      payload: { code: sanitizedCode, mode: normalizedMode },
      feedback: { mode: normalizedMode, score, maxScore },
    });

    const showModelSolution = correct || Boolean(revealSolution);
    res.json({
      attemptId,
      correct,
      score,
      maxScore,
      mode: normalizedMode,
      referenceSolution: showModelSolution ? q.reference_solution : undefined,
      explanation: showModelSolution ? q.explanation : undefined,
    });
  });

  return router;
}
