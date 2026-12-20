import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  GraduationCap,
  List,
  LogOut,
  Moon,
  RotateCcw,
  Search,
  Settings,
  Shuffle,
  Sun,
} from 'lucide-react';
import {
  computeScopeStats,
  filterQuestionsBySmartScope,
  selectNextSmartQuestion,
} from '../../../shared/smartPractice.js';
import type {
  SmartPracticeScope,
  SmartSelectionPool,
} from '../../../shared/smartPractice.js';
import type {
  AuthUser,
  LearnerQuestionDetail,
  PublicClientConfig,
  QuestionSummary,
  SyllabusTree,
} from '../../../shared/types';
import { AdSlot } from '../ads/AdSlot';
import { shouldRenderAdSlots } from '../ads/visibility';
import { api } from '../api/client';
import { AdminConsole } from '../components/AdminConsole';
import { MasteryHeatmap } from '../components/MasteryHeatmap';
import { McqWorkspace } from '../components/McqWorkspace';
import { SmartPracticePanel } from '../components/SmartPracticePanel';
import { SqlLabWorkspace } from '../components/SqlLabWorkspace';
import { StructuredSelfCheck } from '../components/StructuredSelfCheck';
import { TeacherConsole } from '../components/TeacherConsole';
import { TraceTableStudio } from '../components/TraceTableStudio';

type ActiveTab = 'practice' | 'mastery' | 'teacher' | 'admin';
type PracticeMode = 'smart' | 'browse';

const SMART_SCOPE_STORAGE_KEY = 'dse-ict-smart-scope-v1';

function loadSavedSmartScope(): SmartPracticeScope {
  try {
    const raw = window.localStorage.getItem(SMART_SCOPE_STORAGE_KEY);
    if (!raw) return { modules: [] };
    const parsed = JSON.parse(raw) as Partial<SmartPracticeScope>;
    return {
      modules: Array.isArray(parsed.modules)
        ? parsed.modules.filter((m): m is string => typeof m === 'string')
        : [],
      types: Array.isArray(parsed.types) && parsed.types.length > 0 ? parsed.types : undefined,
      difficulties:
        Array.isArray(parsed.difficulties) && parsed.difficulties.length > 0
          ? parsed.difficulties
          : undefined,
    };
  } catch {
    return { modules: [] };
  }
}

function readDeepLinkedQuestionId(): string | null {
  try {
    const q = new URLSearchParams(window.location.search).get('q');
    return q && q.trim() !== '' ? q.trim() : null;
  } catch {
    return null;
  }
}

export interface StudioShellProps {
  user: AuthUser;
  publicConfig: PublicClientConfig | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onOpenPrivacy: () => void;
  onLogout: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  mcq: 'MCQ',
  sql_lab: 'SQL Lab',
  trace_table: 'Trace Table',
  short_structured: 'Structured',
};

export const StudioShell: React.FC<StudioShellProps> = ({
  user,
  publicConfig,
  theme,
  onToggleTheme,
  onOpenPrivacy,
  onLogout,
}) => {
  const deepLinkedIdRef = useRef<string | null>(readDeepLinkedQuestionId());

  const [tab, setTab] = useState<ActiveTab>('practice');
  const [practiceMode, setPracticeMode] = useState<PracticeMode>(() =>
    deepLinkedIdRef.current ? 'browse' : 'smart',
  );
  const [syllabus, setSyllabus] = useState<SyllabusTree | null>(null);

  // Full unfiltered bank summaries (for Smart Practice scope & live stats)
  const [allBankQuestions, setAllBankQuestions] = useState<QuestionSummary[]>([]);
  // Catalog filtered questions (for Browse Catalog mode)
  const [catalogQuestions, setCatalogQuestions] = useState<QuestionSummary[]>([]);

  const [selectedId, setSelectedId] = useState<string | null>(deepLinkedIdRef.current);
  const [activeQuestion, setActiveQuestion] = useState<LearnerQuestionDetail | null>(null);

  // Smart Practice state
  const [smartScope, setSmartScope] = useState<SmartPracticeScope>(() => loadSavedSmartScope());
  const [scopeExpanded, setScopeExpanded] = useState<boolean>(true);
  const [smartPool, setSmartPool] = useState<SmartSelectionPool>('empty');
  const [smartReason, setSmartReason] = useState<string>('');

  // Browse Catalog filters
  const [moduleFilter, setModuleFilter] = useState('');
  const [syllabusFilter, setSyllabusFilter] = useState('');
  const [paperFilter, setPaperFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState('');
  const [masteryFilter, setMasteryFilter] = useState<'all' | 'unseen' | 'wrong' | 'mastered'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [includeDrafts, setIncludeDrafts] = useState(false);

  const { capabilities } = api;
  const isStaff =
    capabilities.supportsTeacherConsole && (user.role === 'teacher' || user.role === 'admin');
  const isAdmin = capabilities.supportsAdminConsole && user.role === 'admin';
  const showSideRails = shouldRenderAdSlots(publicConfig?.ads, user);

  useEffect(() => {
    try {
      window.localStorage.setItem(SMART_SCOPE_STORAGE_KEY, JSON.stringify(smartScope));
    } catch {
      // ignore storage quota
    }
  }, [smartScope]);

  const loadSyllabus = useCallback(async () => {
    try {
      const res = await api.getSyllabus();
      setSyllabus(res.syllabus);
    } catch {
      // handled silently
    }
  }, []);

  const loadAllBankQuestions = useCallback(async () => {
    try {
      const res = await api.listQuestions({ includeDrafts: false });
      setAllBankQuestions(res.questions);
    } catch {
      setAllBankQuestions([]);
    }
  }, []);

  const loadCatalogQuestions = useCallback(async () => {
    try {
      const res = await api.listQuestions({
        module: moduleFilter || undefined,
        syllabus: syllabusFilter || undefined,
        paper: paperFilter || undefined,
        type: typeFilter || undefined,
        difficulty: difficultyFilter || undefined,
        q: searchQuery || undefined,
        includeDrafts: isStaff ? includeDrafts : false,
      });
      setCatalogQuestions(res.questions);
    } catch {
      setCatalogQuestions([]);
    }
  }, [
    moduleFilter,
    syllabusFilter,
    paperFilter,
    typeFilter,
    difficultyFilter,
    searchQuery,
    includeDrafts,
    isStaff,
  ]);

  const allVerifiedQuestions = useMemo(
    () => allBankQuestions.filter((q) => q.status === 'verified'),
    [allBankQuestions],
  );

  const scopedSmartQuestions = useMemo(
    () => filterQuestionsBySmartScope(allVerifiedQuestions, smartScope),
    [allVerifiedQuestions, smartScope],
  );

  const smartStats = useMemo(
    () => computeScopeStats(scopedSmartQuestions),
    [scopedSmartQuestions],
  );

  const drawSmartQuestion = useCallback(
    (overrideScope?: SmartPracticeScope, excludeCurrent = true) => {
      const targetScope = overrideScope ?? smartScope;
      const result = selectNextSmartQuestion(allVerifiedQuestions, targetScope, {
        excludeQuestionId: excludeCurrent ? selectedId : null,
      });
      setSmartPool(result.pool);
      setSmartReason(result.reason);
      setSelectedId(result.question?.id ?? null);
    },
    [allVerifiedQuestions, smartScope, selectedId],
  );

  const handleScopeChange = (nextScope: SmartPracticeScope): void => {
    setSmartScope(nextScope);
    const result = selectNextSmartQuestion(allVerifiedQuestions, nextScope, {
      excludeQuestionId: null,
    });
    setSmartPool(result.pool);
    setSmartReason(result.reason);
    setSelectedId(result.question?.id ?? null);
  };

  // Auto-draw initial smart question once verified questions load
  useEffect(() => {
    if (practiceMode !== 'smart' || allVerifiedQuestions.length === 0) return;
    const stillInScope =
      selectedId !== null && scopedSmartQuestions.some((q) => q.id === selectedId);
    if (!stillInScope) {
      const result = selectNextSmartQuestion(allVerifiedQuestions, smartScope, {
        excludeQuestionId: null,
      });
      setSmartPool(result.pool);
      setSmartReason(result.reason);
      setSelectedId(result.question?.id ?? null);
    }
  }, [practiceMode, allVerifiedQuestions, scopedSmartQuestions, selectedId, smartScope]);

  const visibleCatalogQuestions = useMemo(() => {
    if (masteryFilter === 'mastered') {
      return catalogQuestions.filter((q) => q.lastOutcome === 'correct');
    }
    if (masteryFilter === 'wrong') {
      return catalogQuestions.filter((q) => q.lastOutcome === 'wrong');
    }
    if (masteryFilter === 'unseen') {
      return catalogQuestions.filter((q) => q.lastOutcome === 'unseen');
    }
    return catalogQuestions;
  }, [catalogQuestions, masteryFilter]);

  useEffect(() => {
    if (practiceMode !== 'browse') return;
    setSelectedId((prev) => {
      if (prev && visibleCatalogQuestions.some((q) => q.id === prev)) return prev;
      return visibleCatalogQuestions[0]?.id ?? null;
    });
  }, [practiceMode, visibleCatalogQuestions]);

  useEffect(() => {
    void loadSyllabus();
    void loadAllBankQuestions();
  }, [loadSyllabus, loadAllBankQuestions]);

  useEffect(() => {
    void loadCatalogQuestions();
  }, [loadCatalogQuestions]);

  useEffect(() => {
    if (!selectedId) {
      setActiveQuestion(null);
      return;
    }
    let active = true;
    api
      .getQuestionDetail(selectedId)
      .then((res) => {
        if (active) setActiveQuestion(res.question);
      })
      .catch(() => {
        if (active) setActiveQuestion(null);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const handleProgressUpdated = useCallback(() => {
    void loadAllBankQuestions();
    void loadCatalogQuestions();
  }, [loadAllBankQuestions, loadCatalogQuestions]);

  const handleJumpToTopic = (topicCode: string): void => {
    setModuleFilter('');
    setSyllabusFilter(topicCode);
    setPaperFilter('');
    setTypeFilter('');
    setDifficultyFilter('');
    setMasteryFilter('all');
    setSearchQuery('');
    setPracticeMode('browse');
    setTab('practice');
  };

  const allModules = syllabus?.parts.flatMap((p) => p.modules) ?? [];

  const renderActiveWorkspace = (): React.ReactNode => {
    if (!activeQuestion) {
      return (
        <div className="card card-pad muted">
          {practiceMode === 'smart'
            ? 'No verified questions match your current scope filters. Adjust the modules or filters above.'
            : 'Select a question from the syllabus catalog to begin practicing.'}
        </div>
      );
    }

    if (activeQuestion.type === 'sql_lab') {
      return (
        <SqlLabWorkspace question={activeQuestion} onProgressUpdated={handleProgressUpdated} />
      );
    }
    if (activeQuestion.type === 'mcq') {
      return <McqWorkspace question={activeQuestion} onProgressUpdated={handleProgressUpdated} />;
    }
    if (activeQuestion.type === 'trace_table') {
      return (
        <TraceTableStudio question={activeQuestion} onProgressUpdated={handleProgressUpdated} />
      );
    }
    return (
      <StructuredSelfCheck question={activeQuestion} onProgressUpdated={handleProgressUpdated} />
    );
  };

  return (
    <div className="studio-shell-root">
      <header className="studio-header">
        <div className="brand">
          <span className="brand-mark">ICT</span>
          <div>
            <span>HKDSE ICT Studio</span>
            <span className="brand-sub">2025–2027 Syllabus</span>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Primary sections">
          <button
            type="button"
            className={`nav-tab ${tab === 'practice' ? 'active' : ''}`}
            onClick={() => setTab('practice')}
          >
            <BookOpen size={15} /> Practice
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === 'mastery' ? 'active' : ''}`}
            onClick={() => setTab('mastery')}
          >
            <BarChart3 size={15} /> Mastery
          </button>
          {isStaff && (
            <button
              type="button"
              className={`nav-tab ${tab === 'teacher' ? 'active' : ''}`}
              onClick={() => setTab('teacher')}
            >
              <GraduationCap size={15} /> Teacher
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              className={`nav-tab ${tab === 'admin' ? 'active' : ''}`}
              onClick={() => setTab('admin')}
            >
              <Settings size={15} /> Admin
            </button>
          )}
        </nav>

        <div className="header-actions">
          {capabilities.supportsAuth ? (
            <div className="user-pill">
              {user.avatarUrl && (
                <img
                  src={user.avatarUrl}
                  alt=""
                  className="user-avatar"
                  referrerPolicy="no-referrer"
                />
              )}
              <span>{user.displayName}</span>
              <span className="role-badge">{user.role}</span>
              {user.isAdFree && <span className="chip chip-pass">Ad-Free</span>}
            </div>
          ) : (
            <div className="user-pill" title="All practice runs locally in your browser">
              <span>Local Study</span>
              <span className="role-badge">WASM SQL</span>
            </div>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            aria-label="Toggle color theme"
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
          {capabilities.supportsAuth && (
            <button
              type="button"
              className="icon-btn"
              onClick={onLogout}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut size={16} />
            </button>
          )}
        </div>
      </header>

      <div className={showSideRails ? 'studio-rail-frame' : 'studio-single-frame'}>
        {showSideRails && publicConfig?.ads && (
          <AdSlot
            placement="left-rail"
            config={publicConfig.ads}
            user={user}
            onOpenPrivacy={onOpenPrivacy}
          />
        )}

        <main className="studio-page">
          {tab === 'practice' && (
            <div className="stack-md">
              <div className="practice-mode-bar">
                <div className="nav-tabs" role="tablist" aria-label="Practice mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={practiceMode === 'smart'}
                    className={`nav-tab ${practiceMode === 'smart' ? 'active' : ''}`}
                    onClick={() => setPracticeMode('smart')}
                  >
                    <Shuffle size={14} /> Smart Practice
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={practiceMode === 'browse'}
                    className={`nav-tab ${practiceMode === 'browse' ? 'active' : ''}`}
                    onClick={() => setPracticeMode('browse')}
                  >
                    <List size={14} /> Browse Catalog ({allVerifiedQuestions.length})
                  </button>
                </div>

                <span className="muted" style={{ fontSize: 13 }}>
                  {practiceMode === 'smart'
                    ? 'Prioritizes unseen & previously missed questions automatically.'
                    : 'Search and jump directly to any question across all 8 modules.'}
                </span>
              </div>

              {practiceMode === 'smart' ? (
                <div className="stack-md">
                  <SmartPracticePanel
                    syllabus={syllabus}
                    allVerifiedQuestions={allVerifiedQuestions}
                    scope={smartScope}
                    stats={smartStats}
                    activePool={smartPool}
                    activeReason={smartReason}
                    scopeExpanded={scopeExpanded}
                    onToggleScopeExpanded={() => setScopeExpanded((v) => !v)}
                    onChangeScope={handleScopeChange}
                    onDrawNext={() => {
                      setScopeExpanded(false);
                      drawSmartQuestion(undefined, true);
                    }}
                  />

                  <section aria-label="Active Practice Workspace">
                    {renderActiveWorkspace()}
                  </section>

                  {activeQuestion && smartStats.total > 0 && (
                    <div className="smart-session-footer">
                      <span className="muted" style={{ fontSize: 13 }}>
                        Done with <code>{activeQuestion.id}</code>? Continue your prioritized queue:
                      </span>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          setScopeExpanded(false);
                          drawSmartQuestion(undefined, true);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                      >
                        <Shuffle size={15} /> Next Random Question
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="practice-layout">
                  <aside className="card catalog-panel" aria-label="Question Navigator">
                    <div className="catalog-filters">
                      <div className="row-between">
                        <strong style={{ fontSize: 13 }}>Question Bank</strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {visibleCatalogQuestions.length} shown
                        </span>
                      </div>

                      <div style={{ position: 'relative' }}>
                        <Search
                          size={14}
                          style={{
                            position: 'absolute',
                            left: 10,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            color: 'var(--ink-muted)',
                          }}
                        />
                        <input
                          className="input"
                          style={{ paddingLeft: 30, paddingTop: 7, paddingBottom: 7 }}
                          placeholder="Search ID, topic, keyword…"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                        />
                      </div>

                      <select
                        className="select"
                        style={{ padding: '6px 9px' }}
                        aria-label="Filter by syllabus module"
                        value={moduleFilter}
                        onChange={(e) => {
                          setModuleFilter(e.target.value);
                          setSyllabusFilter('');
                        }}
                      >
                        <option value="">All Syllabus Modules</option>
                        {allModules.map((m) => (
                          <option key={m.code} value={m.code}>
                            {m.code} — {m.name}
                          </option>
                        ))}
                      </select>

                      <div className="filter-row">
                        <select
                          className="select"
                          style={{ padding: '6px 8px', fontSize: 13 }}
                          aria-label="Filter by question type"
                          value={typeFilter}
                          onChange={(e) => setTypeFilter(e.target.value)}
                        >
                          <option value="">All Types</option>
                          <option value="sql_lab">SQL Lab</option>
                          <option value="mcq">MCQ</option>
                          <option value="trace_table">Trace Table</option>
                          <option value="short_structured">Structured</option>
                        </select>

                        <select
                          className="select"
                          style={{ padding: '6px 8px', fontSize: 13 }}
                          aria-label="Filter by paper"
                          value={paperFilter}
                          onChange={(e) => setPaperFilter(e.target.value)}
                        >
                          <option value="">All Papers</option>
                          <option value="P1A">Paper 1A</option>
                          <option value="P1B">Paper 1B</option>
                          <option value="P2A">Paper 2A</option>
                          <option value="P2B">Paper 2B</option>
                          <option value="P2C">Paper 2C</option>
                        </select>
                      </div>

                      <div className="filter-row">
                        <select
                          className="select"
                          style={{ padding: '6px 8px', fontSize: 13 }}
                          aria-label="Filter by difficulty"
                          value={difficultyFilter}
                          onChange={(e) => setDifficultyFilter(e.target.value)}
                        >
                          <option value="">All Levels</option>
                          <option value="foundation">Foundation</option>
                          <option value="dse_standard">DSE Standard</option>
                          <option value="challenge">Challenge</option>
                        </select>

                        <select
                          className="select"
                          style={{ padding: '6px 8px', fontSize: 13 }}
                          aria-label="Filter by mastery status"
                          value={masteryFilter}
                          onChange={(e) =>
                            setMasteryFilter(
                              e.target.value as 'all' | 'unseen' | 'wrong' | 'mastered',
                            )
                          }
                        >
                          <option value="all">All Progress</option>
                          <option value="unseen">Unseen</option>
                          <option value="wrong">To Review (Wrong)</option>
                          <option value="mastered">Mastered</option>
                        </select>
                      </div>

                      {syllabusFilter && (
                        <div className="row-between">
                          <span className="chip chip-accent">Topic: {syllabusFilter}</span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setSyllabusFilter('')}
                          >
                            Clear
                          </button>
                        </div>
                      )}

                      {isStaff && (
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                            fontSize: 12.5,
                            color: 'var(--ink-secondary)',
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={includeDrafts}
                            onChange={(e) => setIncludeDrafts(e.target.checked)}
                          />
                          Include draft questions (staff preview)
                        </label>
                      )}
                    </div>

                    <div className="catalog-list">
                      {visibleCatalogQuestions.length === 0 ? (
                        <p className="muted" style={{ padding: 12 }}>
                          No questions match the current filters.
                        </p>
                      ) : (
                        visibleCatalogQuestions.map((q) => (
                          <button
                            key={q.id}
                            type="button"
                            className={`q-item ${selectedId === q.id ? 'selected' : ''}`}
                            onClick={() => setSelectedId(q.id)}
                          >
                            <div className="q-item-top">
                              <span className="q-id">{q.id}</span>
                              <div className="row-gap" style={{ gap: 4 }}>
                                {q.lastOutcome === 'correct' && (
                                  <CheckCircle2
                                    size={14}
                                    style={{ color: 'var(--pass)' }}
                                    aria-label="Mastered"
                                  />
                                )}
                                {q.lastOutcome === 'wrong' && (
                                  <RotateCcw
                                    size={13}
                                    style={{ color: 'var(--warn)' }}
                                    aria-label="To review"
                                  />
                                )}
                                <span className="chip">{TYPE_LABELS[q.type] ?? q.type}</span>
                              </div>
                            </div>
                            <div className="q-preview">{q.promptPreview}</div>
                            <div className="chip-row" style={{ marginTop: 6 }}>
                              <span className="chip chip-accent">{q.syllabus}</span>
                              <span className="chip">{q.paper}</span>
                              {q.lastOutcome === 'wrong' && (
                                <span className="chip chip-warn">Review</span>
                              )}
                              {q.status === 'draft' && <span className="chip chip-warn">Draft</span>}
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </aside>

                  <section aria-label="Active Practice Workspace">
                    {renderActiveWorkspace()}
                  </section>
                </div>
              )}
            </div>
          )}

          {tab === 'mastery' && (
            <MasteryHeatmap
              onSelectTopic={handleJumpToTopic}
              onProgressMutated={handleProgressUpdated}
            />
          )}

          {tab === 'teacher' && isStaff && (
            <TeacherConsole includeDrafts={includeDrafts} onToggleDrafts={setIncludeDrafts} />
          )}

          {tab === 'admin' && isAdmin && (
            <AdminConsole
              onContentSynced={() => {
                void loadSyllabus();
                handleProgressUpdated();
              }}
            />
          )}

          <footer className="studio-footer">
            <span>HKDSE ICT (2025–2027) Interactive Learning &amp; SQL Studio</span>
            <button type="button" className="ad-subtle-link" onClick={onOpenPrivacy}>
              About, Privacy Policy &amp; Cookies
            </button>
          </footer>
        </main>

        {showSideRails && publicConfig?.ads && (
          <AdSlot
            placement="right-rail"
            config={publicConfig.ads}
            user={user}
            onOpenPrivacy={onOpenPrivacy}
          />
        )}
      </div>
    </div>
  );
};
