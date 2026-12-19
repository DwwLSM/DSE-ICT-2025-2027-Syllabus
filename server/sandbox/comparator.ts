/**
 * Pure SQL Result-Set Comparator & Diff Diagnostics
 *
 * State Invariants:
 * - Deterministic comparison of `actual` vs `expected` `SqlResultSet` respecting `order_matters` and `check_column_names`.
 * - Floating-point numbers within 1e-6 tolerance compare equal; `NULL` matches only `NULL`.
 * - Always produces a clear, student-friendly `SqlDiffDiagnostic`.
 *
 * Ownership & Boundaries:
 * - Inner Core pure module; zero SQLite, worker, or I/O dependencies.
 *
 * Concurrency & Performance:
 * - O(R log R * C) worst-case when `order_matters` is false (sorting canonical row signatures), O(R * C) when true.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not execute SQL or parse SQL ASTs here.
 */

import type { SqlCellValue, SqlDiffDiagnostic, SqlResultSet } from '../../shared/types.js';

export interface CompareOptions {
  orderMatters: boolean;
  checkColumnNames: boolean;
}

function normalizeCellKey(val: SqlCellValue): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return `NUM:${String(val)}`;
    // Normalize -0 and tiny floating point noise
    const rounded = Math.abs(val) < 1e-9 ? 0 : Math.round(val * 1e6) / 1e6;
    return `NUM:${rounded}`;
  }
  return `STR:${String(val).trim()}`;
}

function cellsEqual(a: SqlCellValue, b: SqlCellValue): boolean {
  if (a === null || b === null) return a === null && b === null;
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-6;
  }
  // Allow exact numeric string equivalence (e.g., SQLite affinity differences)
  if (
    (typeof a === 'number' && typeof b === 'string') ||
    (typeof a === 'string' && typeof b === 'number')
  ) {
    const numA = Number(a);
    const numB = Number(b);
    if (Number.isFinite(numA) && Number.isFinite(numB) && String(a).trim() !== '' && String(b).trim() !== '') {
      return Math.abs(numA - numB) <= 1e-6;
    }
  }
  return String(a).trim() === String(b).trim();
}

function rowsEqual(a: SqlCellValue[], b: SqlCellValue[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!cellsEqual(a[i] ?? null, b[i] ?? null)) return false;
  }
  return true;
}

function rowSignature(row: SqlCellValue[]): string {
  return JSON.stringify(row.map(normalizeCellKey));
}

function multisetMatches(a: SqlCellValue[][], b: SqlCellValue[][]): boolean {
  if (a.length !== b.length) return false;
  const sigA = a.map(rowSignature).sort();
  const sigB = b.map(rowSignature).sort();
  for (let i = 0; i < sigA.length; i += 1) {
    if (sigA[i] !== sigB[i]) return false;
  }
  return true;
}

export function compareSqlResultSets(
  actual: SqlResultSet,
  expected: SqlResultSet,
  options: CompareOptions,
): { correct: boolean; diagnostic: SqlDiffDiagnostic } {
  // 1. Check column count
  if (actual.columns.length !== expected.columns.length) {
    return {
      correct: false,
      diagnostic: {
        kind: 'column_count_mismatch',
        summary: `Expected ${expected.columns.length} column(s), but your query returned ${actual.columns.length}.`,
        details: `Expected columns: [${expected.columns.join(', ')}]. Returned: [${actual.columns.join(', ')}].`,
        expectedColumns: expected.columns,
        actualColumns: actual.columns,
      },
    };
  }

  // 2. Check column names (case-insensitive trimmed comparison)
  if (options.checkColumnNames) {
    const mismatched: string[] = [];
    for (let i = 0; i < expected.columns.length; i += 1) {
      const expCol = (expected.columns[i] ?? '').trim().toLowerCase();
      const actCol = (actual.columns[i] ?? '').trim().toLowerCase();
      if (expCol !== actCol) {
        mismatched.push(`column #${i + 1}: expected "${expected.columns[i]}", got "${actual.columns[i]}"`);
      }
    }
    if (mismatched.length > 0) {
      return {
        correct: false,
        diagnostic: {
          kind: 'column_name_mismatch',
          summary: 'Column names do not match the expected output.',
          details: `Check your SELECT aliases — ${mismatched.join('; ')}.`,
          expectedColumns: expected.columns,
          actualColumns: actual.columns,
        },
      };
    }
  }

  // 3. Check row count
  if (actual.rows.length !== expected.rows.length) {
    return {
      correct: false,
      diagnostic: {
        kind: 'row_count_mismatch',
        summary: `Expected ${expected.rows.length} row(s), but your query returned ${actual.rows.length}.`,
        details:
          actual.rows.length > expected.rows.length
            ? 'Your query returned extra rows — double-check your WHERE filter, JOIN condition, or DISTINCT/GROUP BY clause.'
            : 'Your query returned fewer rows than expected — check whether you need a LEFT JOIN or a broader WHERE condition.',
        expectedRowCount: expected.rows.length,
        actualRowCount: actual.rows.length,
      },
    };
  }

  // 4. Compare row contents
  if (options.orderMatters) {
    for (let i = 0; i < expected.rows.length; i += 1) {
      const expRow = expected.rows[i] ?? [];
      const actRow = actual.rows[i] ?? [];
      if (!rowsEqual(actRow, expRow)) {
        // Distinguish ordering mismatch from actual value mismatch!
        if (multisetMatches(actual.rows, expected.rows)) {
          return {
            correct: false,
            diagnostic: {
              kind: 'order_mismatch',
              summary: 'Your rows contain the right values, but the ordering does not match.',
              details: 'Check your ORDER BY column(s) and ASC / DESC direction.',
              firstDiffRowIndex: i,
              expectedRow: expRow,
              actualRow: actRow,
            },
          };
        }
        return {
          correct: false,
          diagnostic: {
            kind: 'value_mismatch',
            summary: `Row #${i + 1} differs from the expected result.`,
            details: 'Compare your JOIN, aggregation, or filter logic against the sample data.',
            firstDiffRowIndex: i,
            expectedRow: expRow,
            actualRow: actRow,
          },
        };
      }
    }
    return {
      correct: true,
      diagnostic: {
        kind: 'match',
        summary: `Exact match across all ${expected.rows.length} row(s) and ${expected.columns.length} column(s).`,
      },
    };
  }

  // Order-independent multiset comparison
  if (multisetMatches(actual.rows, expected.rows)) {
    return {
      correct: true,
      diagnostic: {
        kind: 'match',
        summary: `Matched all ${expected.rows.length} row(s) (row order ignored).`,
      },
    };
  }

  // Find first unmatched expected row for helpful feedback
  const remaining = actual.rows.map(rowSignature);
  let firstMissingIdx = 0;
  for (let i = 0; i < expected.rows.length; i += 1) {
    const sig = rowSignature(expected.rows[i] ?? []);
    const pos = remaining.indexOf(sig);
    if (pos === -1) {
      firstMissingIdx = i;
      break;
    }
    remaining.splice(pos, 1);
  }

  return {
    correct: false,
    diagnostic: {
      kind: 'value_mismatch',
      summary: 'Returned row values do not match the expected result set.',
      details: `Expected row #${firstMissingIdx + 1} was not found in your output.`,
      firstDiffRowIndex: firstMissingIdx,
      expectedRow: expected.rows[firstMissingIdx],
      actualRow: actual.rows[firstMissingIdx],
    },
  };
}
