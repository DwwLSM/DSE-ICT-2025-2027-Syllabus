/**
 * Isolated SQL Sandbox Runner (`SqlSandboxRunner`)
 *
 * State Invariants:
 * - Every `run()`, `grade()`, and `inspectDataset()` call spawns a bounded `worker_threads` WASM SQLite worker against an ephemeral `:memory:` DB seeded with `schema.sql` + `seed.sql` and `PRAGMA foreign_keys = ON`.
 * - Enforces hard timeout (`timeoutMs`, default 1,000 ms) by calling `worker.terminate()` and returning a structured timeout diagnostic.
 * - Enforces row cap (`maxRows`, default 500) so large cartesian products cannot exhaust process memory.
 *
 * Ownership & Boundaries:
 * - Owns worker lifecycle and dataset SQL execution; reads dataset SQL strings from the validated `ContentSnapshot`.
 * - Never touches `/data/app.db` or writes to disk.
 *
 * Concurrency & Performance:
 * - Each request runs in an isolated worker thread; runaway student queries abort cleanly without blocking Express or other learners.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not execute student SQL on the main thread or against `node:sqlite`.
 * - Do not persist student DDL/DML across runs.
 */

import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DatasetInspectorPayload,
  DatasetTableSchema,
  SqlDiffDiagnostic,
  SqlLabQuestion,
  SqlResultSet,
  SqlRunResponse,
} from '../../shared/types.js';
import { compareSqlResultSets } from './comparator.js';

export interface DatasetSqlFiles {
  name: string;
  schemaSql: string;
  seedSql: string;
}

export interface SandboxGradeOutcome {
  correct: boolean;
  diagnostic: SqlDiffDiagnostic;
  studentResult?: SqlResultSet;
  expectedPreview?: {
    columns: string[];
    rowCount: number;
    sampleRows: SqlResultSet['rows'];
  };
}

interface WorkerExecPayload {
  ok: boolean;
  hasResultSet?: boolean;
  result?: SqlResultSet;
  error?: string;
}

interface WorkerMessage {
  ok: boolean;
  error?: string;
  hasResultSet?: boolean;
  result?: SqlResultSet;
  tables?: DatasetTableSchema[];
  studentExec?: WorkerExecPayload;
  referenceExec?: WorkerExecPayload;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(THIS_DIR, 'sqlWorker.mjs');

export class SqlSandboxRunner {
  private readonly timeoutMs: number;
  private readonly maxRows: number;

  constructor(options: { timeoutMs?: number; maxRows?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? 1000;
    this.maxRows = options.maxRows ?? 500;
  }

  private invokeWorker(
    workerData: Record<string, unknown>,
    timeoutMs: number = this.timeoutMs,
  ): Promise<{ timedOut: boolean; message?: WorkerMessage; error?: string }> {
    return new Promise((resolve) => {
      const worker = new Worker(WORKER_SCRIPT, { workerData, execArgv: [] });
      let settled = false;

      const finish = (outcome: { timedOut: boolean; message?: WorkerMessage; error?: string }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };

      const timer = setTimeout(() => {
        finish({
          timedOut: true,
          error: `Query exceeded the ${timeoutMs} ms execution limit and was stopped. Check for runaway joins or infinite recursive CTEs.`,
        });
        void worker.terminate();
      }, timeoutMs);

      worker.once('message', (msg: WorkerMessage) => {
        finish({ timedOut: false, message: msg });
        void worker.terminate();
      });

      worker.once('error', (err: Error) => {
        finish({ timedOut: false, error: err.message });
        void worker.terminate();
      });

      worker.once('exit', (code) => {
        if (!settled) {
          finish({
            timedOut: false,
            error: code === 0 ? 'SQL worker exited without a result.' : `SQL worker exited with code ${code}.`,
          });
        }
      });
    });
  }

  public async runQuery(
    dataset: DatasetSqlFiles,
    studentSql: string,
    verifySql?: string,
  ): Promise<SqlRunResponse> {
    if (!studentSql.trim()) {
      return { ok: false, error: 'Please write a SQL query before running.' };
    }

    const res = await this.invokeWorker({
      mode: 'run',
      schemaSql: dataset.schemaSql,
      seedSql: dataset.seedSql,
      studentSql,
      verifySql,
      maxRows: this.maxRows,
    });

    if (res.timedOut) {
      return { ok: false, timedOut: true, error: res.error };
    }
    if (res.error || !res.message) {
      return { ok: false, error: res.error ?? 'SQL sandbox execution failed.' };
    }
    if (!res.message.ok) {
      return { ok: false, error: res.message.error ?? 'SQL execution error.' };
    }
    if (!res.message.hasResultSet || !res.message.result) {
      return {
        ok: true,
        result: {
          columns: [],
          rows: [],
          truncated: false,
          totalRowsBeforeCap: 0,
          durationMs: 0,
        },
      };
    }

    return { ok: true, result: res.message.result };
  }

  public async gradeQuestion(
    dataset: DatasetSqlFiles,
    question: SqlLabQuestion,
    studentSql: string,
  ): Promise<SandboxGradeOutcome> {
    if (!studentSql.trim()) {
      return {
        correct: false,
        diagnostic: {
          kind: 'syntax_error',
          summary: 'Your SQL editor is empty.',
          details: 'Write a valid SQLite statement and submit again.',
        },
      };
    }

    const res = await this.invokeWorker({
      mode: 'grade',
      schemaSql: dataset.schemaSql,
      seedSql: dataset.seedSql,
      studentSql,
      referenceSql: question.grading.reference_sql,
      verifySql: question.grading.verify_sql,
      maxRows: this.maxRows,
    });

    if (res.timedOut) {
      return {
        correct: false,
        diagnostic: {
          kind: 'timeout',
          summary: `Query timed out after ${this.timeoutMs} ms.`,
          details: res.error,
        },
      };
    }

    if (res.error || !res.message || !res.message.ok) {
      return {
        correct: false,
        diagnostic: {
          kind: 'syntax_error',
          summary: 'SQL sandbox could not execute your query.',
          details: res.error ?? res.message?.error,
        },
      };
    }

    const studentExec = res.message.studentExec;
    const referenceExec = res.message.referenceExec;

    if (!studentExec?.ok) {
      return {
        correct: false,
        diagnostic: {
          kind: 'syntax_error',
          summary: 'SQLite reported a syntax or runtime error.',
          details: studentExec?.error ?? 'Unknown SQLite error.',
        },
      };
    }

    if (!studentExec.hasResultSet || !studentExec.result) {
      return {
        correct: false,
        diagnostic: {
          kind: 'no_result_set',
          summary: 'Your statement ran without errors, but did not produce a result set.',
          details: question.grading.verify_sql
            ? 'Ensure your view or table name matches the prompt exactly.'
            : 'Use a SELECT statement that returns the requested columns.',
        },
      };
    }

    if (!referenceExec?.ok || !referenceExec.hasResultSet || !referenceExec.result) {
      throw new Error(
        `Question ${question.id} reference_sql failed during grading: ${referenceExec?.error ?? 'no result set'}`,
      );
    }

    const expected = referenceExec.result;
    const comparison = compareSqlResultSets(studentExec.result, expected, {
      orderMatters: question.grading.order_matters,
      checkColumnNames: question.grading.check_column_names,
    });

    return {
      correct: comparison.correct,
      diagnostic: comparison.diagnostic,
      studentResult: studentExec.result,
      expectedPreview: {
        columns: expected.columns,
        rowCount: expected.rows.length,
        sampleRows: expected.rows.slice(0, 6),
      },
    };
  }

  public async inspectDataset(dataset: DatasetSqlFiles): Promise<DatasetInspectorPayload> {
    const res = await this.invokeWorker(
      {
        mode: 'inspect',
        schemaSql: dataset.schemaSql,
        seedSql: dataset.seedSql,
      },
      Math.max(this.timeoutMs, 3000),
    );

    if (res.timedOut || res.error || !res.message?.ok || !res.message.tables) {
      throw new Error(
        `Failed to inspect dataset "${dataset.name}": ${res.error ?? res.message?.error ?? 'unknown error'}`,
      );
    }

    return {
      dataset: dataset.name,
      tables: res.message.tables,
    };
  }

  /**
   * Used by ContentValidator to verify every `sql_lab` question's schema, seed,
   * reference_sql, and optional verify_sql before activating a content snapshot.
   */
  public async validateReferenceQuery(
    dataset: DatasetSqlFiles,
    referenceSql: string,
    verifySql?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await this.invokeWorker(
      {
        mode: 'run',
        schemaSql: dataset.schemaSql,
        seedSql: dataset.seedSql,
        studentSql: referenceSql,
        verifySql,
        maxRows: this.maxRows,
      },
      Math.max(this.timeoutMs, 3000),
    );

    if (res.timedOut) return { ok: false, error: res.error ?? 'Reference SQL timed out.' };
    if (res.error || !res.message) return { ok: false, error: res.error ?? 'Worker error.' };
    if (!res.message.ok) return { ok: false, error: res.message.error ?? 'SQLite error.' };
    if (!res.message.hasResultSet) {
      return {
        ok: false,
        error: 'reference_sql produced no result set (provide verify_sql for DDL/DML statements).',
      };
    }
    return { ok: true };
  }
}
