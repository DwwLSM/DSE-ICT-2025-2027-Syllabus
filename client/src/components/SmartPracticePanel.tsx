import React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type {
  ScopeProgressStats,
  SmartPracticeScope,
  SmartSelectionPool,
} from '../../../shared/smartPractice.js';
import { extractModuleCode } from '../../../shared/smartPractice.js';
import type {
  Difficulty,
  QuestionSummary,
  QuestionType,
  SyllabusTree,
} from '../../../shared/types';

export interface SmartPracticePanelProps {
  syllabus: SyllabusTree | null;
  allVerifiedQuestions: readonly QuestionSummary[];
  scope: SmartPracticeScope;
  stats: ScopeProgressStats;
  activePool: SmartSelectionPool;
  activeReason: string;
  scopeExpanded: boolean;
  onToggleScopeExpanded: () => void;
  onChangeScope: (next: SmartPracticeScope) => void;
  onDrawNext: () => void;
}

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
    label: 'Empty Scope',
    className: 'chip',
    icon: 'none',
  },
};

export const SmartPracticePanel: React.FC<SmartPracticePanelProps> = ({
  syllabus,
  allVerifiedQuestions,
  scope,
  stats,
  activePool,
  activeReason,
  scopeExpanded,
  onToggleScopeExpanded,
  onChangeScope,
  onDrawNext,
}) => {
  const isAllModules = scope.modules.length === 0;
  const selectedSet = new Set(scope.modules);

  // Count total verified & priority items per module for informative chips
  const moduleCounts = new Map<string, { total: number; priority: number }>();
  for (const q of allVerifiedQuestions) {
    const mod = extractModuleCode(q.syllabus);
    const cur = moduleCounts.get(mod) ?? { total: 0, priority: 0 };
    cur.total += 1;
    if (q.lastOutcome !== 'correct') cur.priority += 1;
    moduleCounts.set(mod, cur);
  }

  const toggleModule = (modCode: string): void => {
    const next = new Set(scope.modules);
    if (next.has(modCode)) {
      next.delete(modCode);
    } else {
      next.add(modCode);
    }
    onChangeScope({ ...scope, modules: Array.from(next).sort() });
  };

  const selectAllModules = (): void => {
    onChangeScope({ ...scope, modules: [] });
  };

  const handleTypeChange = (val: string): void => {
    onChangeScope({
      ...scope,
      types: val ? [val as QuestionType] : undefined,
    });
  };

  const handleDifficultyChange = (val: string): void => {
    onChangeScope({
      ...scope,
      difficulties: val ? [val as Difficulty] : undefined,
    });
  };

  const scopeLabel = isAllModules
    ? `All Modules (${stats.total})`
    : `${scope.modules.join(', ')} (${stats.total})`;

  const badge = POOL_BADGE[activePool];

  return (
    <section className="card smart-scope-card" aria-label="Smart Random Practice Controls">
      <div className="smart-scope-header">
        <div className="stack-xs" style={{ minWidth: 0 }}>
          <div className="row-gap">
            <strong style={{ fontSize: 15 }}>Smart Random Practice</strong>
            <span className="chip chip-accent">{scopeLabel}</span>
            {activePool !== 'empty' && (
              <span className={badge.className} data-smart-pool={activePool}>
                {badge.icon === 'retry' && <RotateCcw size={11} />}
                {badge.icon === 'sparkle' && <Sparkles size={11} />}
                {badge.icon === 'check' && <CheckCircle2 size={11} />}
                {badge.label}
              </span>
            )}
          </div>

          <div className="scope-stats-row" aria-label="Scope progress summary">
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
        </div>

        <div className="row-gap">
          <button
            type="button"
            className="btn btn-sm"
            onClick={onToggleScopeExpanded}
            aria-expanded={scopeExpanded}
          >
            <SlidersHorizontal size={14} />
            Scope
            {scopeExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onDrawNext}
            disabled={stats.total === 0}
          >
            <Shuffle size={14} /> Next Random Question
          </button>
        </div>
      </div>

      <div className="smart-progress-track" aria-hidden="true">
        <div
          className={`smart-progress-fill ${stats.masteryPercent === 100 && stats.total > 0 ? 'full' : ''}`}
          style={{ width: `${stats.masteryPercent}%` }}
        />
      </div>

      {activeReason && (
        <div className="smart-reason-line muted">{activeReason}</div>
      )}

      {scopeExpanded && (
        <div className="smart-scope-drawer">
          <div className="row-between">
            <div className="row-gap">
              <button
                type="button"
                className={`module-chip ${isAllModules ? 'active' : ''}`}
                onClick={selectAllModules}
              >
                <span>All Modules</span>
                <span className="module-chip-count">{allVerifiedQuestions.length}</span>
              </button>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Or pick one or more specific courses below:
              </span>
            </div>

            <div className="row-gap">
              <select
                className="select"
                style={{ width: 135, padding: '5px 8px', fontSize: 13 }}
                aria-label="Smart practice question type filter"
                value={scope.types?.[0] ?? ''}
                onChange={(e) => handleTypeChange(e.target.value)}
              >
                <option value="">All Types</option>
                <option value="mcq">MCQ</option>
                <option value="sql_lab">SQL Lab</option>
                <option value="trace_table">Trace Table</option>
                <option value="short_structured">Structured</option>
              </select>

              <select
                className="select"
                style={{ width: 140, padding: '5px 8px', fontSize: 13 }}
                aria-label="Smart practice difficulty filter"
                value={scope.difficulties?.[0] ?? ''}
                onChange={(e) => handleDifficultyChange(e.target.value)}
              >
                <option value="">All Levels</option>
                <option value="foundation">Foundation</option>
                <option value="dse_standard">DSE Standard</option>
                <option value="challenge">Challenge</option>
              </select>
            </div>
          </div>

          {syllabus && (
            <div className="stack-sm">
              {syllabus.parts.map((part) => (
                <div key={part.code} className="stack-xs">
                  <span className="muted" style={{ fontSize: 11.5, fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {part.code} — {part.name}
                  </span>
                  <div className="module-chip-grid">
                    {part.modules.map((mod) => {
                      const active = selectedSet.has(mod.code);
                      const counts = moduleCounts.get(mod.code) ?? { total: 0, priority: 0 };
                      return (
                        <button
                          key={mod.code}
                          type="button"
                          className={`module-chip ${active ? 'active' : ''}`}
                          aria-pressed={active}
                          onClick={() => toggleModule(mod.code)}
                        >
                          <span className="q-id" style={{ color: 'inherit' }}>
                            {mod.code}
                          </span>
                          <span className="module-chip-name">{mod.name}</span>
                          <span className="module-chip-count" title={`${counts.priority} unseen or to-review out of ${counts.total}`}>
                            {counts.total}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
