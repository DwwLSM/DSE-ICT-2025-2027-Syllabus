import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalProgressStore } from '../client/src/runtime/localProgressStore.js';
import type { KeyValueStorage } from '../client/src/runtime/localProgressStore.js';
import { StaticPlatformClient } from '../client/src/runtime/staticClient.js';
import { LocalContentSource } from '../server/content/localSource.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';
import {
  computeArrayIndexPointers,
  computeStepDiffs,
  formatTraceValueShort,
} from '../shared/executionTrace.js';
import type { ExecutionTrace, TraceStep } from '../shared/executionTrace.js';
import {
  extractPythonSnippetFromMarkdown,
  extractTraceTablePython,
  isRunnablePythonCode,
  reconstructFillBlankPython,
} from '../shared/pythonSnippet.js';
import { PYTHON_TRACER_DEFINITIONS } from '../shared/pythonTracer.js';
import {
  applyExternalCodeSync,
  applyVisualizerCodeEdit,
  clampSplitRatio,
  clampZoom,
  computeAutoCanvasLayout,
  computeBezierArrowPath,
  computeFitViewport,
  computeWheelZoomFactor,
  MAX_CANVAS_ZOOM,
  MIN_CANVAS_ZOOM,
  zoomViewportAroundPoint,
  zoomViewportFromPinch,
} from '../shared/visualizerLayout.js';
import type { PythonLabQuestion, StaticContentBundle } from '../shared/types.js';

function findPythonBinary(): string | null {
  for (const cmd of ['python3', 'python']) {
    const res = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (res.status === 0) return cmd;
  }
  return null;
}

function runPythonTracerViaCli(
  pythonBin: string,
  params: {
    code: string;
    stdin?: string;
    setupCode?: string;
    callExpr?: string;
    maxSteps?: number;
  },
): ExecutionTrace {
  const driver = `${PYTHON_TRACER_DEFINITIONS}
import sys as _sys
_p = json.loads(_sys.stdin.read())
print(_ict_trace_code(
    _p['code'],
    _p.get('stdin', ''),
    _p.get('setupCode', ''),
    _p.get('callExpr', ''),
    _p.get('maxSteps', 500),
))
`;
  const res = spawnSync(pythonBin, ['-c', driver], {
    input: JSON.stringify(params),
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(res.status, res.stderr).toBe(0);
  const parsed = JSON.parse(res.stdout.trim()) as Omit<ExecutionTrace, 'durationMs'>;
  return { ...parsed, durationMs: 5 };
}

function makeMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('Interactive Python Execution Visualizer (OPT_MENTOR Contract & Tracer)', () => {
  it('computes variable & heap-cell diffs and HKDSE array index-pointer badges purely from TraceStep', () => {
    const step0: TraceStep = {
      index: 0,
      event: 'step',
      line: 2,
      prevLine: 1,
      frames: [
        {
          frameId: 'global',
          name: 'Global frame',
          isGlobal: true,
          line: 2,
          locals: [
            { name: 'arr', value: { kind: 'ref', heapId: 'h1' } },
            { name: 'low', value: { kind: 'primitive', typeName: 'int', repr: '0', numValue: 0 } },
            { name: 'high', value: { kind: 'primitive', typeName: 'int', repr: '3', numValue: 3 } },
            { name: 'mid', value: { kind: 'primitive', typeName: 'int', repr: '1', numValue: 1 } },
            { name: 'target', value: { kind: 'primitive', typeName: 'int', repr: '2', numValue: 2 } },
            { name: 'out_of_bounds', value: { kind: 'primitive', typeName: 'int', repr: '99', numValue: 99 } },
          ],
        },
      ],
      heap: {
        h1: {
          id: 'h1',
          kind: 'list',
          typeName: 'list',
          items: [
            { kind: 'primitive', typeName: 'int', repr: '10', numValue: 10 },
            { kind: 'primitive', typeName: 'int', repr: '20', numValue: 20 },
            { kind: 'primitive', typeName: 'int', repr: '30', numValue: 30 },
            { kind: 'primitive', typeName: 'int', repr: '40', numValue: 40 },
          ],
        },
      },
      stdout: '',
      stdoutDelta: '',
      stdinConsumed: 0,
      stdinJustConsumedIndex: null,
    };

    const step1: TraceStep = {
      ...step0,
      index: 1,
      line: 3,
      prevLine: 2,
      frames: [
        {
          ...step0.frames[0]!,
          line: 3,
          locals: [
            { name: 'arr', value: { kind: 'ref', heapId: 'h1' } },
            { name: 'low', value: { kind: 'primitive', typeName: 'int', repr: '2', numValue: 2 } },
            { name: 'high', value: { kind: 'primitive', typeName: 'int', repr: '3', numValue: 3 } },
            { name: 'mid', value: { kind: 'primitive', typeName: 'int', repr: '2', numValue: 2 } },
            { name: 'target', value: { kind: 'primitive', typeName: 'int', repr: '2', numValue: 2 } },
            { name: 'found', value: { kind: 'primitive', typeName: 'bool', repr: 'True', boolValue: true } },
          ],
        },
      ],
      heap: {
        h1: {
          id: 'h1',
          kind: 'list',
          typeName: 'list',
          items: [
            { kind: 'primitive', typeName: 'int', repr: '10', numValue: 10 },
            { kind: 'primitive', typeName: 'int', repr: '99', numValue: 99 },
            { kind: 'primitive', typeName: 'int', repr: '30', numValue: 30 },
            { kind: 'primitive', typeName: 'int', repr: '40', numValue: 40 },
          ],
        },
      },
    };

    const diffs = computeStepDiffs(step0, step1);
    expect(diffs.changedVars.get('global:low')).toEqual({
      prevRepr: '0',
      nextRepr: '2',
      isNew: false,
    });
    expect(diffs.changedVars.get('global:found')).toEqual({
      prevRepr: null,
      nextRepr: 'True',
      isNew: true,
    });
    expect(diffs.changedVars.has('global:high')).toBe(false);
    expect(diffs.changedHeapCells.get('h1')?.get('1')).toEqual({
      prevRepr: '20',
      nextRepr: '99',
    });
    expect(formatTraceValueShort({ kind: 'ref', heapId: 'h1' }, step1.heap)).toBe('list[4]');

    const pointers = computeArrayIndexPointers(step1);
    const arrPtrs = pointers.get('h1');
    expect(arrPtrs?.get(2)).toEqual(['low', 'mid']);
    expect(arrPtrs?.get(3)).toEqual(['high']);
    // Non-pointer integer (`target = 2`) must not attach as an array pointer badge
    expect(arrPtrs?.get(2)).not.toContain('target');
  });

  it('extracts runnable Python snippets and rejects pseudocode, HTML/PHP/JS, and SQL', () => {
    expect(
      extractPythonSnippetFromMarkdown(
        'What is printed?\n\n```python\na = 17\nprint(a // 5, a % 5)\n```',
      ),
    ).toBe('a = 17\nprint(a // 5, a % 5)');

    expect(
      extractPythonSnippetFromMarkdown('Query:\n```sql\nSELECT * FROM books;\n```'),
    ).toBeNull();

    // Pseudocode trace_table is rejected; genuine Python trace_table is accepted
    expect(extractTraceTablePython('A ← [4, 7, 2]\nFOR i ← 1 TO 2 DO\nENDFOR')).toBeNull();
    expect(
      extractTraceTablePython('scores = [45, 72]\nfor i in range(len(scores)):\n    print(scores[i])'),
    ).toContain('for i in range');

    // Fill-in-the-blank reconstruction after grading
    const reconstructed = reconstructFillBlankPython(
      'total_sec = 185\nminutes = total_sec ___(1)___ 60\nseconds = total_sec ___(2)___ 60\nprint(minutes, seconds)',
      'Fill in the operators.',
      [
        { id: '(1)', actual: '//', matched: true, acceptedAnswers: ['//'] },
        { id: '(2)', actual: '/', matched: false, acceptedAnswers: ['%'] },
      ],
    );
    expect(reconstructed).toBe(
      'total_sec = 185\nminutes = total_sec // 60\nseconds = total_sec % 60\nprint(minutes, seconds)',
    );

    // Non-Python fill-in-the-blank (PHP / HTML) is rejected cleanly
    expect(
      reconstructFillBlankPython(
        '<?php $name = $_POST[___(1)___]; echo $name; ?>',
        'Complete the PHP code.',
        [{ id: '(1)', actual: "'user'", matched: true, acceptedAnswers: ["'user'"] }],
      ),
    ).toBeNull();

    expect(isRunnablePythonCode('x = ___(1)___')).toBe(false);
  });

  it('traces all 3 HKDSE python_lab modes (function call, stdin/stdout, setup_code globals), aliasing, matrices, and step-limit truncation', async () => {
    const pyBin = findPythonBinary();
    if (!pyBin) return;

    const sandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });
    const loaded = await new LocalContentSource(path.resolve('fixtures/golden-content'), sandbox).load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    // 1. Function call mode (CD-PY-001)
    const fnQ = loaded.snapshot.questionsById.get('CD-PY-001') as PythonLabQuestion;
    const fnTrace = runPythonTracerViaCli(pyBin, {
      code: fnQ.reference_solution,
      callExpr: 'count_passing([45, 50, 72, 30, 88], 50)',
    });
    expect(fnTrace.ok).toBe(true);
    expect(fnTrace.truncated).toBe(false);
    expect(fnTrace.steps.length).toBeGreaterThan(5);
    expect(fnTrace.steps.some((s) => s.event === 'call' && s.frames.some((f) => f.name === 'count_passing'))).toBe(
      true,
    );
    const fnReturnStep = fnTrace.steps.find(
      (s) => s.event === 'return' && s.frames.some((f) => f.name === 'count_passing' && f.returnValue?.kind === 'primitive'),
    );
    expect(fnReturnStep).toBeDefined();
    expect(fnTrace.steps[fnTrace.steps.length - 1]?.note).toContain('3');

    // 2. I/O-stream mode (CD-PY-IO-001): prompt suppression + stdin consumption + progressive stdout
    const ioQ = loaded.snapshot.questionsById.get('CD-PY-IO-001') as PythonLabQuestion;
    const ioTrace = runPythonTracerViaCli(pyBin, {
      code: ioQ.reference_solution,
      stdin: '4\n45\n50\n88\n62\n',
    });
    expect(ioTrace.ok).toBe(true);
    expect(ioTrace.stdinLines).toEqual(['4', '45', '50', '88', '62']);
    expect(ioTrace.steps.some((s) => s.stdinJustConsumedIndex === 0)).toBe(true);
    expect(ioTrace.steps.some((s) => s.stdinJustConsumedIndex === 4)).toBe(true);
    const finalIoStep = ioTrace.steps[ioTrace.steps.length - 1]!;
    expect(finalIoStep.stdinConsumed).toBe(5);
    expect(finalIoStep.stdout).toBe('3\n88\n');
    expect(finalIoStep.stdout).not.toContain('Enter mark');

    // 2b. I/O EOFError surfaces cleanly as an exception step without hanging
    const eofTrace = runPythonTracerViaCli(pyBin, {
      code: 'a = input("First: ")\nb = input("Second: ")\nprint(a, b)\n',
      stdin: 'only_one\n',
    });
    expect(eofTrace.ok).toBe(false);
    expect(eofTrace.error).toContain('EOFError');
    expect(eofTrace.steps.some((s) => s.event === 'exception' && s.exception?.type === 'EOFError')).toBe(
      true,
    );

    // 3. Pre-defined globals mode (CD-PY-GLOBALS-001): initial setup step + stable heapId + output
    const globalsQ = loaded.snapshot.questionsById.get('CD-PY-GLOBALS-001') as PythonLabQuestion;
    const globalsTrace = runPythonTracerViaCli(pyBin, {
      code: globalsQ.reference_solution,
      setupCode: 'SCORES = [72, 48, 91, 50, 64]\nPASS_MARK = 50\n',
    });
    expect(globalsTrace.ok).toBe(true);
    expect(globalsTrace.steps[0]?.event).toBe('setup');
    const setupScoresBinding = globalsTrace.steps[0]?.frames[0]?.locals.find(
      (b) => b.name === 'SCORES',
    );
    expect(setupScoresBinding?.value.kind).toBe('ref');
    const finalGlobalStep = globalsTrace.steps[globalsTrace.steps.length - 1]!;
    expect(finalGlobalStep.stdout).toBe('50 64 72 91\nCount: 4\n');
    const finalScoresBinding = finalGlobalStep.frames[0]?.locals.find((b) => b.name === 'SCORES');
    // Same stable heapId across SCORES.sort() so dragged card stays anchored
    expect(finalScoresBinding?.value).toEqual(setupScoresBinding?.value);

    // 4. Reference aliasing (b = a), cyclic list safety, and 2D matrix detection
    const aliasTrace = runPythonTracerViaCli(pyBin, {
      code: [
        'a = [1, 2, 3]',
        'b = a',
        'b[1] = 99',
        'grid = [[1, 2], [3, 4]]',
        'cyc = []',
        'cyc.append(cyc)',
      ].join('\n'),
    });
    expect(aliasTrace.ok).toBe(true);
    const lastAlias = aliasTrace.steps[aliasTrace.steps.length - 1]!;
    const aBind = lastAlias.frames[0]?.locals.find((l) => l.name === 'a');
    const bBind = lastAlias.frames[0]?.locals.find((l) => l.name === 'b');
    expect(aBind?.value.kind).toBe('ref');
    expect(bBind?.value).toEqual(aBind?.value);
    if (aBind?.value.kind === 'ref') {
      const listObj = lastAlias.heap[aBind.value.heapId];
      expect(listObj?.kind).toBe('list');
      if (listObj?.kind === 'list') {
        expect(listObj.items[1]).toMatchObject({ kind: 'primitive', repr: '99' });
      }
    }
    const gridBind = lastAlias.frames[0]?.locals.find((l) => l.name === 'grid');
    expect(gridBind?.value.kind).toBe('ref');
    if (gridBind?.value.kind === 'ref') {
      expect(lastAlias.heap[gridBind.value.heapId]?.kind).toBe('matrix');
    }

    // 5. Hard step cap (`maxSteps`) truncates infinite loops cleanly
    const infTrace = runPythonTracerViaCli(pyBin, {
      code: 'x = 0\nwhile True:\n    x += 1\n',
      maxSteps: 35,
    });
    expect(infTrace.ok).toBe(true);
    expect(infTrace.truncated).toBe(true);
    expect(infTrace.steps).toHaveLength(35);
    expect(infTrace.maxSteps).toBe(35);

    // 6. Syntax error fails fast with line number
    const syntaxTrace = runPythonTracerViaCli(pyBin, {
      code: 'x = 1\nif x == 1\n    print(x)\n',
    });
    expect(syntaxTrace.ok).toBe(false);
    expect(syntaxTrace.error).toContain('SyntaxError');
    expect(syntaxTrace.error).toContain('line 2');

    // 7. StaticPlatformClient.tracePython delegates cleanly with zero network requests
    const bundle: StaticContentBundle = {
      generatedAt: new Date().toISOString(),
      sourceLabel: 'local:golden-content',
      commitSha: 'viz-test',
      syllabus: loaded.snapshot.syllabus,
      questions: [...loaded.snapshot.questions],
      datasets: {},
    };
    const staticClient = new StaticPlatformClient({
      progressStore: new LocalProgressStore(makeMemoryStorage()),
      bundleLoader: async () => bundle,
      pythonRunner: {
        getState: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        warmup: async () => ({ status: 'ready', error: null }),
        execute: async () => ({ ok: true, stdout: '', durationMs: 1, testResults: [] }),
        trace: async (opts) => runPythonTracerViaCli(pyBin, opts),
      },
    });
    const clientTrace = await staticClient.tracePython({
      code: 'i = 0\narr = [5, 10]\nprint(arr[i])\n',
    });
    expect(clientTrace.ok).toBe(true);
    expect(clientTrace.steps[clientTrace.steps.length - 1]?.stdout).toBe('5\n');
  });

  it('computes non-overlapping frame/heap auto-layout, cursor-anchored zoom, fit viewport, and bidirectional Bézier arrows', () => {
    const frames: TraceStep['frames'] = [
      {
        frameId: 'global',
        name: 'Global frame',
        isGlobal: true,
        line: 5,
        locals: [
          { name: 'arr', value: { kind: 'ref', heapId: 'h1' } },
          { name: 'x', value: { kind: 'primitive', typeName: 'int', repr: '10', numValue: 10 } },
        ],
      },
      {
        frameId: 'f1',
        name: 'binary_search',
        isGlobal: false,
        line: 3,
        locals: [
          { name: 'low', value: { kind: 'primitive', typeName: 'int', repr: '0', numValue: 0 } },
          { name: 'high', value: { kind: 'primitive', typeName: 'int', repr: '3', numValue: 3 } },
        ],
      },
    ];
    const heap: TraceStep['heap'] = {
      h1: {
        id: 'h1',
        kind: 'list',
        typeName: 'list',
        items: [
          { kind: 'primitive', typeName: 'int', repr: '1', numValue: 1 },
          { kind: 'primitive', typeName: 'int', repr: '2', numValue: 2 },
        ],
      },
      h2: {
        id: 'h2',
        kind: 'dict',
        typeName: 'dict',
        entries: [],
      },
    };

    // 1. Auto-layout places frames in left column and heap cards in right column without overlap
    const layout = computeAutoCanvasLayout(frames, heap);
    expect(layout.frames.global!.x).toBe(20);
    expect(layout.frames.f1!.y).toBeGreaterThan(layout.frames.global!.y);
    expect(layout.heap.h1!.x).toBeGreaterThan(layout.frames.global!.x + 200);
    expect(layout.heap.h2!.y).toBeGreaterThan(layout.heap.h1!.y);

    // 2. Fit viewport clamps zoom and centers all cards cleanly inside viewport
    const fitted = computeFitViewport(
      [
        { x: 20, y: 18, width: 232, height: 100 },
        { x: 304, y: 18, width: 240, height: 120 },
      ],
      700,
      420,
    );
    expect(fitted.zoom).toBeGreaterThanOrEqual(MIN_CANVAS_ZOOM);
    expect(fitted.zoom).toBeLessThanOrEqual(1.05);
    expect(Number.isFinite(fitted.panX)).toBe(true);
    expect(Number.isFinite(fitted.panY)).toBe(true);

    // 3. Cursor-anchored zoom keeps the world point under the mouse stationary
    const startVp = { panX: 40, panY: 20, zoom: 1 };
    const anchorX = 240;
    const anchorY = 120;
    const worldBeforeX = (anchorX - startVp.panX) / startVp.zoom;
    const worldBeforeY = (anchorY - startVp.panY) / startVp.zoom;
    const zoomed = zoomViewportAroundPoint(startVp, 1.3, anchorX, anchorY);
    const worldAfterX = (anchorX - zoomed.panX) / zoomed.zoom;
    const worldAfterY = (anchorY - zoomed.panY) / zoomed.zoom;
    expect(Math.abs(worldAfterX - worldBeforeX)).toBeLessThan(1.5);
    expect(Math.abs(worldAfterY - worldBeforeY)).toBeLessThan(1.5);

    // 3b. Direct proportional wheel zoom & two-finger touch pinch zoom
    const gentleWheelIn = computeWheelZoomFactor(-40, 0, false);
    const strongWheelIn = computeWheelZoomFactor(-120, 0, false);
    const wheelOut = computeWheelZoomFactor(120, 0, false);
    const pinchIn = computeWheelZoomFactor(-25, 0, true);
    expect(gentleWheelIn).toBeGreaterThan(1);
    expect(strongWheelIn).toBeGreaterThan(gentleWheelIn);
    expect(wheelOut).toBeLessThan(1);
    expect(pinchIn).toBeGreaterThan(1.1);
    // Line-mode (deltaMode=1) scales smoothly too
    expect(computeWheelZoomFactor(-3, 1, false)).toBeGreaterThan(1.05);
    // Extreme delta stays safely clamped
    expect(computeWheelZoomFactor(-5000, 0, false)).toBeLessThanOrEqual(1.5);
    expect(computeWheelZoomFactor(5000, 0, false)).toBeGreaterThanOrEqual(0.65);

    const pinched = zoomViewportFromPinch(
      { panX: 0, panY: 0, zoom: 1 },
      100,
      150,
      { x: 200, y: 100 },
      { x: 220, y: 110 },
    );
    expect(pinched.zoom).toBe(1.5);
    // World point (200, 100) moved cleanly under new midpoint (220, 110)
    expect((220 - pinched.panX) / pinched.zoom).toBeCloseTo(200, 1);
    expect((110 - pinched.panY) / pinched.zoom).toBeCloseTo(100, 1);

    // 4. Clamping guards
    expect(clampZoom(0.1)).toBe(MIN_CANVAS_ZOOM);
    expect(clampZoom(9.9)).toBe(MAX_CANVAS_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampSplitRatio(0.05, 0.25, 0.7)).toBe(0.25);
    expect(clampSplitRatio(0.95, 0.25, 0.7)).toBe(0.7);

    // 5. Bézier arrow adapts when target heap card is dragged right vs left of source frame
    const rightPath = computeBezierArrowPath(
      { x: 220, y: 80 },
      { x: 340, y: 60, width: 180, height: 100 },
    );
    expect(rightPath).toContain('M 220.0 80.0 C');
    expect(rightPath).toMatch(/336\.0 82\.0$/); // leftEdge (340) - 4

    const leftDraggedPath = computeBezierArrowPath(
      { x: 400, y: 80 },
      { x: 60, y: 60, width: 180, height: 100 },
    );
    expect(leftDraggedPath).toContain('M 400.0 80.0 C');
    expect(leftDraggedPath).toMatch(/244\.0 82\.0$/); // rightEdge (240) + 4
  });

  it('keeps visualizer and workspace code synchronized two-way while preserving launchId', () => {
    let workspaceCode = 'x = 1';
    const session = {
      launchId: 42,
      sourceId: 'CD-PY-001',
      code: workspaceCode,
      onCodeChange: (next: string) => {
        workspaceCode = next;
      },
    };

    // Visualizer -> Workspace live sync
    const afterVizEdit = applyVisualizerCodeEdit(session, 'x = 2\nprint(x)');
    expect(workspaceCode).toBe('x = 2\nprint(x)');
    expect(afterVizEdit?.code).toBe('x = 2\nprint(x)');
    expect(afterVizEdit?.launchId).toBe(42);

    // Workspace -> Visualizer live sync (matching sourceId)
    const afterLabEdit = applyExternalCodeSync(afterVizEdit, 'CD-PY-001', 'x = 3\nprint(x)');
    expect(afterLabEdit?.code).toBe('x = 3\nprint(x)');
    expect(afterLabEdit?.launchId).toBe(42);

    // Unrelated question sourceId does not overwrite active session
    const ignoredEdit = applyExternalCodeSync(afterLabEdit, 'OTHER-Q', 'should_not_apply');
    expect(ignoredEdit).toBe(afterLabEdit);
    expect(ignoredEdit?.code).toBe('x = 3\nprint(x)');
  });
});
