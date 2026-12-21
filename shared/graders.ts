/**
 * Pure Graders for MCQ, Trace Table & Structured Self-Check (Shared Inner Core)
 *
 * State Invariants:
 * - Every grader is deterministic and side-effect-free.
 * - `gradeTraceTable` normalizes surrounding whitespace per cell and identifies the exact first diverged iteration (`firstDivergedRow`) plus per-cell match booleans.
 * - `evaluateStructuredSelfCheck` bounds checked indices to valid `marking_scheme` items and caps awarded marks at `question.marks`.
 *
 * Ownership & Boundaries:
 * - Inner Core pure module consumed identically by BOTH Express server routes and the static browser runtime.
 *
 * Concurrency & Performance:
 * - O(R * C) for trace tables; constant time for MCQ and structured checklists.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not persist attempts here; callers persist returned grading outputs to `AppStore` or `localStorage`.
 */

import type {
  FillBlankItemResult,
  FillInTheBlankQuestion,
  McqOptionKey,
  McqQuestion,
  ShortStructuredQuestion,
  TraceCellDiff,
  TraceRowDiff,
  TraceTableQuestion,
} from './types.js';

export interface McqGradeOutput {
  correct: boolean;
  score: number;
  maxScore: number;
  selectedOption: McqOptionKey;
  correctOption: McqOptionKey;
  explanation: string;
  distractorNotes?: Partial<Record<McqOptionKey, string>>;
}

export function gradeMcq(question: McqQuestion, selectedOption: McqOptionKey): McqGradeOutput {
  const correct = selectedOption === question.answer;
  return {
    correct,
    score: correct ? 1 : 0,
    maxScore: 1,
    selectedOption,
    correctOption: question.answer,
    explanation: question.explanation,
    distractorNotes: question.distractor_notes,
  };
}

export interface TraceGradeOutput {
  correct: boolean;
  score: number;
  maxScore: number;
  firstDivergedRow: number | null;
  rowDiffs: TraceRowDiff[];
  expectedRows: string[][];
  explanation: string;
}

function normalizeTraceCell(val: string | undefined): string {
  return String(val ?? '').trim();
}

export function gradeTraceTable(question: TraceTableQuestion, submittedRows: string[][]): TraceGradeOutput {
  const expectedRows = question.expected_rows;
  const colCount = question.columns.length;
  const maxRowCount = Math.max(expectedRows.length, submittedRows.length);

  const rowDiffs: TraceRowDiff[] = [];
  let firstDivergedRow: number | null = null;
  let matchedCells = 0;
  const totalExpectedCells = expectedRows.length * colCount;

  for (let r = 0; r < maxRowCount; r += 1) {
    const expRow = expectedRows[r];
    const actRow = submittedRows[r];

    if (expRow && !actRow) {
      if (firstDivergedRow === null) firstDivergedRow = r;
      const cells: TraceCellDiff[] = [];
      for (let c = 0; c < colCount; c += 1) {
        cells.push({ actual: '', expected: expRow[c] ?? '', match: false });
      }
      rowDiffs.push({ rowIndex: r, status: 'missing', cells });
      continue;
    }

    if (!expRow && actRow) {
      const hasAnyInput = actRow.some((cell) => normalizeTraceCell(cell) !== '');
      if (!hasAnyInput) continue;

      if (firstDivergedRow === null) firstDivergedRow = r;
      const cells: TraceCellDiff[] = [];
      for (let c = 0; c < colCount; c += 1) {
        cells.push({ actual: normalizeTraceCell(actRow[c]), expected: '', match: false });
      }
      rowDiffs.push({ rowIndex: r, status: 'extra', cells });
      continue;
    }

    if (expRow && actRow) {
      let rowMatched = true;
      const cells: TraceCellDiff[] = [];
      for (let c = 0; c < colCount; c += 1) {
        const actualVal = normalizeTraceCell(actRow[c]);
        const expectedVal = normalizeTraceCell(expRow[c]);
        const match = actualVal.toLowerCase() === expectedVal.toLowerCase();
        if (match) matchedCells += 1;
        else rowMatched = false;
        cells.push({ actual: actualVal, expected: expectedVal, match });
      }
      if (!rowMatched && firstDivergedRow === null) {
        firstDivergedRow = r;
      }
      rowDiffs.push({
        rowIndex: r,
        status: rowMatched ? 'match' : 'diverged',
        cells,
      });
    }
  }

  const correct = firstDivergedRow === null && rowDiffs.length === expectedRows.length;
  return {
    correct,
    score: correct ? totalExpectedCells : matchedCells,
    maxScore: Math.max(1, totalExpectedCells),
    firstDivergedRow,
    rowDiffs,
    expectedRows,
    explanation: question.explanation,
  };
}

export interface StructuredSelfCheckOutput {
  checkedIndices: number[];
  awardedMarks: number;
  maxMarks: number;
  isCorrect: boolean;
}

export function evaluateStructuredSelfCheck(
  question: ShortStructuredQuestion,
  rawIndices: number[],
): StructuredSelfCheckOutput {
  const uniqueValid = Array.from(
    new Set(
      rawIndices.filter(
        (idx) => Number.isInteger(idx) && idx >= 0 && idx < question.marking_scheme.length,
      ),
    ),
  ).sort((a, b) => a - b);

  let awarded = 0;
  for (const idx of uniqueValid) {
    awarded += question.marking_scheme[idx]?.marks ?? 0;
  }

  const capped = Math.min(question.marks, awarded);
  return {
    checkedIndices: uniqueValid,
    awardedMarks: capped,
    maxMarks: question.marks,
    isCorrect: capped >= Math.ceil(question.marks * 0.7),
  };
}

export interface FillBlankGradeOutput {
  correct: boolean;
  score: number;
  maxScore: number;
  blankResults: FillBlankItemResult[];
  explanation: string;
}

function normalizeBlankAnswer(
  raw: string,
  trimWhitespace: boolean,
  caseSensitive: boolean,
): string {
  const trimmed = trimWhitespace ? raw.trim() : raw;
  return caseSensitive ? trimmed : trimmed.toLowerCase();
}

export function gradeFillInTheBlank(
  question: FillInTheBlankQuestion,
  submittedAnswers: Record<string, string>,
): FillBlankGradeOutput {
  const blankResults: FillBlankItemResult[] = [];
  let matchedCount = 0;

  for (const spec of question.blanks) {
    const trimWhitespace = spec.trim_whitespace !== false;
    const caseSensitive = spec.case_sensitive === true;
    const rawActual = typeof submittedAnswers[spec.id] === 'string' ? submittedAnswers[spec.id]! : '';
    const normActual = normalizeBlankAnswer(rawActual, trimWhitespace, caseSensitive);

    const matched = spec.accepted_answers.some(
      (accepted) => normalizeBlankAnswer(accepted, trimWhitespace, caseSensitive) === normActual,
    );
    if (matched) matchedCount += 1;

    blankResults.push({
      id: spec.id,
      label: spec.label,
      actual: rawActual,
      matched,
      acceptedAnswers: spec.accepted_answers,
    });
  }

  const total = Math.max(1, question.blanks.length);
  return {
    correct: matchedCount === question.blanks.length && question.blanks.length > 0,
    score: matchedCount,
    maxScore: total,
    blankResults,
    explanation: question.explanation,
  };
}
