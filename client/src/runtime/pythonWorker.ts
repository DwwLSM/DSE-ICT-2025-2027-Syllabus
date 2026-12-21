/**
 * Browser Web Worker for Client-Side Python 3 Execution (Pyodide)
 *
 * State Invariants:
 * - Loads Pyodide lazily on demand from the configured `indexUrl` (never fetched on initial page load).
 * - Executes every student submission inside a fresh empty Python namespace (`_ns = {}`), capturing `stdout` (capped at 4,000 chars).
 * - Evaluates test cases with exact v3 `validate.py` semantics: `actual == expected and type(actual) is type(expected)`.
 * - Never exposes `call` or `expectedRepr` for `hidden: true` test cases in its result payload.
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
  mode: 'warmup' | 'execute';
  indexUrl: string;
  code?: string;
  testCases?: PythonTestCase[];
}

interface HarnessPayload {
  ok: boolean;
  error?: string | null;
  stdout: string;
  testResults: PythonTestCaseResult[];
}

const HARNESS_PYTHON = `
import io
import json
import sys
import traceback

def _ict_run_harness(student_code, cases_json):
    stdout_buf = io.StringIO()
    prev_stdout = sys.stdout
    results = []
    top_error = None
    try:
        sys.stdout = stdout_buf
        ns = {}
        exec(compile(student_code, '<student_code>', 'exec'), ns)
        cases = json.loads(cases_json)
        for tc in cases:
            name = tc['name']
            call_expr = tc['call']
            exp_src = tc['expected_return']
            hidden = bool(tc.get('hidden', False))
            try:
                actual = eval(call_expr, ns)
                expected = eval(exp_src, {})
                passed = (actual == expected) and (type(actual) is type(expected))
                entry = {
                    'name': name,
                    'hidden': hidden,
                    'passed': passed,
                }
                if not hidden:
                    entry['call'] = call_expr
                    entry['expectedRepr'] = repr(expected)
                    entry['actualRepr'] = repr(actual)
                elif not passed:
                    entry['error'] = f"Unexpected return value (got {type(actual).__name__})"
                results.append(entry)
            except Exception as exc:
                entry = {
                    'name': name,
                    'hidden': hidden,
                    'passed': False,
                    'error': f"{type(exc).__name__}: {exc}",
                }
                if not hidden:
                    entry['call'] = call_expr
                    try:
                        entry['expectedRepr'] = repr(eval(exp_src, {}))
                    except Exception:
                        entry['expectedRepr'] = exp_src
                results.append(entry)
    except SyntaxError as se:
        line_info = f" (line {se.lineno})" if se.lineno else ""
        top_error = f"SyntaxError{line_info}: {se.msg}"
    except Exception as exc:
        top_error = ''.join(traceback.format_exception_only(type(exc), exc)).strip()
    finally:
        sys.stdout = prev_stdout

    return json.dumps({
        'ok': top_error is None,
        'error': top_error,
        'stdout': stdout_buf.getvalue()[:4000],
        'testResults': results,
    })

_ict_run_harness(_ict_code, _ict_cases_json)
`;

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
    pyodide.globals.set('_ict_code', msg.code ?? '');
    pyodide.globals.set('_ict_cases_json', JSON.stringify(msg.testCases ?? []));
    try {
      const rawJson = String(pyodide.runPython(HARNESS_PYTHON));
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
