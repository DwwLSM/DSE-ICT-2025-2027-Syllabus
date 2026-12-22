/**
 * Language-Agnostic Execution Trace Contract & Pure Analysis Helpers (Shared Inner Core)
 *
 * State Invariants:
 * - Every `TraceValue` is a closed discriminated union (`primitive | null | ref`); reference aliasing is represented structurally by multiple bindings pointing to the same `heapId`.
 * - Every `HeapObject` is a closed discriminated union (`list | tuple | set | matrix | dict | object | function`) keyed by stable `heapId` across all steps of an `ExecutionTrace`.
 * - Pure diffing (`computeStepDiffs`) and HKDSE index-pointer matching (`computeArrayIndexPointers`) operate strictly on `ExecutionTrace` / `TraceStep` with zero language-specific assumptions, so Python (`OPT_MENTOR`), C++ (`OPT_CPP`), and SpaceLang (`OPT_SP`) tracers share the exact same canvas.
 *
 * Ownership & Boundaries:
 * - Pure TypeScript types and stateless helpers shared across `client/src/components/visualizer/`, `client/src/runtime/`, and `tests/`.
 * - Zero DOM, React, Express, or Pyodide dependencies.
 *
 * Concurrency & Performance:
 * - O(F + H) per step transition where F is frame variable count and H is visible heap cell count (bounded by `MAX_HEAP_OBJECTS` and `MAX_COLLECTION_ITEMS`).
 *
 * Non-Goals / Anti-Patterns:
 * - Never embed Python-specific syntax, Pyodide globals, or React rendering logic in this module.
 */

export type TraceLanguage = 'python' | 'cpp' | 'sp';

export type TraceEventKind = 'setup' | 'step' | 'call' | 'return' | 'exception';

export interface TracePrimitiveValue {
  kind: 'primitive';
  typeName: string;
  repr: string;
  numValue?: number;
  boolValue?: boolean;
}

export interface TraceNullValue {
  kind: 'null';
  typeName: string;
  repr: string;
}

export interface TraceRefValue {
  kind: 'ref';
  heapId: string;
}

export type TraceValue = TracePrimitiveValue | TraceNullValue | TraceRefValue;

export interface HeapSequenceObject {
  id: string;
  kind: 'list' | 'tuple' | 'set';
  typeName: string;
  items: TraceValue[];
  truncated?: boolean;
}

export interface HeapMatrixObject {
  id: string;
  kind: 'matrix';
  typeName: string;
  rows: TraceValue[][];
  truncated?: boolean;
}

export interface HeapDictObject {
  id: string;
  kind: 'dict';
  typeName: string;
  entries: Array<{ key: TraceValue; value: TraceValue }>;
  truncated?: boolean;
}

export interface HeapInstanceObject {
  id: string;
  kind: 'object';
  typeName: string;
  fields: Array<{ name: string; value: TraceValue }>;
  truncated?: boolean;
}

export interface HeapFunctionObject {
  id: string;
  kind: 'function';
  typeName: string;
  name: string;
  qualname?: string;
}

export type HeapObject =
  | HeapSequenceObject
  | HeapMatrixObject
  | HeapDictObject
  | HeapInstanceObject
  | HeapFunctionObject;

export interface TraceVariableBinding {
  name: string;
  value: TraceValue;
}

export interface TraceFrame {
  frameId: string;
  name: string;
  isGlobal: boolean;
  line: number;
  locals: TraceVariableBinding[];
  returnValue?: TraceValue;
}

export interface TraceExceptionInfo {
  type: string;
  message: string;
  line: number;
}

export interface TraceStep {
  index: number;
  event: TraceEventKind;
  /** 1-based next-to-execute line in user source code (0 when program finished or setup snapshot) */
  line: number;
  /** 1-based line that just finished executing, for dual line highlights */
  prevLine: number | null;
  frames: TraceFrame[];
  heap: Record<string, HeapObject>;
  stdout: string;
  stdoutDelta: string;
  stdinConsumed: number;
  stdinJustConsumedIndex: number | null;
  exception?: TraceExceptionInfo;
  note?: string;
}

export interface ExecutionTrace {
  ok: boolean;
  language: TraceLanguage;
  sourceCode: string;
  setupCode?: string;
  callExpr?: string;
  stdinLines: string[];
  steps: TraceStep[];
  truncated: boolean;
  maxSteps: number;
  totalEventsSeen: number;
  error?: string;
  timedOut?: boolean;
  runtimeUnavailable?: boolean;
  durationMs: number;
}

export interface TraceRunOptions {
  code: string;
  stdin?: string;
  setupCode?: string;
  callExpr?: string;
  maxSteps?: number;
}

export const DEFAULT_MAX_TRACE_STEPS = 500;

/**
 * Common HKDSE ICT integer index & pointer variable names that anchor pointer badges
 * beneath visible 1D array cells (binary search, sorting, stacks, circular queues, linked lists).
 */
export const HKDSE_POINTER_NAMES: ReadonlySet<string> = new Set([
  'i',
  'j',
  'k',
  'left',
  'right',
  'low',
  'mid',
  'high',
  'top',
  'front',
  'rear',
  'head',
  'tail',
  'cur',
  'curr',
  'prev',
]);

export interface VariableDiffInfo {
  prevRepr: string | null;
  nextRepr: string;
  isNew: boolean;
}

export interface HeapCellDiffInfo {
  prevRepr: string | null;
  nextRepr: string;
}

export interface StepDiffSummary {
  /** Keyed by `${frameId}:${varName}` */
  changedVars: Map<string, VariableDiffInfo>;
  /** Keyed by `heapId` -> cell key (`"0"`, `"1,2"`, `"k:foo"`, `"f:val"`) -> diff info */
  changedHeapCells: Map<string, Map<string, HeapCellDiffInfo>>;
  /** Heap IDs that appeared for the first time on this step */
  newHeapIds: Set<string>;
}

/**
 * Concise, stable text representation of a TraceValue for diffing and inline `old -> new` badges.
 */
export function formatTraceValueShort(
  val: TraceValue,
  heap: Record<string, HeapObject>,
): string {
  if (val.kind === 'null') return val.repr;
  if (val.kind === 'primitive') return val.repr;

  const target = heap[val.heapId];
  if (!target) return `@${val.heapId}`;

  if (target.kind === 'function') {
    return `fn ${target.name}()`;
  }
  if (target.kind === 'list') {
    return `list[${target.items.length}]`;
  }
  if (target.kind === 'tuple') {
    return `tuple(${target.items.length})`;
  }
  if (target.kind === 'set') {
    return `set{${target.items.length}}`;
  }
  if (target.kind === 'matrix') {
    const cols = target.rows[0]?.length ?? 0;
    return `grid[${target.rows.length}×${cols}]`;
  }
  if (target.kind === 'dict') {
    return `dict{${target.entries.length}}`;
  }
  return `${target.typeName}`;
}

function traceValueSignature(val: TraceValue): string {
  if (val.kind === 'null') return `null:${val.repr}`;
  if (val.kind === 'primitive') return `prim:${val.typeName}:${val.repr}`;
  return `ref:${val.heapId}`;
}

/**
 * Computes variable and heap-cell diffs between `prevStep` and `currStep` so the UI
 * can pulse modified values and display inline `old → new` transitions.
 */
export function computeStepDiffs(
  prevStep: TraceStep | null,
  currStep: TraceStep,
): StepDiffSummary {
  const changedVars = new Map<string, VariableDiffInfo>();
  const changedHeapCells = new Map<string, Map<string, HeapCellDiffInfo>>();
  const newHeapIds = new Set<string>();

  if (!prevStep) {
    // First step: highlight nothing as mutated except initial setup if desired (keep calm on step 0)
    return { changedVars, changedHeapCells, newHeapIds };
  }

  const prevFrameMap = new Map<string, TraceFrame>();
  for (const frame of prevStep.frames) {
    prevFrameMap.set(frame.frameId, frame);
  }

  for (const frame of currStep.frames) {
    const prevFrame = prevFrameMap.get(frame.frameId);
    const prevLocals = new Map<string, TraceValue>();
    if (prevFrame) {
      for (const binding of prevFrame.locals) {
        prevLocals.set(binding.name, binding.value);
      }
    }

    for (const binding of frame.locals) {
      const prevVal = prevLocals.get(binding.name);
      const key = `${frame.frameId}:${binding.name}`;
      if (!prevVal) {
        changedVars.set(key, {
          prevRepr: null,
          nextRepr: formatTraceValueShort(binding.value, currStep.heap),
          isNew: true,
        });
      } else if (traceValueSignature(prevVal) !== traceValueSignature(binding.value)) {
        changedVars.set(key, {
          prevRepr: formatTraceValueShort(prevVal, prevStep.heap),
          nextRepr: formatTraceValueShort(binding.value, currStep.heap),
          isNew: false,
        });
      }
    }
  }

  for (const [heapId, obj] of Object.entries(currStep.heap)) {
    const prevObj = prevStep.heap[heapId];
    if (!prevObj) {
      newHeapIds.add(heapId);
      continue;
    }
    if (prevObj.kind !== obj.kind) {
      newHeapIds.add(heapId);
      continue;
    }

    const cellMap = new Map<string, HeapCellDiffInfo>();

    if (
      (obj.kind === 'list' || obj.kind === 'tuple' || obj.kind === 'set') &&
      (prevObj.kind === 'list' || prevObj.kind === 'tuple' || prevObj.kind === 'set')
    ) {
      for (let idx = 0; idx < obj.items.length; idx++) {
        const currItem = obj.items[idx]!;
        const prevItem = prevObj.items[idx];
        if (!prevItem) {
          cellMap.set(String(idx), {
            prevRepr: null,
            nextRepr: formatTraceValueShort(currItem, currStep.heap),
          });
        } else if (traceValueSignature(prevItem) !== traceValueSignature(currItem)) {
          cellMap.set(String(idx), {
            prevRepr: formatTraceValueShort(prevItem, prevStep.heap),
            nextRepr: formatTraceValueShort(currItem, currStep.heap),
          });
        }
      }
    } else if (obj.kind === 'matrix' && prevObj.kind === 'matrix') {
      for (let r = 0; r < obj.rows.length; r++) {
        const row = obj.rows[r]!;
        const prevRow = prevObj.rows[r];
        for (let c = 0; c < row.length; c++) {
          const currCell = row[c]!;
          const prevCell = prevRow?.[c];
          if (!prevCell) {
            cellMap.set(`${r},${c}`, {
              prevRepr: null,
              nextRepr: formatTraceValueShort(currCell, currStep.heap),
            });
          } else if (traceValueSignature(prevCell) !== traceValueSignature(currCell)) {
            cellMap.set(`${r},${c}`, {
              prevRepr: formatTraceValueShort(prevCell, prevStep.heap),
              nextRepr: formatTraceValueShort(currCell, currStep.heap),
            });
          }
        }
      }
    } else if (obj.kind === 'dict' && prevObj.kind === 'dict') {
      const prevEntries = new Map<string, TraceValue>();
      for (const e of prevObj.entries) {
        prevEntries.set(traceValueSignature(e.key), e.value);
      }
      for (const e of obj.entries) {
        const kSig = traceValueSignature(e.key);
        const prevVal = prevEntries.get(kSig);
        if (!prevVal) {
          cellMap.set(`k:${kSig}`, {
            prevRepr: null,
            nextRepr: formatTraceValueShort(e.value, currStep.heap),
          });
        } else if (traceValueSignature(prevVal) !== traceValueSignature(e.value)) {
          cellMap.set(`k:${kSig}`, {
            prevRepr: formatTraceValueShort(prevVal, prevStep.heap),
            nextRepr: formatTraceValueShort(e.value, currStep.heap),
          });
        }
      }
    } else if (obj.kind === 'object' && prevObj.kind === 'object') {
      const prevFields = new Map<string, TraceValue>();
      for (const f of prevObj.fields) {
        prevFields.set(f.name, f.value);
      }
      for (const f of obj.fields) {
        const prevVal = prevFields.get(f.name);
        if (!prevVal) {
          cellMap.set(`f:${f.name}`, {
            prevRepr: null,
            nextRepr: formatTraceValueShort(f.value, currStep.heap),
          });
        } else if (traceValueSignature(prevVal) !== traceValueSignature(f.value)) {
          cellMap.set(`f:${f.name}`, {
            prevRepr: formatTraceValueShort(prevVal, prevStep.heap),
            nextRepr: formatTraceValueShort(f.value, currStep.heap),
          });
        }
      }
    }

    if (cellMap.size > 0) {
      changedHeapCells.set(heapId, cellMap);
    }
  }

  return { changedVars, changedHeapCells, newHeapIds };
}

/**
 * Matches integer pointer/index variables in the active (and global) frames against
 * visible 1D array/tuple heap objects, returning `heapId -> cellIndex -> variableNames[]`.
 */
export function computeArrayIndexPointers(
  step: TraceStep,
): Map<string, Map<number, string[]>> {
  const result = new Map<string, Map<number, string[]>>();
  if (step.frames.length === 0) return result;

  // Prefer the innermost active frame; fall back to global frame variables not shadowed locally
  const activeFrame = step.frames[step.frames.length - 1]!;
  const globalFrame = step.frames[0]!;

  const pointerValues = new Map<string, number>();
  const considerFrame = (frame: TraceFrame): void => {
    for (const binding of frame.locals) {
      if (pointerValues.has(binding.name)) continue;
      if (!HKDSE_POINTER_NAMES.has(binding.name)) continue;
      if (
        binding.value.kind === 'primitive' &&
        binding.value.typeName === 'int' &&
        typeof binding.value.numValue === 'number' &&
        Number.isInteger(binding.value.numValue)
      ) {
        pointerValues.set(binding.name, binding.value.numValue);
      }
    }
  };

  considerFrame(activeFrame);
  if (globalFrame.frameId !== activeFrame.frameId) {
    considerFrame(globalFrame);
  }

  if (pointerValues.size === 0) return result;

  for (const [heapId, obj] of Object.entries(step.heap)) {
    if (obj.kind !== 'list' && obj.kind !== 'tuple') continue;
    const len = obj.items.length;
    if (len === 0) continue;

    const byIndex = new Map<number, string[]>();
    for (const [varName, idxVal] of pointerValues.entries()) {
      if (idxVal >= 0 && idxVal < len) {
        const list = byIndex.get(idxVal) ?? [];
        list.push(varName);
        byIndex.set(idxVal, list);
      }
    }

    if (byIndex.size > 0) {
      result.set(heapId, byIndex);
    }
  }

  return result;
}
