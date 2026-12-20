/**
 * In-Browser Web Worker WASM SQLite Executor (Static Mode)
 *
 * State Invariants:
 * - Loads `sql-wasm-browser.wasm` lazily once per worker instance.
 * - Executes every student/reference query in a fresh ephemeral `:memory:` SQLite DB with `PRAGMA foreign_keys = ON`.
 * - Reuses `shared/sqlExecutor.ts` directly for 1-to-1 semantics with the full-stack server sandbox.
 *
 * Ownership & Boundaries:
 * - Runs exclusively in a dedicated browser Web Worker managed by `BrowserSqlRunner`.
 *
 * Concurrency & Performance:
 * - Reuses the compiled WASM module across queries (< 2 ms per normal query); if a query hangs, the parent runner kills this worker via `worker.terminate()`.
 *
 * Non-Goals / Anti-Patterns:
 * - Never execute student SQL on the main React UI thread.
 */

/// <reference lib="webworker" />

import initSqlJs from 'sql.js';
import type { SqlJsStatic } from 'sql.js';
import {
  inspectSqlDatasetTables,
  runSingleSqlExecution,
} from '../../../shared/sqlExecutor.js';

interface WorkerRequest {
  id: number;
  wasmUrl: string;
  mode: 'run' | 'grade' | 'inspect';
  schemaSql: string;
  seedSql: string;
  studentSql?: string;
  referenceSql?: string;
  verifySql?: string;
  maxRows?: number;
}

let sqlPromise: Promise<SqlJsStatic> | null = null;

function getSqlModule(wasmUrl: string): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: () => wasmUrl,
    });
  }
  return sqlPromise;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    const SQL = await getSqlModule(req.wasmUrl);
    const maxRows = req.maxRows ?? 500;
    const now = () => performance.now();

    if (req.mode === 'inspect') {
      const res = inspectSqlDatasetTables(SQL, req.schemaSql, req.seedSql);
      workerScope.postMessage({ id: req.id, ...res });
      return;
    }

    if (req.mode === 'run') {
      const res = runSingleSqlExecution(
        SQL,
        req.schemaSql,
        req.seedSql,
        req.studentSql ?? '',
        req.verifySql,
        maxRows,
        now,
      );
      workerScope.postMessage({ id: req.id, ...res });
      return;
    }

    if (req.mode === 'grade') {
      const studentExec = runSingleSqlExecution(
        SQL,
        req.schemaSql,
        req.seedSql,
        req.studentSql ?? '',
        req.verifySql,
        maxRows,
        now,
      );
      if (!studentExec.ok) {
        workerScope.postMessage({ id: req.id, ok: true, studentExec });
        return;
      }
      const referenceExec = runSingleSqlExecution(
        SQL,
        req.schemaSql,
        req.seedSql,
        req.referenceSql ?? '',
        req.verifySql,
        maxRows,
        now,
      );
      workerScope.postMessage({ id: req.id, ok: true, studentExec, referenceExec });
      return;
    }

    workerScope.postMessage({ id: req.id, ok: false, error: `Unknown worker mode: ${String(req.mode)}` });
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
