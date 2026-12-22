import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Compass,
  GraduationCap,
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
  resolveDefaultScopeFromSyllabus,
  resolveDifficultyTiers,
  resolveExtensionTierCodes,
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
import {
  CourseSelectionHub,
  FocusedSessionBar,
} from '../components/CourseSelectionHub';
import { FillInBlankWorkspace } from '../components/FillInBlankWorkspace';
import { MasteryHeatmap } from '../components/MasteryHeatmap';
import { McqWorkspace } from '../components/McqWorkspace';
import { PythonLabWorkspace } from '../components/PythonLabWorkspace';
import { SqlLabWorkspace } from '../components/SqlLabWorkspace';
import { StructuredSelfCheck } from '../components/StructuredSelfCheck';
import { TeacherConsole } from '../components/TeacherConsole';
import { TraceTableStudio } from '../components/TraceTableStudio';
import { PythonVisualizerModal } from '../components/visualizer/PythonVisualizerModal';
import {
  VisualizerProvider,
  useVisualizer,
} from '../components/visualizer/VisualizerContext';

type ActiveTab = 'courses' | 'practice' | 'mastery' | 'teacher' | 'admin';

const SMART_SCOPE_STORAGE_KEY = 'dse-ict-smart-scope-v1';

function loadSavedSmartScope(): SmartPracticeScope | null {
  try {
    const raw = window.localStorage.getItem(SMART_SCOPE_STORAGE_KEY);
    if (!raw) return null;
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
      includeExtension: parsed.includeExtension === true,
    };
  } catch {
    return null;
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
  python_lab: 'Python Lab',
  trace_table: 'Trace Table',
  short_structured: 'Structured',
  fill_in_the_blank: 'Fill Blank',
};

const StudioShellContent: React.FC<StudioShellProps> = ({
  user,
  publicConfig,
  theme,
  onToggleTheme,
  onOpenPrivacy,
  onLogout,
}) => {
  const { request: activeVisualizer, dockMode: visualizerDockMode } = useVisualizer();
  const isVisualizerDocked = activeVisualizer !== null && visualizerDockMode === 'docked';
  const deepLinkedIdRef = useRef<string | null>(readDeepLinkedQuestionId());

  // Default landing tab is Courses (leftmost), unless opening a direct ?q=<id> deep link
  const [tab, setTab] = useState<ActiveTab>(() =>
    deepLinkedIdRef.current ? 'practice' : 'courses',
  );
  const [syllabus, setSyllabus] = useState<SyllabusTree | null>(null);

  // Full verified bank summaries (powers Courses Hub & Smart Random Practice)
  const [allBankQuestions, setAllBankQuestions] = useState<QuestionSummary[]>([]);
  // Filtered catalog questions (powers Practice full-catalog browser)
  const [catalogQuestions, setCatalogQuestions] = useState<QuestionSummary[]>([]);

  // Step 1 (hub) vs Step 2 (focused smart session) inside Courses tab
  const [courseStep, setCourseStep] = useState<'hub' | 'session'>('hub');
  const savedScopeRef = useRef<SmartPracticeScope | null>(loadSavedSmartScope());
  const defaultScopeAppliedRef = useRef<boolean>(savedScopeRef.current !== null);
  const [smartScope, setSmartScope] = useState<SmartPracticeScope>(
    () => savedScopeRef.current ?? { modules: [] },
  );
  const [courseQuestionId, setCourseQuestionId] = useState<string | null>(null);
  const [courseQuestion, setCourseQuestion] = useState<LearnerQuestionDetail | null>(null);
  const [smartPool, setSmartPool] = useState<SmartSelectionPool>('empty');
  const [smartReason, setSmartReason] = useState<string>('');
  const [sessionCount, setSessionCount] = useState<number>(0);

  // Practice tab (full catalog browser) state
  const [catalogSelectedId, setCatalogSelectedId] = useState<string | null>(
    deepLinkedIdRef.current,
  );
  const [catalogQuestion, setCatalogQuestion] = useState<LearnerQuestionDetail | null>(null);
  const [moduleFilter, setModuleFilter] = useState('');
  const [syllabusFilter, setSyllabusFilter] = useState('');
  const [paperFilter, setPaperFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState('');
  const [practiceIncludeExtension, setPracticeIncludeExtension] = useState(false);
  const [masteryFilter, setMasteryFilter] = useState<'all' | 'unseen' | 'wrong' | 'mastered'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [includeDrafts, setIncludeDrafts] = useState(false);

  const { capabilities } = api;
  const isStaff =
    capabilities.supportsTeacherConsole && (user.role === 'teacher' || user.role === 'admin');
  const isAdmin = capabilities.supportsAdminConsole && user.role === 'admin';
  const showSideRails = shouldRenderAdSlots(publicConfig?.ads, user);

  const updateSmartScope = useCallback((next: SmartPracticeScope) => {
    defaultScopeAppliedRef.current = true;
    setSmartScope(next);
    try {
      window.localStorage.setItem(SMART_SCOPE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
  }, []);

  const loadSyllabus = useCallback(async () => {
    try {
      const res = await api.getSyllabus();
      setSyllabus(res.syllabus);
      if (!defaultScopeAppliedRef.current) {
        defaultScopeAppliedRef.current = true;
        setSmartScope(resolveDefaultScopeFromSyllabus(res.syllabus));
      }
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
    const extensionCodes = resolveExtensionTierCodes(syllabus);
    const effectiveIncludeExtension =
      practiceIncludeExtension ||
      (difficultyFilter !== '' && extensionCodes.includes(difficultyFilter as never));
    try {
      const res = await api.listQuestions({
        module: moduleFilter || undefined,
        syllabus: syllabusFilter || undefined,
        paper: paperFilter || undefined,
        type: typeFilter || undefined,
        difficulty: difficultyFilter || undefined,
        q: searchQuery || undefined,
        includeDrafts: isStaff ? includeDrafts : false,
        includeExtension: effectiveIncludeExtension,
      });
      setCatalogQuestions(res.questions);
    } catch {
      setCatalogQuestions([]);
    }
  }, [
    syllabus,
    moduleFilter,
    syllabusFilter,
    paperFilter,
    typeFilter,
    difficultyFilter,
    practiceIncludeExtension,
    searchQuery,
    includeDrafts,
    isStaff,
  ]);

  const allVerifiedQuestions = useMemo(
    () => allBankQuestions.filter((q) => q.status === 'verified'),
    [allBankQuestions],
  );

  const scopedSmartQuestions = useMemo(
    () => filterQuestionsBySmartScope(allVerifiedQuestions, smartScope, syllabus),
    [allVerifiedQuestions, smartScope, syllabus],
  );

  const smartStats = useMemo(
    () => computeScopeStats(scopedSmartQuestions),
    [scopedSmartQuestions],
  );

  const handleStartCoursePractice = useCallback(
    (overrideScope?: SmartPracticeScope) => {
      const activeScope = overrideScope ?? smartScope;
      if (overrideScope) updateSmartScope(overrideScope);
      const result = selectNextSmartQuestion(allVerifiedQuestions, activeScope, {
        excludeQuestionId: null,
        syllabus,
      });
      setSmartPool(result.pool);
      setSmartReason(result.reason);
      setCourseQuestionId(result.question?.id ?? null);
      setSessionCount(result.question ? 1 : 0);
      setCourseStep('session');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [allVerifiedQuestions, smartScope, syllabus, updateSmartScope],
  );

  const handleDrawNextCourseQuestion = useCallback(() => {
    const result = selectNextSmartQuestion(allVerifiedQuestions, smartScope, {
      excludeQuestionId: courseQuestionId,
      syllabus,
    });
    setSmartPool(result.pool);
    setSmartReason(result.reason);
    setCourseQuestionId(result.question?.id ?? null);
    if (result.question) {
      setSessionCount((n) => n + 1);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [allVerifiedQuestions, smartScope, syllabus, courseQuestionId]);

  // Fetch active question detail for Courses Step 2 focused session
  useEffect(() => {
    if (!courseQuestionId) {
      setCourseQuestion(null);
      return;
    }
    let active = true;
    api
      .getQuestionDetail(courseQuestionId)
      .then((res) => {
        if (active) setCourseQuestion(res.question);
      })
      .catch(() => {
        if (active) setCourseQuestion(null);
      });
    return () => {
      active = false;
    };
  }, [courseQuestionId]);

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
    // Do not clobber a deep-linked ?q=<id> selection before catalogQuestions finish loading
    if (catalogQuestions.length === 0) return;
    setCatalogSelectedId((prev) => {
      if (prev && visibleCatalogQuestions.some((q) => q.id === prev)) return prev;
      return visibleCatalogQuestions[0]?.id ?? null;
    });
  }, [catalogQuestions.length, visibleCatalogQuestions]);

  // Fetch active question detail for Practice full-catalog browser
  useEffect(() => {
    if (!catalogSelectedId) {
      setCatalogQuestion(null);
      return;
    }
    let active = true;
    api
      .getQuestionDetail(catalogSelectedId)
      .then((res) => {
        if (active) setCatalogQuestion(res.question);
      })
      .catch(() => {
        if (active) setCatalogQuestion(null);
      });
    return () => {
      active = false;
    };
  }, [catalogSelectedId]);

  useEffect(() => {
    void loadSyllabus();
    void loadAllBankQuestions();
  }, [loadSyllabus, loadAllBankQuestions]);

  useEffect(() => {
    void loadCatalogQuestions();
  }, [loadCatalogQuestions]);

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
    setTab('practice');
  };

  const allModules = syllabus?.parts.flatMap((p) => p.modules) ?? [];
  const difficultyTiers = useMemo(() => resolveDifficultyTiers(syllabus), [syllabus]);
  const hasExtensionTier = useMemo(
    () => difficultyTiers.some((t) => t.default_included === false),
    [difficultyTiers],
  );

  const renderQuestionWorkspace = (question: LearnerQuestionDetail | null): React.ReactNode => {
    if (!question) {
      return (
        <div className="card card-pad muted">
          Select a question to begin practicing.
        </div>
      );
    }
    if (question.type === 'sql_lab') {
      return <SqlLabWorkspace question={question} onProgressUpdated={handleProgressUpdated} />;
    }
    if (question.type === 'python_lab') {
      return <PythonLabWorkspace question={question} onProgressUpdated={handleProgressUpdated} />;
    }
    if (question.type === 'mcq') {
      return <McqWorkspace question={question} onProgressUpdated={handleProgressUpdated} />;
    }
    if (question.type === 'trace_table') {
      return <TraceTableStudio question={question} onProgressUpdated={handleProgressUpdated} />;
    }
    if (question.type === 'fill_in_the_blank') {
      return (
        <FillInBlankWorkspace question={question} onProgressUpdated={handleProgressUpdated} />
      );
    }
    return <StructuredSelfCheck question={question} onProgressUpdated={handleProgressUpdated} />;
  };

  const siteTitle = publicConfig?.site.title ?? 'HKDSE ICT Studio';
  const siteSubtitle = publicConfig?.site.subtitle ?? '2025–2027 Syllabus';
  const siteBrandMark = publicConfig?.site.brandMark ?? 'ICT';

  return (
    <div className={`studio-shell-root ${isVisualizerDocked ? 'has-docked-visualizer' : ''}`}>
      <header className="studio-header">
        <div className="brand">
          <span className="brand-mark">{siteBrandMark}</span>
          <div>
            <span>{siteTitle}</span>
            <span className="brand-sub">{siteSubtitle}</span>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Primary sections">
          <button
            type="button"
            className={`nav-tab ${tab === 'courses' ? 'active' : ''}`}
            onClick={() => setTab('courses')}
          >
            <Compass size={15} /> Courses
          </button>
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
              <span className="role-badge">WASM SQL &amp; Py</span>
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
          {/* Tab 1: Courses (Leftmost, Default) — Step 1 Hub -> Step 2 Focused Random Session */}
          {tab === 'courses' && (
            courseStep === 'hub' ? (
              <CourseSelectionHub
                syllabus={syllabus}
                allVerifiedQuestions={allVerifiedQuestions}
                scope={smartScope}
                scopeStats={smartStats}
                onChangeScope={updateSmartScope}
                onStartPractice={handleStartCoursePractice}
              />
            ) : (
              <div className="stack-md">
                <FocusedSessionBar
                  scope={smartScope}
                  stats={smartStats}
                  pool={smartPool}
                  reason={smartReason}
                  sessionNumber={sessionCount}
                  onChangeCourse={() => setCourseStep('hub')}
                  onDrawNext={handleDrawNextCourseQuestion}
                />

                <section aria-label="Focused Practice Workspace">
                  {renderQuestionWorkspace(courseQuestion)}
                </section>

                {courseQuestion && smartStats.total > 0 && (
                  <div className="smart-session-footer">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setCourseStep('hub')}
                    >
                      <ArrowLeft size={15} /> Change Course / Scope
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleDrawNextCourseQuestion}
                    >
                      <Shuffle size={15} /> Next Random Question
                    </button>
                  </div>
                )}
              </div>
            )
          )}

          {/* Tab 2: Practice (Middle) — Preserved Uncluttered Full-Catalog Workspace */}
          {tab === 'practice' && (
            <div className="practice-layout">
              <aside className="card catalog-panel" aria-label="Question Navigator">
                <div className="catalog-filters">
                  <div className="row-between">
                    <strong style={{ fontSize: 13 }}>All Questions</strong>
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
                      <option value="mcq">MCQ</option>
                      <option value="fill_in_the_blank">Fill-in-the-Blank</option>
                      <option value="sql_lab">SQL Lab</option>
                      <option value="python_lab">Python Lab</option>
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
                      {difficultyTiers.map((tier) => (
                        <option key={tier.code} value={tier.code}>
                          {tier.label}
                        </option>
                      ))}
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

                  {hasExtensionTier && (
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
                        checked={practiceIncludeExtension}
                        onChange={(e) => setPracticeIncludeExtension(e.target.checked)}
                      />
                      Include 5** Extension questions
                    </label>
                  )}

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
                        className={`q-item ${catalogSelectedId === q.id ? 'selected' : ''}`}
                        onClick={() => setCatalogSelectedId(q.id)}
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
                          {q.difficulty === 'extension_5star' && (
                            <span className="chip chip-extension">5** Ext</span>
                          )}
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
                {renderQuestionWorkspace(catalogQuestion)}
              </section>
            </div>
          )}

          {/* Tab 3: Mastery (Right) */}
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
            <span>
              {siteTitle} · {siteSubtitle}
            </span>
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

      <PythonVisualizerModal />
    </div>
  );
};

export const StudioShell: React.FC<StudioShellProps> = (props) => (
  <VisualizerProvider>
    <StudioShellContent {...props} />
  </VisualizerProvider>
);
