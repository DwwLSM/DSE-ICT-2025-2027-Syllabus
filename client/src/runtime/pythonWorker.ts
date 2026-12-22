/**
 * Browser Web Worker for Client-Side Python 3 Execution (Pyodide)
 *
 * State Invariants:
 * - Loads Pyodide lazily on demand from the configured `indexUrl` (never fetched on initial page load).
 * - Executes `PYTHON_WORKER_HARNESS_SCRIPT` from `shared/pythonHarness.ts` supporting both function-call mode and isolated per-case I/O-stream / pre-defined-globals mode.
 * - Never exposes `call`, `expectedRepr`, `stdin`, `setupCode`, or `expectedStdout` for `hidden: true` test cases in its result payload.
 *
 * Ownership & Boundaries:
 * - Dedicated browser Web Worker managed exclusively by `BrowserPythonRunner`.
 *
 * Concurrency & Performance:
 * - Single warm Pyodide instance reused across runs; infinite loops are terminated externally via `worker.terminate()`.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not execute untrusted student Python on the Node.js server.
 */

import { PYTHON_WORKER_HARNESS_SCRIPT } from '../../../shared/pythonHarness.js';
import { PYTHON_WORKER_TRACER_SCRIPT } from '../../../shared/pythonTracer.js';
import type { ExecutionTrace } from '../../../shared/executionTrace.js';
import type { PythonTestCase, PythonTestCaseResult } from '../../../shared/types';

interface PyodideInstance {
  globals: {
    set(key: string, value: unknown): void;
    delete(key: string): void;
  };
  runPython(code: string): unknown;
}

interface WorkerRequest {
  id: number;
  mode: 'warmup' | 'execute' | 'trace';
  indexUrl: string;
  code?: string;
  testCases?: PythonTestCase[];
  stdin?: string;
  setupCode?: string;
  callExpr?: string;
  maxSteps?: number;
}

interface HarnessPayload {
  ok: boolean;
  error?: string | null;
  stdout: string;
  testResults: PythonTestCaseResult[];
}

let pyodidePromise: Promise<PyodideInstance> | null = null;
let loadedIndexUrl: string | null = null;

async function ensurePyodide(indexUrl: string): Promise<PyodideInstance> {
  const normalized = indexUrl.endsWith('/') ? indexUrl : `${indexUrl}/`;
  if (!pyodidePromise || loadedIndexUrl !== normalized) {
    loadedIndexUrl = normalized;
    pyodidePromise = (async () => {
      const mod = (await import(/* @vite-ignore */ `${normalized}pyodide.mjs`)) as {
        loadPyodide: (opts: { indexURL: string }) => Promise<PyodideInstance>;
      };
      return mod.loadPyodide({ indexURL: normalized });
    })();
  }
  try {
    return await pyodidePromise;
  } catch (err) {
    pyodidePromise = null;
    loadedIndexUrl = null;
    throw err;
  }
}

self.addEventListener('message', async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg || typeof msg.id !== 'number') return;

  try {
    const pyodide = await ensurePyodide(msg.indexUrl);
    self.postMessage({ id: msg.id, phase: 'ready' });

    if (msg.mode === 'warmup') {
      self.postMessage({ id: msg.id, ok: true });
      return;
    }

    const started = performance.now();

    if (msg.mode === 'trace') {
      pyodide.globals.set('_ict_code', msg.code ?? '');
      pyodide.globals.set('_ict_stdin', msg.stdin ?? '');
      pyodide.globals.set('_ict_setup_code', msg.setupCode ?? '');
      pyodide.globals.set('_ict_call_expr', msg.callExpr ?? '');
      pyodide.globals.set('_ict_max_steps', msg.maxSteps ?? 500);
      try {
        const rawJson = String(pyodide.runPython(PYTHON_WORKER_TRACER_SCRIPT));
        const parsed = JSON.parse(rawJson) as Omit<ExecutionTrace, 'durationMs'>;
        const durationMs = Math.max(1, Math.round(performance.now() - started));
        self.postMessage({
          id: msg.id,
          ok: true,
          trace: { ...parsed, durationMs },
          durationMs,
        });
      } finally {
        try {
          pyodide.globals.delete('_ict_code');
          pyodide.globals.delete('_ict_stdin');
          pyodide.globals.delete('_ict_setup_code');
          pyodide.globals.delete('_ict_call_expr');
          pyodide.globals.delete('_ict_max_steps');
        } catch {
          // ignore cleanup errors
        }
      }
      return;
    }

    pyodide.globals.set('_ict_code', msg.code ?? '');
    pyodide.globals.set('_ict_cases_json', JSON.stringify(msg.testCases ?? []));
    try {
      const rawJson = String(pyodide.runPython(PYTHON_WORKER_HARNESS_SCRIPT));
      const parsed = JSON.parse(rawJson) as HarnessPayload;
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      self.postMessage({
        id: msg.id,
        ok: true,
        harness: parsed,
        durationMs,
      });
    } finally {
      try {
        pyodide.globals.delete('_ict_code');
        pyodide.globals.delete('_ict_cases_json');
      } catch {
        // ignore cleanup errors
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({
      id: msg.id,
      ok: false,
      runtimeUnavailable: true,
      error: message || 'Python runtime (Pyodide) could not be loaded.',
    });
  }
});
