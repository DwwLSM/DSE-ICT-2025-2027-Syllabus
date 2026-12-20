import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalProgressStore } from '../client/src/runtime/localProgressStore.js';
import type { KeyValueStorage } from '../client/src/runtime/localProgressStore.js';
import { AppStore } from '../server/db/appStore.js';
import { hashPassword } from '../server/security/auth.js';
import {
  computeScopeStats,
  filterQuestionsBySmartScope,
  selectNextSmartQuestion,
} from '../shared/smartPractice.js';
import type { AttemptOutcome, QuestionSummary } from '../shared/types.js';

function makeQ(overrides: Partial<QuestionSummary> & { id: string; syllabus: string }): QuestionSummary {
  const outcome: AttemptOutcome = overrides.lastOutcome ?? 'unseen';
  return {
    paper: 'P1A',
    type: 'mcq',
    difficulty: 'dse_standard',
    status: 'verified',
    promptPreview: `Prompt for ${overrides.id}`,
    attempted: outcome !== 'unseen',
    mastered: outcome === 'correct',
    lastOutcome: outcome,
    ...overrides,
  };
}

function makeMemoryStorage(): KeyValueStorage {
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

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Smart Random Practice Selector (shared/smartPractice.ts)', () => {
  const bank: QuestionSummary[] = [
    makeQ({ id: 'CA-1', syllabus: 'C-A.a', type: 'mcq', difficulty: 'foundation', lastOutcome: 'unseen' }),
    makeQ({ id: 'CA-2', syllabus: 'C-A.b', type: 'mcq', difficulty: 'dse_standard', lastOutcome: 'wrong' }),
    makeQ({ id: 'CA-3', syllabus: 'C-A.c', type: 'short_structured', difficulty: 'challenge', lastOutcome: 'correct' }),
    makeQ({ id: 'E2A-1', syllabus: 'E-2A.b', type: 'sql_lab', difficulty: 'dse_standard', lastOutcome: 'unseen' }),
    makeQ({ id: 'E2A-2', syllabus: 'E-2A.b', type: 'sql_lab', difficulty: 'challenge', lastOutcome: 'correct' }),
    makeQ({ id: 'E2A-DRAFT', syllabus: 'E-2A.b', type: 'sql_lab', status: 'draft', lastOutcome: 'unseen' }),
    makeQ({ id: 'E2C-1', syllabus: 'E-2C.a', type: 'trace_table', difficulty: 'dse_standard', lastOutcome: 'correct' }),
  ];

  it('scopes strictly to All Modules, single module, multi-module, and optional type/difficulty filters while excluding drafts', () => {
    const all = filterQuestionsBySmartScope(bank, { modules: [] });
    expect(all.map((q) => q.id)).toEqual(['CA-1', 'CA-2', 'CA-3', 'E2A-1', 'E2A-2', 'E2C-1']);

    const onlyE2A = filterQuestionsBySmartScope(bank, { modules: ['E-2A'] });
    expect(onlyE2A.map((q) => q.id)).toEqual(['E2A-1', 'E2A-2']);

    const multi = filterQuestionsBySmartScope(bank, {
      modules: ['C-A', 'E-2C'],
      difficulties: ['dse_standard'],
    });
    expect(multi.map((q) => q.id)).toEqual(['CA-2', 'E2C-1']);

    const stats = computeScopeStats(all);
    expect(stats).toEqual({
      total: 6,
      unseen: 2,
      wrong: 1,
      correct: 3,
      priorityPoolSize: 3,
      masteryPercent: 50,
    });
  });

  it('strictly prioritizes unseen and wrong items over mastered items and weights wrong higher', () => {
    // Draw across 100 uniform quantiles in [0, 1) — NEVER draws any mastered ('correct') item!
    let wrongPicks = 0;
    let unseenPicks = 0;
    for (let i = 0; i < 100; i += 1) {
      const res = selectNextSmartQuestion(
        bank,
        { modules: ['C-A'] },
        { rng: () => i / 100 },
      );
      expect(res.question).not.toBeNull();
      expect(res.question?.id).not.toBe('CA-3'); // mastered item never drawn while priority items exist
      if (res.question?.id === 'CA-2') {
        expect(res.pool).toBe('priority_wrong');
        wrongPicks += 1;
      } else {
        expect(res.question?.id).toBe('CA-1');
        expect(res.pool).toBe('priority_unseen');
        unseenPicks += 1;
      }
    }
    // With wrongWeight=1.6 vs unseenWeight=1.0 -> ~61.5% wrong, ~38.5% unseen
    expect(wrongPicks).toBeGreaterThan(unseenPicks);
    expect(unseenPicks).toBeGreaterThan(25);
  });

  it('avoids immediate back-to-back repeats when multiple priority candidates exist', () => {
    for (let i = 0; i < 20; i += 1) {
      const res = selectNextSmartQuestion(
        bank,
        { modules: ['C-A'] },
        { excludeQuestionId: 'CA-2', rng: () => i / 20 },
      );
      expect(res.question?.id).toBe('CA-1');
      expect(res.pool).toBe('priority_unseen');
    }
  });

  it('falls back cleanly to mastered_review once priority pool is exhausted and avoids immediate repeats', () => {
    const allMastered: QuestionSummary[] = [
      makeQ({ id: 'M-1', syllabus: 'E-2C.a', lastOutcome: 'correct' }),
      makeQ({ id: 'M-2', syllabus: 'E-2C.b', lastOutcome: 'correct' }),
    ];

    const res = selectNextSmartQuestion(
      allMastered,
      { modules: ['E-2C'] },
      { excludeQuestionId: 'M-1', rng: () => 0.1 },
    );
    expect(res.pool).toBe('mastered_review');
    expect(res.question?.id).toBe('M-2');
    expect(res.stats.masteryPercent).toBe(100);
    expect(res.reason).toContain('mastered');
  });

  it('tracks most recent lastOutcome transitions (unseen -> correct -> wrong -> correct) identically in SQLite and localStorage', async () => {
    // 1. LocalProgressStore
    const ls = new LocalProgressStore(makeMemoryStorage());
    expect(ls.getStatsMap().get('CA-1')).toBeUndefined();

    ls.recordAttempt({
      questionId: 'CA-1',
      syllabusCode: 'C-A.a',
      questionType: 'mcq',
      isCorrect: true,
      score: 1,
      maxScore: 1,
    });
    expect(ls.getStatsMap().get('CA-1')?.lastOutcome).toBe('correct');

    ls.recordAttempt({
      questionId: 'CA-1',
      syllabusCode: 'C-A.a',
      questionType: 'mcq',
      isCorrect: false,
      score: 0,
      maxScore: 1,
    });
    expect(ls.getStatsMap().get('CA-1')?.lastOutcome).toBe('wrong');

    ls.recordAttempt({
      questionId: 'CA-1',
      syllabusCode: 'C-A.a',
      questionType: 'mcq',
      isCorrect: true,
      score: 1,
      maxScore: 1,
    });
    expect(ls.getStatsMap().get('CA-1')?.lastOutcome).toBe('correct');

    // 2. Full-stack AppStore (SQLite)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ict-outcome-'));
    tmpDirs.push(dir);
    const store = new AppStore(path.join(dir, 'app.db'));
    const user = store.createUser({
      username: 'learner1',
      displayName: 'Learner One',
      passwordHash: await hashPassword('Password!2026'),
      role: 'student',
    });

    store.recordAttempt({
      userId: user.id,
      questionId: 'CA-1',
      syllabusCode: 'C-A.a',
      questionType: 'mcq',
      isCorrect: true,
      score: 1,
      maxScore: 1,
      payload: {},
      feedback: {},
    });
    expect(store.getUserQuestionStats(user.id).get('CA-1')?.lastOutcome).toBe('correct');

    store.recordAttempt({
      userId: user.id,
      questionId: 'CA-1',
      syllabusCode: 'C-A.a',
      questionType: 'mcq',
      isCorrect: false,
      score: 0,
      maxScore: 1,
      payload: {},
      feedback: {},
    });
    expect(store.getUserQuestionStats(user.id).get('CA-1')?.lastOutcome).toBe('wrong');

    store.recordAttempt({
      userId: user.id,
      questionId: 'CA-1',
      syllabusCode: 'C-A.a',
      questionType: 'mcq',
      isCorrect: true,
      score: 1,
      maxScore: 1,
      payload: {},
      feedback: {},
    });
    expect(store.getUserQuestionStats(user.id).get('CA-1')?.lastOutcome).toBe('correct');
    store.close();
  });
});
