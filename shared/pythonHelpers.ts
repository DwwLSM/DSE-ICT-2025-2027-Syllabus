/**
 * Shared Python Lab Test-Case Helpers & Stdout Normalization (Shared Inner Core)
 *
 * State Invariants:
 * - `isPythonFunctionTestCase` and `isPythonIoTestCase` cleanly partition the `PythonTestCase` union without ambiguity.
 * - `normalizePythonStdout` mirrors `_ict_normalize_stdout` in `shared/pythonHarness.ts` 1-to-1: normalizes CRLF/CR to LF, trims trailing spaces/tabs per line, and drops trailing blank lines while preserving leading indentation and internal blank lines.
 * - `validatePythonTestCaseShape` rejects mixed test cases (having both `call` and `expected_stdout`) and malformed inputs.
 *
 * Ownership & Boundaries:
 * - Pure stateless helpers shared across `server/content/validator.ts`, `shared/contentHelpers.ts`, and `client/src/components/PythonLabWorkspace.tsx`.
 *
 * Concurrency & Performance:
 * - O(N) linear string processing over captured stdout.
 *
 * Non-Goals / Anti-Patterns:
 * - Never executes Python code here; execution lives strictly inside the browser Pyodide Web Worker.
 */

import type {
  PythonFunctionTestCase,
  PythonIoTestCase,
  PythonTestCase,
} from './types.js';

export function isPythonIoTestCase(tc: PythonTestCase): tc is PythonIoTestCase {
  return 'expected_stdout' in tc && typeof tc.expected_stdout === 'string';
}

export function isPythonFunctionTestCase(tc: PythonTestCase): tc is PythonFunctionTestCase {
  return 'call' in tc && typeof tc.call === 'string';
}

/**
 * Normalizes captured stdout for HKDSE I/O-stream comparison:
 * - Converts `\r\n` and `\r` to `\n`
 * - Strips trailing horizontal whitespace (` ` / `\t`) on each line
 * - Removes trailing empty lines
 * - Preserves leading indentation and internal blank lines
 */
export function normalizePythonStdout(raw: string): string {
  const lines = String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''));

  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.join('\n');
}

export function validatePythonTestCaseShape(tc: unknown): string | null {
  if (!tc || typeof tc !== 'object' || Array.isArray(tc)) {
    return 'must be an object';
  }
  const obj = tc as Record<string, unknown>;
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    return 'missing non-empty "name"';
  }
  if (typeof obj.hidden !== 'boolean') {
    return '"hidden" must be a boolean';
  }

  const hasCall = obj.call !== undefined;
  const hasExpectedReturn = obj.expected_return !== undefined;
  const hasExpectedStdout = obj.expected_stdout !== undefined;
  const hasStdin = obj.stdin !== undefined;
  const hasSetupCode = obj.setup_code !== undefined;

  const isFnAttempt = hasCall || hasExpectedReturn;
  const isIoAttempt = hasExpectedStdout || hasStdin || hasSetupCode;

  if (isFnAttempt && isIoAttempt) {
    return 'cannot mix function-mode fields (call/expected_return) with I/O-mode fields (stdin/setup_code/expected_stdout)';
  }

  if (isIoAttempt) {
    if (typeof obj.expected_stdout !== 'string') {
      return 'I/O test case requires string "expected_stdout"';
    }
    if (hasStdin && typeof obj.stdin !== 'string') {
      return 'I/O test case "stdin" must be a string';
    }
    if (hasSetupCode && (typeof obj.setup_code !== 'string' || !obj.setup_code.trim())) {
      return 'I/O test case "setup_code" must be a non-empty string when provided';
    }
    return null;
  }

  if (typeof obj.call !== 'string' || !obj.call.trim()) {
    return 'function test case requires non-empty "call"';
  }
  if (typeof obj.expected_return !== 'string' || !obj.expected_return.trim()) {
    return 'function test case requires non-empty "expected_return"';
  }
  return null;
}
