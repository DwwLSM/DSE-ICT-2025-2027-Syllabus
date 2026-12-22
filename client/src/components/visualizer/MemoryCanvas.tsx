/**
 * Language-Agnostic Interactive Memory & Reference Canvas (Frames + Draggable Heap + SVG Bézier Arrows)
 *
 * State Invariants:
 * - Consumes strictly the language-agnostic `TraceStep` / `StepDiffSummary` contract (`shared/executionTrace.ts`), ready for Python (`OPT_MENTOR`), C++ (`OPT_CPP`), and SpaceLang (`OPT_SP`) tracers without UI changes.
 * - Preserves user-dragged heap card `(x, y)` coordinates across steps keyed by stable `heapId`, recalculating cubic Bézier SVG reference arrows live during drag and resize.
 * - Anchors HKDSE index-pointer badges (`i`, `j`, `low`, `mid`, `high`, `top`, `front`, `rear`, `head`, `cur`, `prev`, ...) cleanly beneath matching cells of visible 1D arrays.
 *
 * Ownership & Boundaries:
 * - Pure React/SVG visualization component owned by `client/src/components/visualizer/`.
 *
 * Concurrency & Performance:
 * - Arrow measurement batches via `requestAnimationFrame` on step change, resize, scroll, or active drag; bounded by `MAX_HEAP_OBJECTS` (40).
 *
 * Non-Goals / Anti-Patterns:
 * - Never parses Python syntax or executes code here.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GripVertical, RotateCcw } from 'lucide-react';
import {
  computeArrayIndexPointers,
  computeStepDiffs,
  formatTraceValueShort,
} from '../../../../shared/executionTrace.js';
import type {
  HeapObject,
  TraceStep,
  TraceValue,
} from '../../../../shared/executionTrace.js';

interface Point {
  x: number;
  y: number;
}

interface ArrowEdge {
  id: string;
  fromAnchorId: string;
  toHeapId: string;
  highlighted: boolean;
  aliased: boolean;
}

interface MeasuredArrow {
  id: string;
  path: string;
  highlighted: boolean;
  aliased: boolean;
}

export interface MemoryCanvasProps {
  step: TraceStep;
  prevStep: TraceStep | null;
  /** Changing this key (e.g. new trace run) resets manually dragged heap card positions */
  layoutResetKey: string | number;
}

const POINTER_COLORS = [
  'var(--viz-ptr-1)',
  'var(--viz-ptr-2)',
  'var(--viz-ptr-3)',
  'var(--viz-ptr-4)',
];

function pointerColorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return POINTER_COLORS[Math.abs(hash) % POINTER_COLORS.length]!;
}

function estimateHeapCardHeight(obj: HeapObject): number {
  switch (obj.kind) {
    case 'function':
      return 58;
    case 'list':
    case 'tuple':
    case 'set':
      return 112;
    case 'matrix':
      return 54 + obj.rows.length * 30;
    case 'dict':
      return 56 + Math.max(1, obj.entries.length) * 28;
    case 'object':
      return 56 + Math.max(1, obj.fields.length) * 28;
  }
}

export const MemoryCanvas: React.FC<MemoryCanvasProps> = ({
  step,
  prevStep,
  layoutResetKey,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const heapContainerRef = useRef<HTMLDivElement | null>(null);

  const [manualPositions, setManualPositions] = useState<Record<string, Point>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragMetaRef = useRef<{
    heapId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [arrows, setArrows] = useState<MeasuredArrow[]>([]);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    setManualPositions({});
  }, [layoutResetKey]);

  const diffs = useMemo(() => computeStepDiffs(prevStep, step), [prevStep, step]);
  const arrayPointers = useMemo(() => computeArrayIndexPointers(step), [step]);

  const heapEntries = useMemo(() => Object.values(step.heap), [step.heap]);

  // Count incoming references per heap object to highlight reference aliasing (e.g. b = a)
  const refCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const bump = (val: TraceValue): void => {
      if (val.kind === 'ref') {
        counts.set(val.heapId, (counts.get(val.heapId) ?? 0) + 1);
      }
    };
    for (const frame of step.frames) {
      for (const b of frame.locals) bump(b.value);
      if (frame.returnValue) bump(frame.returnValue);
    }
    for (const obj of heapEntries) {
      if (obj.kind === 'list' || obj.kind === 'tuple' || obj.kind === 'set') {
        for (const item of obj.items) bump(item);
      } else if (obj.kind === 'dict') {
        for (const e of obj.entries) bump(e.value);
      } else if (obj.kind === 'object') {
        for (const f of obj.fields) bump(f.value);
      }
    }
    return counts;
  }, [step.frames, heapEntries]);

  // Collect all reference edges (frame -> heap and heap -> heap)
  const edges = useMemo<ArrowEdge[]>(() => {
    const list: ArrowEdge[] = [];
    for (const frame of step.frames) {
      for (const b of frame.locals) {
        if (b.value.kind === 'ref' && step.heap[b.value.heapId]) {
          const anchorId = `frame:${frame.frameId}:${b.name}`;
          const isChanged = diffs.changedVars.has(`${frame.frameId}:${b.name}`);
          list.push({
            id: `${anchorId}->${b.value.heapId}`,
            fromAnchorId: anchorId,
            toHeapId: b.value.heapId,
            highlighted: isChanged,
            aliased: (refCounts.get(b.value.heapId) ?? 0) > 1,
          });
        }
      }
      if (frame.returnValue?.kind === 'ref' && step.heap[frame.returnValue.heapId]) {
        const anchorId = `frame:${frame.frameId}:__return__`;
        list.push({
          id: `${anchorId}->${frame.returnValue.heapId}`,
          fromAnchorId: anchorId,
          toHeapId: frame.returnValue.heapId,
          highlighted: true,
          aliased: (refCounts.get(frame.returnValue.heapId) ?? 0) > 1,
        });
      }
    }

    for (const obj of heapEntries) {
      if (obj.kind === 'list' || obj.kind === 'tuple' || obj.kind === 'set') {
        obj.items.forEach((item, idx) => {
          if (item.kind === 'ref' && step.heap[item.heapId]) {
            const anchorId = `heap:${obj.id}:item:${idx}`;
            list.push({
              id: `${anchorId}->${item.heapId}`,
              fromAnchorId: anchorId,
              toHeapId: item.heapId,
              highlighted: diffs.changedHeapCells.get(obj.id)?.has(String(idx)) ?? false,
              aliased: (refCounts.get(item.heapId) ?? 0) > 1,
            });
          }
        });
      } else if (obj.kind === 'dict') {
        obj.entries.forEach((entry, idx) => {
          if (entry.value.kind === 'ref' && step.heap[entry.value.heapId]) {
            const anchorId = `heap:${obj.id}:dict:${idx}`;
            list.push({
              id: `${anchorId}->${entry.value.heapId}`,
              fromAnchorId: anchorId,
              toHeapId: entry.value.heapId,
              highlighted: false,
              aliased: (refCounts.get(entry.value.heapId) ?? 0) > 1,
            });
          }
        });
      } else if (obj.kind === 'object') {
        obj.fields.forEach((field) => {
          if (field.value.kind === 'ref' && step.heap[field.value.heapId]) {
            const anchorId = `heap:${obj.id}:field:${field.name}`;
            list.push({
              id: `${anchorId}->${field.value.heapId}`,
              fromAnchorId: anchorId,
              toHeapId: field.value.heapId,
              highlighted: diffs.changedHeapCells.get(obj.id)?.has(`f:${field.name}`) ?? false,
              aliased: (refCounts.get(field.value.heapId) ?? 0) > 1,
            });
          }
        });
      }
    }
    return list;
  }, [step.frames, step.heap, heapEntries, diffs, refCounts]);

  // Compute default auto-layout positions for heap cards not manually dragged yet
  const effectivePositions = useMemo(() => {
    const map: Record<string, Point> = {};
    let nextY = 12;
    for (const obj of heapEntries) {
      const manual = manualPositions[obj.id];
      if (manual) {
        map[obj.id] = manual;
      } else {
        map[obj.id] = { x: 18, y: nextY };
      }
      nextY += estimateHeapCardHeight(obj) + 18;
    }
    return map;
  }, [heapEntries, manualPositions]);

  // Compute required minimum height of the heap plane so scrollbars cover all cards
  const heapPlaneHeight = useMemo(() => {
    let maxBottom = 220;
    for (const obj of heapEntries) {
      const pos = effectivePositions[obj.id];
      if (pos) {
        maxBottom = Math.max(maxBottom, pos.y + estimateHeapCardHeight(obj) + 42);
      }
    }
    return maxBottom;
  }, [heapEntries, effectivePositions]);

  // Measure DOM anchors and compute smooth cubic Bézier SVG paths
  const recomputeArrows = useCallback(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    setStageSize({
      w: Math.max(stageEl.scrollWidth, stageRect.width),
      h: Math.max(stageEl.scrollHeight, stageRect.height),
    });

    if (edges.length === 0) {
      setArrows([]);
      return;
    }

    const scrollLeft = stageEl.scrollLeft;
    const scrollTop = stageEl.scrollTop;
    const nextArrows: MeasuredArrow[] = [];

    for (const edge of edges) {
      const fromEl = stageEl.querySelector<HTMLElement>(
        `[data-anchor-from="${CSS.escape(edge.fromAnchorId)}"]`,
      );
      const toEl = stageEl.querySelector<HTMLElement>(
        `[data-heap-target="${CSS.escape(edge.toHeapId)}"]`,
      );
      if (!fromEl || !toEl) continue;

      const fromRect = fromEl.getBoundingClientRect();
      const toRect = toEl.getBoundingClientRect();

      const x1 = fromRect.left - stageRect.left + scrollLeft + fromRect.width / 2;
      const y1 = fromRect.top - stageRect.top + scrollTop + fromRect.height / 2;
      const x2 = toRect.left - stageRect.left + scrollLeft;
      const y2 = toRect.top - stageRect.top + scrollTop + Math.min(20, toRect.height / 2);

      const dx = x2 - x1;
      const curve = Math.max(36, Math.min(130, Math.abs(dx) * 0.48));
      const cx1 = x1 + curve;
      const cx2 = dx >= 24 ? x2 - curve : x2 - Math.max(48, curve);
      const path = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx1.toFixed(1)} ${y1.toFixed(1)}, ${cx2.toFixed(1)} ${y2.toFixed(1)}, ${(x2 - 4).toFixed(1)} ${y2.toFixed(1)}`;

      nextArrows.push({
        id: edge.id,
        path,
        highlighted: edge.highlighted,
        aliased: edge.aliased,
      });
    }

    setArrows(nextArrows);
  }, [edges]);

  useLayoutEffect(() => {
    const raf = window.requestAnimationFrame(recomputeArrows);
    return () => window.cancelAnimationFrame(raf);
  }, [recomputeArrows, step, manualPositions]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      window.requestAnimationFrame(recomputeArrows);
    });
    ro.observe(stageEl);
    return () => ro.disconnect();
  }, [recomputeArrows]);

  // Heap card drag handlers (Pointer Events for crisp mouse & touch dragging)
  const handleCardPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    heapId: string,
  ): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = effectivePositions[heapId] ?? { x: 18, y: 12 };
    dragMetaRef.current = {
      heapId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    };
    setDraggingId(heapId);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCardPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const meta = dragMetaRef.current;
    if (!meta) return;
    const dx = e.clientX - meta.startClientX;
    const dy = e.clientY - meta.startClientY;
    const nextX = Math.max(4, Math.round(meta.origX + dx));
    const nextY = Math.max(4, Math.round(meta.origY + dy));
    setManualPositions((prev) => ({
      ...prev,
      [meta.heapId]: { x: nextX, y: nextY },
    }));
  };

  const handleCardPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragMetaRef.current) return;
    dragMetaRef.current = null;
    setDraggingId(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const renderInlineValue = (
    val: TraceValue,
    anchorId?: string,
  ): React.ReactNode => {
    if (val.kind === 'null') {
      return <span className="viz-val viz-val-null">{val.repr}</span>;
    }
    if (val.kind === 'primitive') {
      const cls =
        val.typeName === 'str'
          ? 'viz-val-str'
          : val.typeName === 'bool'
            ? 'viz-val-bool'
            : val.typeName === 'int' || val.typeName === 'float'
              ? 'viz-val-num'
              : 'viz-val-other';
      return <span className={`viz-val ${cls}`}>{val.repr}</span>;
    }
    return (
      <span className="viz-ref-cell">
        <span
          className="viz-ref-dot"
          data-anchor-from={anchorId}
          title={`Reference to ${val.heapId} (${formatTraceValueShort(val, step.heap)})`}
        />
      </span>
    );
  };

  const hasManualLayout = Object.keys(manualPositions).length > 0;

  return (
    <div className="viz-memory-root">
      <div className="viz-memory-subheader">
        <div className="viz-memory-col-title">Frames</div>
        <div className="viz-memory-col-title viz-memory-col-title-heap">
          <span>Objects / Heap</span>
          <span className="viz-heap-hint">Drag cards to arrange</span>
          {hasManualLayout && (
            <button
              type="button"
              className="btn btn-ghost btn-sm viz-reset-layout-btn"
              onClick={() => setManualPositions({})}
              title="Reset heap card layout"
            >
              <RotateCcw size={12} /> Reset Layout
            </button>
          )}
        </div>
      </div>

      <div
        ref={stageRef}
        className="viz-memory-stage"
        onScroll={() => window.requestAnimationFrame(recomputeArrows)}
      >
        {/* SVG Bézier Reference Arrow Overlay */}
        <svg
          className="viz-arrow-svg"
          width={stageSize.w || '100%'}
          height={stageSize.h || '100%'}
          aria-hidden="true"
        >
          <defs>
            <marker
              id="viz-arrow-head"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--viz-arrow)" />
            </marker>
            <marker
              id="viz-arrow-head-hi"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--viz-arrow-hi)" />
            </marker>
            <marker
              id="viz-arrow-head-alias"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--viz-arrow-alias)" />
            </marker>
          </defs>
          {arrows.map((a) => (
            <path
              key={a.id}
              d={a.path}
              className={`viz-arrow-path ${a.highlighted ? 'highlighted' : ''} ${a.aliased ? 'aliased' : ''}`}
              markerEnd={
                a.highlighted
                  ? 'url(#viz-arrow-head-hi)'
                  : a.aliased
                    ? 'url(#viz-arrow-head-alias)'
                    : 'url(#viz-arrow-head)'
              }
            />
          ))}
        </svg>

        {/* Left Column: Call Stack Frames */}
        <div className="viz-frames-col">
          {step.frames.length === 0 ? (
            <div className="viz-empty-note">No active stack frames yet.</div>
          ) : (
            step.frames.map((frame, fIdx) => {
              const isActive = fIdx === step.frames.length - 1;
              return (
                <div
                  key={frame.frameId}
                  className={`viz-frame-card ${isActive ? 'active' : ''} ${frame.isGlobal ? 'global' : ''}`}
                >
                  <div className="viz-frame-header">
                    <span className="viz-frame-name">{frame.name}</span>
                    {frame.line > 0 && (
                      <span className="viz-frame-line">line {frame.line}</span>
                    )}
                  </div>

                  {frame.locals.length === 0 && !frame.returnValue ? (
                    <div className="viz-frame-empty">(no variables yet)</div>
                  ) : (
                    <div className="viz-frame-vars">
                      {frame.locals.map((binding) => {
                        const varKey = `${frame.frameId}:${binding.name}`;
                        const diff = diffs.changedVars.get(varKey);
                        const anchorId = `frame:${frame.frameId}:${binding.name}`;
                        return (
                          <div
                            key={diff ? `${binding.name}-s${step.index}` : binding.name}
                            className={`viz-var-row ${diff ? 'viz-diff-pulse' : ''}`}
                          >
                            <span className="viz-var-name">{binding.name}</span>
                            <div className="viz-var-val-wrap">
                              {renderInlineValue(binding.value, anchorId)}
                              {diff && diff.prevRepr !== null && binding.value.kind !== 'ref' && (
                                <span className="viz-delta-tag" title={`Changed from ${diff.prevRepr}`}>
                                  {diff.prevRepr} → {diff.nextRepr}
                                </span>
                              )}
                              {diff && diff.isNew && binding.value.kind !== 'ref' && (
                                <span className="viz-delta-tag viz-delta-new">new</span>
                              )}
                            </div>
                          </div>
                        );
                      })}

                      {frame.returnValue && (
                        <div className="viz-var-row viz-return-row viz-diff-pulse">
                          <span className="viz-var-name">return</span>
                          <div className="viz-var-val-wrap">
                            {renderInlineValue(
                              frame.returnValue,
                              `frame:${frame.frameId}:__return__`,
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Right Plane: Draggable Heap Cards */}
        <div
          ref={heapContainerRef}
          className="viz-heap-plane"
          style={{ minHeight: heapPlaneHeight }}
        >
          {heapEntries.length === 0 ? (
            <div className="viz-empty-note" style={{ marginTop: 18 }}>
              Primitive values live directly inside stack frames. Lists, grids, dicts, and objects
              appear here when created.
            </div>
          ) : (
            heapEntries.map((obj) => {
              const pos = effectivePositions[obj.id] ?? { x: 18, y: 12 };
              const cellDiffs = diffs.changedHeapCells.get(obj.id);
              const isNew = diffs.newHeapIds.has(obj.id);
              const incomingCount = refCounts.get(obj.id) ?? 0;
              const isAliased = incomingCount > 1;
              const ptrsByIndex = arrayPointers.get(obj.id);

              return (
                <div
                  key={obj.id}
                  data-heap-target={obj.id}
                  className={`viz-heap-card ${draggingId === obj.id ? 'dragging' : ''} ${isNew ? 'viz-card-new' : ''} ${isAliased ? 'aliased' : ''}`}
                  style={{
                    transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
                  }}
                >
                  <div
                    className="viz-heap-header"
                    onPointerDown={(e) => handleCardPointerDown(e, obj.id)}
                    onPointerMove={handleCardPointerMove}
                    onPointerUp={handleCardPointerUp}
                    onPointerCancel={handleCardPointerUp}
                    title="Drag to move object card"
                  >
                    <span className="viz-heap-drag-title">
                      <GripVertical size={12} className="viz-grip-icon" />
                      <span className="viz-heap-type">{obj.typeName}</span>
                    </span>
                    <span className="viz-heap-badges">
                      {isAliased && (
                        <span className="viz-alias-pill" title="Multiple variables reference this same object">
                          {incomingCount} refs
                        </span>
                      )}
                      <span className="viz-heap-id">{obj.id}</span>
                    </span>
                  </div>

                  {/* Sequence: list / tuple / set with HKDSE Index-Pointer Badges */}
                  {(obj.kind === 'list' || obj.kind === 'tuple' || obj.kind === 'set') && (
                    <div className="viz-seq-body">
                      {obj.items.length === 0 ? (
                        <span className="viz-empty-seq">empty {obj.kind}</span>
                      ) : (
                        <div className="viz-seq-cells">
                          {obj.items.map((item, idx) => {
                            const cDiff = cellDiffs?.get(String(idx));
                            const ptrs = ptrsByIndex?.get(idx) ?? [];
                            return (
                              <div key={idx} className="viz-seq-cell-col">
                                <div
                                  key={cDiff ? `${idx}-s${step.index}` : idx}
                                  className={`viz-seq-cell ${cDiff ? 'viz-diff-pulse' : ''}`}
                                  title={
                                    cDiff && cDiff.prevRepr !== null
                                      ? `Index ${idx}: ${cDiff.prevRepr} → ${cDiff.nextRepr}`
                                      : `Index ${idx}`
                                  }
                                >
                                  {obj.kind !== 'set' && (
                                    <span className="viz-cell-idx">{idx}</span>
                                  )}
                                  <div className="viz-cell-val">
                                    {renderInlineValue(item, `heap:${obj.id}:item:${idx}`)}
                                  </div>
                                  {cDiff && cDiff.prevRepr !== null && item.kind !== 'ref' && (
                                    <span className="viz-cell-prev">{cDiff.prevRepr}→</span>
                                  )}
                                </div>

                                {ptrs.length > 0 && (
                                  <div className="viz-ptr-stack" aria-label={`Pointers at index ${idx}`}>
                                    {ptrs.map((pName) => (
                                      <span
                                        key={pName}
                                        className="viz-ptr-badge"
                                        style={{
                                          ['--ptr-color' as string]: pointerColorFor(pName),
                                        }}
                                      >
                                        <span className="viz-ptr-caret" />
                                        {pName}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          {obj.truncated && <span className="viz-trunc-pill">…</span>}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2D Matrix Grid */}
                  {obj.kind === 'matrix' && (
                    <div className="viz-matrix-wrap">
                      <table className="viz-matrix-table">
                        <thead>
                          <tr>
                            <th className="viz-matrix-corner" />
                            {(obj.rows[0] ?? []).map((_, cIdx) => (
                              <th key={cIdx}>{cIdx}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {obj.rows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              <th className="viz-matrix-row-idx">{rIdx}</th>
                              {row.map((cell, cIdx) => {
                                const cDiff = cellDiffs?.get(`${rIdx},${cIdx}`);
                                return (
                                  <td
                                    key={cDiff ? `${rIdx}-${cIdx}-s${step.index}` : `${rIdx}-${cIdx}`}
                                    className={cDiff ? 'viz-diff-pulse' : ''}
                                    title={
                                      cDiff && cDiff.prevRepr !== null
                                        ? `[${rIdx}][${cIdx}]: ${cDiff.prevRepr} → ${cDiff.nextRepr}`
                                        : `[${rIdx}][${cIdx}]`
                                    }
                                  >
                                    {renderInlineValue(cell)}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Dictionary Table */}
                  {obj.kind === 'dict' && (
                    <div className="viz-kv-body">
                      {obj.entries.length === 0 ? (
                        <span className="viz-empty-seq">empty dict</span>
                      ) : (
                        <table className="viz-kv-table">
                          <tbody>
                            {obj.entries.map((entry, idx) => (
                              <tr key={idx}>
                                <td className="viz-kv-key">{renderInlineValue(entry.key)}</td>
                                <td className="viz-kv-val">
                                  {renderInlineValue(entry.value, `heap:${obj.id}:dict:${idx}`)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}

                  {/* Class Instance / Object Card */}
                  {obj.kind === 'object' && (
                    <div className="viz-kv-body">
                      {obj.fields.length === 0 ? (
                        <span className="viz-empty-seq">empty instance</span>
                      ) : (
                        <table className="viz-kv-table">
                          <tbody>
                            {obj.fields.map((field) => {
                              const cDiff = cellDiffs?.get(`f:${field.name}`);
                              return (
                                <tr
                                  key={cDiff ? `${field.name}-s${step.index}` : field.name}
                                  className={cDiff ? 'viz-diff-pulse' : ''}
                                >
                                  <td className="viz-kv-key">{field.name}</td>
                                  <td className="viz-kv-val">
                                    {renderInlineValue(
                                      field.value,
                                      `heap:${obj.id}:field:${field.name}`,
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}

                  {/* Function Object */}
                  {obj.kind === 'function' && (
                    <div className="viz-fn-body">
                      <code>def {obj.name}(…)</code>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
