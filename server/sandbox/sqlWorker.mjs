/**
 * Isolated Worker-Thread WASM SQLite Executor
 *
 * State Invariants:
 * - Every execution runs against a brand-new ephemeral `:memory:` WASM SQLite database with `PRAGMA foreign_keys = ON`.
 * - Student SQL and reference SQL execute in completely separate `:memory:` instances.
 * - Row extraction stops cleanly at `maxRows` while detecting truncation.
 *
 * Ownership & Boundaries:
 * - Executed exclusively by `SqlSandboxRunner` inside a Node `worker_threads` worker.
 * - Runs pure WebAssembly (`sql.js`); has zero access to host filesystem or `/data/app.db`.
 *
 * Concurrency & Performance:
 * - Isolated V8 worker isolate allows `worker.terminate()` to abort runaway/infinite recursive CTEs immediately.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not perform grading comparison here (delegate to pure `comparator.ts`).
 * - Do not import `node:sqlite`, `fs`, or application store modules.
 */

import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';
import initSqlJs from 'sql.js';

function normalizeCell(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (value instanceof Uint8Array) return `<BLOB ${value.byteLength}B>`;
  return String(value);
}

/**
 * Executes potentially multi-statement SQL, preserving column names even when
 * a SELECT returns zero rows, and capping rows at `maxRows`.
 */
function executeSqlCaptureLast(db, sql, maxRows) {
  const trimmed = String(sql ?? '').trim();
  if (!trimmed) {
    return { hasResultSet: false, columns: [], rows: [], truncated: false, totalRowsBeforeCap: 0 };
  }

  let lastResult = null;
  const iter = db.iterateStatements(trimmed);
  try {
    for (const stmt of iter) {
      const cols = stmt.getColumnNames();
      if (cols && cols.length > 0) {
        const rows = [];
        let total = 0;
        let truncated = false;
        while (stmt.step()) {
          total += 1;
          if (rows.length < maxRows) {
            const raw = stmt.get();
            rows.push(raw.map(normalizeCell));
          } else {
            truncated = true;
            // Stop consuming once we know rows exceed maxRows to avoid wasting CPU on huge outputs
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
        // DDL / DML statement (CREATE VIEW, INSERT, UPDATE, DELETE)
        while (stmt.step()) {
          // drain
        }
      }
    }
  } finally {
    // Ensure statement iterator resources are freed
    if (typeof iter.free === 'function') {
      iter.free();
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

function seedFreshDb(SQL, schemaSql, seedSql) {
  const db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON;');
  db.exec(schemaSql);
  db.exec(seedSql);
  return db;
}

function runSingleExecution(SQL, schemaSql, seedSql, querySql, verifySql, maxRows) {
  const db = seedFreshDb(SQL, schemaSql, seedSql);
  const t0 = performance.now();
  try {
    let result = executeSqlCaptureLast(db, querySql, maxRows);
    if (verifySql && verifySql.trim() !== '') {
      result = executeSqlCaptureLast(db, verifySql, maxRows);
    }
    const durationMs = Math.max(0, Math.round((performance.now() - t0) * 10) / 10);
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

function inspectDataset(SQL, schemaSql, seedSql) {
  const db = seedFreshDb(SQL, schemaSql, seedSql);
  try {
    const tablesRes = executeSqlCaptureLast(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC;",
      100,
    );
    const tables = [];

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

async function main() {
  try {
    const SQL = await initSqlJs();
    const { mode, schemaSql, seedSql, studentSql, referenceSql, verifySql, maxRows = 500 } = workerData;

    if (mode === 'inspect') {
      parentPort?.postMessage(inspectDataset(SQL, schemaSql, seedSql));
      return;
    }

    if (mode === 'run') {
      const res = runSingleExecution(SQL, schemaSql, seedSql, studentSql, verifySql, maxRows);
      parentPort?.postMessage(res);
      return;
    }

    if (mode === 'grade') {
      const studentExec = runSingleExecution(SQL, schemaSql, seedSql, studentSql, verifySql, maxRows);
      if (!studentExec.ok) {
        parentPort?.postMessage({ ok: true, studentExec });
        return;
      }
      const referenceExec = runSingleExecution(SQL, schemaSql, seedSql, referenceSql, verifySql, maxRows);
      parentPort?.postMessage({ ok: true, studentExec, referenceExec });
      return;
    }

    parentPort?.postMessage({ ok: false, error: `Unknown worker mode: ${String(mode)}` });
  } catch (err) {
    parentPort?.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

main();
