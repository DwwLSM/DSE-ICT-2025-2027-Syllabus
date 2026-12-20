import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppStore } from '../server/db/appStore.js';
import { hashPassword, verifyPassword } from '../server/security/auth.js';

const tmpDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ict-appstore-'));
  tmpDirs.push(dir);
  return path.join(dir, 'app.db');
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('AppStore (SQLite WAL persistence)', () => {
  it('enables WAL mode, persists attempts & self-assessments across restarts', async () => {
    const dbPath = createTempDbPath();
    const store1 = new AppStore(dbPath);
    expect(store1.getJournalMode()).toBe('wal');

    const cls = store1.createClass('5A', 'Form 5A ICT', '2026-2027');
    const hash = await hashPassword('StrongPass!2026');
    expect(await verifyPassword('StrongPass!2026', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);

    const student = store1.createUser({
      username: 's26001',
      displayName: 'Chan Tai Man',
      passwordHash: hash,
      role: 'student',
      classId: cls.id,
    });

    store1.recordAttempt({
      userId: student.id,
      questionId: 'E2A-SQL-001',
      syllabusCode: 'E-2A.b',
      questionType: 'sql_lab',
      isCorrect: true,
      score: 1,
      maxScore: 1,
      payload: { sql: 'SELECT ...' },
      feedback: { kind: 'match' },
    });

    const selfCheck = store1.recordStructuredSelfAssessment({
      userId: student.id,
      questionId: 'E2B-STRUCT-001',
      syllabusCode: 'E-2B.b',
      answerText: 'HttpOnly and Secure',
      checkedIndices: [0, 1, 2],
      awardedMarks: 3,
      maxMarks: 4,
      reflection: 'Mention HTTPS explicitly',
    });
    expect(selfCheck.isCorrect).toBe(true);
    store1.close();

    // Reopen fresh instance from disk to verify persistence across restarts
    const store2 = new AppStore(dbPath);
    const reloaded = store2.findUserByUsername('s26001');
    expect(reloaded?.class_code).toBe('5A');

    const stats = store2.getUserQuestionStats(student.id);
    expect(stats.get('E2A-SQL-001')?.mastered).toBe(true);
    expect(stats.get('E2B-STRUCT-001')?.bestScore).toBe(3);

    const modCounts = new Map<string, number>([
      ['E-2A', 2],
      ['E-2B', 1],
    ]);
    const progress = store2.getTeacherClassProgress('5A', modCounts);
    expect(progress).toHaveLength(1);
    expect(progress[0]?.distinctMastered).toBe(2);
    expect(progress[0]?.moduleMastery['E-2B']).toBe(100);
    store2.close();
  });
});
