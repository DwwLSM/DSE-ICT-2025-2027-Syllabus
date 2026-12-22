/**
 * Execution Visualizer Context & Launch Controller
 *
 * State Invariants:
 * - Holds at most one active `VisualizerLaunchRequest` at a time and manages floating vs docked desktop split-pane layout state.
 * - Never stores hidden test cases or unrevealed solutions; callers pass only learner-visible code and visible test inputs.
 *
 * Ownership & Boundaries:
 * - React UI state shell mounted in `StudioShell` and consumed by question workspaces (`PythonLabWorkspace`, `TraceTableStudio`, `McqWorkspace`, `FillInBlankWorkspace`).
 *
 * Concurrency & Performance:
 * - Lightweight context updates strictly on open/close/dock actions; step scrubbing stays local inside `PythonVisualizerModal`.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not place Python execution or DOM measurement logic here.
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { TraceLanguage } from '../../../../shared/executionTrace.js';

export interface VisualizerCaseOption {
  label: string;
  stdin?: string;
  setupCode?: string;
  callExpr?: string;
}

export interface VisualizerLaunchRequest {
  /** Unique launch nonce assigned automatically so re-opening the same question refreshes state */
  launchId?: number;
  title: string;
  language?: TraceLanguage;
  code: string;
  stdin?: string;
  setupCode?: string;
  callExpr?: string;
  activeCaseLabel?: string;
  /** Visible test cases only (never include hidden: true cases) */
  availableCases?: VisualizerCaseOption[];
  /** Optional two-way editor sync callback (provided by PythonLabWorkspace) */
  onApplyCode?: (editedCode: string) => void;
}

export type VisualizerDockMode = 'floating' | 'docked';

export interface VisualizerContextValue {
  request: VisualizerLaunchRequest | null;
  dockMode: VisualizerDockMode;
  openVisualizer: (req: VisualizerLaunchRequest) => void;
  closeVisualizer: () => void;
  setDockMode: (mode: VisualizerDockMode) => void;
  toggleDockMode: () => void;
}

const VisualizerContext = createContext<VisualizerContextValue | null>(null);

export const VisualizerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [request, setRequest] = useState<VisualizerLaunchRequest | null>(null);
  const [dockMode, setDockMode] = useState<VisualizerDockMode>('floating');

  const openVisualizer = useCallback((req: VisualizerLaunchRequest) => {
    setRequest({
      ...req,
      language: req.language ?? 'python',
      launchId: Date.now() + Math.random(),
    });
  }, []);

  const closeVisualizer = useCallback(() => {
    setRequest(null);
  }, []);

  const toggleDockMode = useCallback(() => {
    setDockMode((prev) => (prev === 'floating' ? 'docked' : 'floating'));
  }, []);

  const value = useMemo<VisualizerContextValue>(
    () => ({
      request,
      dockMode,
      openVisualizer,
      closeVisualizer,
      setDockMode,
      toggleDockMode,
    }),
    [request, dockMode, openVisualizer, closeVisualizer, toggleDockMode],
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
