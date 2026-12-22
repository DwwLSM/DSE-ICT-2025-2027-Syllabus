/**
 * Browser Pyodide Web Worker Orchestrator (Shared by Static & Full-Stack Modes)
 *
 * State Invariants:
 * - Lazy-initializes Pyodide only when explicitly warmed up or invoked for a `python_lab` question.
 * - Separates runtime download/boot timeout (`bootTimeoutMs`, default 25s) from per-submission execution timeout (`execTimeoutMs`, default 3s), killing infinite loops immediately via `worker.terminate()`.
 * - Gracefully degrades to `status: 'unavailable'` when offline, blocked by firewall, or running in non-browser environments (Node/Vitest).
 *
 * Ownership & Boundaries:
 * - Exclusively manages the client-side Python Web Worker lifecycle and publishes `PythonRuntimeState` transitions.
 *
 * Concurrency & Performance:
 * - Serializes worker requests through a promise queue so timeout termination cleanly isolates the offending submission.
 *
 * Non-Goals / Anti-Patterns:
 * - Never sends student Python code to the Node.js server for execution.
 */

import { DEFAULT_MAX_TRACE_STEPS } from '../../../shared/executionTrace.js';
import type { ExecutionTrace, TraceRunOptions } from '../../../shared/executionTrace.js';
import type {
  PythonRunResponse,
  PythonRuntimeState,
  PythonTestCase,
  PythonTestCaseResult,
} from '../../../shared/types';

export interface PythonExecutorLike {
  getState(): PythonRuntimeState;
  subscribe(listener: (state: PythonRuntimeState) => void): () => void;
  warmup(): Promise<PythonRuntimeState>;
  execute(code: string, testCases: PythonTestCase[]): Promise<PythonRunResponse>;
  trace(options: TraceRunOptions): Promise<ExecutionTrace>;
}

interface WorkerMessage {
  id: number;
  phase?: 'ready';
  ok?: boolean;
  runtimeUnavailable?: boolean;
  error?: string;
  durationMs?: number;
  harness?: {
    ok: boolean;
    error?: string | null;
    stdout: string;
    testResults: PythonTestCaseResult[];
  };
  trace?: ExecutionTrace;
}

const DEFAULT_PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';

function readConfiguredPyodideUrl(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const raw = env.VITE_PYODIDE_INDEX_URL?.trim();
  if (!raw) return DEFAULT_PYODIDE_INDEX_URL;
  return raw.endsWith('/') ? raw : `${raw}/`;
}

export class BrowserPythonRunner implements PythonExecutorLike {
  private readonly indexUrl: string;
  private readonly bootTimeoutMs: number;
  private readonly execTimeoutMs: number;
  private worker: Worker | null = null;
  private workerReady = false;
  private state: PythonRuntimeState = { status: 'idle', error: null };
  private readonly listeners = new Set<(state: PythonRuntimeState) => void>();
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options?: {
    indexUrl?: string;
    bootTimeoutMs?: number;
    execTimeoutMs?: number;
  }) {
    this.indexUrl = options?.indexUrl ?? readConfiguredPyodideUrl();
    this.bootTimeoutMs = options?.bootTimeoutMs ?? 25000;
    this.execTimeoutMs = options?.execTimeoutMs ?? 3000;
  }

  public getState(): PythonRuntimeState {
    return this.state;
  }

  public subscribe(listener: (state: PythonRuntimeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: PythonRuntimeState): void {
    if (this.state.status === next.status && this.state.error === next.error) return;
    this.state = next;
    for (const fn of this.listeners) {
      fn(next);
    }
  }

  private resetWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.workerReady = false;
  }

  private getOrCreateWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./pythonWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.workerReady = false;
    }
    return this.worker;
  }

  private sendRequest(
    payload: {
      mode: 'warmup' | 'execute' | 'trace';
      code?: string;
      testCases?: PythonTestCase[];
      stdin?: string;
      setupCode?: string;
      callExpr?: string;
      maxSteps?: number;
    },
  ): Promise<{
    timedOut: boolean;
    runtimeUnavailable?: boolean;
    message?: WorkerMessage;
    error?: string;
  }> {
    if (typeof Worker === 'undefined' || typeof window === 'undefined') {
      const msg = 'In-browser Python runtime requires a Web Worker environment.';
      this.setState({ status: 'unavailable', error: msg });
      return Promise.resolve({ timedOut: false, runtimeUnavailable: true, error: msg });
    }

    const run = (): Promise<{
      timedOut: boolean;
      runtimeUnavailable?: boolean;
      message?: WorkerMessage;
      error?: string;
    }> =>
      new Promise((resolve) => {
        if (!this.workerReady) {
          this.setState({ status: 'loading', error: null });
        }

        let worker: Worker;
        try {
          worker = this.getOrCreateWorker();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to start Python worker.';
          this.setState({ status: 'unavailable', error: msg });
          resolve({ timedOut: false, runtimeUnavailable: true, error: msg });
          return;
        }

        const reqId = this.nextId++;
        let settled = false;
        let isRunningCode = this.workerReady && payload.mode !== 'warmup';
        let timerId: number | null = null;

        const armTimer = (ms: number, phase: 'boot' | 'exec'): void => {
          if (timerId !== null) window.clearTimeout(timerId);
          timerId = window.setTimeout(() => {
            this.resetWorker();
            if (phase === 'boot') {
              const msg =
                'Python runtime took too long to load (offline or blocked network). You can use Self-Check mode below.';
              this.setState({ status: 'unavailable', error: msg });
              finish({ timedOut: false, runtimeUnavailable: true, error: msg });
            } else {
              this.setState({ status: 'idle', error: null });
              finish({
                timedOut: true,
                error: `Code execution exceeded the ${this.execTimeoutMs} ms limit and was stopped. Check for infinite loops.`,
              });
            }
          }, ms);
        };

        const cleanup = (): void => {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          if (timerId !== null) {
            window.clearTimeout(timerId);
            timerId = null;
          }
        };

        const finish = (outcome: {
          timedOut: boolean;
          runtimeUnavailable?: boolean;
          message?: WorkerMessage;
          error?: string;
        }): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(outcome);
        };

        const onMessage = (ev: MessageEvent<WorkerMessage>): void => {
          const data = ev.data;
          if (!data || data.id !== reqId) return;

          if (data.phase === 'ready') {
            this.workerReady = true;
            this.setState({ status: 'ready', error: null });
            if (payload.mode !== 'warmup') {
              isRunningCode = true;
              armTimer(this.execTimeoutMs, 'exec');
            }
            return;
          }

          if (data.runtimeUnavailable) {
            this.resetWorker();
            this.setState({
              status: 'unavailable',
              error: data.error ?? 'Python runtime unavailable.',
            });
            finish({
              timedOut: false,
              runtimeUnavailable: true,
              error: data.error ?? 'Python runtime unavailable.',
            });
            return;
          }

          finish({ timedOut: false, message: data });
        };

        const onError = (ev: ErrorEvent): void => {
          this.resetWorker();
          const msg = ev.message || 'Python Web Worker encountered an unexpected error.';
          if (!isRunningCode) {
            this.setState({ status: 'unavailable', error: msg });
            finish({ timedOut: false, runtimeUnavailable: true, error: msg });
          } else {
            this.setState({ status: 'idle', error: null });
            finish({ timedOut: false, error: msg });
          }
        };

        armTimer(
          isRunningCode ? this.execTimeoutMs : this.bootTimeoutMs,
          isRunningCode ? 'exec' : 'boot',
        );

        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage({
          id: reqId,
          indexUrl: this.indexUrl,
          ...payload,
        });
      });

    const chained = this.queue.then(run, run);
    this.queue = chained.then(
      () => undefined,
      () => undefined,
    );
    return chained;
  }

  public async warmup(): Promise<PythonRuntimeState> {
    if (this.workerReady && this.state.status === 'ready') {
      return this.state;
    }
    await this.sendRequest({ mode: 'warmup' });
    return this.state;
  }

  public async execute(code: string, testCases: PythonTestCase[]): Promise<PythonRunResponse> {
    if (!code.trim()) {
      return {
        ok: false,
        stdout: '',
        error: 'Your Python editor is empty. Implement the requested function and try again.',
        durationMs: 0,
        testResults: [],
      };
    }

    const res = await this.sendRequest({
      mode: 'execute',
      code,
      testCases,
    });

    if (res.timedOut) {
      return {
        ok: false,
        timedOut: true,
        stdout: '',
        error: res.error,
        durationMs: this.execTimeoutMs,
        testResults: [],
      };
    }

    if (res.runtimeUnavailable) {
      return {
        ok: false,
        runtimeUnavailable: true,
        stdout: '',
        error: res.error ?? 'Python runtime is unavailable.',
        durationMs: 0,
        testResults: [],
      };
    }

    if (res.error || !res.message?.ok || !res.message.harness) {
      return {
        ok: false,
        stdout: '',
        error: res.error ?? res.message?.error ?? 'Python sandbox execution failed.',
        durationMs: res.message?.durationMs ?? 0,
        testResults: [],
      };
    }

    const harness = res.message.harness;
    return {
      ok: harness.ok,
      stdout: harness.stdout,
      error: harness.error ?? undefined,
      durationMs: res.message.durationMs ?? 1,
      testResults: harness.testResults,
    };
  }

  public async trace(options: TraceRunOptions): Promise<ExecutionTrace> {
    const maxSteps = options.maxSteps ?? DEFAULT_MAX_TRACE_STEPS;
    const stdinLines = options.stdin
      ? options.stdin.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n$/, '').split('\n')
      : [];

    if (!options.code.trim()) {
      return {
        ok: false,
        language: 'python',
        sourceCode: options.code,
        setupCode: options.setupCode,
        callExpr: options.callExpr,
        stdinLines,
        steps: [],
        truncated: false,
        maxSteps,
        totalEventsSeen: 0,
        error: 'Editor is empty — add Python code to visualize.',
        durationMs: 0,
      };
    }

    const res = await this.sendRequest({
      mode: 'trace',
      code: options.code,
      stdin: options.stdin,
      setupCode: options.setupCode,
      callExpr: options.callExpr,
      maxSteps,
    });

    if (res.timedOut) {
      return {
        ok: false,
        language: 'python',
        sourceCode: options.code,
        setupCode: options.setupCode,
        callExpr: options.callExpr,
        stdinLines,
        steps: [],
        truncated: true,
        maxSteps,
        totalEventsSeen: 0,
        timedOut: true,
        error: res.error ?? `Tracing exceeded the ${this.execTimeoutMs} ms timeout.`,
        durationMs: this.execTimeoutMs,
      };
    }

    if (res.runtimeUnavailable) {
      return {
        ok: false,
        language: 'python',
        sourceCode: options.code,
        setupCode: options.setupCode,
        callExpr: options.callExpr,
        stdinLines,
        steps: [],
        truncated: false,
        maxSteps,
        totalEventsSeen: 0,
        runtimeUnavailable: true,
        error: res.error ?? 'Python runtime is unavailable.',
        durationMs: 0,
      };
    }

    if (res.error || !res.message?.ok || !res.message.trace) {
      return {
        ok: false,
        language: 'python',
        sourceCode: options.code,
        setupCode: options.setupCode,
        callExpr: options.callExpr,
        stdinLines,
        steps: [],
        truncated: false,
        maxSteps,
        totalEventsSeen: 0,
        error: res.error ?? res.message?.error ?? 'Python trace execution failed.',
        durationMs: res.message?.durationMs ?? 0,
      };
    }

    return res.message.trace;
  }
}

let sharedRunner: BrowserPythonRunner | null = null;

export function getSharedPythonRunner(): BrowserPythonRunner {
  if (!sharedRunner) {
    sharedRunner = new BrowserPythonRunner();
  }
  return sharedRunner;
}
