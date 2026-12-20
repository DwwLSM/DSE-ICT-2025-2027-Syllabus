/**
 * Shared `sql.js` Statement Execution & Schema Inspection Core
 *
 * State Invariants:
 * - Every execution runs against a fresh ephemeral `:memory:` SQLite database seeded with `PRAGMA foreign_keys = ON`, `schemaSql`, and `seedSql`.
 * - Preserves column headers even when a `SELECT` returns 0 rows.
 * - Caps extracted rows cleanly at `maxRows` while setting `truncated = true`.
 *
 * Ownership & Boundaries:
 * - Pure `sql.js` execution helper accepting an already-initialized `SqlJsStatic` instance, usable in browser Web Workers and Node workers identically.
 *
 * Concurrency & Performance:
 * - Frees statement iterators and closes ephemeral `:memory:` databases in `finally` blocks so WASM heap stays bounded across repeated runs.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not import `node:worker_threads`, `window`, or DOM APIs here.
 */

import type { Database, SqlJsStatic } from 'sql.js';
import type { DatasetTableSchema, SqlCellValue, SqlResultSet } from './types.js';

export interface SingleSqlExecutionResult {
  ok: boolean;
  hasResultSet?: boolean;
  result?: SqlResultSet;
  error?: string;
}

function normalizeCell(value: unknown): SqlCellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (value instanceof Uint8Array) return `<BLOB ${value.byteLength}B>`;
  return String(value);
}

interface CapturedStatementResult {
  hasResultSet: boolean;
  columns: string[];
  rows: SqlCellValue[][];
  truncated: boolean;
  totalRowsBeforeCap?: number;
}

export function executeSqlCaptureLast(
  db: Database,
  sql: string,
  maxRows: number,
): CapturedStatementResult {
  const trimmed = String(sql ?? '').trim();
  if (!trimmed) {
    return { hasResultSet: false, columns: [], rows: [], truncated: false, totalRowsBeforeCap: 0 };
  }

  let lastResult: CapturedStatementResult | null = null;
  const iter = db.iterateStatements(trimmed);
  try {
    for (const stmt of iter) {
      const cols = stmt.getColumnNames();
      if (cols && cols.length > 0) {
        const rows: SqlCellValue[][] = [];
        let total = 0;
        let truncated = false;
        while (stmt.step()) {
          total += 1;
          if (rows.length < maxRows) {
            const raw = stmt.get();
            rows.push(raw.map(normalizeCell));
          } else {
            truncated = true;
            break;
          }
        }
        lastResult = {
          hasResultSet: true,
          columns: cols,
          rows,
          truncated,
          totalRowsBeforeCap: truncated ? undefined : total,
        };
      } else {
        while (stmt.step()) {
          // drain DDL/DML statement
        }
      }
    }
  } finally {
    const freeable = iter as unknown as { free?: () => void };
    if (typeof freeable.free === 'function') {
      freeable.free();
    }
  }

  return (
    lastResult ?? {
      hasResultSet: false,
      columns: [],
      rows: [],
      truncated: false,
      totalRowsBeforeCap: 0,
    }
  );
}

export function seedFreshSqlDb(SQL: SqlJsStatic, schemaSql: string, seedSql: string): Database {
  const db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON;');
  db.exec(schemaSql);
  db.exec(seedSql);
  return db;
}

export function runSingleSqlExecution(
  SQL: SqlJsStatic,
  schemaSql: string,
  seedSql: string,
  querySql: string,
  verifySql: string | undefined,
  maxRows: number,
  nowMs: () => number = () => Date.now(),
): SingleSqlExecutionResult {
  const db = seedFreshSqlDb(SQL, schemaSql, seedSql);
  const t0 = nowMs();
  try {
    let result = executeSqlCaptureLast(db, querySql, maxRows);
    if (verifySql && verifySql.trim() !== '') {
      result = executeSqlCaptureLast(db, verifySql, maxRows);
    }
    const durationMs = Math.max(0, Math.round((nowMs() - t0) * 10) / 10);
    return {
      ok: true,
      hasResultSet: result.hasResultSet,
      result: result.hasResultSet
        ? {
            columns: result.columns,
            rows: result.rows,
            truncated: result.truncated,
            totalRowsBeforeCap: result.totalRowsBeforeCap,
            durationMs,
          }
        : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    db.close();
  }
}

export function inspectSqlDatasetTables(
  SQL: SqlJsStatic,
  schemaSql: string,
  seedSql: string,
): { ok: true; tables: DatasetTableSchema[] } | { ok: false; error: string } {
  const db = seedFreshSqlDb(SQL, schemaSql, seedSql);
  try {
    const tablesRes = executeSqlCaptureLast(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC;",
      100,
    );
    const tables: DatasetTableSchema[] = [];

    for (const row of tablesRes.rows) {
      const tableName = String(row[0]);
      const quoted = `"${tableName.replace(/"/g, '""')}"`;

      const info = executeSqlCaptureLast(db, `PRAGMA table_info(${quoted});`, 200);
      const columns = info.rows.map((r) => ({
        name: String(r[1]),
        type: String(r[2] || 'ANY'),
        notNull: Number(r[3]) === 1,
        primaryKey: Number(r[5]) > 0,
      }));

      const fks = executeSqlCaptureLast(db, `PRAGMA foreign_key_list(${quoted});`, 200);
      const foreignKeys = fks.rows.map((r) => ({
        table: String(r[2]),
        from: String(r[3]),
        to: String(r[4]),
      }));

      const countRes = executeSqlCaptureLast(db, `SELECT COUNT(*) FROM ${quoted};`, 1);
      const totalRowCount = Number(countRes.rows[0]?.[0] ?? 0);

      const sampleRes = executeSqlCaptureLast(db, `SELECT * FROM ${quoted} LIMIT 8;`, 8);

      tables.push({
        name: tableName,
        columns,
        foreignKeys,
        sampleRows: sampleRes.rows,
        totalRowCount,
      });
    }

    return { ok: true, tables };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    db.close();
  }
}
