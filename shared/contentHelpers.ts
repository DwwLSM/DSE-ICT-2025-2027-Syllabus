/**
 * Shared Content Projections, Filtering & Mastery Aggregation (Shared Inner Core)
 *
 * State Invariants:
 * - `toLearnerDetail()` strips answer keys (`answer`, `reference_sql`, `expected_rows`, `marking_scheme`, `sample_answer`) consistently across both full-stack and static modes.
 * - `computeMasteryOverview()` computes coverage strictly over `status: 'verified'` questions so draft items never distort mastery ratios.
 * - `filterQuestionSummaries()` never exposes `draft` questions when `includeDrafts` is false.
 *
 * Ownership & Boundaries:
 * - Pure domain projections shared identically by Express API routes (`server/routes/`) and the static browser runtime (`client/src/runtime/`).
 *
 * Concurrency & Performance:
 * - Linear single-pass filtering and topic aggregation over the question array.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not perform HTTP, SQLite, or localStorage I/O here.
 */

import { isPythonIoTestCase } from './pythonHelpers.js';
import { resolveExtensionTierCodes } from './smartPractice.js';
import type {
  Difficulty,
  LearnerPythonTestCase,
  LearnerQuestionDetail,
  MasteryOverviewResponse,
  Question,
  QuestionProgressSnapshot,
  QuestionSummary,
  SyllabusTree,
  TopicMasteryMetric,
} from './types.js';

export interface QuestionFilterInput {
  module?: string;
  syllabus?: string;
  paper?: string;
  type?: string;
  difficulty?: string;
  q?: string;
  includeDrafts?: boolean;
  /** When false, hides opt-in extension tiers (`default_included: false`, e.g., `extension_5star`) unless `difficulty` explicitly selects them. */
  includeExtension?: boolean;
  syllabusTree?: SyllabusTree | null;
}

export function stripMarkdownPreview(prompt: string): string {
  const firstLine = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return firstLine.length > 130 ? `${firstLine.slice(0, 127)}...` : firstLine;
}

export function toLearnerDetail(q: Question): LearnerQuestionDetail {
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
    case 'fill_in_the_blank':
      return {
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: 'fill_in_the_blank',
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        prompt: q.prompt,
        code: q.code,
        hints: q.hints,
        blanks: q.blanks.map((b) => ({
          id: b.id,
          label: b.label,
          hint: b.hint,
          case_sensitive: b.case_sensitive === true,
          trim_whitespace: b.trim_whitespace !== false,
        })),
      };
    case 'python_lab': {
      const visibleTestCases: LearnerPythonTestCase[] = q.test_cases
        .filter((tc) => !tc.hidden)
        .map((tc): LearnerPythonTestCase =>
          isPythonIoTestCase(tc)
            ? {
                kind: 'io',
                name: tc.name,
                stdin: tc.stdin,
                setup_code: tc.setup_code,
                expected_stdout: tc.expected_stdout,
              }
            : {
                kind: 'function',
                name: tc.name,
                call: tc.call,
                expected_return: tc.expected_return,
              },
        );
      return {
        id: q.id,
        syllabus: q.syllabus,
        paper: q.paper,
        type: 'python_lab',
        difficulty: q.difficulty,
        status: q.status,
        exam_languages: q.exam_languages,
        prompt: q.prompt,
        starter_code: q.starter_code,
        hints: q.hints,
        visibleTestCases,
        hiddenTestCount: q.test_cases.length - visibleTestCases.length,
        totalTestCount: q.test_cases.length,
      };
    }
  }
}

export function filterQuestionSummaries(
  questions: readonly Question[],
  stats: ReadonlyMap<string, QuestionProgressSnapshot>,
  filters: QuestionFilterInput,
): QuestionSummary[] {
  const includeDrafts = Boolean(filters.includeDrafts);
  const moduleFilter = filters.module?.trim() ?? '';
  const syllabusFilter = filters.syllabus?.trim() ?? '';
  const paperFilter = filters.paper?.trim() ?? '';
  const typeFilter = filters.type?.trim() ?? '';
  const difficultyFilter = filters.difficulty?.trim() ?? '';
  const searchFilter = filters.q?.trim().toLowerCase() ?? '';
  const excludeExtension = filters.includeExtension === false && !difficultyFilter;
  const extensionSet = excludeExtension
    ? new Set<Difficulty>(resolveExtensionTierCodes(filters.syllabusTree))
    : null;

  const filtered: QuestionSummary[] = [];
  for (const q of questions) {
    if (q.status === 'draft' && !includeDrafts) continue;
    if (extensionSet && extensionSet.has(q.difficulty)) continue;
    if (moduleFilter && !q.syllabus.startsWith(`${moduleFilter}.`) && q.syllabus !== moduleFilter) {
      continue;
    }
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
      lastOutcome: st ? st.lastOutcome : 'unseen',
      lastAttemptAt: st?.lastAttemptAt ?? null,
    });
  }
  return filtered;
}

export function computeMasteryOverview(
  syllabus: SyllabusTree,
  questions: readonly Question[],
  stats: ReadonlyMap<string, QuestionProgressSnapshot>,
  options: { includeExtension?: boolean } = {},
): MasteryOverviewResponse {
  const includesExtension = options.includeExtension === true;
  const extensionSet = new Set<Difficulty>(resolveExtensionTierCodes(syllabus));
  const allVerified = questions.filter((q) => q.status === 'verified');
  const extensionQuestionCount = allVerified.filter((q) => extensionSet.has(q.difficulty)).length;
  const verifiedQuestions = includesExtension
    ? allVerified
    : allVerified.filter((q) => !extensionSet.has(q.difficulty));
  const topics: TopicMasteryMetric[] = [];
  let totalAttempted = 0;
  let totalMastered = 0;

  for (const part of syllabus.parts) {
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
  return {
    syllabus,
    topics,
    summary: {
      totalQuestions,
      attemptedQuestions: totalAttempted,
      masteredQuestions: totalMastered,
      overallMasteryPercent:
        totalQuestions > 0 ? Math.round((totalMastered / totalQuestions) * 100) : 0,
      includesExtension,
      extensionQuestionCount,
    },
  };
}
