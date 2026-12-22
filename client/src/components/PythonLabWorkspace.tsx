import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bug,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Eye,
  Lightbulb,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Terminal,
  Workflow,
  XCircle,
} from 'lucide-react';
import { isPythonIoTestCase } from '../../../shared/pythonHelpers.js';
import { formatDifficultyLabel } from '../../../shared/smartPractice.js';
import type {
  LearnerPythonTestCase,
  LearnerQuestionDetail,
  PythonGradeResponse,
  PythonRevealResponse,
  PythonRunResponse,
  PythonRuntimeState,
  PythonSelfCheckResponse,
  PythonTestCaseResult,
} from '../../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { useVisualizer } from './visualizer/VisualizerContext';
import type { VisualizerCaseOption } from './visualizer/VisualizerContext';

type PythonQuestionDetail = Extract<LearnerQuestionDetail, { type: 'python_lab' }>;

export interface PythonLabWorkspaceProps {
  question: PythonQuestionDetail;
  onProgressUpdated: () => void;
}

function formatBlockDisplay(raw: string | undefined): React.ReactNode {
  if (raw === undefined || raw === '') {
    return <span className="muted">(empty)</span>;
  }
  return raw.replace(/\n+$/, '');
}

export const PythonLabWorkspace: React.FC<PythonLabWorkspaceProps> = ({
  question,
  onProgressUpdated,
}) => {
  const { openVisualizer, syncExternalCode } = useVisualizer();
  const [code, setCode] = useState(question.starter_code);
  const [hintsShown, setHintsShown] = useState(0);
  const [runtimeState, setRuntimeState] = useState<PythonRuntimeState>(() =>
    api.getPythonRuntimeState(),
  );

  const [running, setRunning] = useState(false);
  const [grading, setGrading] = useState(false);
  const [runOutcome, setRunOutcome] = useState<PythonRunResponse | null>(null);
  const [gradeOutcome, setGradeOutcome] = useState<PythonGradeResponse | null>(null);
  const [revealed, setRevealed] = useState<PythonRevealResponse | null>(null);
  const [selfCheckSaved, setSelfCheckSaved] = useState<PythonSelfCheckResponse | null>(null);
  const [savingSelfCheck, setSavingSelfCheck] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Subscribe to Pyodide runtime status and warm up lazily in the background
  useEffect(() => {
    setRuntimeState(api.getPythonRuntimeState());
    const unsub = api.subscribePythonRuntime((next) => {
      setRuntimeState(next);
    });
    if (api.getPythonRuntimeState().status === 'idle') {
      void api.warmupPythonRuntime();
    }
    return unsub;
  }, []);

  // Reset workspace state cleanly when switching questions
  useEffect(() => {
    setCode(question.starter_code);
    setHintsShown(0);
    setRunOutcome(null);
    setGradeOutcome(null);
    setRevealed(null);
    setSelfCheckSaved(null);
    setErrorMsg(null);
  }, [question.id, question.starter_code]);

  const handleRunVisible = async (): Promise<void> => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await api.runPython(question.id, code);
      setRunOutcome(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run Python code.');
    } finally {
      setRunning(false);
    }
  };

  const handleSubmitGrade = async (revealSolution = false): Promise<void> => {
    setGrading(true);
    setErrorMsg(null);
    try {
      const res = await api.gradePython(question.id, code, revealSolution);
      setGradeOutcome(res);
      if (!res.runtimeUnavailable) {
        setRunOutcome({
          ok: !res.error && !res.timedOut,
          timedOut: res.timedOut,
          stdout: res.stdout,
          error: res.error,
          durationMs: res.durationMs,
          testResults: res.testResults,
        });
        onProgressUpdated();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to grade Python submission.');
    } finally {
      setGrading(false);
    }
  };

  const handleOpenSelfCheck = async (): Promise<void> => {
    setErrorMsg(null);
    try {
      const data = await api.revealPython(question.id);
      setRevealed(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load reference solution.');
    }
  };

  const handleSaveSelfCheck = async (isCorrect: boolean): Promise<void> => {
    setSavingSelfCheck(true);
    setErrorMsg(null);
    try {
      const res = await api.savePythonSelfCheck({
        questionId: question.id,
        code,
        isCorrect,
      });
      setSelfCheckSaved(res);
      onProgressUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save self-check result.');
    } finally {
      setSavingSelfCheck(false);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!running && !grading) {
        void handleRunVisible();
      }
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const nextValue = `${code.slice(0, start)}    ${code.slice(end)}`;
      setCode(nextValue);
      syncExternalCode(question.id, nextValue);
      window.requestAnimationFrame(() => {
        target.selectionStart = start + 4;
        target.selectionEnd = start + 4;
      });
    }
  };

  const visibleVisualizerCases = useMemo<VisualizerCaseOption[]>(
    () =>
      question.visibleTestCases.map((tc: LearnerPythonTestCase) =>
        tc.kind === 'io'
          ? {
              label: tc.name,
              stdin: tc.stdin,
              setupCode: tc.setup_code,
            }
          : {
              label: tc.name,
              callExpr: tc.call,
            },
      ),
    [question.visibleTestCases],
  );

  const handleOpenVisualizer = (selectedCase?: VisualizerCaseOption): void => {
    const activeCase = selectedCase ?? visibleVisualizerCases[0];
    openVisualizer({
      sourceId: question.id,
      title: activeCase ? `${question.id} · ${activeCase.label}` : `${question.id} · Python Lab`,
      code,
      stdin: activeCase?.stdin,
      setupCode: activeCase?.setupCode,
      callExpr: activeCase?.callExpr,
      activeCaseLabel: activeCase?.label,
      availableCases: visibleVisualizerCases,
      onCodeChange: (editedCode: string) => {
        setCode(editedCode);
        setRunOutcome(null);
        setGradeOutcome(null);
      },
    });
  };

  const handleDebugFailedCase = (tc: PythonTestCaseResult): void => {
    if (tc.hidden) return;
    const matchedOption: VisualizerCaseOption =
      tc.kind === 'io'
        ? {
            label: tc.name,
            stdin: tc.stdin,
            setupCode: tc.setupCode,
          }
        : {
            label: tc.name,
            callExpr: tc.call,
          };
    handleOpenVisualizer(matchedOption);
  };

  const isExtension = question.difficulty === 'extension_5star';
  const hasIoVisibleCases = question.visibleTestCases.some((tc) => tc.kind === 'io');
  const activeResults =
    gradeOutcome && !gradeOutcome.runtimeUnavailable
      ? gradeOutcome.testResults
      : runOutcome?.testResults ?? [];
  const activeStdout = gradeOutcome?.stdout || runOutcome?.stdout || '';
  const runtimeUnavailable =
    runtimeState.status === 'unavailable' ||
    Boolean(runOutcome?.runtimeUnavailable) ||
    Boolean(gradeOutcome?.runtimeUnavailable);

  return (
    <div className="card card-pad stack-md">
      {/* Header metadata & live Pyodide status */}
      <div className="row-between">
        <div className="chip-row">
          <span className="chip chip-accent">{question.syllabus}</span>
          <span className="chip">{question.paper}</span>
          <span className={`chip ${isExtension ? 'chip-extension' : ''}`}>
            {formatDifficultyLabel(question.difficulty)}
          </span>
          <span className="chip">
            <Code2 size={11} /> Python 3 Lab
          </span>
          {question.status === 'draft' && <span className="chip chip-warn">Draft Preview</span>}
        </div>
        <div className="row-gap">
          <span
            className={`py-runtime-pill status-${runtimeState.status}`}
            title={runtimeState.error ?? 'Client-side Python 3 runtime (Pyodide WebAssembly)'}
          >
            {runtimeState.status === 'loading' && <Loader2 size={12} className="spin-icon" />}
            {runtimeState.status === 'ready' && <span className="py-dot ready" />}
            {runtimeState.status === 'idle' && <span className="py-dot idle" />}
            {runtimeState.status === 'unavailable' && <span className="py-dot offline" />}
            {runtimeState.status === 'ready'
              ? 'Python 3 Ready'
              : runtimeState.status === 'loading'
                ? 'Loading Python 3…'
                : runtimeState.status === 'unavailable'
                  ? 'Self-Check Mode (Offline)'
                  : 'Python 3 Standby'}
          </span>
          <span className="q-id">{question.id}</span>
        </div>
      </div>

      <MarkdownView content={question.prompt} />

      {/* Progressive Hints */}
      {question.hints && question.hints.length > 0 && (
        <div className="stack-sm">
          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setHintsShown((n) => Math.min(question.hints?.length ?? 0, n + 1))
              }
              disabled={hintsShown >= question.hints.length}
            >
              <Lightbulb size={14} />
              {hintsShown === 0
                ? 'Show Hint'
                : hintsShown < question.hints.length
                  ? `Show Next Hint (${hintsShown}/${question.hints.length})`
                  : 'All Hints Shown'}
            </button>
          </div>
          {hintsShown > 0 && (
            <div className="banner banner-warn stack-sm">
              {question.hints.slice(0, hintsShown).map((hint, idx) => (
                <div key={idx}>
                  <strong>Hint {idx + 1}:</strong> <MarkdownView content={hint} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Offline / Runtime Unavailable Escape Hatch Banner */}
      {runtimeUnavailable && (
        <div className="banner banner-warn">
          <div className="row-between">
            <div className="banner-title">
              <AlertCircle size={16} /> In-browser Python runtime is unavailable right now
            </div>
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void api.warmupPythonRuntime()}
              >
                <RefreshCw size={13} /> Retry Python
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleOpenSelfCheck()}
              >
                <ClipboardCheck size={13} /> Open Self-Check
              </button>
            </div>
          </div>
          <p className="banner-detail" style={{ marginBottom: 0 }}>
            {runtimeState.error ??
              'Pyodide could not be loaded (offline or blocked CDN). You can still write your code below and use Self-Check mode to compare against the reference solution and test cases.'}
          </p>
        </div>
      )}

      {/* Python Code Editor */}
      <div className="stack-xs">
        <div className="row-between">
          <label
            className="field-label"
            htmlFor={`py-editor-${question.id}`}
            style={{ marginBottom: 0 }}
          >
            Python 3 Solution
          </label>
          <div className="row-gap">
            <button
              type="button"
              className="btn btn-sm viz-launch-btn"
              onClick={() => handleOpenVisualizer()}
              title="Step through your Python code line-by-line with live variables, heap objects, and I/O"
            >
              <Workflow size={13} /> Visualize
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setCode(question.starter_code);
                syncExternalCode(question.id, question.starter_code);
                setRunOutcome(null);
                setGradeOutcome(null);
              }}
            >
              <RotateCcw size={13} /> Reset Starter Code
            </button>
          </div>
        </div>
        <textarea
          id={`py-editor-${question.id}`}
          className="textarea py-code-editor"
          rows={11}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            syncExternalCode(question.id, e.target.value);
          }}
          onKeyDown={handleEditorKeyDown}
        />
      </div>

      {/* Visible Test Cases Specification (Adapts to Function vs I/O & Globals Mode) */}
      <div className="stack-xs">
        <div className="row-between">
          <strong style={{ fontSize: 13 }}>
            Public Test Cases ({question.visibleTestCases.length})
          </strong>
          {question.hiddenTestCount > 0 && (
            <span
              className="muted"
              style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Lock size={12} /> +{question.hiddenTestCount} hidden test case(s) checked on Submit
            </span>
          )}
        </div>

        {!hasIoVisibleCases ? (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Call</th>
                  <th>Expected Return</th>
                </tr>
              </thead>
              <tbody>
                {question.visibleTestCases.map((tc, idx) =>
                  tc.kind === 'function' ? (
                    <tr key={idx}>
                      <td>{tc.name}</td>
                      <td>
                        <code>{tc.call}</code>
                      </td>
                      <td>
                        <code>{tc.expected_return}</code>
                      </td>
                    </tr>
                  ) : null,
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-io-preview-list">
            {question.visibleTestCases.map((tc, idx) =>
              tc.kind === 'io' ? (
                <div key={idx} className="py-io-card">
                  <div className="py-io-card-title">{tc.name}</div>
                  <div className="py-io-grid">
                    {tc.setup_code && (
                      <div className="py-io-col">
                        <div className="py-io-field-label">Pre-defined Globals</div>
                        <pre className="py-io-block">
                          <code>{formatBlockDisplay(tc.setup_code)}</code>
                        </pre>
                      </div>
                    )}
                    {tc.stdin !== undefined && (
                      <div className="py-io-col">
                        <div className="py-io-field-label">Input (stdin)</div>
                        <pre className="py-io-block">
                          <code>{formatBlockDisplay(tc.stdin)}</code>
                        </pre>
                      </div>
                    )}
                    <div className="py-io-col">
                      <div className="py-io-field-label">Expected Output</div>
                      <pre className="py-io-block">
                        <code>{formatBlockDisplay(tc.expected_stdout)}</code>
                      </pre>
                    </div>
                  </div>
                </div>
              ) : (
                <div key={idx} className="py-io-card">
                  <div className="py-io-card-title">{tc.name}</div>
                  <div className="py-io-grid">
                    <div className="py-io-col">
                      <div className="py-io-field-label">Call</div>
                      <pre className="py-io-block">
                        <code>{tc.call}</code>
                      </pre>
                    </div>
                    <div className="py-io-col">
                      <div className="py-io-field-label">Expected Return</div>
                      <pre className="py-io-block">
                        <code>{tc.expected_return}</code>
                      </pre>
                    </div>
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </div>

      {/* Action Bar */}
      <div className="row-between">
        <span className="muted" style={{ fontSize: 12.5 }}>
          Shortcut: <code>Ctrl/Cmd + Enter</code> runs public tests · <code>Tab</code> indents 4
          spaces.
        </span>
        <div className="row-gap">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleOpenSelfCheck()}
            disabled={running || grading}
          >
            <Eye size={14} /> {revealed ? 'Solution Shown' : 'Self-Check / Solution'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleRunVisible()}
            disabled={running || grading}
          >
            <Play size={14} /> {running ? 'Running…' : 'Run Public Tests'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSubmitGrade(false)}
            disabled={running || grading}
          >
            <Send size={14} /> {grading ? 'Grading…' : 'Submit & Grade'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="banner banner-fail">
          <div className="banner-title">
            <AlertCircle size={16} /> {errorMsg}
          </div>
        </div>
      )}

      {/* Grade Summary Banner */}
      {gradeOutcome && !gradeOutcome.runtimeUnavailable && (
        <div className={`banner ${gradeOutcome.correct ? 'banner-pass' : 'banner-fail'}`}>
          <div className="row-between">
            <div className="banner-title">
              {gradeOutcome.correct ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
              {gradeOutcome.correct
                ? `Passed — All ${gradeOutcome.maxScore}/${gradeOutcome.maxScore} test cases matched (${gradeOutcome.durationMs} ms)`
                : gradeOutcome.timedOut
                  ? 'Execution Timed Out (3s limit)'
                  : `${gradeOutcome.score} / ${gradeOutcome.maxScore} test cases passed`}
            </div>
            {!gradeOutcome.correct && !gradeOutcome.referenceSolution && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleSubmitGrade(true)}
              >
                <Eye size={14} /> Reveal Reference Solution
              </button>
            )}
          </div>

          {gradeOutcome.error && <pre className="py-error-box">{gradeOutcome.error}</pre>}

          {gradeOutcome.explanation && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
              <strong style={{ fontSize: 13 }}>Explanation</strong>
              <MarkdownView content={gradeOutcome.explanation} />
            </div>
          )}

          {gradeOutcome.referenceSolution && (
            <div style={{ marginTop: 10 }}>
              <strong style={{ fontSize: 13 }}>Reference Python Solution</strong>
              <pre className="trace-code-box" style={{ marginTop: 6 }}>
                <code>{gradeOutcome.referenceSolution.trimEnd()}</code>
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Run-only syntax/timeout error banner */}
      {runOutcome && !gradeOutcome && !runOutcome.ok && !runOutcome.runtimeUnavailable && (
        <div className="banner banner-fail">
          <div className="banner-title">
            <AlertCircle size={16} />
            {runOutcome.timedOut ? 'Execution Timed Out (3s limit)' : 'Python Runtime Error'}
          </div>
          {runOutcome.error && <pre className="py-error-box">{runOutcome.error}</pre>}
        </div>
      )}

      {/* Captured top-level stdout (function-mode debug prints) */}
      {activeStdout && (
        <div className="stack-xs">
          <div className="row-gap" style={{ fontSize: 13, fontWeight: 600 }}>
            <Terminal size={14} /> Console Output (stdout)
          </div>
          <pre className="trace-code-box">{activeStdout}</pre>
        </div>
      )}

      {/* Per-Test Results List */}
      {activeResults.length > 0 && (
        <div className="stack-xs">
          <div className="row-between">
            <strong style={{ fontSize: 13.5 }}>
              Test Case Results ({activeResults.filter((r) => r.passed).length}/
              {activeResults.length} passed)
            </strong>
            <span className="muted" style={{ fontSize: 12 }}>
              {gradeOutcome
                ? `${gradeOutcome.durationMs} ms`
                : runOutcome
                  ? `${runOutcome.durationMs} ms`
                  : ''}
            </span>
          </div>
          <div className="py-test-list">
            {activeResults.map((tc, idx) => (
              <div
                key={`${tc.name}-${idx}`}
                className={`py-test-row ${tc.passed ? 'pass' : 'fail'}`}
              >
                <div className="row-between">
                  <div className="row-gap">
                    {tc.passed ? (
                      <CheckCircle2 size={16} style={{ color: 'var(--pass)' }} />
                    ) : (
                      <XCircle size={16} style={{ color: 'var(--fail)' }} />
                    )}
                    <strong style={{ fontSize: 13 }}>
                      {tc.hidden ? `Hidden Test: ${tc.name}` : tc.name}
                    </strong>
                    {tc.hidden && <span className="chip">Hidden</span>}
                  </div>
                  <div className="row-gap">
                    {!tc.hidden && !tc.passed && (
                      <button
                        type="button"
                        className="btn btn-sm viz-debug-btn"
                        onClick={() => handleDebugFailedCase(tc)}
                        title="Open interactive step-by-step visualizer with this failing test case"
                      >
                        <Bug size={13} /> Debug Failed Case
                      </button>
                    )}
                    <span className={`chip ${tc.passed ? 'chip-pass' : 'chip-warn'}`}>
                      {tc.passed ? 'PASS' : 'FAIL'}
                    </span>
                  </div>
                </div>

                {/* Visible I/O & Globals Test Result Details */}
                {!tc.hidden && tc.kind === 'io' && (
                  <div className="py-io-result-body">
                    {(tc.setupCode || tc.stdin !== undefined) && (
                      <div className="py-io-grid">
                        {tc.setupCode && (
                          <div className="py-io-col">
                            <div className="py-io-field-label">Pre-defined Globals</div>
                            <pre className="py-io-block">
                              <code>{formatBlockDisplay(tc.setupCode)}</code>
                            </pre>
                          </div>
                        )}
                        {tc.stdin !== undefined && (
                          <div className="py-io-col">
                            <div className="py-io-field-label">Input (stdin)</div>
                            <pre className="py-io-block">
                              <code>{formatBlockDisplay(tc.stdin)}</code>
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                    <div className="py-io-diff-grid">
                      <div className="py-io-col">
                        <div className="py-io-field-label">Expected Output</div>
                        <pre className="py-io-block">
                          <code>{formatBlockDisplay(tc.expectedStdout)}</code>
                        </pre>
                      </div>
                      <div className="py-io-col">
                        <div className="py-io-field-label">Actual Output</div>
                        <pre
                          className={`py-io-block ${tc.passed ? 'io-actual-pass' : 'io-actual-fail'}`}
                        >
                          <code>{formatBlockDisplay(tc.actualStdout)}</code>
                        </pre>
                      </div>
                    </div>
                  </div>
                )}

                {/* Visible Function-Mode Test Result Details */}
                {!tc.hidden && tc.kind !== 'io' && tc.call && (
                  <div className="py-test-detail">
                    <div>
                      <span className="muted">Call:</span> <code>{tc.call}</code>
                    </div>
                    <div>
                      <span className="muted">Expected:</span> <code>{tc.expectedRepr}</code>
                      {tc.actualRepr !== undefined && (
                        <>
                          {' '}
                          · <span className="muted">Got:</span> <code>{tc.actualRepr}</code>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {tc.error && <div className="py-test-error">{tc.error}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Self-Check & Reference Solution Fallback Drawer */}
      {revealed && (
        <div className="card card-pad stack-md py-selfcheck-card">
          <div className="row-between">
            <strong style={{ fontSize: 14.5 }}>Self-Check &amp; Reference Solution</strong>
            <span className="chip">All {revealed.test_cases.length} Test Cases</span>
          </div>

          <div className="stack-xs">
            <strong style={{ fontSize: 13 }}>Reference Solution</strong>
            <pre className="trace-code-box">
              <code>{revealed.reference_solution.trimEnd()}</code>
            </pre>
          </div>

          <div className="stack-xs">
            <strong style={{ fontSize: 13 }}>Complete Test Suite (Including Hidden Cases)</strong>
            {revealed.test_cases.some((tc) => isPythonIoTestCase(tc)) ? (
              <div className="py-io-preview-list">
                {revealed.test_cases.map((tc, idx) =>
                  isPythonIoTestCase(tc) ? (
                    <div key={idx} className="py-io-card">
                      <div className="row-between">
                        <span className="py-io-card-title">{tc.name}</span>
                        <span className="chip">{tc.hidden ? 'Hidden' : 'Public'}</span>
                      </div>
                      <div className="py-io-grid">
                        {tc.setup_code && (
                          <div className="py-io-col">
                            <div className="py-io-field-label">Pre-defined Globals</div>
                            <pre className="py-io-block">
                              <code>{formatBlockDisplay(tc.setup_code)}</code>
                            </pre>
                          </div>
                        )}
                        {tc.stdin !== undefined && (
                          <div className="py-io-col">
                            <div className="py-io-field-label">Input (stdin)</div>
                            <pre className="py-io-block">
                              <code>{formatBlockDisplay(tc.stdin)}</code>
                            </pre>
                          </div>
                        )}
                        <div className="py-io-col">
                          <div className="py-io-field-label">Expected Output</div>
                          <pre className="py-io-block">
                            <code>{formatBlockDisplay(tc.expected_stdout)}</code>
                          </pre>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div key={idx} className="py-io-card">
                      <div className="row-between">
                        <span className="py-io-card-title">{tc.name}</span>
                        <span className="chip">{tc.hidden ? 'Hidden' : 'Public'}</span>
                      </div>
                      <div className="py-io-grid">
                        <div className="py-io-col">
                          <div className="py-io-field-label">Call</div>
                          <pre className="py-io-block">
                            <code>{tc.call}</code>
                          </pre>
                        </div>
                        <div className="py-io-col">
                          <div className="py-io-field-label">Expected Return</div>
                          <pre className="py-io-block">
                            <code>{tc.expected_return}</code>
                          </pre>
                        </div>
                      </div>
                    </div>
                  ),
                )}
              </div>
            ) : (
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Case</th>
                      <th>Call</th>
                      <th>Expected Return</th>
                      <th>Scope</th>
                    </tr>
                  </thead>
                  <tbody>
                    {revealed.test_cases.map((tc, idx) =>
                      !isPythonIoTestCase(tc) ? (
                        <tr key={idx}>
                          <td>{tc.name}</td>
                          <td>
                            <code>{tc.call}</code>
                          </td>
                          <td>
                            <code>{tc.expected_return}</code>
                          </td>
                          <td>{tc.hidden ? 'Hidden' : 'Public'}</td>
                        </tr>
                      ) : null,
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="stack-xs">
            <strong style={{ fontSize: 13 }}>Explanation</strong>
            <MarkdownView content={revealed.explanation} />
          </div>

          <div
            className="row-between"
            style={{ paddingTop: 8, borderTop: '1px solid var(--border)' }}
          >
            <span className="muted" style={{ fontSize: 13 }}>
              Compare your logic against the reference solution and record your progress:
            </span>
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-sm"
                disabled={savingSelfCheck}
                onClick={() => void handleSaveSelfCheck(false)}
              >
                Needs More Practice
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={savingSelfCheck}
                onClick={() => void handleSaveSelfCheck(true)}
              >
                <CheckCircle2 size={14} /> Mark as Solved
              </button>
            </div>
          </div>

          {selfCheckSaved && (
            <div className={`banner ${selfCheckSaved.isCorrect ? 'banner-pass' : 'banner-warn'}`}>
              <div className="banner-title">
                {selfCheckSaved.isCorrect ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                {selfCheckSaved.isCorrect
                  ? 'Self-check saved as Solved — Mastery updated.'
                  : 'Saved for targeted review — this question will resurface in Smart Practice.'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
