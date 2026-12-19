/**
 * Mastery Heatmap & Teacher Class Progress Analytics Routes
 *
 * State Invariants:
 * - Mastery percentages are computed solely over `verified` questions so draft authoring never distorts student or class metrics.
 * - CSV export escapes quotes and neutralizes spreadsheet formula-injection prefixes (`=`, `+`, `-`, `@`).
 *
 * Ownership & Boundaries:
 * - Read-only analytics combining `ContentManager` syllabus tree and `AppStore` attempt aggregates.
 * - Teacher progress and CSV export enforce `requireRole('teacher', 'admin')`.
 *
 * Concurrency & Performance:
 * - Single-pass aggregation per request; fast for typical school class sizes (30–200 students).
 *
 * Non-Goals / Anti-Patterns:
 * - Never expose one student's attempts to another student.
 */

import { Router } from 'express';
import type { MasteryOverviewResponse, TopicMasteryMetric } from '../../shared/types.js';
import type { ContentManager } from '../content/contentManager.js';
import type { AppStore } from '../db/appStore.js';
import { requireAuth, requireRole } from '../security/middleware.js';

function csvSafeCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function createAnalyticsRouter(contentManager: ContentManager, store: AppStore): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/mastery', (req, res) => {
    const user = req.authUser!;
    const snap = contentManager.getSnapshot();
    const verifiedQuestions = snap.questions.filter((q) => q.status === 'verified');
    const stats = store.getUserQuestionStats(user.id);

    const topics: TopicMasteryMetric[] = [];
    let totalAttempted = 0;
    let totalMastered = 0;

    for (const part of snap.syllabus.parts) {
      for (const mod of part.modules) {
        for (const topic of mod.topics) {
          const topicQs = verifiedQuestions.filter((q) => q.syllabus === topic.code);
          let attempted = 0;
          let mastered = 0;
          let ratioSum = 0;

          for (const q of topicQs) {
            const st = stats.get(q.id);
            if (st) {
              attempted += 1;
              ratioSum += st.maxScore > 0 ? st.bestScore / st.maxScore : 0;
              if (st.mastered) mastered += 1;
            }
          }

          totalAttempted += attempted;
          totalMastered += mastered;

          topics.push({
            topicCode: topic.code,
            moduleCode: mod.code,
            totalQuestions: topicQs.length,
            attemptedQuestions: attempted,
            masteredQuestions: mastered,
            averageScoreRatio: attempted > 0 ? Math.round((ratioSum / attempted) * 100) / 100 : 0,
          });
        }
      }
    }

    const totalQuestions = verifiedQuestions.length;
    const payload: MasteryOverviewResponse = {
      syllabus: snap.syllabus,
      topics,
      summary: {
        totalQuestions,
        attemptedQuestions: totalAttempted,
        masteredQuestions: totalMastered,
        overallMasteryPercent:
          totalQuestions > 0 ? Math.round((totalMastered / totalQuestions) * 100) : 0,
      },
    };
    res.json(payload);
  });

  function buildModuleCounts(contentManagerRef: ContentManager): {
    moduleCodes: string[];
    counts: Map<string, number>;
  } {
    const snap = contentManagerRef.getSnapshot();
    const moduleCodes: string[] = [];
    const counts = new Map<string, number>();

    for (const part of snap.syllabus.parts) {
      for (const mod of part.modules) {
        moduleCodes.push(mod.code);
        counts.set(mod.code, 0);
      }
    }

    for (const q of snap.questions) {
      if (q.status !== 'verified') continue;
      const modCode = q.syllabus.split('.')[0] ?? q.syllabus;
      counts.set(modCode, (counts.get(modCode) ?? 0) + 1);
    }

    return { moduleCodes, counts };
  }

  router.get('/teacher/progress', requireRole('teacher', 'admin'), (req, res) => {
    const classCode =
      typeof req.query.classCode === 'string' && req.query.classCode.trim() !== ''
        ? req.query.classCode.trim()
        : null;
    const { moduleCodes, counts } = buildModuleCounts(contentManager);
    const students = store.getTeacherClassProgress(classCode, counts);
    const classes = store.listClasses();

    res.json({
      classes,
      moduleCodes,
      totalVerifiedQuestions: contentManager
        .getSnapshot()
        .questions.filter((q) => q.status === 'verified').length,
      students,
    });
  });

  router.get('/teacher/export.csv', requireRole('teacher', 'admin'), (req, res) => {
    const classCode =
      typeof req.query.classCode === 'string' && req.query.classCode.trim() !== ''
        ? req.query.classCode.trim()
        : null;
    const { moduleCodes, counts } = buildModuleCounts(contentManager);
    const students = store.getTeacherClassProgress(classCode, counts);

    const headers = [
      'Username',
      'Display Name',
      'Class',
      'Total Attempts',
      'Distinct Attempted',
      'Distinct Mastered',
      'Avg Score (%)',
      ...moduleCodes.map((m) => `${m} Mastery (%)`),
      'Last Active (UTC)',
    ];

    const lines = [headers.map(csvSafeCell).join(',')];
    for (const s of students) {
      const row = [
        s.username,
        s.displayName,
        s.classCode ?? 'Unassigned',
        s.totalAttempts,
        s.distinctAttempted,
        s.distinctMastered,
        s.averageScorePercent,
        ...moduleCodes.map((m) => s.moduleMastery[m] ?? 0),
        s.lastActiveAt ?? '',
      ];
      lines.push(row.map(csvSafeCell).join(','));
    }

    const suffix = classCode ? `-${classCode.replace(/[^A-Za-z0-9_-]/g, '')}` : '-all';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hkdse-ict-progress${suffix}.csv"`);
    res.send(lines.join('\r\n'));
  });

  return router;
}
