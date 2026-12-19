import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  GraduationCap,
  LogOut,
  Moon,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import type {
  AuthUser,
  LearnerQuestionDetail,
  QuestionSummary,
  SyllabusTree,
} from '../../../shared/types';
import { api } from '../api/client';
import { AdminConsole } from '../components/AdminConsole';
import { MasteryHeatmap } from '../components/MasteryHeatmap';
import { McqWorkspace } from '../components/McqWorkspace';
import { SqlLabWorkspace } from '../components/SqlLabWorkspace';
import { StructuredSelfCheck } from '../components/StructuredSelfCheck';
import { TeacherConsole } from '../components/TeacherConsole';
import { TraceTableStudio } from '../components/TraceTableStudio';

type ActiveTab = 'practice' | 'mastery' | 'teacher' | 'admin';

export interface StudioShellProps {
  user: AuthUser;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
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
  theme,
  onToggleTheme,
  onLogout,
}) => {
  const [tab, setTab] = useState<ActiveTab>('practice');
  const [syllabus, setSyllabus] = useState<SyllabusTree | null>(null);
  const [questions, setQuestions] = useState<QuestionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeQuestion, setActiveQuestion] = useState<LearnerQuestionDetail | null>(null);

  const [moduleFilter, setModuleFilter] = useState('');
  const [syllabusFilter, setSyllabusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [includeDrafts, setIncludeDrafts] = useState(false);

  const isStaff = user.role === 'teacher' || user.role === 'admin';
  const isAdmin = user.role === 'admin';

  const loadSyllabus = useCallback(async () => {
    try {
      const res = await api.getSyllabus();
      setSyllabus(res.syllabus);
    } catch {
      // handled silently
    }
  }, []);

  const loadQuestions = useCallback(async () => {
    try {
      const res = await api.listQuestions({
        module: moduleFilter || undefined,
        syllabus: syllabusFilter || undefined,
        type: typeFilter || undefined,
        difficulty: difficultyFilter || undefined,
        q: searchQuery || undefined,
        includeDrafts: isStaff ? includeDrafts : false,
      });
      setQuestions(res.questions);
      setSelectedId((prev) => {
        if (prev && res.questions.some((q) => q.id === prev)) return prev;
        return res.questions[0]?.id ?? null;
      });
    } catch {
      setQuestions([]);
    }
  }, [moduleFilter, syllabusFilter, typeFilter, difficultyFilter, searchQuery, includeDrafts, isStaff]);

  useEffect(() => {
    void loadSyllabus();
  }, [loadSyllabus]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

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

  const handleJumpToTopic = (topicCode: string): void => {
    setModuleFilter('');
    setSyllabusFilter(topicCode);
    setTypeFilter('');
    setDifficultyFilter('');
    setSearchQuery('');
    setTab('practice');
  };

  const allModules = syllabus?.parts.flatMap((p) => p.modules) ?? [];

  return (
    <div>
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
          <div className="user-pill">
            <span>{user.displayName}</span>
            <span className="role-badge">{user.role}</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            aria-label="Toggle color theme"
          >
            {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onLogout}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      <main className="studio-page">
        {tab === 'practice' && (
          <div className="practice-layout">
            <aside className="card catalog-panel" aria-label="Question Navigator">
              <div className="catalog-filters">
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
                    aria-label="Filter by difficulty"
                    value={difficultyFilter}
                    onChange={(e) => setDifficultyFilter(e.target.value)}
                  >
                    <option value="">All Levels</option>
                    <option value="foundation">Foundation</option>
                    <option value="dse_standard">DSE Standard</option>
                    <option value="challenge">Challenge</option>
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
                {questions.length === 0 ? (
                  <p className="muted" style={{ padding: 12 }}>
                    No questions match the current filters.
                  </p>
                ) : (
                  questions.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      className={`q-item ${selectedId === q.id ? 'selected' : ''}`}
                      onClick={() => setSelectedId(q.id)}
                    >
                      <div className="q-item-top">
                        <span className="q-id">{q.id}</span>
                        <div className="row-gap" style={{ gap: 4 }}>
                          {q.mastered && (
                            <CheckCircle2
                              size={14}
                              style={{ color: 'var(--pass)' }}
                              aria-label="Mastered"
                            />
                          )}
                          <span className="chip">{TYPE_LABELS[q.type] ?? q.type}</span>
                        </div>
                      </div>
                      <div className="q-preview">{q.promptPreview}</div>
                      <div className="chip-row" style={{ marginTop: 6 }}>
                        <span className="chip chip-accent">{q.syllabus}</span>
                        <span className="chip">{q.paper}</span>
                        {q.status === 'draft' && <span className="chip chip-warn">Draft</span>}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </aside>

            <section aria-label="Active Practice Workspace">
              {!activeQuestion ? (
                <div className="card card-pad muted">
                  Select a question from the syllabus catalog to begin practicing.
                </div>
              ) : activeQuestion.type === 'sql_lab' ? (
                <SqlLabWorkspace
                  question={activeQuestion}
                  onProgressUpdated={() => void loadQuestions()}
                />
              ) : activeQuestion.type === 'mcq' ? (
                <McqWorkspace
                  question={activeQuestion}
                  onProgressUpdated={() => void loadQuestions()}
                />
              ) : activeQuestion.type === 'trace_table' ? (
                <TraceTableStudio
                  question={activeQuestion}
                  onProgressUpdated={() => void loadQuestions()}
                />
              ) : (
                <StructuredSelfCheck
                  question={activeQuestion}
                  onProgressUpdated={() => void loadQuestions()}
                />
              )}
            </section>
          </div>
        )}

        {tab === 'mastery' && <MasteryHeatmap onSelectTopic={handleJumpToTopic} />}

        {tab === 'teacher' && isStaff && (
          <TeacherConsole includeDrafts={includeDrafts} onToggleDrafts={setIncludeDrafts} />
        )}

        {tab === 'admin' && isAdmin && (
          <AdminConsole
            onContentSynced={() => {
              void loadSyllabus();
              void loadQuestions();
            }}
          />
        )}
      </main>
    </div>
  );
};
