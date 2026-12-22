/**
 * Native Interactive Python Execution Visualizer Studio (Direct Live Editing, Two-Way Sync & Spatial Controls)
 *
 * State Invariants:
 * - Always-editable live Python code surface with synchronized gutter line numbers, syntax tinting, and dual line execution highlights (`prevLine` / `nextLine` / exception) — zero modal `Edit & Debug` wall.
 * - Real-time automatic two-way sync with `PythonLabWorkspace` via `VisualizerContext` (`Synced with Lab`), and local scratchpad with `Reset Code` for read-only question types (`mcq`, `trace_table`, `fill_in_the_blank`).
 * - Dedicated collapsible **Test Input** panel for switching visible public test cases or customizing `stdin` / `setup_code` / `call_expr` (strictly excluding `hidden: true` cases).
 * - Draggable internal pane splitters (Code ↔ Memory Canvas and Code ↔ I/O Dock) plus draggable/resizable floating window, docked desktop split-pane, and responsive mobile drawer.
 *
 * Ownership & Boundaries:
 * - Orchestrates tracing via `api.tracePython(...)`, live editing, playback controls, and delegates spatial memory visualization to `MemoryCanvas`.
 *
 * Concurrency & Performance:
 * - Cancels stale trace responses via an incrementing run counter; cleans up playback intervals and pointer listeners cleanly on unmount.
 *
 * Non-Goals / Anti-Patterns:
 * - Never sends student Python code to a backend server; all tracing runs inside the client-side Pyodide Web Worker.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  Columns2,
  Link2,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Terminal,
  X,
} from 'lucide-react';
import { DEFAULT_MAX_TRACE_STEPS } from '../../../../shared/executionTrace.js';
import type { ExecutionTrace } from '../../../../shared/executionTrace.js';
import { clampSplitRatio } from '../../../../shared/visualizerLayout.js';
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

const CODE_LINE_HEIGHT_PX = 22;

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
  const w = Math.min(1160, Math.max(780, Math.round(vw * 0.89)));
  const h = Math.min(740, Math.max(540, Math.round(vh * 0.85)));
  const x = Math.max(16, Math.round((vw - w) / 2));
  const y = Math.max(16, Math.round((vh - h) / 2));
  return { x, y, w, h };
}

export const PythonVisualizerModal: React.FC = () => {
  const { request, dockMode, closeVisualizer, toggleDockMode, updateCodeFromVisualizer } =
    useVisualizer();

  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 960 : false,
  );
  const [box, setBox] = useState<FloatingBox>(() => computeInitialFloatingBox());
  const [dockWidth, setDockWidth] = useState<number>(() =>
    typeof window !== 'undefined'
      ? Math.min(720, Math.max(460, Math.round(window.innerWidth * 0.48)))
      : 580,
  );

  // Draggable internal splitter ratios
  const [horizSplitRatio, setHorizSplitRatio] = useState(0.43);
  const [vertSplitRatio, setVertSplitRatio] = useState(0.45);
  const [ioDockHeight, setIoDockHeight] = useState(140);

  // Direct editable code & Test Input state
  const [draftCode, setDraftCode] = useState('');
  const [draftStdin, setDraftStdin] = useState('');
  const [draftSetup, setDraftSetup] = useState('');
  const [draftCall, setDraftCall] = useState('');
  const [selectedCaseLabel, setSelectedCaseLabel] = useState('');
  const [inputPanelOpen, setInputPanelOpen] = useState(false);

  // Trace execution & playback state
  const [runtimeState, setRuntimeState] = useState<PythonRuntimeState>(() =>
    api.getPythonRuntimeState(),
  );
  const [tracing, setTracing] = useState(false);
  const [trace, setTrace] = useState<ExecutionTrace | null>(null);
  const [tracedInputSig, setTracedInputSig] = useState('');
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);

  const runSeqRef = useRef(0);
  const lastLaunchIdRef = useRef<number | undefined>(undefined);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const codePaneRef = useRef<HTMLDivElement | null>(null);
  const codeScrollRef = useRef<HTMLDivElement | null>(null);

  const interactionRef = useRef<
    | {
        kind:
          | 'move'
          | 'resize-e'
          | 'resize-s'
          | 'resize-se'
          | 'resize-w'
          | 'resize-sw'
          | 'dock-w';
        startX: number;
        startY: number;
        origBox: FloatingBox;
        origDockW: number;
      }
    | {
        kind: 'split-horiz';
        containerLeft: number;
        containerWidth: number;
      }
    | {
        kind: 'split-vert';
        containerTop: number;
        containerHeight: number;
      }
    | {
        kind: 'split-io';
        startY: number;
        origIoHeight: number;
        maxIoHeight: number;
      }
    | null
  >(null);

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
      const inputSig = `${params.stdin ?? ''}\0${params.setupCode ?? ''}\0${params.callExpr ?? ''}`;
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
        setTracedInputSig(inputSig);
        setStepIdx(0);
      } finally {
        if (runSeqRef.current === seq) {
          setTracing(false);
        }
      }
    },
    [],
  );

  // Initialize fresh launch request (only when launchId changes, never on live synced typing)
  useEffect(() => {
    if (!request) {
      lastLaunchIdRef.current = undefined;
      setPlaying(false);
      return;
    }
    if (request.launchId === lastLaunchIdRef.current) {
      // External sync from PythonLabWorkspace while docked side-by-side
      setDraftCode((prev) => (prev === request.code ? prev : request.code));
      return;
    }

    lastLaunchIdRef.current = request.launchId;
    setDraftCode(request.code);
    setDraftStdin(request.stdin ?? '');
    setDraftSetup(request.setupCode ?? '');
    setDraftCall(request.callExpr ?? '');
    setSelectedCaseLabel(request.activeCaseLabel ?? request.availableCases?.[0]?.label ?? '');
    setInputPanelOpen(false);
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

  // Auto-scroll highlighted code line gently into view during stepping (never while typing)
  useEffect(() => {
    const scrollEl = codeScrollRef.current;
    if (!scrollEl || !trace) return;
    const active = trace.steps[Math.min(stepIdx, Math.max(0, trace.steps.length - 1))];
    if (!active || active.line <= 0) return;
    const focused = document.activeElement;
    if (focused && focused.tagName === 'TEXTAREA') return;
    const targetTop = (active.line - 1) * CODE_LINE_HEIGHT_PX;
    const viewTop = scrollEl.scrollTop;
    const viewBottom = viewTop + scrollEl.clientHeight;
    if (targetTop < viewTop + 16 || targetTop + CODE_LINE_HEIGHT_PX > viewBottom - 24) {
      scrollEl.scrollTo({
        top: Math.max(0, targetTop - Math.round(scrollEl.clientHeight / 3)),
        behavior: 'smooth',
      });
    }
  }, [stepIdx, trace]);

  // Keyboard shortcuts: Left/Right step, Space play/pause, Esc close (never hijacks editor typing)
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

  // Global pointer drag listeners for window move/resize and internal pane splitters
  useEffect(() => {
    const onPointerMove = (e: PointerEvent): void => {
      const meta = interactionRef.current;
      if (!meta) return;

      if (meta.kind === 'split-horiz') {
        const raw = (e.clientX - meta.containerLeft) / Math.max(1, meta.containerWidth);
        setHorizSplitRatio(clampSplitRatio(raw, 0.26, 0.68));
        return;
      }

      if (meta.kind === 'split-vert') {
        const raw = (e.clientY - meta.containerTop) / Math.max(1, meta.containerHeight);
        setVertSplitRatio(clampSplitRatio(raw, 0.25, 0.72));
        return;
      }

      if (meta.kind === 'split-io') {
        const dy = meta.startY - e.clientY;
        const nextH = Math.max(74, Math.min(meta.maxIoHeight, Math.round(meta.origIoHeight + dy)));
        setIoDockHeight(nextH);
        return;
      }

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
        w = Math.max(640, Math.min(vw - x - 12, meta.origBox.w + dx));
      }
      if (meta.kind === 'resize-s' || meta.kind === 'resize-se' || meta.kind === 'resize-sw') {
        h = Math.max(440, Math.min(vh - y - 12, meta.origBox.h + dy));
      }
      if (meta.kind === 'resize-w' || meta.kind === 'resize-sw') {
        const clampedDx = Math.min(meta.origBox.w - 640, Math.max(-meta.origBox.x + 12, dx));
        x = meta.origBox.x + clampedDx;
        w = meta.origBox.w - clampedDx;
      }
      setBox({ x, y, w, h });
    };

    const onPointerUp = (): void => {
      interactionRef.current = null;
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
    kind: 'move' | 'resize-e' | 'resize-s' | 'resize-se' | 'resize-w' | 'resize-sw' | 'dock-w',
  ): void => {
    if (e.button !== 0 || isMobile) return;
    if ((e.target as HTMLElement).closest('button, select, input')) return;
    e.preventDefault();
    interactionRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      origBox: box,
      origDockW: dockWidth,
    };
  };

  const startMainSplitter = (e: React.PointerEvent, stacked: boolean): void => {
    if (e.button !== 0 || !bodyRef.current) return;
    e.preventDefault();
    const rect = bodyRef.current.getBoundingClientRect();
    interactionRef.current = stacked
      ? { kind: 'split-vert', containerTop: rect.top, containerHeight: rect.height }
      : { kind: 'split-horiz', containerLeft: rect.left, containerWidth: rect.width };
  };

  const startIoSplitter = (e: React.PointerEvent): void => {
    if (e.button !== 0 || !codePaneRef.current) return;
    e.preventDefault();
    const paneHeight = codePaneRef.current.getBoundingClientRect().height;
    interactionRef.current = {
      kind: 'split-io',
      startY: e.clientY,
      origIoHeight: ioDockHeight,
      maxIoHeight: Math.max(120, Math.round(paneHeight * 0.62)),
    };
  };

  // Direct live code editing with automatic two-way sync to PythonLabWorkspace
  const handleCodeChange = (nextCode: string): void => {
    setDraftCode(nextCode);
    setPlaying(false);
    updateCodeFromVisualizer(nextCode);
  };

  const handleRetrace = useCallback((): void => {
    void executeTrace({
      code: draftCode,
      stdin: draftStdin,
      setupCode: draftSetup,
      callExpr: draftCall,
    });
  }, [draftCode, draftStdin, draftSetup, draftCall, executeTrace]);

  const handleResetScratchpadCode = (): void => {
    const initial = request?.initialCode ?? '';
    setDraftCode(initial);
    setPlaying(false);
    void executeTrace({
      code: initial,
      stdin: draftStdin,
      setupCode: draftSetup,
      callExpr: draftCall,
    });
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

  const handleLiveEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!tracing) handleRetrace();
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const nextValue = `${draftCode.slice(0, start)}    ${draftCode.slice(end)}`;
      handleCodeChange(nextValue);
      window.requestAnimationFrame(() => {
        target.selectionStart = start + 4;
        target.selectionEnd = start + 4;
      });
    }
  };

  const handleInputShortcut = (
    e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
  ): void => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!tracing) handleRetrace();
    }
  };

  const codeLines = useMemo(
    () => draftCode.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n'),
    [draftCode],
  );

  if (!request) return null;

  const steps = trace?.steps ?? [];
  const safeIdx = steps.length > 0 ? Math.min(stepIdx, steps.length - 1) : 0;
  const currentStep = steps[safeIdx] ?? null;
  const prevStep = safeIdx > 0 ? (steps[safeIdx - 1] ?? null) : null;

  const currentInputSig = `${draftStdin}\0${draftSetup}\0${draftCall}`;
  const isCodeEditedSinceTrace = trace !== null && draftCode !== trace.sourceCode;
  const isInputEditedSinceTrace = trace !== null && currentInputSig !== tracedInputSig;
  const isTraceStale = isCodeEditedSinceTrace || isInputEditedSinceTrace;
  const isSyncedWithLab = Boolean(request.onCodeChange);
  const canResetScratchpad = !isSyncedWithLab && draftCode !== (request.initialCode ?? '');

  const effectiveDocked = !isMobile && dockMode === 'docked';
  const isStacked = isMobile || effectiveDocked;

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

  const bodyGridStyle: React.CSSProperties = isStacked
    ? {
        gridTemplateColumns: '1fr',
        gridTemplateRows: `${(vertSplitRatio * 100).toFixed(2)}% 7px minmax(0, 1fr)`,
      }
    : {
        gridTemplateColumns: `${(horizSplitRatio * 100).toFixed(2)}% 7px minmax(0, 1fr)`,
        gridTemplateRows: 'minmax(0, 1fr)',
      };

  const stdinLines = trace?.stdinLines ?? [];
  const showStdinPanel = stdinLines.length > 0;
  const draftStdinCount = draftStdin.trim()
    ? draftStdin.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
    : 0;
  const inputSummaryTag = selectedCaseLabel
    ? selectedCaseLabel
    : draftCall.trim()
      ? 'Call'
      : draftSetup.trim()
        ? 'Globals'
        : draftStdinCount > 0
          ? `stdin (${draftStdinCount})`
          : null;

  const editorMinHeight = Math.max(160, codeLines.length * CODE_LINE_HEIGHT_PX + 20);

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
          {isSyncedWithLab && (
            <span
              className="viz-sync-pill"
              title="Edits here stay automatically synchronized with the Python Lab editor"
            >
              <Link2 size={11} /> Synced with Lab
            </span>
          )}
        </div>

        <div className="viz-header-actions">
          <button
            type="button"
            className={`btn btn-sm ${inputPanelOpen ? 'viz-launch-btn' : ''}`}
            onClick={() => setInputPanelOpen((open) => !open)}
            aria-expanded={inputPanelOpen}
            title="Switch visible test case or customize stdin, globals, and function call"
          >
            <SlidersHorizontal size={13} /> Test Input
            {inputSummaryTag && <span className="viz-input-badge">{inputSummaryTag}</span>}
          </button>

          <button
            type="button"
            className={`btn btn-sm ${isTraceStale ? 'btn-primary' : 'viz-launch-btn'}`}
            onClick={handleRetrace}
            disabled={tracing}
            title="Run and trace current code & inputs (Ctrl/Cmd + Enter)"
          >
            <Play size={13} /> {tracing ? 'Tracing…' : 'Run & Trace'}
          </button>

          {canResetScratchpad && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleResetScratchpadCode}
              title="Reset scratchpad code back to original snippet"
            >
              <RotateCcw size={13} /> Reset Code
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

      {/* Main Resizable Split Workspace */}
      <div
        ref={bodyRef}
        className={`viz-body ${isStacked ? 'is-stacked' : ''}`}
        style={bodyGridStyle}
      >
        {/* Left/Top Pane: Dedicated Test Input Panel + Always-Editable Live Code Surface + Resizable I/O Dock */}
        <div ref={codePaneRef} className="viz-code-pane">
          {/* Dedicated Collapsible Test Input / Cases Panel */}
          {inputPanelOpen && (
            <div className="viz-input-drawer" aria-label="Test Input and Cases">
              {request.availableCases && request.availableCases.length > 0 && (
                <div className="viz-case-pills-row">
                  <span className="viz-sub-label">Public Cases:</span>
                  <div className="viz-case-pills">
                    {request.availableCases.map((c) => (
                      <button
                        key={c.label}
                        type="button"
                        className={`viz-case-pill ${selectedCaseLabel === c.label ? 'active' : ''}`}
                        onClick={() => handleSelectVisibleCase(c.label)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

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
                    onChange={(e) => {
                      setDraftStdin(e.target.value);
                      setSelectedCaseLabel('');
                    }}
                    onKeyDown={handleInputShortcut}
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
                    onChange={(e) => {
                      setDraftCall(e.target.value);
                      setSelectedCaseLabel('');
                    }}
                    onKeyDown={handleInputShortcut}
                  />
                  <label
                    className="viz-sub-label"
                    htmlFor="viz-setup-textarea"
                    style={{ marginTop: 5 }}
                  >
                    Pre-defined Globals (setup_code)
                  </label>
                  <textarea
                    id="viz-setup-textarea"
                    className="textarea viz-mini-textarea"
                    rows={2}
                    spellCheck={false}
                    placeholder="e.g. SCORES = [72, 48, 91]"
                    value={draftSetup}
                    onChange={(e) => {
                      setDraftSetup(e.target.value);
                      setSelectedCaseLabel('');
                    }}
                    onKeyDown={handleInputShortcut}
                  />
                </div>
              </div>

              <div className="viz-input-drawer-footer">
                <span className="muted" style={{ fontSize: 11.5 }}>
                  Only public test cases are shown — hidden cases remain concealed.
                </span>
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setInputPanelOpen(false)}
                  >
                    Hide
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleRetrace}
                    disabled={tracing}
                  >
                    <Play size={12} /> Apply &amp; Re-Trace
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Compact Context Strip when setup/call active and drawer collapsed */}
          {!inputPanelOpen && (draftSetup.trim() || draftCall.trim()) && (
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

          {/* Code Surface Legend / Stale Indicator */}
          <div className="viz-line-legend">
            <div className="row-gap" style={{ gap: 12 }}>
              <span className="viz-legend-item">
                <span className="viz-legend-dot prev" /> Just executed
              </span>
              <span className="viz-legend-item">
                <span className="viz-legend-dot next" /> Next to execute
              </span>
            </div>
            <div className="viz-legend-right">
              {isTraceStale ? (
                <span className="viz-stale-pill">Edited · Ctrl+Enter to re-trace</span>
              ) : (
                <span className="viz-edit-hint">Click code to edit live</span>
              )}
            </div>
          </div>

          {/* Always-Editable Synchronized Code Surface */}
          <div
            ref={codeScrollRef}
            className={`viz-live-editor-scroll ${isTraceStale ? 'is-stale' : ''}`}
          >
            <div className="viz-live-editor-inner" style={{ minHeight: editorMinHeight }}>
              {/* Synchronized Line Gutter */}
              <div className="viz-live-gutter" aria-hidden="true">
                {codeLines.map((_, idx) => {
                  const lineNo = idx + 1;
                  const isNext = !isCodeEditedSinceTrace && currentStep?.line === lineNo;
                  const isPrev = !isCodeEditedSinceTrace && currentStep?.prevLine === lineNo;
                  const isExc = !isCodeEditedSinceTrace && currentStep?.exception?.line === lineNo;
                  return (
                    <div
                      key={lineNo}
                      className={`viz-gutter-row ${isPrev ? 'is-prev' : ''} ${isNext ? 'is-next' : ''} ${isExc ? 'is-exc' : ''}`}
                    >
                      <span className="viz-gutter-marker">
                        {isNext ? (
                          <ArrowRight size={13} className="viz-arrow-next" />
                        ) : isPrev ? (
                          <span className="viz-prev-tick">✓</span>
                        ) : null}
                      </span>
                      <span className="viz-line-num">{lineNo}</span>
                    </div>
                  );
                })}
              </div>

              {/* Stacked Syntax Underlay + Live Transparent Textarea */}
              <div className="viz-live-surface">
                <div className="viz-live-underlay" aria-hidden="true">
                  {codeLines.map((lineText, idx) => {
                    const lineNo = idx + 1;
                    const isNext = !isCodeEditedSinceTrace && currentStep?.line === lineNo;
                    const isPrev = !isCodeEditedSinceTrace && currentStep?.prevLine === lineNo;
                    const isExc =
                      !isCodeEditedSinceTrace && currentStep?.exception?.line === lineNo;
                    const rowCls = [
                      'viz-live-line',
                      isPrev ? 'is-prev' : '',
                      isNext ? 'is-next' : '',
                      isExc ? 'is-exc' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <div key={lineNo} className={rowCls}>
                        {highlightPythonLine(lineText)}
                      </div>
                    );
                  })}
                </div>

                <textarea
                  className="viz-live-textarea"
                  aria-label="Live Python code editor"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  wrap="off"
                  value={draftCode}
                  onChange={(e) => handleCodeChange(e.target.value)}
                  onKeyDown={handleLiveEditorKeyDown}
                />
              </div>
            </div>
          </div>

          {/* Draggable Code <-> I/O Dock Splitter */}
          <div
            className="viz-splitter viz-splitter-row"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize code and I/O panels"
            onPointerDown={startIoSplitter}
            title="Drag to resize I/O panel"
          >
            <span className="viz-splitter-grip" />
          </div>

          {/* Live stdin & stdout Panels */}
          <div className="viz-io-dock" style={{ height: ioDockHeight }}>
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

        {/* Draggable Code <-> Memory Canvas Splitter */}
        <div
          className={`viz-splitter ${isStacked ? 'viz-splitter-row' : 'viz-splitter-col'}`}
          role="separator"
          aria-orientation={isStacked ? 'horizontal' : 'vertical'}
          aria-label="Resize code and memory canvas"
          onPointerDown={(e) => startMainSplitter(e, isStacked)}
          title="Drag to resize Code and Memory Canvas"
        >
          <span className="viz-splitter-grip" />
        </div>

        {/* Right/Bottom Pane: Unified Spatial Memory Canvas */}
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
              layoutResetKey={request.launchId ?? 0}
            />
          ) : (
            <div className="viz-center-state">
              <AlertCircle size={22} style={{ color: 'var(--ink-muted)' }} />
              <strong>No execution steps captured</strong>
              <span className="muted" style={{ fontSize: 13 }}>
                {trace?.error
                  ? 'Fix the syntax error in the live code editor and click Run & Trace.'
                  : 'Add executable statements and click Run & Trace.'}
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
