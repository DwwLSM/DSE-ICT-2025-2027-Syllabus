/**
 * Pure Spatial Layout, Pan/Zoom & Bézier Geometry Core for Execution Visualizer
 *
 * State Invariants:
 * - Operates strictly on language-agnostic `TraceFrame` and `HeapObject` structures from `shared/executionTrace.ts`.
 * - Every frame and heap object receives deterministic non-overlapping world-space `(x, y)` coordinates on Auto-Layout.
 * - `computeFitViewport` always returns finite pan/zoom values clamped within `[MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM]`.
 * - `computeBezierArrowPath` adapts gracefully whether a target heap card is dragged to the right, left, above, or below its source frame.
 *
 * Ownership & Boundaries:
 * - Pure TypeScript math & layout helpers consumed by `MemoryCanvas.tsx`, `PythonVisualizerModal.tsx`, and Vitest unit tests.
 * - Zero DOM, React, or Python-specific dependencies.
 *
 * Concurrency & Performance:
 * - O(F + H) pure layout computation; sub-millisecond even for 40 heap objects.
 *
 * Non-Goals / Anti-Patterns:
 * - Never query `window`, `document`, or DOM bounding rects in this module.
 */

import type { HeapObject, TraceFrame } from './executionTrace.js';

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

export interface CanvasRect extends CanvasPoint, CanvasSize {}

export interface CanvasViewport {
  panX: number;
  panY: number;
  zoom: number;
}

export interface AutoCanvasLayout {
  frames: Record<string, CanvasPoint>;
  heap: Record<string, CanvasPoint>;
}

export const MIN_CANVAS_ZOOM = 0.45;
export const MAX_CANVAS_ZOOM = 1.85;
export const CANVAS_ZOOM_STEP = 0.15;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.round(Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, zoom)) * 10000) / 10000;
}

/**
 * Converts a browser wheel event delta into a smooth proportional multiplicative zoom factor.
 * Supports both plain mouse-wheel / trackpad scroll (no Ctrl/Cmd needed) and trackpad pinch (`ctrlKey`).
 */
export function computeWheelZoomFactor(
  deltaY: number,
  deltaMode = 0,
  isPinchGesture = false,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const pxDelta = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 240 : deltaY;
  const sensitivity = isPinchGesture ? 0.0085 : 0.0018;
  const rawFactor = Math.exp(-pxDelta * sensitivity);
  return Math.max(0.65, Math.min(1.5, rawFactor));
}

export function clampSplitRatio(ratio: number, min = 0.25, max = 0.72): number {
  if (!Number.isFinite(ratio)) return (min + max) / 2;
  return Math.max(min, Math.min(max, ratio));
}

export function estimateFrameCardSize(frame: TraceFrame): CanvasSize {
  const rowCount = Math.max(1, frame.locals.length + (frame.returnValue ? 1 : 0));
  return {
    width: 232,
    height: 36 + rowCount * 31,
  };
}

export function estimateHeapCardSize(obj: HeapObject): CanvasSize {
  switch (obj.kind) {
    case 'function':
      return { width: 170, height: 60 };
    case 'list':
    case 'tuple':
    case 'set': {
      const count = Math.max(1, Math.min(10, obj.items.length));
      return {
        width: Math.max(150, Math.min(430, 24 + count * 46)),
        height: 118,
      };
    }
    case 'matrix': {
      const cols = Math.max(1, obj.rows[0]?.length ?? 1);
      return {
        width: Math.max(150, Math.min(420, 44 + cols * 36)),
        height: 58 + obj.rows.length * 30,
      };
    }
    case 'dict':
      return {
        width: 210,
        height: 58 + Math.max(1, obj.entries.length) * 28,
      };
    case 'object':
      return {
        width: 210,
        height: 58 + Math.max(1, obj.fields.length) * 28,
      };
  }
}

/**
 * Computes clean, non-overlapping default world coordinates for all stack frame cards
 * (left column) and heap object cards (right column) on the unified memory canvas.
 */
export function computeAutoCanvasLayout(
  frames: TraceFrame[],
  heap: Record<string, HeapObject>,
): AutoCanvasLayout {
  const framePositions: Record<string, CanvasPoint> = {};
  const heapPositions: Record<string, CanvasPoint> = {};

  let frameY = 18;
  for (const frame of frames) {
    framePositions[frame.frameId] = { x: 20, y: frameY };
    frameY += estimateFrameCardSize(frame).height + 16;
  }

  const heapStartX = frames.length > 0 ? 304 : 24;
  let heapY = 18;
  for (const obj of Object.values(heap)) {
    heapPositions[obj.id] = { x: heapStartX, y: heapY };
    heapY += estimateHeapCardSize(obj).height + 20;
  }

  return { frames: framePositions, heap: heapPositions };
}

/**
 * Computes a centered pan & zoom viewport that fits all given world-space card rectangles
 * inside the visible canvas container with comfortable padding.
 */
export function computeFitViewport(
  rects: CanvasRect[],
  containerWidth: number,
  containerHeight: number,
  padding = 28,
): CanvasViewport {
  if (rects.length === 0 || containerWidth <= 0 || containerHeight <= 0) {
    return { panX: 0, panY: 0, zoom: 1 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }

  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const availW = Math.max(80, containerWidth - padding * 2);
  const availH = Math.max(80, containerHeight - padding * 2);

  // Fit cleanly without over-magnifying tiny canvases (cap fit zoom at 1.05)
  const rawZoom = Math.min(availW / contentW, availH / contentH, 1.05);
  const zoom = clampZoom(rawZoom);

  const scaledW = contentW * zoom;
  const scaledH = contentH * zoom;
  const panX = Math.round((containerWidth - scaledW) / 2 - minX * zoom);
  const panY = Math.round(Math.max(padding, (containerHeight - scaledH) / 2) - minY * zoom);

  return { panX, panY, zoom };
}

/**
 * Zooms smoothly around a specific pointer point `(anchorX, anchorY)` in viewport coordinates
 * so the world coordinate under the cursor stays stationary during wheel/pinch zoom.
 */
export function zoomViewportAroundPoint(
  current: CanvasViewport,
  nextZoomRaw: number,
  anchorX: number,
  anchorY: number,
): CanvasViewport {
  const nextZoom = clampZoom(nextZoomRaw);
  if (nextZoom === current.zoom) return current;
  const worldX = (anchorX - current.panX) / current.zoom;
  const worldY = (anchorY - current.panY) / current.zoom;
  return {
    panX: Math.round((anchorX - worldX * nextZoom) * 100) / 100,
    panY: Math.round((anchorY - worldY * nextZoom) * 100) / 100,
    zoom: nextZoom,
  };
}

/**
 * Computes pan & zoom for a two-finger touch pinch gesture from initial and current
 * finger distances and viewport-relative midpoints.
 */
export function zoomViewportFromPinch(
  startViewport: CanvasViewport,
  startDist: number,
  currentDist: number,
  startMid: CanvasPoint,
  currentMid: CanvasPoint,
): CanvasViewport {
  if (!Number.isFinite(startDist) || startDist <= 1 || !Number.isFinite(currentDist) || currentDist <= 0) {
    return startViewport;
  }
  const nextZoom = clampZoom(startViewport.zoom * (currentDist / startDist));
  const worldX = (startMid.x - startViewport.panX) / startViewport.zoom;
  const worldY = (startMid.y - startViewport.panY) / startViewport.zoom;
  return {
    panX: Math.round((currentMid.x - worldX * nextZoom) * 100) / 100,
    panY: Math.round((currentMid.y - worldY * nextZoom) * 100) / 100,
    zoom: nextZoom,
  };
}

/**
 * Generates a smooth cubic Bézier SVG path from a variable reference anchor dot
 * to a target heap card, dynamically choosing the left or right entry edge depending
 * on where the learner dragged the cards.
 */
export function computeBezierArrowPath(from: CanvasPoint, targetRect: CanvasRect): string {
  const targetMidY = targetRect.y + Math.min(22, targetRect.height / 2);
  const leftEdgeX = targetRect.x;
  const rightEdgeX = targetRect.x + targetRect.width;

  // Target is to the right of source anchor (standard case)
  if (leftEdgeX >= from.x + 14) {
    const x2 = leftEdgeX - 4;
    const dx = x2 - from.x;
    const curve = Math.max(34, Math.min(130, dx * 0.48));
    const cx1 = from.x + curve;
    const cx2 = x2 - curve;
    return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${cx1.toFixed(1)} ${from.y.toFixed(1)}, ${cx2.toFixed(1)} ${targetMidY.toFixed(1)}, ${x2.toFixed(1)} ${targetMidY.toFixed(1)}`;
  }

  // Target was dragged to the left of source anchor -> connect into target's right edge
  if (rightEdgeX <= from.x - 14) {
    const x2 = rightEdgeX + 4;
    const dx = from.x - x2;
    const curve = Math.max(34, Math.min(130, dx * 0.48));
    const cx1 = from.x - curve;
    const cx2 = x2 + curve;
    return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${cx1.toFixed(1)} ${from.y.toFixed(1)}, ${cx2.toFixed(1)} ${targetMidY.toFixed(1)}, ${x2.toFixed(1)} ${targetMidY.toFixed(1)}`;
  }

  // Cards are roughly vertically aligned -> graceful right-arc loop into top/left edge
  const x2 = leftEdgeX - 4;
  const bulge = 64;
  const cx1 = from.x + bulge;
  const cx2 = x2 - bulge;
  return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${cx1.toFixed(1)} ${from.y.toFixed(1)}, ${cx2.toFixed(1)} ${targetMidY.toFixed(1)}, ${x2.toFixed(1)} ${targetMidY.toFixed(1)}`;
}

export interface SyncableVisualizerSession {
  launchId?: number;
  sourceId?: string;
  code: string;
  onCodeChange?: (nextCode: string) => void;
}

/**
 * Pure transition when the learner edits code directly inside the visualizer:
 * preserves `launchId` (never resets modal geometry), notifies the workspace callback,
 * and returns the updated session without creating a feedback loop.
 */
export function applyVisualizerCodeEdit<T extends SyncableVisualizerSession>(
  prev: T | null,
  nextCode: string,
): T | null {
  if (!prev) return prev;
  if (prev.onCodeChange) {
    prev.onCodeChange(nextCode);
  }
  if (prev.code === nextCode) return prev;
  return { ...prev, code: nextCode };
}

/**
 * Pure transition when the learner edits code in the main workspace editor while the
 * visualizer is open (e.g. docked side-by-side): only syncs when `sourceId` matches and
 * preserves `launchId`.
 */
export function applyExternalCodeSync<T extends SyncableVisualizerSession>(
  prev: T | null,
  sourceId: string,
  nextCode: string,
): T | null {
  if (!prev || prev.sourceId !== sourceId || prev.code === nextCode) return prev;
  return { ...prev, code: nextCode };
}
