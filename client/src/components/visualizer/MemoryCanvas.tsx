/**
 * Language-Agnostic Unified Spatial Memory Canvas (Draggable Frames & Heap + Pan/Zoom + Live Bézier Arrows)
 *
 * State Invariants:
 * - Consumes strictly the language-agnostic `TraceStep` contract (`shared/executionTrace.ts`) and pure geometry core (`shared/visualizerLayout.ts`).
 * - Both Stack Frame cards and Heap Object cards live in one unified world-space plane and are draggable from anywhere on the card body.
 * - Dragged `(x, y)` positions for both frames and heap objects persist across timeline scrubbing; cubic Bézier SVG reference arrows recalculate live during drag of either end.
 * - Dragging empty canvas space pans smoothly; `Ctrl/Cmd + wheel` and toolbar buttons zoom smoothly; `Fit View` and `Auto-Layout` restore clean framing without losing trace state.
 *
 * Ownership & Boundaries:
 * - Pure React/SVG spatial canvas owned by `client/src/components/visualizer/`.
 *
 * Concurrency & Performance:
 * - GPU-accelerated `translate3d` transforms with zero transition fighting active pointer drags; arrow measurement batches via `requestAnimationFrame`.
 *
 * Non-Goals / Anti-Patterns:
 * - Never parses Python syntax or executes code here.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GripVertical, LayoutGrid, Maximize2, Minus, Plus } from 'lucide-react';
import {
  computeArrayIndexPointers,
  computeStepDiffs,
  formatTraceValueShort,
} from '../../../../shared/executionTrace.js';
import type { TraceStep, TraceValue } from '../../../../shared/executionTrace.js';
import {
  CANVAS_ZOOM_STEP,
  clampZoom,
  computeAutoCanvasLayout,
  computeBezierArrowPath,
  computeFitViewport,
  computeWheelZoomFactor,
  estimateFrameCardSize,
  estimateHeapCardSize,
  zoomViewportAroundPoint,
  zoomViewportFromPinch,
} from '../../../../shared/visualizerLayout.js';
import type {
  CanvasPoint,
  CanvasRect,
  CanvasViewport,
} from '../../../../shared/visualizerLayout.js';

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
  /** Changing this key (e.g. launching a different question) resets manual positions & viewport */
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

export const MemoryCanvas: React.FC<MemoryCanvasProps> = ({
  step,
  prevStep,
  layoutResetKey,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);

  const [viewport, setViewport] = useState<CanvasViewport>({ panX: 0, panY: 0, zoom: 1 });
  const viewportStateRef = useRef<CanvasViewport>(viewport);
  viewportStateRef.current = viewport;
  const [manualFramePositions, setManualFramePositions] = useState<Record<string, CanvasPoint>>({});
  const [manualHeapPositions, setManualHeapPositions] = useState<Record<string, CanvasPoint>>({});
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [arrows, setArrows] = useState<MeasuredArrow[]>([]);

  // Active touch pointers for two-finger pinch-to-zoom on touchscreens
  const touchPointersRef = useRef<Map<number, CanvasPoint>>(new Map());

  const dragMetaRef = useRef<
    | {
        kind: 'frame' | 'heap';
        id: string;
        startClientX: number;
        startClientY: number;
        origX: number;
        origY: number;
        zoomAtStart: number;
      }
    | {
        kind: 'pan';
        startClientX: number;
        startClientY: number;
        origPanX: number;
        origPanY: number;
      }
    | {
        kind: 'pinch';
        startViewport: CanvasViewport;
        startDist: number;
        startMid: CanvasPoint;
      }
    | null
  >(null);

  // Reset manual layout & pan/zoom when launching a fresh question/session
  useEffect(() => {
    setManualFramePositions({});
    setManualHeapPositions({});
    setViewport({ panX: 0, panY: 0, zoom: 1 });
  }, [layoutResetKey]);

  const diffs = useMemo(() => computeStepDiffs(prevStep, step), [prevStep, step]);
  const arrayPointers = useMemo(() => computeArrayIndexPointers(step), [step]);
  const heapEntries = useMemo(() => Object.values(step.heap), [step.heap]);

  // Compute deterministic default auto-layout positions for all frames and heap objects
  const autoLayout = useMemo(
    () => computeAutoCanvasLayout(step.frames, step.heap),
    [step.frames, step.heap],
  );

  const effectiveFramePositions = useMemo(() => {
    const out: Record<string, CanvasPoint> = {};
    for (const frame of step.frames) {
      out[frame.frameId] =
        manualFramePositions[frame.frameId] ?? autoLayout.frames[frame.frameId] ?? { x: 20, y: 18 };
    }
    return out;
  }, [step.frames, manualFramePositions, autoLayout.frames]);

  const effectiveHeapPositions = useMemo(() => {
    const out: Record<string, CanvasPoint> = {};
    for (const obj of heapEntries) {
      out[obj.id] =
        manualHeapPositions[obj.id] ?? autoLayout.heap[obj.id] ?? { x: 304, y: 18 };
    }
    return out;
  }, [heapEntries, manualHeapPositions, autoLayout.heap]);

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

  // Measure anchor dots & target heap cards in unified world coordinates
  const recomputeArrows = useCallback(() => {
    const worldEl = worldRef.current;
    if (!worldEl) return;

    if (edges.length === 0) {
      setArrows([]);
      return;
    }

    const worldRect = worldEl.getBoundingClientRect();
    const zoom = viewport.zoom || 1;
    const nextArrows: MeasuredArrow[] = [];

    for (const edge of edges) {
      const fromEl = worldEl.querySelector<HTMLElement>(
        `[data-anchor-from="${CSS.escape(edge.fromAnchorId)}"]`,
      );
      const toEl = worldEl.querySelector<HTMLElement>(
        `[data-heap-target="${CSS.escape(edge.toHeapId)}"]`,
      );
      if (!fromEl || !toEl) continue;

      const fromRect = fromEl.getBoundingClientRect();
      const toRect = toEl.getBoundingClientRect();

      const fromPt: CanvasPoint = {
        x: (fromRect.left - worldRect.left + fromRect.width / 2) / zoom,
        y: (fromRect.top - worldRect.top + fromRect.height / 2) / zoom,
      };
      const targetRect: CanvasRect = {
        x: (toRect.left - worldRect.left) / zoom,
        y: (toRect.top - worldRect.top) / zoom,
        width: toRect.width / zoom,
        height: toRect.height / zoom,
      };

      nextArrows.push({
        id: edge.id,
        path: computeBezierArrowPath(fromPt, targetRect),
        highlighted: edge.highlighted,
        aliased: edge.aliased,
      });
    }

    setArrows(nextArrows);
  }, [edges, viewport.zoom]);

  useLayoutEffect(() => {
    const raf = window.requestAnimationFrame(recomputeArrows);
    return () => window.cancelAnimationFrame(raf);
  }, [recomputeArrows, step, manualFramePositions, manualHeapPositions, viewport]);

  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      window.requestAnimationFrame(recomputeArrows);
    });
    ro.observe(vpEl);
    return () => ro.disconnect();
  }, [recomputeArrows]);

  // Direct smooth proportional wheel & trackpad-pinch zoom around cursor (no Ctrl/Cmd needed)
  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const rect = vpEl.getBoundingClientRect();
      const anchorX = e.clientX - rect.left;
      const anchorY = e.clientY - rect.top;
      const factor = computeWheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey || e.metaKey);
      if (factor === 1) return;
      setViewport((prev) => zoomViewportAroundPoint(prev, prev.zoom * factor, anchorX, anchorY));
    };
    vpEl.addEventListener('wheel', onWheel, { passive: false });
    return () => vpEl.removeEventListener('wheel', onWheel);
  }, []);

  // Track multi-touch pointers in capture phase so two-finger pinch works even over cards
  const handleViewportPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType !== 'touch') return;
    touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPointersRef.current.size === 2 && viewportRef.current) {
      const pts = Array.from(touchPointersRef.current.values());
      const rect = viewportRef.current.getBoundingClientRect();
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const mid: CanvasPoint = {
        x: (p0.x + p1.x) / 2 - rect.left,
        y: (p0.y + p1.y) / 2 - rect.top,
      };
      e.preventDefault();
      e.stopPropagation();
      setDraggingKey(null);
      setIsPanning(false);
      dragMetaRef.current = {
        kind: 'pinch',
        startViewport: viewportStateRef.current,
        startDist: dist,
        startMid: mid,
      };
    }
  };

  // Card drag start (bound to the ENTIRE frame or heap card surface)
  const startCardDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    kind: 'frame' | 'heap',
    id: string,
  ): void => {
    if (e.pointerType === 'touch' && touchPointersRef.current.size >= 2) return;
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, a, textarea')) return;
    e.preventDefault();
    e.stopPropagation();

    const pos =
      kind === 'frame'
        ? (effectiveFramePositions[id] ?? { x: 20, y: 18 })
        : (effectiveHeapPositions[id] ?? { x: 304, y: 18 });

    dragMetaRef.current = {
      kind,
      id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      zoomAtStart: viewport.zoom || 1,
    };
    setDraggingKey(`${kind}:${id}`);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  // Empty canvas background pan start
  const startCanvasPan = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'touch' && touchPointersRef.current.size >= 2) return;
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-canvas-card="true"], button, input, select')) {
      return;
    }
    e.preventDefault();
    dragMetaRef.current = {
      kind: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      origPanX: viewport.panX,
      origPanY: viewport.panY,
    };
    setIsPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    const meta = dragMetaRef.current;
    if (!meta) return;

    if (meta.kind === 'pinch') {
      if (touchPointersRef.current.size < 2 || !viewportRef.current) return;
      const pts = Array.from(touchPointersRef.current.values());
      const rect = viewportRef.current.getBoundingClientRect();
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const currDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const currMid: CanvasPoint = {
        x: (p0.x + p1.x) / 2 - rect.left,
        y: (p0.y + p1.y) / 2 - rect.top,
      };
      setViewport(
        zoomViewportFromPinch(meta.startViewport, meta.startDist, currDist, meta.startMid, currMid),
      );
      return;
    }

    if (meta.kind === 'pan') {
      const dx = e.clientX - meta.startClientX;
      const dy = e.clientY - meta.startClientY;
      setViewport((prev) => ({
        ...prev,
        panX: Math.round((meta.origPanX + dx) * 100) / 100,
        panY: Math.round((meta.origPanY + dy) * 100) / 100,
      }));
      return;
    }

    const dx = (e.clientX - meta.startClientX) / meta.zoomAtStart;
    const dy = (e.clientY - meta.startClientY) / meta.zoomAtStart;
    const nextPos: CanvasPoint = {
      x: Math.round(meta.origX + dx),
      y: Math.round(meta.origY + dy),
    };

    if (meta.kind === 'frame') {
      setManualFramePositions((prev) => ({ ...prev, [meta.id]: nextPos }));
    } else {
      setManualHeapPositions((prev) => ({ ...prev, [meta.id]: nextPos }));
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'touch') {
      touchPointersRef.current.delete(e.pointerId);
    }
    if (!dragMetaRef.current) return;
    if (dragMetaRef.current.kind === 'pinch' && touchPointersRef.current.size >= 2) {
      return;
    }
    dragMetaRef.current = null;
    setDraggingKey(null);
    setIsPanning(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleZoomBy = (delta: number): void => {
    const vpEl = viewportRef.current;
    if (!vpEl) {
      setViewport((prev) => ({ ...prev, zoom: clampZoom(prev.zoom + delta) }));
      return;
    }
    const rect = vpEl.getBoundingClientRect();
    setViewport((prev) =>
      zoomViewportAroundPoint(prev, prev.zoom + delta, rect.width / 2, rect.height / 2),
    );
  };

  const handleResetZoom = (): void => {
    const vpEl = viewportRef.current;
    if (!vpEl) {
      setViewport((prev) => ({ ...prev, zoom: 1 }));
      return;
    }
    const rect = vpEl.getBoundingClientRect();
    setViewport((prev) => zoomViewportAroundPoint(prev, 1, rect.width / 2, rect.height / 2));
  };

  const handleFitView = (): void => {
    const vpEl = viewportRef.current;
    const worldEl = worldRef.current;
    if (!vpEl) return;
    const vpRect = vpEl.getBoundingClientRect();
    const worldRect = worldEl?.getBoundingClientRect();
    const zoom = viewport.zoom || 1;
    const rects: CanvasRect[] = [];

    for (const frame of step.frames) {
      const pos = effectiveFramePositions[frame.frameId] ?? { x: 20, y: 18 };
      const domEl = worldEl?.querySelector<HTMLElement>(
        `[data-frame-card="${CSS.escape(frame.frameId)}"]`,
      );
      const est = estimateFrameCardSize(frame);
      if (domEl && worldRect) {
        const r = domEl.getBoundingClientRect();
        rects.push({
          x: pos.x,
          y: pos.y,
          width: r.width / zoom,
          height: r.height / zoom,
        });
      } else {
        rects.push({ x: pos.x, y: pos.y, width: est.width, height: est.height });
      }
    }

    for (const obj of heapEntries) {
      const pos = effectiveHeapPositions[obj.id] ?? { x: 304, y: 18 };
      const domEl = worldEl?.querySelector<HTMLElement>(
        `[data-heap-target="${CSS.escape(obj.id)}"]`,
      );
      const est = estimateHeapCardSize(obj);
      if (domEl && worldRect) {
        const r = domEl.getBoundingClientRect();
        rects.push({
          x: pos.x,
          y: pos.y,
          width: r.width / zoom,
          height: r.height / zoom,
        });
      } else {
        rects.push({ x: pos.x, y: pos.y, width: est.width, height: est.height });
      }
    }

    setViewport(computeFitViewport(rects, vpRect.width, vpRect.height));
  };

  const handleAutoLayout = (): void => {
    setManualFramePositions({});
    setManualHeapPositions({});
    setViewport({ panX: 0, panY: 0, zoom: 1 });
  };

  const renderInlineValue = (val: TraceValue, anchorId?: string): React.ReactNode => {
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

  const gridSpacing = Math.max(12, Math.round(22 * viewport.zoom));

  return (
    <div className="viz-memory-root">
      {/* Spatial Canvas Toolbar */}
      <div className="viz-canvas-toolbar">
        <div className="viz-canvas-toolbar-left">
          <span className="viz-canvas-label">Memory Canvas</span>
          <span className="viz-heap-hint">
            Drag any card · Drag to pan · Scroll/pinch to zoom
          </span>
        </div>

        <div className="viz-canvas-controls">
          <div className="viz-zoom-group" role="group" aria-label="Canvas zoom">
            <button
              type="button"
              className="viz-zoom-btn"
              onClick={() => handleZoomBy(-CANVAS_ZOOM_STEP)}
              title="Zoom out"
              aria-label="Zoom out"
            >
              <Minus size={12} />
            </button>
            <button
              type="button"
              className="viz-zoom-readout"
              onClick={handleResetZoom}
              title="Reset zoom to 100%"
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              type="button"
              className="viz-zoom-btn"
              onClick={() => handleZoomBy(CANVAS_ZOOM_STEP)}
              title="Zoom in"
              aria-label="Zoom in"
            >
              <Plus size={12} />
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost btn-sm viz-canvas-action-btn"
            onClick={handleFitView}
            title="Fit and center all visible cards in view"
          >
            <Maximize2 size={12} /> Fit View
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm viz-canvas-action-btn"
            onClick={handleAutoLayout}
            title="Reset all frames and heap cards to clean auto-layout"
          >
            <LayoutGrid size={12} /> Auto-Layout
          </button>
        </div>
      </div>

      {/* Unified Pannable & Zoomable Memory Stage */}
      <div
        ref={viewportRef}
        className={`viz-spatial-viewport ${isPanning ? 'panning' : ''}`}
        style={{
          backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
          backgroundPosition: `${viewport.panX}px ${viewport.panY}px`,
        }}
        onPointerDownCapture={handleViewportPointerDownCapture}
        onPointerDown={startCanvasPan}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <div
          ref={worldRef}
          className="viz-spatial-world"
          style={{
            transform: `translate3d(${viewport.panX}px, ${viewport.panY}px, 0) scale(${viewport.zoom})`,
          }}
        >
          {/* SVG Bézier Reference Arrows Layer (World Space) */}
          <svg className="viz-arrow-svg" width="1" height="1" aria-hidden="true">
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

          {/* Draggable Stack Frame Cards */}
          {step.frames.map((frame, fIdx) => {
            const isActive = fIdx === step.frames.length - 1;
            const pos = effectiveFramePositions[frame.frameId] ?? { x: 20, y: 18 };
            const isDragging = draggingKey === `frame:${frame.frameId}`;

            return (
              <div
                key={frame.frameId}
                data-canvas-card="true"
                data-frame-card={frame.frameId}
                className={`viz-frame-card viz-draggable-card ${isActive ? 'active' : ''} ${frame.isGlobal ? 'global' : ''} ${isDragging ? 'dragging' : ''}`}
                style={{
                  transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
                }}
                onPointerDown={(e) => startCardDrag(e, 'frame', frame.frameId)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
              >
                <div className="viz-frame-header">
                  <span className="viz-heap-drag-title">
                    <GripVertical size={12} className="viz-grip-icon" />
                    <span className="viz-frame-name">{frame.name}</span>
                  </span>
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
                              <span
                                className="viz-delta-tag"
                                title={`Changed from ${diff.prevRepr}`}
                              >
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
          })}

          {/* Draggable Heap Object Cards */}
          {heapEntries.map((obj) => {
            const pos = effectiveHeapPositions[obj.id] ?? { x: 304, y: 18 };
            const cellDiffs = diffs.changedHeapCells.get(obj.id);
            const isNew = diffs.newHeapIds.has(obj.id);
            const incomingCount = refCounts.get(obj.id) ?? 0;
            const isAliased = incomingCount > 1;
            const ptrsByIndex = arrayPointers.get(obj.id);
            const isDragging = draggingKey === `heap:${obj.id}`;

            return (
              <div
                key={obj.id}
                data-canvas-card="true"
                data-heap-target={obj.id}
                className={`viz-heap-card viz-draggable-card ${isDragging ? 'dragging' : ''} ${isNew ? 'viz-card-new' : ''} ${isAliased ? 'aliased' : ''}`}
                style={{
                  transform: `translate3d(${pos.x}px, ${pos.y}px, 0)`,
                }}
                onPointerDown={(e) => startCardDrag(e, 'heap', obj.id)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
              >
                <div className="viz-heap-header">
                  <span className="viz-heap-drag-title">
                    <GripVertical size={12} className="viz-grip-icon" />
                    <span className="viz-heap-type">{obj.typeName}</span>
                  </span>
                  <span className="viz-heap-badges">
                    {isAliased && (
                      <span
                        className="viz-alias-pill"
                        title="Multiple variables reference this same object"
                      >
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
          })}
        </div>

        {/* Helpful subtle hint when step has no objects yet */}
        {step.frames.length === 0 && heapEntries.length === 0 && (
          <div className="viz-empty-canvas-overlay">No active stack frames or objects yet.</div>
        )}
      </div>
    </div>
  );
};
