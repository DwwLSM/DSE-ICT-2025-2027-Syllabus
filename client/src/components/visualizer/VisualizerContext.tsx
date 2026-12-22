/**
 * Execution Visualizer Context & Live Two-Way Sync Controller
 *
 * State Invariants:
 * - Holds at most one active `VisualizerLaunchRequest` at a time and manages floating vs docked desktop split-pane layout state.
 * - Supports automatic real-time two-way code synchronization between `PythonLabWorkspace` and `PythonVisualizerModal` without resetting window geometry or causing update loops.
 * - Never stores hidden test cases or unrevealed solutions; callers pass only learner-visible code and visible test inputs.
 *
 * Ownership & Boundaries:
 * - React UI state shell mounted in `StudioShell` and consumed by question workspaces (`PythonLabWorkspace`, `TraceTableStudio`, `McqWorkspace`, `FillInBlankWorkspace`).
 *
 * Concurrency & Performance:
 * - `updateCodeFromVisualizer` and `syncExternalCode` preserve `launchId` so live edits never re-trigger full modal re-initialization.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not place Python execution or DOM measurement logic here.
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { TraceLanguage } from '../../../../shared/executionTrace.js';
import {
  applyExternalCodeSync,
  applyVisualizerCodeEdit,
} from '../../../../shared/visualizerLayout.js';

export interface VisualizerCaseOption {
  label: string;
  stdin?: string;
  setupCode?: string;
  callExpr?: string;
}

export interface VisualizerLaunchRequest {
  /** Unique launch nonce assigned automatically so re-opening refreshes trace & geometry */
  launchId?: number;
  /** Optional source question ID enabling workspace -> visualizer live sync */
  sourceId?: string;
  title: string;
  language?: TraceLanguage;
  code: string;
  /** Snapshot of the code when launched (for Reset Code in scratchpad/read-only questions) */
  initialCode?: string;
  stdin?: string;
  setupCode?: string;
  callExpr?: string;
  activeCaseLabel?: string;
  /** Visible test cases only (never include hidden: true cases) */
  availableCases?: VisualizerCaseOption[];
  /** Live two-way sync callback invoked immediately on every edit inside the visualizer */
  onCodeChange?: (nextCode: string) => void;
}

export type VisualizerDockMode = 'floating' | 'docked';

export interface VisualizerContextValue {
  request: VisualizerLaunchRequest | null;
  dockMode: VisualizerDockMode;
  openVisualizer: (req: VisualizerLaunchRequest) => void;
  closeVisualizer: () => void;
  setDockMode: (mode: VisualizerDockMode) => void;
  toggleDockMode: () => void;
  /** Called by the visualizer editor on every edit to keep request.code and workspace in sync */
  updateCodeFromVisualizer: (nextCode: string) => void;
  /** Called by PythonLabWorkspace when the user edits the main workspace editor directly */
  syncExternalCode: (sourceId: string, nextCode: string) => void;
}

const VisualizerContext = createContext<VisualizerContextValue | null>(null);

export const VisualizerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [request, setRequest] = useState<VisualizerLaunchRequest | null>(null);
  const [dockMode, setDockMode] = useState<VisualizerDockMode>('floating');

  const openVisualizer = useCallback((req: VisualizerLaunchRequest) => {
    setRequest({
      ...req,
      language: req.language ?? 'python',
      initialCode: req.initialCode ?? req.code,
      launchId: Date.now() + Math.random(),
    });
  }, []);

  const closeVisualizer = useCallback(() => {
    setRequest(null);
  }, []);

  const toggleDockMode = useCallback(() => {
    setDockMode((prev) => (prev === 'floating' ? 'docked' : 'floating'));
  }, []);

  const updateCodeFromVisualizer = useCallback((nextCode: string) => {
    setRequest((prev) => applyVisualizerCodeEdit(prev, nextCode));
  }, []);

  const syncExternalCode = useCallback((sourceId: string, nextCode: string) => {
    setRequest((prev) => applyExternalCodeSync(prev, sourceId, nextCode));
  }, []);

  const value = useMemo<VisualizerContextValue>(
    () => ({
      request,
      dockMode,
      openVisualizer,
      closeVisualizer,
      setDockMode,
      toggleDockMode,
      updateCodeFromVisualizer,
      syncExternalCode,
    }),
    [
      request,
      dockMode,
      openVisualizer,
      closeVisualizer,
      toggleDockMode,
      updateCodeFromVisualizer,
      syncExternalCode,
    ],
  );

  return <VisualizerContext.Provider value={value}>{children}</VisualizerContext.Provider>;
};

export function useVisualizer(): VisualizerContextValue {
  const ctx = useContext(VisualizerContext);
  if (!ctx) {
    throw new Error('useVisualizer must be used within a VisualizerProvider');
  }
  return ctx;
}
