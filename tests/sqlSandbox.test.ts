import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SqlLabQuestion } from '../shared/types.js';
import { AppStore } from '../server/db/appStore.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';
import type { DatasetSqlFiles } from '../server/sandbox/sqlSandboxRunner.js';

const GOLDEN_DS_DIR = path.resolve('fixtures/golden-content/sql-datasets/school_library');
const dataset: DatasetSqlFiles = {
  name: 'school_library',
  schemaSql: fs.readFileSync(path.join(GOLDEN_DS_DIR, 'schema.sql'), 'utf8'),
  seedSql: fs.readFileSync(path.join(GOLDEN_DS_DIR, 'seed.sql'), 'utf8'),
};

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SqlSandboxRunner (WASM worker_threads isolation & grading)', () => {
  const runner = new SqlSandboxRunner({ timeoutMs: 700, maxRows: 100 });

  const leftJoinQuestion: SqlLabQuestion = {
    id: 'E2A-SQL-001',
    syllabus: 'E-2A.b',
    paper: 'P2A',
    type: 'sql_lab',
    difficulty: 'dse_standard',
    status: 'verified',
    dataset: 'school_library',
    prompt: 'Students who never borrowed a book',
    grading: {
      reference_sql: `
        SELECT s.student_id, s.name
        FROM students s
        LEFT JOIN loans l ON s.student_id = l.student_id
        WHERE l.loan_id IS NULL
        ORDER BY s.student_id ASC;
      `,
      order_matters: true,
      check_column_names: true,
    },
    explanation: 'LEFT JOIN + IS NULL',
  };

  const viewQuestion: SqlLabQuestion = {
    id: 'E2A-SQL-002',
    syllabus: 'E-2A.b',
    paper: 'P2A',
    type: 'sql_lab',
    difficulty: 'challenge',
    status: 'verified',
    dataset: 'school_library',
    prompt: 'Create active_loans_view',
    grading: {
      reference_sql: `
        CREATE VIEW active_loans_view AS
        SELECT s.student_id, s.name, b.title
        FROM loans l
        JOIN students s ON l.student_id = s.student_id
        JOIN books b ON l.book_id = b.book_id
        WHERE l.return_date IS NULL;
      `,
      verify_sql: `
        SELECT student_id, name, title
        FROM active_loans_view
        ORDER BY student_id ASC, title ASC;
      `,
      order_matters: true,
      check_column_names: true,
    },
    explanation: 'CREATE VIEW verified via verify_sql',
  };

  const subqueryQuestion: SqlLabQuestion = {
    id: 'E2A-SQL-003',
    syllabus: 'E-2A.b',
    paper: 'P2A',
    type: 'sql_lab',
    difficulty: 'dse_standard',
    status: 'draft',
    dataset: 'school_library',
    prompt: 'Computing books borrowed at least once',
    grading: {
      reference_sql: `
        SELECT book_id, title
        FROM books
        WHERE category = 'Computing'
          AND book_id IN (SELECT DISTINCT book_id FROM loans)
        ORDER BY book_id ASC;
      `,
      order_matters: true,
      check_column_names: true,
    },
    explanation: '1-level IN subquery',
  };

  it('grades LEFT JOIN + IS NULL query accurately', async () => {
    const outcome = await runner.gradeQuestion(
      dataset,
      leftJoinQuestion,
      `SELECT student_id, name FROM students
       WHERE student_id NOT IN (SELECT student_id FROM loans)
       ORDER BY student_id ASC;`,
    );
    expect(outcome.correct).toBe(true);
    expect(outcome.diagnostic.kind).toBe('match');
    expect(outcome.studentResult?.rows).toEqual([
      ['S003', 'Lee Ka Ho'],
      ['S005', 'Ho Chun Kit'],
    ]);
  });

  it('provides an explicit ordering hint when values match but ORDER BY differs', async () => {
    const outcome = await runner.gradeQuestion(
      dataset,
      leftJoinQuestion,
      `SELECT s.student_id, s.name
       FROM students s
       LEFT JOIN loans l ON s.student_id = l.student_id
       WHERE l.loan_id IS NULL
       ORDER BY s.student_id DESC;`,
    );
    expect(outcome.correct).toBe(false);
    expect(outcome.diagnostic.kind).toBe('order_mismatch');
    expect(outcome.diagnostic.details).toContain('ORDER BY');
  });

  it('reports column_name_mismatch when check_column_names is true', async () => {
    const outcome = await runner.gradeQuestion(
      dataset,
      leftJoinQuestion,
      `SELECT s.student_id AS sid, s.name
       FROM students s
       LEFT JOIN loans l ON s.student_id = l.student_id
       WHERE l.loan_id IS NULL
       ORDER BY s.student_id ASC;`,
    );
    expect(outcome.correct).toBe(false);
    expect(outcome.diagnostic.kind).toBe('column_name_mismatch');
  });

  it('grades CREATE VIEW using verify_sql and grades 1-level subqueries', async () => {
    const viewPass = await runner.gradeQuestion(
      dataset,
      viewQuestion,
      viewQuestion.grading.reference_sql,
    );
    expect(viewPass.correct).toBe(true);
    expect(viewPass.studentResult?.rows).toHaveLength(3);

    const viewWrong = await runner.gradeQuestion(
      dataset,
      viewQuestion,
      `CREATE VIEW active_loans_view AS
       SELECT s.student_id, s.name, b.title
       FROM loans l
       JOIN students s ON l.student_id = s.student_id
       JOIN books b ON l.book_id = b.book_id;`,
    );
    expect(viewWrong.correct).toBe(false);
    expect(viewWrong.diagnostic.kind).toBe('row_count_mismatch');

    const subPass = await runner.gradeQuestion(
      dataset,
      subqueryQuestion,
      subqueryQuestion.grading.reference_sql,
    );
    expect(subPass.correct).toBe(true);
    expect(subPass.studentResult?.rows.map((r) => r[0])).toEqual(['B01', 'B03', 'B05']);
  });

  it('aborts runaway infinite recursive CTE cleanly within timeout', async () => {
    const t0 = Date.now();
    const res = await runner.runQuery(
      dataset,
      'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt) SELECT count(*) FROM cnt;',
    );
    const elapsed = Date.now() - t0;
    expect(res.ok).toBe(false);
    expect(res.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(3000);
  });

  it('cannot access or corrupt host app.db even via ATTACH DATABASE', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ict-iso-'));
    tmpDirs.push(dir);
    const appDbPath = path.join(dir, 'app.db');
    const store = new AppStore(appDbPath);
    store.createClass('6A', 'Form 6A', '2026-2027');

    const escaped = appDbPath.replace(/\\/g, '/').replace(/'/g, "''");
    const attack = await runner.runQuery(
      dataset,
      `ATTACH DATABASE '${escaped}' AS hostdb; SELECT * FROM hostdb.classes;`,
    );
    expect(attack.ok).toBe(false);
    expect(store.listClasses()).toHaveLength(1);
    store.close();
  });

  it('inspects dataset tables, PK/FK constraints, and sample rows', async () => {
    const info = await runner.inspectDataset(dataset);
    expect(info.tables.map((t) => t.name)).toEqual(['books', 'loans', 'students']);
    const loans = info.tables.find((t) => t.name === 'loans');
    expect(loans?.foreignKeys.length).toBe(2);
    expect(loans?.totalRowCount).toBe(6);
  });
});
