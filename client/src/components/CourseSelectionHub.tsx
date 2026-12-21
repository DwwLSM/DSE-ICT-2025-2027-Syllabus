import React, { useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Cpu,
  Database,
  Globe,
  Layers,
  RotateCcw,
  Scale,
  Shuffle,
  Sparkles,
  Star,
  Terminal,
  Workflow,
} from 'lucide-react';
import {
  computeScopeStats,
  extractModuleCode,
  resolveDifficultyTiers,
  resolveExtensionTierCodes,
} from '../../../shared/smartPractice.js';
import type {
  ScopeProgressStats,
  SmartPracticeScope,
  SmartSelectionPool,
} from '../../../shared/smartPractice.js';
import type {
  Difficulty,
  QuestionSummary,
  QuestionType,
  SyllabusTree,
} from '../../../shared/types';

const FALLBACK_ICON_CYCLE = [
  'layers',
  'cpu',
  'globe',
  'workflow',
  'scale',
  'database',
  'terminal',
  'code',
] as const;

function resolveModuleIcon(iconName?: string, fallbackIndex = 0): React.ReactNode {
  const key =
    (iconName ?? '').trim().toLowerCase() ||
    FALLBACK_ICON_CYCLE[fallbackIndex % FALLBACK_ICON_CYCLE.length];
  switch (key) {
    case 'cpu':
      return <Cpu size={16} />;
    case 'globe':
      return <Globe size={16} />;
    case 'workflow':
      return <Workflow size={16} />;
    case 'scale':
      return <Scale size={16} />;
    case 'database':
      return <Database size={16} />;
    case 'terminal':
      return <Terminal size={16} />;
    case 'code':
      return <Code2 size={16} />;
    case 'layers':
    default:
      return <Layers size={16} />;
  }
}

const TYPE_OPTIONS: Array<{ value: '' | QuestionType; label: string }> = [
  { value: '', label: 'All Types' },
  { value: 'mcq', label: 'MCQ' },
  { value: 'fill_in_the_blank', label: 'Fill-in-the-Blank' },
  { value: 'sql_lab', label: 'SQL Lab' },
  { value: 'python_lab', label: 'Python Lab' },
  { value: 'trace_table', label: 'Trace Table' },
  { value: 'short_structured', label: 'Structured' },
];

const POOL_BADGE: Record<
  SmartSelectionPool,
  { label: string; className: string; icon: 'sparkle' | 'retry' | 'check' | 'none' }
> = {
  priority_wrong: {
    label: 'Reviewing Mistake',
    className: 'chip chip-warn',
    icon: 'retry',
  },
  priority_unseen: {
    label: 'New Question',
    className: 'chip chip-accent',
    icon: 'sparkle',
  },
  mastered_review: {
    label: 'All Mastered — Review Mode',
    className: 'chip chip-pass',
    icon: 'check',
  },
  empty: {
    label: 'No Matching Items',
    className: 'chip',
    icon: 'none',
  },
};

function arraysEqualSorted(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((val, i) => val === sb[i]);
}

export interface CourseSelectionHubProps {
  syllabus: SyllabusTree | null;
  allVerifiedQuestions: readonly QuestionSummary[];
  scope: SmartPracticeScope;
  scopeStats: ScopeProgressStats;
  onChangeScope: (next: SmartPracticeScope) => void;
  onStartPractice: (overrideScope?: SmartPracticeScope) => void;
}

export const CourseSelectionHub: React.FC<CourseSelectionHubProps> = ({
  syllabus,
  allVerifiedQuestions,
  scope,
  scopeStats,
  onChangeScope,
  onStartPractice,
}) => {
  const isAllModules = scope.modules.length === 0;
  const selectedSet = useMemo(() => new Set(scope.modules), [scope.modules]);
  const includeExtension = scope.includeExtension === true;

  const difficultyTiers = useMemo(() => resolveDifficultyTiers(syllabus), [syllabus]);
  const coreTiers = useMemo(
    () => difficultyTiers.filter((t) => t.default_included !== false),
    [difficultyTiers],
  );
  const extensionTiers = useMemo(
    () => difficultyTiers.filter((t) => t.default_included === false),
    [difficultyTiers],
  );
  const extensionCodeSet = useMemo(
    () => new Set<Difficulty>(resolveExtensionTierCodes(syllabus)),
    [syllabus],
  );

  const totalExtensionCount = useMemo(
    () => allVerifiedQuestions.filter((q) => extensionCodeSet.has(q.difficulty)).length,
    [allVerifiedQuestions, extensionCodeSet],
  );

  const activeTierQuestions = useMemo(
    () =>
      includeExtension
        ? allVerifiedQuestions
        : allVerifiedQuestions.filter((q) => !extensionCodeSet.has(q.difficulty)),
    [allVerifiedQuestions, includeExtension, extensionCodeSet],
  );

  const allBankStats = useMemo(
    () => computeScopeStats(activeTierQuestions),
    [activeTierQuestions],
  );

  const perModuleStats = useMemo(() => {
    const grouped = new Map<string, QuestionSummary[]>();
    for (const q of activeTierQuestions) {
      const mod = extractModuleCode(q.syllabus);
      const list = grouped.get(mod) ?? [];
      list.push(q);
      grouped.set(mod, list);
    }
    const result = new Map<string, ScopeProgressStats>();
    for (const [mod, list] of grouped.entries()) {
      result.set(mod, computeScopeStats(list));
    }
    return result;
  }, [activeTierQuestions]);

  const toggleModule = (modCode: string): void => {
    const next = new Set(scope.modules);
    if (next.has(modCode)) {
      next.delete(modCode);
    } else {
      next.add(modCode);
    }
    onChangeScope({ ...scope, modules: Array.from(next).sort() });
  };

  const handleToggleExtension = (): void => {
    const nextEnabled = !includeExtension;
    const currentDiff = scope.difficulties?.[0];
    const clearingExtensionFilter =
      !nextEnabled && currentDiff !== undefined && extensionCodeSet.has(currentDiff);
    onChangeScope({
      ...scope,
      includeExtension: nextEnabled,
      difficulties: clearingExtensionFilter ? undefined : scope.difficulties,
    });
  };

  const activeType = scope.types?.[0] ?? '';
  const activeDifficulty = scope.difficulties?.[0] ?? '';
  const visibleDifficultyTiers = includeExtension ? difficultyTiers : coreTiers;

  const scopeTitle = isAllModules
    ? `All Modules (${scopeStats.total} questions)`
    : `${scope.modules.join(', ')} (${scopeStats.total} questions)`;

  const partsSummary = useMemo(() => {
    const tierNote = includeExtension
      ? 'Core + 5** Extension'
      : totalExtensionCount > 0
        ? `Core Syllabus (+${totalExtensionCount} optional 5** Extension)`
        : 'Verified Bank';
    if (!syllabus || syllabus.parts.length === 0) {
      return `${allBankStats.total} verified questions · ${tierNote}`;
    }
    const labels = syllabus.parts.map((p) => `${p.name} (${p.modules.length})`);
    return `${labels.join(' + ')} · ${allBankStats.total} questions (${tierNote})`;
  }, [syllabus, allBankStats.total, includeExtension, totalExtensionCount]);

  let moduleRenderIndex = 0;

  return (
    <div className="stack-md">
      {/* Top Hero / Launch Bar */}
      <section className="card card-pad course-hub-hero" aria-label="Start Smart Practice">
        <div className="row-between" style={{ alignItems: 'flex-start' }}>
          <div className="stack-xs">
            <span className="chip chip-accent" style={{ alignSelf: 'flex-start' }}>
              {syllabus?.title ?? 'Interactive Syllabus'} · Smart Random Practice
            </span>
            <h1 className="course-hub-title">Choose Your Study Scope</h1>
            <p className="muted" style={{ margin: 0, maxWidth: 640 }}>
              Practice across {allBankStats.total} verified questions or tailor your study
              modules below. Unseen and previously missed questions are automatically prioritized
              first.
            </p>
          </div>

          <button
            type="button"
            className="btn btn-primary course-launch-btn"
            disabled={scopeStats.total === 0}
            onClick={() => onStartPractice()}
          >
            <Shuffle size={16} />
            Start Practice
            <ArrowRight size={15} />
          </button>
        </div>

        {/* Active Scope Summary & Progress Strip */}
        <div className="course-hub-summary">
          <div className="row-between">
            <div className="row-gap" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13.5 }}>Selected Scope: {scopeTitle}</strong>
              {includeExtension && extensionTiers.length > 0 && (
                <span className="chip chip-extension">
                  <Star size={11} /> 5** Extension ON
                </span>
              )}
            </div>
            <div className="scope-stats-row" aria-label="Selected scope progress">
              <span className="scope-stat">
                <span className="stat-dot stat-dot-unseen" />
                <strong>{scopeStats.unseen}</strong> unseen
              </span>
              <span className="scope-stat">
                <span className="stat-dot stat-dot-wrong" />
                <strong>{scopeStats.wrong}</strong> to review
              </span>
              <span className="scope-stat">
                <span className="stat-dot stat-dot-correct" />
                <strong>{scopeStats.correct}</strong> mastered ({scopeStats.masteryPercent}%)
              </span>
            </div>
          </div>
          <div className="smart-progress-track" aria-hidden="true">
            <div
              className={`smart-progress-fill ${scopeStats.masteryPercent === 100 && scopeStats.total > 0 ? 'full' : ''}`}
              style={{ width: `${scopeStats.masteryPercent}%` }}
            />
          </div>
        </div>

        {/* Data-Driven Scope Presets + Compact Type, Difficulty & 5** Extension Toggle */}
        <div className="course-filter-rows">
          {syllabus && syllabus.parts.length > 0 && (
            <div className="filter-pill-row">
              <span className="filter-pill-label">Quick Presets</span>
              <div className="filter-pill-group" role="group" aria-label="Quick module scope presets">
                <button
                  type="button"
                  className={`filter-pill ${isAllModules ? 'active' : ''}`}
                  aria-pressed={isAllModules}
                  onClick={() => onChangeScope({ ...scope, modules: [] })}
                >
                  All Modules ({allBankStats.total})
                </button>
                {syllabus.parts.map((part) => {
                  const partModuleCodes = part.modules.map((m) => m.code);
                  const isExactPart = arraysEqualSorted(scope.modules, partModuleCodes);
                  return (
                    <button
                      key={part.code}
                      type="button"
                      className={`filter-pill ${isExactPart ? 'active' : ''}`}
                      aria-pressed={isExactPart}
                      onClick={() =>
                        onChangeScope({ ...scope, modules: [...partModuleCodes].sort() })
                      }
                    >
                      {part.name} Only
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="filter-pill-row">
            <span className="filter-pill-label">Question Type</span>
            <div className="filter-pill-group" role="group" aria-label="Filter by question type">
              {TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`filter-pill ${activeType === opt.value ? 'active' : ''}`}
                  aria-pressed={activeType === opt.value}
                  onClick={() =>
                    onChangeScope({
                      ...scope,
                      types: opt.value ? [opt.value] : undefined,
                    })
                  }
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-pill-row">
            <span className="filter-pill-label">Difficulty</span>
            <div className="filter-pill-group" role="group" aria-label="Filter by difficulty">
              <button
                type="button"
                className={`filter-pill ${activeDifficulty === '' ? 'active' : ''}`}
                aria-pressed={activeDifficulty === ''}
                onClick={() => onChangeScope({ ...scope, difficulties: undefined })}
              >
                {includeExtension ? 'All Levels' : 'All Core Levels'}
              </button>
              {visibleDifficultyTiers.map((tier) => (
                <button
                  key={tier.code}
                  type="button"
                  className={`filter-pill ${activeDifficulty === tier.code ? 'active' : ''}`}
                  aria-pressed={activeDifficulty === tier.code}
                  title={tier.description}
                  onClick={() =>
                    onChangeScope({
                      ...scope,
                      difficulties: [tier.code],
                      includeExtension:
                        extensionCodeSet.has(tier.code) ? true : scope.includeExtension,
                    })
                  }
                >
                  {tier.label}
                </button>
              ))}

              {extensionTiers.length > 0 && totalExtensionCount > 0 && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={includeExtension}
                  className={`ext-toggle-btn ${includeExtension ? 'active' : ''}`}
                  title={extensionTiers.map((t) => t.description).join(' ')}
                  onClick={handleToggleExtension}
                >
                  <Star size={12} />
                  <span>
                    {extensionTiers[0]?.label ?? '5** Extension'} (+{totalExtensionCount})
                  </span>
                  <span className="ext-toggle-state">{includeExtension ? 'ON' : 'OFF'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Featured All Modules Card */}
      <button
        type="button"
        className={`card course-all-card ${isAllModules ? 'selected' : ''}`}
        aria-pressed={isAllModules}
        onClick={() => onChangeScope({ ...scope, modules: [] })}
      >
        <div className="row-between" style={{ width: '100%' }}>
          <div className="row-gap" style={{ gap: 12 }}>
            <span className="course-card-icon">
              <Sparkles size={17} />
            </span>
            <div style={{ textAlign: 'left' }}>
              <div style={{ fontWeight: 650, fontSize: 15 }}>
                All Modules — Complete Question Bank
              </div>
              <div className="muted" style={{ fontSize: 13 }}>
                {partsSummary}
              </div>
            </div>
          </div>

          <div className="row-gap">
            <span className="chip">{allBankStats.unseen} unseen</span>
            {allBankStats.wrong > 0 && (
              <span className="chip chip-warn">{allBankStats.wrong} to review</span>
            )}
            <span className="chip chip-pass">{allBankStats.masteryPercent}% mastered</span>
            {isAllModules && (
              <span className="course-selected-check" aria-label="Selected">
                <Check size={14} />
              </span>
            )}
          </div>
        </div>
      </button>

      {/* Visual Syllabus Module Card Grid (100% Data-Driven from syllabus.yaml) */}
      {syllabus &&
        syllabus.parts.map((part) => (
          <section key={part.code} className="stack-sm">
            <div className="row-between">
              <div>
                <div className="row-gap">
                  <h2 className="section-heading" style={{ marginBottom: 2 }}>
                    {part.code}: {part.name}
                  </h2>
                  {part.default_selected && (
                    <span className="chip chip-accent">Default Scope</span>
                  )}
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  {part.description}
                </p>
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Click one or more modules to build a custom scope
              </span>
            </div>

            <div className="course-card-grid">
              {part.modules.map((mod) => {
                const idxForIcon = moduleRenderIndex++;
                const selected = selectedSet.has(mod.code);
                const st = perModuleStats.get(mod.code) ?? {
                  total: 0,
                  unseen: 0,
                  wrong: 0,
                  correct: 0,
                  priorityPoolSize: 0,
                  masteryPercent: 0,
                };
                const topicList = mod.topics.map((t) => t.name).slice(0, 3).join(' · ');

                return (
                  <button
                    key={mod.code}
                    type="button"
                    className={`card course-card ${selected ? 'selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => toggleModule(mod.code)}
                  >
                    <div className="row-between" style={{ width: '100%' }}>
                      <div className="row-gap">
                        <span className="course-card-icon">
                          {resolveModuleIcon(mod.icon, idxForIcon)}
                        </span>
                        <span className="q-id" style={{ fontSize: 13 }}>
                          {mod.code}
                        </span>
                      </div>
                      <div className="row-gap" style={{ gap: 6 }}>
                        <span className="chip">{st.total} Qs</span>
                        {selected && (
                          <span className="course-selected-check" aria-label="Selected">
                            <Check size={13} />
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="course-card-name">{mod.name}</div>
                    <div className="course-card-topics">{topicList}</div>

                    <div className="course-card-footer">
                      <div className="course-card-stats">
                        <span>{st.unseen} unseen</span>
                        {st.wrong > 0 && (
                          <span style={{ color: 'var(--warn)', fontWeight: 600 }}>
                            {st.wrong} review
                          </span>
                        )}
                        <span style={{ color: 'var(--pass)' }}>{st.correct} mastered</span>
                      </div>
                      <div className="heat-bar-track" style={{ marginTop: 6 }}>
                        <div
                          className={`heat-bar-fill ${st.masteryPercent === 100 && st.total > 0 ? 'full' : ''}`}
                          style={{ width: `${st.masteryPercent}%` }}
                        />
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ))}

      {/* Bottom Launch Reminder */}
      <div className="smart-session-footer">
        <span className="muted" style={{ fontSize: 13.5 }}>
          Ready to practice <strong>{scopeTitle}</strong>?
          {scopeStats.total === 0 && ' Adjust your type or difficulty filter above to match items.'}
        </span>
        <button
          type="button"
          className="btn btn-primary"
          disabled={scopeStats.total === 0}
          onClick={() => onStartPractice()}
        >
          <Shuffle size={15} /> Start Practice <ArrowRight size={15} />
        </button>
      </div>
    </div>
  );
};

export interface FocusedSessionBarProps {
  scope: SmartPracticeScope;
  stats: ScopeProgressStats;
  pool: SmartSelectionPool;
  reason: string;
  sessionNumber: number;
  onChangeCourse: () => void;
  onDrawNext: () => void;
}

export const FocusedSessionBar: React.FC<FocusedSessionBarProps> = ({
  scope,
  stats,
  pool,
  reason,
  sessionNumber,
  onChangeCourse,
  onDrawNext,
}) => {
  const scopeLabel =
    scope.modules.length === 0
      ? `All Modules (${stats.total})`
      : `${scope.modules.join(', ')} (${stats.total})`;
  const badge = POOL_BADGE[pool];

  return (
    <section className="card focus-session-bar" aria-label="Active Smart Practice Session">
      <div className="row-between">
        <div className="row-gap">
          <button type="button" className="btn btn-sm" onClick={onChangeCourse}>
            <ArrowLeft size={14} /> Change Course
          </button>
          <span className="chip chip-accent">{scopeLabel}</span>
          {scope.includeExtension && (
            <span className="chip chip-extension">
              <Star size={11} /> 5** Ext
            </span>
          )}
          <span className="chip">Question #{sessionNumber}</span>
          {pool !== 'empty' && (
            <span className={badge.className} data-smart-pool={pool}>
              {badge.icon === 'retry' && <RotateCcw size={11} />}
              {badge.icon === 'sparkle' && <Sparkles size={11} />}
              {badge.icon === 'check' && <CheckCircle2 size={11} />}
              {badge.label}
            </span>
          )}
        </div>

        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={stats.total === 0}
          onClick={onDrawNext}
        >
          <Shuffle size={14} /> Next Random Question
        </button>
      </div>

      <div className="row-between" style={{ marginTop: 8 }}>
        <div className="scope-stats-row">
          <span className="scope-stat">
            <span className="stat-dot stat-dot-unseen" />
            <strong>{stats.unseen}</strong> unseen
          </span>
          <span className="scope-stat">
            <span className="stat-dot stat-dot-wrong" />
            <strong>{stats.wrong}</strong> to review
          </span>
          <span className="scope-stat">
            <span className="stat-dot stat-dot-correct" />
            <strong>{stats.correct}</strong> mastered ({stats.masteryPercent}%)
          </span>
        </div>
        {reason && <span className="muted" style={{ fontSize: 12.5 }}>{reason}</span>}
      </div>

      <div className="smart-progress-track" style={{ marginTop: 8 }} aria-hidden="true">
        <div
          className={`smart-progress-fill ${stats.masteryPercent === 100 && stats.total > 0 ? 'full' : ''}`}
          style={{ width: `${stats.masteryPercent}%` }}
        />
      </div>
    </section>
  );
};
