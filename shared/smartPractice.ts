/**
 * Smart Random Practice Selector (Shared Inner Core)
 *
 * State Invariants:
 * - Draws strictly from verified questions matching `scope` (`modules`, optional `types`, `difficulties`, and `includeExtension`).
 * - Difficulty tiers declared with `default_included: false` in `syllabus.yaml` (e.g., `extension_5star`) are excluded by default unless `scope.includeExtension === true` or explicitly listed in `scope.difficulties`.
 * - Priority Pool (`lastOutcome === 'wrong'` or `'unseen'`) ALWAYS takes strict precedence over `lastOutcome === 'correct'` items.
 * - Within the Priority Pool, `wrong` items carry gentle extra weight (`wrongWeight`, default 1.6 vs `unseenWeight = 1.0`) so recent mistakes resurface naturally alongside fresh questions.
 * - Never returns `excludeQuestionId` back-to-back whenever at least one other eligible candidate exists in the active pool.
 * - Falls back cleanly to uniform random review of `correct` items (`pool: 'mastered_review'`) once every question in scope has `lastOutcome === 'correct'`.
 *
 * Ownership & Boundaries:
 * - Pure deterministic-capable domain logic (`rng` injectable); zero React, DOM, SQLite, or `localStorage` coupling.
 * - Shared identically by both Static Edition and Full-Stack Edition.
 *
 * Concurrency & Performance:
 * - O(N) single-pass partitioning and weighted draw over the active pool (N <= 1,000+, sub-millisecond).
 *
 * Non-Goals / Anti-Patterns:
 * - Do not mutate input arrays or read `Math.random` directly without going through the injectable `rng`.
 * - Do not leak `draft` questions into randomized student sessions.
 */

import type {
  Difficulty,
  QuestionSummary,
  QuestionType,
  SyllabusDifficultyTier,
  SyllabusTree,
} from './types.js';

export const DEFAULT_FALLBACK_DIFFICULTY_TIERS: readonly SyllabusDifficultyTier[] = [
  {
    code: 'foundation',
    label: 'Foundation',
    description: 'Core syllabus definitions, straightforward recall, and single-step operations.',
    default_included: true,
  },
  {
    code: 'dse_standard',
    label: 'DSE Standard',
    description: 'Authentic HKDSE Paper 1 / Paper 2 standard difficulty and multi-step applications.',
    default_included: true,
  },
  {
    code: 'challenge',
    label: 'Challenge',
    description: 'High-discrimination HKDSE Level 5 / 5* questions integrating multiple concepts.',
    default_included: true,
  },
  {
    code: 'extension_5star',
    label: '5** Extension',
    description: 'Optional stretch questions for 5** aspirants.',
    default_included: false,
  },
];

export interface SmartPracticeScope {
  /** Empty array means ALL modules (entire verified question bank) */
  modules: string[];
  /** Empty or omitted means all question types */
  types?: QuestionType[];
  /** Empty or omitted means all core difficulties (plus extension tiers if `includeExtension` is true) */
  difficulties?: Difficulty[];
  /** Opt-in toggle for syllabus difficulty tiers declared with `default_included: false` (e.g. `extension_5star`) */
  includeExtension?: boolean;
}

export interface ScopeProgressStats {
  total: number;
  unseen: number;
  wrong: number;
  correct: number;
  priorityPoolSize: number;
  masteryPercent: number;
}

export type SmartSelectionPool =
  | 'empty'
  | 'priority_wrong'
  | 'priority_unseen'
  | 'mastered_review';

export interface SmartSelectionResult {
  question: QuestionSummary | null;
  pool: SmartSelectionPool;
  reason: string;
  stats: ScopeProgressStats;
}

export interface SmartSelectionOptions {
  /** Avoid returning this question immediately back-to-back when other candidates exist */
  excludeQuestionId?: string | null;
  /** Relative sampling weight for recently wrong questions (default 1.6) */
  wrongWeight?: number;
  /** Relative sampling weight for unseen questions (default 1.0) */
  unseenWeight?: number;
  /** Optional syllabus tree supplying declarative `difficulty_tiers` */
  syllabus?: SyllabusTree | null;
  /** Injectable PRNG returning [0, 1) for deterministic testing */
  rng?: () => number;
}

export function extractModuleCode(syllabusCode: string): string {
  const dot = syllabusCode.indexOf('.');
  return dot > 0 ? syllabusCode.slice(0, dot) : syllabusCode;
}

/**
 * Returns the declarative difficulty tiers from `syllabus.yaml`, falling back cleanly
 * to the standard 4-tier HKDSE definition for backward compatibility with v1/v2 banks.
 */
export function resolveDifficultyTiers(
  syllabus?: SyllabusTree | null,
): SyllabusDifficultyTier[] {
  if (syllabus && Array.isArray(syllabus.difficulty_tiers) && syllabus.difficulty_tiers.length > 0) {
    return syllabus.difficulty_tiers;
  }
  return [...DEFAULT_FALLBACK_DIFFICULTY_TIERS];
}

export function resolveDefaultIncludedTiers(syllabus?: SyllabusTree | null): Difficulty[] {
  return resolveDifficultyTiers(syllabus)
    .filter((tier) => tier.default_included !== false)
    .map((tier) => tier.code);
}

export function resolveExtensionTierCodes(syllabus?: SyllabusTree | null): Difficulty[] {
  return resolveDifficultyTiers(syllabus)
    .filter((tier) => tier.default_included === false)
    .map((tier) => tier.code);
}

export function isExtensionDifficulty(
  difficulty: Difficulty,
  syllabus?: SyllabusTree | null,
): boolean {
  return resolveExtensionTierCodes(syllabus).includes(difficulty);
}

export function formatDifficultyLabel(
  difficulty: Difficulty,
  syllabus?: SyllabusTree | null,
): string {
  const tier = resolveDifficultyTiers(syllabus).find((t) => t.code === difficulty);
  if (tier) return tier.label;
  if (difficulty === 'extension_5star') return '5** Extension';
  if (difficulty === 'dse_standard') return 'DSE Standard';
  return difficulty.charAt(0).toUpperCase() + difficulty.slice(1).replace(/_/g, ' ');
}

/**
 * Resolves the declarative default practice scope from `syllabus.yaml`.
 * A module is default-selected if `module.default_selected === true`, OR if its
 * parent part declares `default_selected: true` and the module does not explicitly
 * opt out (`default_selected: false`).
 * Always starts with `includeExtension: false` so `default_included: false` tiers
 * (such as `extension_5star`) remain opt-in.
 */
export function resolveDefaultScopeFromSyllabus(
  syllabus: SyllabusTree | null | undefined,
): SmartPracticeScope {
  if (!syllabus || !Array.isArray(syllabus.parts)) {
    return { modules: [], includeExtension: false };
  }

  const allModuleCodes: string[] = [];
  const defaultModuleCodes: string[] = [];

  for (const part of syllabus.parts) {
    const partDefault = part.default_selected === true;
    for (const mod of part.modules) {
      allModuleCodes.push(mod.code);
      const isSelected =
        mod.default_selected === true || (partDefault && mod.default_selected !== false);
      if (isSelected) {
        defaultModuleCodes.push(mod.code);
      }
    }
  }

  if (defaultModuleCodes.length === 0 || defaultModuleCodes.length === allModuleCodes.length) {
    return { modules: [], includeExtension: false };
  }
  return { modules: defaultModuleCodes.sort(), includeExtension: false };
}

export function filterQuestionsBySmartScope(
  questions: readonly QuestionSummary[],
  scope: SmartPracticeScope,
  syllabus?: SyllabusTree | null,
): QuestionSummary[] {
  const moduleSet = scope.modules.length > 0 ? new Set(scope.modules) : null;
  const typeSet = scope.types && scope.types.length > 0 ? new Set(scope.types) : null;
  const diffSet =
    scope.difficulties && scope.difficulties.length > 0 ? new Set(scope.difficulties) : null;
  const extensionSet = new Set<Difficulty>(resolveExtensionTierCodes(syllabus));
  const includeExtension = scope.includeExtension === true;

  return questions.filter((q) => {
    if (q.status !== 'verified') return false;
    if (moduleSet && !moduleSet.has(extractModuleCode(q.syllabus))) return false;
    if (typeSet && !typeSet.has(q.type)) return false;
    if (diffSet) {
      if (!diffSet.has(q.difficulty)) return false;
    } else if (!includeExtension && extensionSet.has(q.difficulty)) {
      return false;
    }
    return true;
  });
}

export function computeScopeStats(scopedQuestions: readonly QuestionSummary[]): ScopeProgressStats {
  let unseen = 0;
  let wrong = 0;
  let correct = 0;

  for (const q of scopedQuestions) {
    if (q.lastOutcome === 'correct') correct += 1;
    else if (q.lastOutcome === 'wrong') wrong += 1;
    else unseen += 1;
  }

  const total = scopedQuestions.length;
  return {
    total,
    unseen,
    wrong,
    correct,
    priorityPoolSize: unseen + wrong,
    masteryPercent: total > 0 ? Math.round((correct / total) * 100) : 0,
  };
}

function clampUnitRandom(rng: () => number): number {
  const raw = rng();
  if (!Number.isFinite(raw) || raw < 0) return 0;
  if (raw >= 1) return 0.9999999999;
  return raw;
}

function pickWeighted(
  candidates: ReadonlyArray<{ item: QuestionSummary; weight: number }>,
  rng: () => number,
): QuestionSummary {
  let totalWeight = 0;
  for (const c of candidates) {
    totalWeight += Math.max(0, c.weight);
  }
  if (totalWeight <= 0) {
    return candidates[0]!.item;
  }

  let cursor = clampUnitRandom(rng) * totalWeight;
  for (const c of candidates) {
    cursor -= Math.max(0, c.weight);
    if (cursor < 0) {
      return c.item;
    }
  }
  return candidates[candidates.length - 1]!.item;
}

export function selectNextSmartQuestion(
  questions: readonly QuestionSummary[],
  scope: SmartPracticeScope,
  options: SmartSelectionOptions = {},
): SmartSelectionResult {
  const scoped = filterQuestionsBySmartScope(questions, scope, options.syllabus);
  const stats = computeScopeStats(scoped);

  if (scoped.length === 0) {
    return {
      question: null,
      pool: 'empty',
      reason: 'No verified questions match the selected modules and filters.',
      stats,
    };
  }

  const rng = options.rng ?? Math.random;
  const excludeId = options.excludeQuestionId ?? null;
  const wrongWeight = options.wrongWeight ?? 1.6;
  const unseenWeight = options.unseenWeight ?? 1.0;

  // 1. Priority Pool: wrong + unseen (strictly prioritized over mastered/correct)
  const priorityItems = scoped.filter((q) => q.lastOutcome !== 'correct');
  if (priorityItems.length > 0) {
    const nonRepeating =
      excludeId && priorityItems.length > 1
        ? priorityItems.filter((q) => q.id !== excludeId)
        : priorityItems;

    const weightedCandidates = nonRepeating.map((item) => ({
      item,
      weight: item.lastOutcome === 'wrong' ? wrongWeight : unseenWeight,
    }));

    const picked = pickWeighted(weightedCandidates, rng);
    const onlyRemainingSame = Boolean(excludeId && picked.id === excludeId && priorityItems.length === 1);

    if (picked.lastOutcome === 'wrong') {
      return {
        question: picked,
        pool: 'priority_wrong',
        reason: onlyRemainingSame
          ? 'Only remaining item to fix in this scope — retrying until mastered.'
          : 'Prioritized from your recently missed questions for targeted review.',
        stats,
      };
    }

    return {
      question: picked,
      pool: 'priority_unseen',
      reason: 'Drawn from unseen questions in your selected scope.',
      stats,
    };
  }

  // 2. Mastered Review Fallback: every item in scope currently has lastOutcome === 'correct'
  const reviewPool =
    excludeId && scoped.length > 1 ? scoped.filter((q) => q.id !== excludeId) : scoped;
  const index = Math.floor(clampUnitRandom(rng) * reviewPool.length);
  const picked = reviewPool[index] ?? reviewPool[0]!;

  return {
    question: picked,
    pool: 'mastered_review',
    reason: 'All items in this scope are mastered — reviewing at random.',
    stats,
  };
}
