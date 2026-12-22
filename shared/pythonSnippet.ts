/**
 * Pure Python Snippet Detection & Reconstruction Helpers (Shared Inner Core)
 *
 * State Invariants:
 * - Never reveals unsubmitted answers: `reconstructFillBlankPython` requires post-submission `FillBlankItemResult[]` and is only invoked after grading.
 * - Rejects HKDSE pseudocode (`←`, `ENDFOR`, `ENDIF`), SQL, HTML/CSS, PHP, and JavaScript snippets so "Visualize Execution" only appears on genuine runnable Python 3 snippets.
 *
 * Ownership & Boundaries:
 * - Pure string helpers shared across `TraceTableStudio`, `McqWorkspace`, `FillInBlankWorkspace`, and unit tests.
 *
 * Concurrency & Performance:
 * - O(N) single-pass regex extraction over short question prompts/snippets.
 *
 * Non-Goals / Anti-Patterns:
 * - Never executes Python code or imports Pyodide here.
 */

import { splitBlankPlaceholders } from './fillBlankHelpers.js';
import type { FillBlankItemResult } from './types.js';

const NON_PYTHON_MARKERS = [
  /←/,
  /\bENDFOR\b/i,
  /\bENDIF\b/i,
  /\bENDWHILE\b/i,
  /\bPROCEDURE\b/,
  /\bENDPROCEDURE\b/,
  /<\?php/i,
  /<!DOCTYPE\s+html/i,
  /<\/?(?:html|head|body|div|form|table|script|style|input|p|h1|h2)\b/i,
  /\bdocument\.(?:getElementById|querySelector|write)\b/,
  /\bfunction\s+[A-Za-z_]\w*\s*\(/,
  /\b(?:const|let|var)\s+[A-Za-z_]\w*\s*=/,
  /^\s*SELECT\s+.+\s+FROM\s+/im,
  /^\s*(?:CREATE\s+TABLE|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/im,
];

const PYTHON_SIGNALS = [
  /\bdef\s+[A-Za-z_]\w*\s*\(/,
  /\bfor\s+[A-Za-z_]\w*\s+in\s+/,
  /\bwhile\s+.+:\s*$/m,
  /\bif\s+.+:\s*$/m,
  /\bprint\s*\(/,
  /\brange\s*\(/,
  /\blen\s*\(/,
  /\b(?:True|False|None)\b/,
  /^\s*[A-Za-z_]\w*\s*=\s*[^=]/m,
];

/**
 * Heuristic gate verifying that a code snippet is runnable Python 3 rather than
 * pseudocode, HTML/CSS/JS/PHP, or SQL.
 */
export function isRunnablePythonCode(raw: string): boolean {
  const code = raw.trim();
  if (!code) return false;
  for (const pattern of NON_PYTHON_MARKERS) {
    if (pattern.test(code)) return false;
  }
  // Reject remaining unfilled blanks
  if (/___\(?[^_\s)]+\)?___/.test(code)) return false;
  return PYTHON_SIGNALS.some((pattern) => pattern.test(code));
}

/**
 * Extracts the first fenced Python code block (```python or ```py) from Markdown prose.
 */
export function extractPythonSnippetFromMarkdown(markdown: string): string | null {
  const regex = /```(?:python|py)\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const snippet = (match[1] ?? '').trim();
    if (snippet && isRunnablePythonCode(snippet)) {
      return snippet;
    }
  }
  return null;
}

/**
 * Extracts runnable Python code from a `trace_table` question, returning `null`
 * if the trace table uses non-Python pseudocode (e.g. `←` / `ENDFOR`).
 */
export function extractTraceTablePython(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed || !isRunnablePythonCode(trimmed)) return null;
  return trimmed;
}

/**
 * Reconstructs a complete runnable Python snippet from a graded `fill_in_the_blank`
 * question by substituting blank placeholders with the learner's matched answer or
 * the canonical accepted answer. Falls back to fenced ```python blocks in `prompt`.
 */
export function reconstructFillBlankPython(
  code: string | undefined,
  prompt: string,
  blankResults: FillBlankItemResult[],
): string | null {
  if (code && code.trim()) {
    const answerById = new Map<string, string>();
    const blankSpecs = blankResults.map((br) => {
      const replacement = br.matched ? br.actual.trim() : (br.acceptedAnswers[0] ?? '');
      answerById.set(br.id, replacement);
      return { id: br.id };
    });

    const segments = splitBlankPlaceholders(code, blankSpecs);
    const filled = segments
      .map((seg) => (seg.kind === 'text' ? seg.value : (answerById.get(seg.blankId) ?? '')))
      .join('')
      .trim();

    if (isRunnablePythonCode(filled)) {
      return filled;
    }
  }

  return extractPythonSnippetFromMarkdown(prompt);
}
