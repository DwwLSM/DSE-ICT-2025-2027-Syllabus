/**
 * Browser Web Worker SQL Sandbox Orchestrator (Static Mode)
 *
 * State Invariants:
 * - Serializes requests against a reusable WASM SQLite Web Worker and enforces hard `timeoutMs` (default 1,000 ms).
 * - On timeout, calls `worker.terminate()` immediately so runaway recursive CTEs never freeze the browser tab, and lazily spawns a fresh worker on the next run.
 * - Grades using the exact shared `compareSqlResultSets()` comparator from `shared/sqlComparator.ts`.
 *
 * Ownership & Boundaries:
 * - Exclusively owns the browser Web Worker lifecycle in static mode.
 *
 * Concurrency & Performance:
 * - Reuses warm WASM worker for fast interactive runs; isolates timeouts cleanly.
 *
 * Non-Goals / Anti-Patterns:
 * - Never makes network requests to `/api/*`.
 */

import { compareSqlResultSets } from '../../../shared/sqlComparator.js';
import type {
  DatasetInspectorPayload,
  DatasetTableSchema,
  SqlDiffDiagnostic,
  SqlLabQuestion,
  SqlResultSet,
  SqlRunResponse,
  StaticDatasetBundleEntry,
} from '../../../shared/types';

interface WorkerExecPayload {
  ok: boolean;
  hasResultSet?: boolean;
  result?: SqlResultSet;
  error?: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  error?: string;
  hasResultSet?: boolean;
  result?: SqlResultSet;
  tables?: DatasetTableSchema[];
  studentExec?: WorkerExecPayload;
  referenceExec?: WorkerExecPayload;
}

export interface BrowserGradeOutcome {
  correct: boolean;
  diagnostic: SqlDiffDiagnostic;
  studentResult?: SqlResultSet;
  expectedPreview?: {
    columns: string[];
    rowCount: number;
    sampleRows: SqlResultSet['rows'];
  };
}

export class BrowserSqlRunner {
  private readonly wasmUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRows: number;
  private worker: Worker | null = null;
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: { wasmUrl: string; timeoutMs?: number; maxRows?: number }) {
    this.wasmUrl = options.wasmUrl;
    this.timeoutMs = options.timeoutMs ?? 1000;
    this.maxRows = options.maxRows ?? 500;
  }

  private getOrCreateWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./staticSqlWorker.ts', import.meta.url), {
        type: 'module',
      });
    }
    return this.worker;
  }

  private resetWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private sendRequest(
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<{ timedOut: boolean; message?: WorkerResponse; error?: string }> {
    const run = (): Promise<{ timedOut: boolean; message?: WorkerResponse; error?: string }> =>
      new Promise((resolve) => {
        const worker = this.getOrCreateWorker();
        const reqId = this.nextId++;
        let settled = false;

        const cleanup = (): void => {
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          clearTimeout(timer);
        };

        const finish = (outcome: { timedOut: boolean; message?: WorkerResponse; error?: string }): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(outcome);
        };

        const onMessage = (ev: MessageEvent<WorkerResponse>): void => {
          if (ev.data?.id !== reqId) return;
          finish({ timedOut: false, message: ev.data });
        };

        const onError = (ev: ErrorEvent): void => {
          this.resetWorker();
          finish({ timedOut: false, error: ev.message || 'In-browser SQL worker failed.' });
        };

        const timer = window.setTimeout(() => {
          this.resetWorker();
          finish({
            timedOut: true,
            error: `Query exceeded the ${timeoutMs} ms execution limit and was stopped. Check for runaway joins or infinite recursive CTEs.`,
          });
        }, timeoutMs);

        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage({ ...payload, id: reqId, wasmUrl: this.wasmUrl });
      });

    // Serialize worker operations so a timeout kill cleanly isolates the offending request
    const chained = this.queue.then(run, run);
    this.queue = chained.then(
      () => undefined,
      () => undefined,
    );
    return chained;
  }

  public async inspectDataset(dataset: StaticDatasetBundleEntry): Promise<DatasetInspectorPayload> {
    const res = await this.sendRequest(
      {
        mode: 'inspect',
        schemaSql: dataset.schemaSql,
        seedSql: dataset.seedSql,
      },
      Math.max(this.timeoutMs, 5000),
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

  public async runQuery(
    dataset: StaticDatasetBundleEntry,
    studentSql: string,
    verifySql?: string,
  ): Promise<SqlRunResponse> {
    if (!studentSql.trim()) {
      return { ok: false, error: 'Please write a SQL query before running.' };
    }
    const res = await this.sendRequest(
      {
        mode: 'run',
        schemaSql: dataset.schemaSql,
        seedSql: dataset.seedSql,
        studentSql,
        verifySql,
        maxRows: this.maxRows,
      },
      this.timeoutMs,
    );

    if (res.timedOut) return { ok: false, timedOut: true, error: res.error };
    if (res.error || !res.message) return { ok: false, error: res.error ?? 'SQL sandbox error.' };
    if (!res.message.ok) return { ok: false, error: res.message.error ?? 'SQL execution error.' };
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
    dataset: StaticDatasetBundleEntry,
    question: SqlLabQuestion,
    studentSql: string,
  ): Promise<BrowserGradeOutcome> {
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

    const res = await this.sendRequest(
      {
        mode: 'grade',
        schemaSql: dataset.schemaSql,
        seedSql: dataset.seedSql,
        studentSql,
        referenceSql: question.grading.reference_sql,
        verifySql: question.grading.verify_sql,
        maxRows: this.maxRows,
      },
      this.timeoutMs,
    );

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
          summary: 'In-browser SQL sandbox could not execute your query.',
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
        `Question ${question.id} reference_sql failed: ${referenceExec?.error ?? 'no result set'}`,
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
}
