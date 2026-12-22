/**
 * Native Interactive Python Execution Visualizer Studio (Improved `OPT_MENTOR` Integration)
 *
 * State Invariants:
 * - Renders inside a draggable & resizable floating window on desktop, with one-click toggle to a right-docked split pane, and automatically adapts into a full-screen drawer on narrow/mobile viewports (< 960px).
 * - Never leaks `hidden: true` test cases or unrevealed solutions: operates exclusively on the learner-visible code and inputs supplied in `VisualizerLaunchRequest`.
 * - Enforces keyboard shortcut safety (`←`/`→` step, `Space` play/pause, `Esc` close) while never hijacking focus inside code/input editors.
 * - Supports two-way editor sync (`Apply Back to Editor`) when launched from `PythonLabWorkspace`.
 *
 * Ownership & Boundaries:
 * - Orchestrates tracing via `api.tracePython(...)`, playback timers, code/input editing, and delegates memory rendering to the language-agnostic `MemoryCanvas`.
 *
 * Concurrency & Performance:
 * - Cancels stale trace responses via an incrementing run counter; cleans up playback intervals and window pointer listeners cleanly on unmount.
 *
 * Non-Goals / Anti-Patterns:
 * - Never sends student Python code to a backend server; all tracing runs inside the client-side Pyodide Web Worker.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  Columns2,
  CornerUpLeft,
  Loader2,
  Maximize2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import { DEFAULT_MAX_TRACE_STEPS } from '../../../../shared/executionTrace.js';
import type { ExecutionTrace } from '../../../../shared/executionTrace.js';
import type { PythonRuntimeState } from '../../../../shared/types';
import { api } from '../../api/client';
import { MemoryCanvas } from './MemoryCanvas';
import { useVisualizer } from './VisualizerContext';

type PlaybackSpeed = 0.5 | 1 | 2;

const SPEED_INTERVAL_MS: Record<PlaybackSpeed, number> = {
  0.5: 1100,
  1: 550,
  2: 260,
};

const PY_KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
]);

const PY_BUILTINS = new Set([
  'abs',
  'all',
  'any',
  'bool',
  'chr',
  'dict',
  'enumerate',
  'float',
  'input',
  'int',
  'len',
  'list',
  'max',
  'min',
  'ord',
  'print',
  'range',
  'reversed',
  'round',
  'set',
  'sorted',
  'str',
  'sum',
  'tuple',
  'type',
  'zip',
]);

/** Lightweight zero-dependency Python line syntax highlighter */
function highlightPythonLine(line: string): React.ReactNode {
  if (!line) return '\u00A0';
  const tokens: React.ReactNode[] = [];
  const regex = /(#.*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(line.slice(lastIndex, match.index));
    }
    const [full, comment, str, num, ident] = match;
    if (comment) {
      tokens.push(
        <span key={keyIdx++} className="viz-tok-cmt">
          {comment}
        </span>,
      );
    } else if (str) {
      tokens.push(
        <span key={keyIdx++} className="viz-tok-str">
          {str}
        </span>,
      );
    } else if (num) {
      tokens.push(
        <span key={keyIdx++} className="viz-tok-num">
          {num}
        </span>,
      );
    } else if (ident) {
      if (PY_KEYWORDS.has(ident)) {
        tokens.push(
          <span key={keyIdx++} className="viz-tok-kw">
            {ident}
          </span>,
        );
      } else if (PY_BUILTINS.has(ident)) {
        tokens.push(
          <span key={keyIdx++} className="viz-tok-bi">
            {ident}
          </span>,
        );
      } else {
        tokens.push(full);
      }
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    tokens.push(line.slice(lastIndex));
  }
  return tokens;
}

interface FloatingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function computeInitialFloatingBox(): FloatingBox {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const w = Math.min(1120, Math.max(760, Math.round(vw * 0.88)));
  const h = Math.min(720, Math.max(520, Math.round(vh * 0.84)));
  const x = Math.max(16, Math.round((vw - w) / 2));
  const y = Math.max(18, Math.round((vh - h) / 2));
  return { x, y, w, h };
}

export const PythonVisualizerModal: React.FC = () => {
  const { request, dockMode, closeVisualizer, toggleDockMode } = useVisualizer();

  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 960 : false,
  );
  const [box, setBox] = useState<FloatingBox>(() => computeInitialFloatingBox());
  const [dockWidth, setDockWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.min(680, Math.max(460, Math.round(window.innerWidth * 0.46))) : 560,
  );

  // Editable session state
  const [draftCode, setDraftCode] = useState('');
  const [draftStdin, setDraftStdin] = useState('');
  const [draftSetup, setDraftSetup] = useState('');
  const [draftCall, setDraftCall] = useState('');
  const [selectedCaseLabel, setSelectedCaseLabel] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [appliedFlash, setAppliedFlash] = useState(false);

  // Trace execution & playback state
  const [runtimeState, setRuntimeState] = useState<PythonRuntimeState>(() =>
    api.getPythonRuntimeState(),
  );
  const [tracing, setTracing] = useState(false);
  const [trace, setTrace] = useState<ExecutionTrace | null>(null);
  const [traceRunId, setTraceRunId] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);

  const runSeqRef = useRef(0);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const windowInteractionRef = useRef<{
    kind: 'move' | 'resize-e' | 'resize-s' | 'resize-se' | 'resize-w' | 'resize-sw' | 'dock-w';
    startX: number;
    startY: number;
    origBox: FloatingBox;
    origDockW: number;
  } | null>(null);

  // Keep CSS custom property synced with docked split-pane width so StudioShell shifts smoothly
  useEffect(() => {
    if (!request || isMobile || dockMode !== 'docked') {
      document.documentElement.style.removeProperty('--viz-dock-width');
      return;
    }
    document.documentElement.style.setProperty('--viz-dock-width', `${dockWidth}px`);
    return () => {
      document.documentElement.style.removeProperty('--viz-dock-width');
    };
  }, [request, isMobile, dockMode, dockWidth]);

  // Track responsive viewport breakpoint
  useEffect(() => {
    const onResize = (): void => {
      const narrow = window.innerWidth < 960;
      setIsMobile(narrow);
      if (!narrow) {
        setBox((prev) => ({
          x: Math.max(12, Math.min(prev.x, Math.max(12, window.innerWidth - 360))),
          y: Math.max(12, Math.min(prev.y, Math.max(12, window.innerHeight - 200))),
          w: Math.min(prev.w, window.innerWidth - 24),
          h: Math.min(prev.h, window.innerHeight - 24),
        }));
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Subscribe to Pyodide runtime status while open
  useEffect(() => {
    if (!request) return;
    setRuntimeState(api.getPythonRuntimeState());
    return api.subscribePythonRuntime(setRuntimeState);
  }, [request]);

  // Execute trace inside isolated Pyodide worker
  const executeTrace = useCallback(
    async (params: { code: string; stdin?: string; setupCode?: string; callExpr?: string }) => {
      const seq = ++runSeqRef.current;
      setTracing(true);
      setPlaying(false);
      try {
        const res = await api.tracePython({
          code: params.code,
          stdin: params.stdin,
          setupCode: params.setupCode,
          callExpr: params.callExpr,
          maxSteps: DEFAULT_MAX_TRACE_STEPS,
        });
        if (runSeqRef.current !== seq) return;
        setTrace(res);
        setTraceRunId((n) => n + 1);
        setStepIdx(0);
      } finally {
        if (runSeqRef.current === seq) {
          setTracing(false);
        }
      }
    },
    [],
  );

  // Sync draft state & auto-run whenever a new launch request arrives
  useEffect(() => {
    if (!request) {
      setPlaying(false);
      return;
    }
    setDraftCode(request.code);
    setDraftStdin(request.stdin ?? '');
    setDraftSetup(request.setupCode ?? '');
    setDraftCall(request.callExpr ?? '');
    setSelectedCaseLabel(request.activeCaseLabel ?? request.availableCases?.[0]?.label ?? '');
    setEditMode(false);
    setAppliedFlash(false);
    setBox(computeInitialFloatingBox());
    void executeTrace({
      code: request.code,
      stdin: request.stdin,
      setupCode: request.setupCode,
      callExpr: request.callExpr,
    });
  }, [request, executeTrace]);

  // Playback timer loop
  useEffect(() => {
    if (!playing || !trace || trace.steps.length <= 1) return;
    const id = window.setInterval(() => {
      setStepIdx((prev) => {
        if (prev >= trace.steps.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, SPEED_INTERVAL_MS[speed]);
    return () => window.clearInterval(id);
  }, [playing, speed, trace]);

  // Auto-scroll highlighted code line into view
  useEffect(() => {
    if (editMode) return;
    activeLineRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [stepIdx, editMode]);

  // Keyboard shortcuts: Left/Right step, Space play/pause, Esc close
  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeVisualizer();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;

      const total = trace?.steps.length ?? 0;
      if (total === 0) return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        setStepIdx((prev) => Math.min(total - 1, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setPlaying(false);
        setStepIdx((prev) => Math.max(0, prev - 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && stepIdx >= total - 1) {
            setStepIdx(0);
          }
          return !p;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, trace, stepIdx, closeVisualizer]);

  // Global mouse/pointer drag & resize listeners for the floating/docked shell
  useEffect(() => {
    const onPointerMove = (e: PointerEvent): void => {
      const meta = windowInteractionRef.current;
      if (!meta) return;
      const dx = e.clientX - meta.startX;
      const dy = e.clientY - meta.startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      if (meta.kind === 'dock-w') {
        const nextW = Math.max(420, Math.min(Math.round(vw * 0.72), meta.origDockW - dx));
        setDockWidth(nextW);
        return;
      }

      if (meta.kind === 'move') {
        const nx = Math.max(8, Math.min(vw - 260, meta.origBox.x + dx));
        const ny = Math.max(8, Math.min(vh - 120, meta.origBox.y + dy));
        setBox((prev) => ({ ...prev, x: nx, y: ny }));
        return;
      }

      let { x, w, h } = meta.origBox;
      const { y } = meta.origBox;
      if (meta.kind === 'resize-e' || meta.kind === 'resize-se') {
        w = Math.max(620, Math.min(vw - x - 12, meta.origBox.w + dx));
      }
      if (meta.kind === 'resize-s' || meta.kind === 'resize-se' || meta.kind === 'resize-sw') {
        h = Math.max(420, Math.min(vh - y - 12, meta.origBox.h + dy));
      }
      if (meta.kind === 'resize-w' || meta.kind === 'resize-sw') {
        const clampedDx = Math.min(meta.origBox.w - 620, Math.max(-meta.origBox.x + 12, dx));
        x = meta.origBox.x + clampedDx;
        w = meta.origBox.w - clampedDx;
      }
      setBox({ x, y, w, h });
    };

    const onPointerUp = (): void => {
      windowInteractionRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const startWindowInteraction = (
    e: React.PointerEvent,
    kind: NonNullable<typeof windowInteractionRef.current>['kind'],
  ): void => {
    if (e.button !== 0 || isMobile) return;
    if ((e.target as HTMLElement).closest('button, select, input')) return;
    e.preventDefault();
    windowInteractionRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      origBox: box,
      origDockW: dockWidth,
    };
  };

  const handleSelectVisibleCase = (label: string): void => {
    setSelectedCaseLabel(label);
    const found = request?.availableCases?.find((c) => c.label === label);
    if (!found) return;
    const nextStdin = found.stdin ?? '';
    const nextSetup = found.setupCode ?? '';
    const nextCall = found.callExpr ?? '';
    setDraftStdin(nextStdin);
    setDraftSetup(nextSetup);
    setDraftCall(nextCall);
    void executeTrace({
      code: draftCode,
      stdin: nextStdin,
      setupCode: nextSetup,
      callExpr: nextCall,
    });
  };

  const handleRetrace = (): void => {
    setEditMode(false);
    void executeTrace({
      code: draftCode,
      stdin: draftStdin,
      setupCode: draftSetup,
      callExpr: draftCall,
    });
  };

  const handleApplyBack = (): void => {
    if (!request?.onApplyCode) return;
    request.onApplyCode(draftCode);
    setAppliedFlash(true);
    window.setTimeout(() => setAppliedFlash(false), 1800);
  };

  const codeLines = useMemo(() => {
    const src = trace?.sourceCode ?? draftCode;
    return src.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  }, [trace?.sourceCode, draftCode]);

  if (!request) return null;

  const steps = trace?.steps ?? [];
  const safeIdx = steps.length > 0 ? Math.min(stepIdx, steps.length - 1) : 0;
  const currentStep = steps[safeIdx] ?? null;
  const prevStep = safeIdx > 0 ? (steps[safeIdx - 1] ?? null) : null;
  const isCodeModified = draftCode !== request.code;
  const effectiveDocked = !isMobile && dockMode === 'docked';

  const shellClass = isMobile
    ? 'viz-window viz-mobile-drawer'
    : effectiveDocked
      ? 'viz-window viz-docked'
      : 'viz-window viz-floating';

  const shellStyle: React.CSSProperties = isMobile
    ? {}
    : effectiveDocked
      ? { width: dockWidth }
      : {
          left: box.x,
          top: box.y,
          width: box.w,
          height: box.h,
        };

  const stdinLines = trace?.stdinLines ?? [];
  const showStdinPanel = stdinLines.length > 0;

  return (
    <div
      className={shellClass}
      style={shellStyle}
      role="dialog"
      aria-label={`Python Execution Visualizer — ${request.title}`}
    >
      {/* Left resize grip when docked */}
      {effectiveDocked && (
        <div
          className="viz-resize-handle viz-resize-dock-w"
          onPointerDown={(e) => startWindowInteraction(e, 'dock-w')}
          title="Drag to resize docked panel"
        />
      )}

      {/* Edge & corner resize handles when floating on desktop */}
      {!isMobile && !effectiveDocked && (
        <>
          <div
            className="viz-resize-handle viz-resize-e"
            onPointerDown={(e) => startWindowInteraction(e, 'resize-e')}
          />
          <div
            className="viz-resize-handle viz-resize-s"
            onPointerDown={(e) => startWindowInteraction(e, 'resize-s')}
          />
          <div
            className="viz-resize-handle viz-resize-w"
            onPointerDown={(e) => startWindowInteraction(e, 'resize-w')}
          />
          <div
            className="viz-resize-handle viz-resize-se"
            onPointerDown={(e) => startWindowInteraction(e, 'resize-se')}
          />
          <div
            className="viz-resize-handle viz-resize-sw"
            onPointerDown={(e) => startWindowInteraction(e, 'resize-sw')}
          />
        </>
      )}

      {/* Header Bar (Draggable in Floating Mode) */}
      <div
        className={`viz-header ${!isMobile && !effectiveDocked ? 'draggable' : ''}`}
        onPointerDown={(e) => {
          if (!effectiveDocked && !isMobile) startWindowInteraction(e, 'move');
        }}
      >
        <div className="viz-header-left">
          <span className="viz-brand-pill">
            <Code2 size={13} /> Visualizer
          </span>
          <strong className="viz-title" title={request.title}>
            {request.title}
          </strong>
          {request.availableCases && request.availableCases.length > 1 && (
            <select
              className="select viz-case-select"
              aria-label="Switch visible test case"
              value={selectedCaseLabel}
              onChange={(e) => handleSelectVisibleCase(e.target.value)}
            >
              {request.availableCases.map((c) => (
                <option key={c.label} value={c.label}>
                  Case: {c.label}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="viz-header-actions">
          <button
            type="button"
            className={`btn btn-sm ${editMode ? 'btn-primary' : ''}`}
            onClick={() => {
              if (editMode) {
                handleRetrace();
              } else {
                setPlaying(false);
                setEditMode(true);
              }
            }}
          >
            {editMode ? (
              <>
                <Play size={13} /> Trace Edited Code
              </>
            ) : (
              <>
                <Pencil size={13} /> Edit &amp; Debug
              </>
            )}
          </button>

          {request.onApplyCode && (isCodeModified || appliedFlash) && (
            <button
              type="button"
              className="btn btn-sm viz-apply-btn"
              onClick={handleApplyBack}
              title="Copy your edited code back to the Python Lab editor"
            >
              {appliedFlash ? (
                <>
                  <Check size={13} /> Applied!
                </>
              ) : (
                <>
                  <CornerUpLeft size={13} /> Apply Back to Editor
                </>
              )}
            </button>
          )}

          {!isMobile && (
            <button
              type="button"
              className="icon-btn viz-icon-btn"
              onClick={toggleDockMode}
              title={effectiveDocked ? 'Undock into floating window' : 'Dock as side split-pane'}
              aria-label={effectiveDocked ? 'Undock visualizer' : 'Dock visualizer'}
            >
              {effectiveDocked ? <Maximize2 size={15} /> : <Columns2 size={15} />}
            </button>
          )}

          <button
            type="button"
            className="icon-btn viz-icon-btn"
            onClick={closeVisualizer}
            title="Close Visualizer (Esc)"
            aria-label="Close visualizer"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Status / Truncation / Runtime Banners */}
      {trace?.truncated && (
        <div className="viz-notice viz-notice-warn">
          <AlertTriangle size={14} />
          <span>
            Execution stopped at the <strong>{trace.maxSteps}-step</strong> safety cap to protect
            your browser from infinite loops. Scrub through the captured steps below to inspect the
            loop condition.
          </span>
        </div>
      )}

      {trace?.error && !trace.runtimeUnavailable && (
        <div className="viz-notice viz-notice-fail">
          <AlertCircle size={14} />
          <span>
            <strong>Runtime Diagnostic:</strong> {trace.error}
          </span>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className={`viz-body ${effectiveDocked ? 'stacked-on-narrow' : ''}`}>
        {/* Left Pane: Stepping Code View or Inline Editor + Live stdin/stdout */}
        <div className="viz-code-pane">
          {(draftSetup.trim() || draftCall.trim()) && !editMode && (
            <div className="viz-context-strip">
              {draftSetup.trim() && (
                <div className="viz-context-item">
                  <span className="viz-context-label">Globals:</span>
                  <code>{draftSetup.trim().replace(/\n+/g, '; ')}</code>
                </div>
              )}
              {draftCall.trim() && (
                <div className="viz-context-item">
                  <span className="viz-context-label">Call:</span>
                  <code>{draftCall.trim()}</code>
                </div>
              )}
            </div>
          )}

          {editMode ? (
            <div className="viz-editor-wrap">
              <div className="viz-editor-field">
                <label className="viz-sub-label" htmlFor="viz-code-textarea">
                  Python 3 Code (edit &amp; click Trace Edited Code)
                </label>
                <textarea
                  id="viz-code-textarea"
                  className="textarea viz-code-textarea"
                  rows={10}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  value={draftCode}
                  onChange={(e) => setDraftCode(e.target.value)}
                />
              </div>

              <div className="viz-editor-extras">
                <div className="viz-editor-field">
                  <label className="viz-sub-label" htmlFor="viz-stdin-textarea">
                    Input (stdin, one line per input())
                  </label>
                  <textarea
                    id="viz-stdin-textarea"
                    className="textarea viz-mini-textarea"
                    rows={3}
                    spellCheck={false}
                    placeholder="Optional stdin lines…"
                    value={draftStdin}
                    onChange={(e) => setDraftStdin(e.target.value)}
                  />
                </div>
                <div className="viz-editor-field">
                  <label className="viz-sub-label" htmlFor="viz-call-input">
                    Function Call (optional)
                  </label>
                  <input
                    id="viz-call-input"
                    type="text"
                    className="input viz-mini-input"
                    spellCheck={false}
                    placeholder="e.g. count_passing([45, 72], 50)"
                    value={draftCall}
                    onChange={(e) => setDraftCall(e.target.value)}
                  />
                  <label
                    className="viz-sub-label"
                    htmlFor="viz-setup-textarea"
                    style={{ marginTop: 6 }}
                  >
                    Pre-defined Globals (optional)
                  </label>
                  <textarea
                    id="viz-setup-textarea"
                    className="textarea viz-mini-textarea"
                    rows={2}
                    spellCheck={false}
                    placeholder="e.g. SCORES = [72, 48, 91]"
                    value={draftSetup}
                    onChange={(e) => setDraftSetup(e.target.value)}
                  />
                </div>
              </div>

              <div className="viz-editor-footer">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setEditMode(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleRetrace}
                  disabled={tracing}
                >
                  <Play size={13} /> Run &amp; Visualize
                </button>
              </div>
            </div>
          ) : (
            <div className="viz-code-scroll" aria-label="Stepped Python source code">
              <div className="viz-line-legend">
                <span className="viz-legend-item">
                  <span className="viz-legend-dot prev" /> Just executed
                </span>
                <span className="viz-legend-item">
                  <span className="viz-legend-dot next" /> Next to execute
                </span>
              </div>
              <div className="viz-code-lines">
                {codeLines.map((lineText, idx) => {
                  const lineNo = idx + 1;
                  const isNext = currentStep?.line === lineNo;
                  const isPrev = currentStep?.prevLine === lineNo;
                  const isExc = currentStep?.exception?.line === lineNo;
                  const rowCls = [
                    'viz-code-line',
                    isPrev ? 'is-prev' : '',
                    isNext ? 'is-next' : '',
                    isExc ? 'is-exc' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  return (
                    <div
                      key={lineNo}
                      ref={isNext ? activeLineRef : undefined}
                      className={rowCls}
                    >
                      <span className="viz-gutter-marker" aria-hidden="true">
                        {isNext ? (
                          <ArrowRight size={13} className="viz-arrow-next" />
                        ) : isPrev ? (
                          <span className="viz-prev-tick">✓</span>
                        ) : null}
                      </span>
                      <span className="viz-line-num">{lineNo}</span>
                      <span className="viz-line-code">{highlightPythonLine(lineText)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live stdin & stdout Panels */}
          <div className="viz-io-dock">
            {showStdinPanel && (
              <div className="viz-io-panel">
                <div className="viz-io-panel-header">
                  <span>Input Stream (stdin)</span>
                  <span className="viz-io-count">
                    {currentStep?.stdinConsumed ?? 0} / {stdinLines.length} read
                  </span>
                </div>
                <div className="viz-stdin-list">
                  {stdinLines.map((line, idx) => {
                    const consumedCount = currentStep?.stdinConsumed ?? 0;
                    const justRead = currentStep?.stdinJustConsumedIndex === idx;
                    const alreadyRead = idx < consumedCount && !justRead;
                    const stateCls = justRead
                      ? 'just-read'
                      : alreadyRead
                        ? 'consumed'
                        : 'queued';
                    return (
                      <div key={idx} className={`viz-stdin-line ${stateCls}`}>
                        <span className="viz-stdin-idx">#{idx + 1}</span>
                        <code className="viz-stdin-val">{line === '' ? '(empty)' : line}</code>
                        <span className="viz-stdin-tag">
                          {justRead ? '← read now' : alreadyRead ? '✓ read' : 'queued'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="viz-io-panel">
              <div className="viz-io-panel-header">
                <span className="row-gap" style={{ gap: 5 }}>
                  <Terminal size={12} /> Program Output (stdout)
                </span>
                {currentStep?.stdoutDelta && (
                  <span className="viz-stdout-new-pill">+ new output</span>
                )}
              </div>
              <pre className="viz-stdout-box">
                {currentStep && currentStep.stdout ? (
                  <>
                    <span>
                      {currentStep.stdout.slice(
                        0,
                        currentStep.stdout.length - currentStep.stdoutDelta.length,
                      )}
                    </span>
                    {currentStep.stdoutDelta && (
                      <span
                        key={`delta-${currentStep.index}`}
                        className="viz-stdout-delta"
                      >
                        {currentStep.stdoutDelta}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="muted">(no output yet)</span>
                )}
              </pre>
            </div>
          </div>
        </div>

        {/* Right Pane: Language-Agnostic Memory Canvas (or Loading / Unavailable Fallback) */}
        <div className="viz-canvas-pane">
          {tracing ? (
            <div className="viz-center-state">
              <Loader2 size={24} className="spin-icon" style={{ color: 'var(--accent)' }} />
              <strong>
                {runtimeState.status === 'loading'
                  ? 'Loading in-browser Python 3 (Pyodide)…'
                  : 'Capturing execution trace…'}
              </strong>
              <span className="muted" style={{ fontSize: 13 }}>
                Runs locally in your browser Web Worker — zero server round-trip.
              </span>
            </div>
          ) : trace?.runtimeUnavailable ? (
            <div className="viz-center-state">
              <AlertCircle size={24} style={{ color: 'var(--warn)' }} />
              <strong>Python 3 runtime is currently unavailable</strong>
              <p className="muted" style={{ maxWidth: 360, textAlign: 'center', margin: 0 }}>
                {trace.error ??
                  'Pyodide could not be loaded (offline or blocked CDN). You can still edit and inspect code or retry once connected.'}
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleRetrace}
              >
                <RefreshCw size={13} /> Retry Python Runtime
              </button>
            </div>
          ) : currentStep ? (
            <MemoryCanvas
              step={currentStep}
              prevStep={prevStep}
              layoutResetKey={`${request.launchId ?? 0}-${traceRunId}`}
            />
          ) : (
            <div className="viz-center-state">
              <AlertCircle size={22} style={{ color: 'var(--ink-muted)' }} />
              <strong>No execution steps captured</strong>
              <span className="muted" style={{ fontSize: 13 }}>
                {trace?.error
                  ? 'Fix the syntax error above and click Edit & Debug to re-trace.'
                  : 'Add executable statements and re-trace.'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Transport & Timeline Scrubber */}
      <div className="viz-transport">
        <div className="viz-transport-buttons">
          <button
            type="button"
            className="btn btn-sm"
            disabled={steps.length === 0 || safeIdx === 0}
            onClick={() => {
              setPlaying(false);
              setStepIdx(0);
            }}
            title="First step"
            aria-label="First step"
          >
            <ChevronsLeft size={15} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={steps.length === 0 || safeIdx === 0}
            onClick={() => {
              setPlaying(false);
              setStepIdx((i) => Math.max(0, i - 1));
            }}
            title="Previous step (←)"
            aria-label="Previous step"
          >
            <ChevronLeft size={15} /> Prev
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={steps.length <= 1}
            onClick={() => {
              if (!playing && safeIdx >= steps.length - 1) {
                setStepIdx(0);
              }
              setPlaying((p) => !p);
            }}
            title="Play / Pause (Space)"
            aria-label={playing ? 'Pause playback' : 'Play execution'}
          >
            {playing ? (
              <>
                <Pause size={14} /> Pause
              </>
            ) : (
              <>
                <Play size={14} /> Play
              </>
            )}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={steps.length === 0 || safeIdx >= steps.length - 1}
            onClick={() => {
              setPlaying(false);
              setStepIdx((i) => Math.min(steps.length - 1, i + 1));
            }}
            title="Next step (→)"
            aria-label="Next step"
          >
            Next <ChevronRight size={15} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={steps.length === 0 || safeIdx >= steps.length - 1}
            onClick={() => {
              setPlaying(false);
              setStepIdx(steps.length - 1);
            }}
            title="Last step"
            aria-label="Last step"
          >
            <ChevronsRight size={15} />
          </button>
        </div>

        <div className="viz-scrubber-wrap">
          <input
            type="range"
            className="viz-scrubber"
            aria-label="Execution step timeline"
            min={0}
            max={Math.max(0, steps.length - 1)}
            value={safeIdx}
            disabled={steps.length <= 1}
            onChange={(e) => {
              setPlaying(false);
              setStepIdx(Number(e.target.value));
            }}
          />
          <div className="viz-scrubber-meta">
            <span className="viz-step-counter">
              {steps.length > 0 ? `Step ${safeIdx + 1} / ${steps.length}` : '0 steps'}
            </span>
            {currentStep?.note && (
              <span
                className={`viz-step-note ${currentStep.event === 'exception' ? 'is-exc' : ''}`}
              >
                {currentStep.note}
              </span>
            )}
            {trace && trace.durationMs > 0 && (
              <span className="viz-duration-pill">{trace.durationMs} ms</span>
            )}
          </div>
        </div>

        <div className="viz-speed-group" role="group" aria-label="Playback speed">
          {([0.5, 1, 2] as PlaybackSpeed[]).map((sp) => (
            <button
              key={sp}
              type="button"
              className={`viz-speed-btn ${speed === sp ? 'active' : ''}`}
              onClick={() => setSpeed(sp)}
            >
              {sp}×
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
