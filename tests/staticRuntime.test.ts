import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { LocalProgressStore } from '../client/src/runtime/localProgressStore.js';
import type { KeyValueStorage } from '../client/src/runtime/localProgressStore.js';
import { StaticPlatformClient } from '../client/src/runtime/staticClient.js';
import type { StaticSqlExecutorLike } from '../client/src/runtime/staticClient.js';
import { LocalContentSource } from '../server/content/localSource.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';
import { compareSqlResultSets } from '../shared/sqlComparator.js';
import { inspectSqlDatasetTables, runSingleSqlExecution } from '../shared/sqlExecutor.js';
import type { StaticContentBundle } from '../shared/types.js';

function createMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('Static Mode Runtime (Shared Core, LocalProgressStore, In-Process WASM SQL)', () => {
  it('persists, aggregates, exports, resets, and restores localStorage progress cleanly', () => {
    const storage = createMemoryStorage();
    const store = new LocalProgressStore(storage);

    store.recordAttempt({
      questionId: 'CA-MCQ-001',
      syllabusCode: 'C-A.c',
      questionType: 'mcq',
      isCorrect: false,
      score: 0,
      maxScore: 1,
    });
    store.recordAttempt({
      questionId: 'CA-MCQ-001',
      syllabusCode: 'C-A.c',
      questionType: 'mcq',
      isCorrect: true,
      score: 1,
      maxScore: 1,
    });

    const stats = store.getStatsMap();
    expect(stats.get('CA-MCQ-001')?.attempts).toBe(2);
    expect(stats.get('CA-MCQ-001')?.mastered).toBe(true);
    expect(stats.get('CA-MCQ-001')?.bestScore).toBe(1);

    const backup = store.exportJson();
    store.reset();
    expect(store.getStatsMap().size).toBe(0);

    const imported = store.importJson(backup);
    expect(imported.importedAttempts).toBe(2);
    expect(store.getStatsMap().get('CA-MCQ-001')?.mastered).toBe(true);
  });

  it('grades all 4 question types via StaticPlatformClient with zero /api/* calls', async () => {
    const goldenDir = path.resolve('fixtures/golden-content');
    const serverSandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });
    const loaded = await new LocalContentSource(goldenDir, serverSandbox).load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const datasets: StaticContentBundle['datasets'] = {};
    for (const [k, ds] of loaded.snapshot.datasets.entries()) {
      datasets[k] = { name: ds.name, schemaSql: ds.schemaSql, seedSql: ds.seedSql };
    }
    const bundle: StaticContentBundle = {
      generatedAt: new Date().toISOString(),
      sourceLabel: 'local:golden-content',
      commitSha: 'test',
      syllabus: loaded.snapshot.syllabus,
      questions: [...loaded.snapshot.questions],
      datasets,
    };

    // In-process sql.js runner using exact shared/sqlExecutor.ts + shared/sqlComparator.ts
    const SQL = await initSqlJs();
    const directSqlRunner: StaticSqlExecutorLike = {
      async inspectDataset(ds) {
        const res = inspectSqlDatasetTables(SQL, ds.schemaSql, ds.seedSql);
        if (!res.ok) throw new Error(res.error);
        return { dataset: ds.name, tables: res.tables };
      },
      async runQuery(ds, studentSql, verifySql) {
        const res = runSingleSqlExecution(SQL, ds.schemaSql, ds.seedSql, studentSql, verifySql, 500);
        if (!res.ok) return { ok: false, error: res.error };
        return { ok: true, result: res.result };
      },
      async gradeQuestion(ds, question, studentSql) {
        const stu = runSingleSqlExecution(
          SQL,
          ds.schemaSql,
          ds.seedSql,
          studentSql,
          question.grading.verify_sql,
          500,
        );
        if (!stu.ok || !stu.result) {
          return {
            correct: false,
            diagnostic: { kind: 'syntax_error', summary: stu.error ?? 'Error' },
          };
        }
        const ref = runSingleSqlExecution(
          SQL,
          ds.schemaSql,
          ds.seedSql,
          question.grading.reference_sql,
          question.grading.verify_sql,
          500,
        );
        if (!ref.ok || !ref.result) throw new Error('Reference failed');
        const cmp = compareSqlResultSets(stu.result, ref.result, {
          orderMatters: question.grading.order_matters,
          checkColumnNames: question.grading.check_column_names,
        });
        return { correct: cmp.correct, diagnostic: cmp.diagnostic, studentResult: stu.result };
      },
    };

    const client = new StaticPlatformClient({
      progressStore: new LocalProgressStore(createMemoryStorage()),
      sqlRunner: directSqlRunner,
      bundleLoader: async () => bundle,
    });

    expect(client.capabilities.mode).toBe('static');
    expect(client.capabilities.supportsAuth).toBe(false);

    // Draft items stay hidden in static mode
    const list = await client.listQuestions({ includeDrafts: true });
    expect(list.questions.every((q) => q.status === 'verified')).toBe(true);

    // Inspect SQL dataset
    const dsInfo = await client.inspectDataset('school_library');
    expect(dsInfo.tables.map((t) => t.name)).toEqual(['books', 'loans', 'students']);

    // Grade all 4 types
    const mcq = await client.gradeMcq('CA-MCQ-001', 'A');
    expect(mcq.correct).toBe(true);

    const sql = await client.gradeSql(
      'E2A-SQL-001',
      `SELECT s.student_id, s.name
       FROM students s
       LEFT JOIN loans l ON s.student_id = l.student_id
       WHERE l.loan_id IS NULL
       ORDER BY s.student_id ASC;`,
    );
    expect(sql.correct).toBe(true);

    const trace = await client.gradeTrace('CD-TRACE-001', [
      ['1', '7', '7', '1'],
      ['2', '2', '7', '1'],
      ['3', '9', '9', '2'],
    ]);
    expect(trace.correct).toBe(true);

    const revealed = await client.revealStructured('E2B-STRUCT-001');
    expect(revealed.marking_scheme).toHaveLength(4);
    const selfCheck = await client.saveStructuredSelfCheck({
      questionId: 'E2B-STRUCT-001',
      answerText: 'HttpOnly + Secure',
      checkedIndices: [0, 1, 2, 3],
      reflection: '',
    });
    expect(selfCheck.awardedMarks).toBe(4);

    // Verify mastery updated across all 4 mastered items
    const mastery = await client.getMasteryOverview();
    expect(mastery.summary.masteredQuestions).toBe(4);
    expect(fs.existsSync(goldenDir)).toBe(true);
  });
});
