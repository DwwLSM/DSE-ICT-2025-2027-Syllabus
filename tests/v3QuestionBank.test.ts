import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { PythonExecutorLike } from '../client/src/runtime/browserPythonRunner.js';
import { LocalProgressStore } from '../client/src/runtime/localProgressStore.js';
import type { KeyValueStorage } from '../client/src/runtime/localProgressStore.js';
import { StaticPlatformClient } from '../client/src/runtime/staticClient.js';
import { createPlatformRuntime } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { LocalContentSource } from '../server/content/localSource.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';
import { hashPassword } from '../server/security/auth.js';
import {
  blankPlaceholderExistsInText,
  formatBlankBadge,
  splitBlankPlaceholders,
} from '../shared/fillBlankHelpers.js';
import { isPythonIoTestCase } from '../shared/pythonHelpers.js';
import {
  filterQuestionsBySmartScope,
  formatDifficultyLabel,
  resolveDefaultIncludedTiers,
  resolveExtensionTierCodes,
  selectNextSmartQuestion,
} from '../shared/smartPractice.js';
import type {
  PythonRunResponse,
  PythonRuntimeState,
  PythonTestCase,
  QuestionSummary,
  StaticContentBundle,
  SyllabusTree,
} from '../shared/types.js';

const tmpDirs: string[] = [];

function mkDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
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

function makeMockPythonRunner(
  handler: (code: string, cases: PythonTestCase[]) => Promise<PythonRunResponse>,
  initialState: PythonRuntimeState = { status: 'ready', error: null },
): PythonExecutorLike {
  let state = initialState;
  const listeners = new Set<(s: PythonRuntimeState) => void>();
  return {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    warmup: async () => {
      for (const fn of listeners) fn(state);
      return state;
    },
    trace: async (opts) => ({
      ok: true,
      language: 'python',
      sourceCode: opts.code,
      stdinLines: [],
      steps: [],
      truncated: false,
      maxSteps: opts.maxSteps ?? 500,
      totalEventsSeen: 0,
      durationMs: 1,
    }),
    execute: async (code, cases) => {
      const res = await handler(code, cases);
      if (res.runtimeUnavailable) {
        state = { status: 'unavailable', error: res.error ?? 'offline' };
        for (const fn of listeners) fn(state);
      }
      return res;
    },
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Question Bank v3 Integration (difficulty_tiers, fill_in_the_blank v3, python_lab)', () => {
  it('excludes default_included:false extension_5star tiers by default and includes them on opt-in', () => {
    const syllabus: SyllabusTree = {
      schema_version: '3.0',
      version: '2025-2027',
      title: 'HKDSE ICT',
      authority: 'CDC-HKEAA',
      parts: [
        {
          code: 'P1',
          name: 'Compulsory Part',
          description: 'Core',
          default_selected: true,
          modules: [{ code: 'C-A', name: 'Info', topics: [{ code: 'C-A.a', name: 'Intro', summary: '' }] }],
        },
      ],
      difficulty_tiers: [
        { code: 'foundation', label: 'Foundation', description: '', default_included: true },
        { code: 'dse_standard', label: 'DSE Standard', description: '', default_included: true },
        { code: 'challenge', label: 'Challenge', description: '', default_included: true },
        { code: 'extension_5star', label: '5** Extension', description: '', default_included: false },
      ],
    };

    expect(resolveDefaultIncludedTiers(syllabus)).toEqual(['foundation', 'dse_standard', 'challenge']);
    expect(resolveExtensionTierCodes(syllabus)).toEqual(['extension_5star']);
    expect(formatDifficultyLabel('extension_5star', syllabus)).toBe('5** Extension');

    const summaries: QuestionSummary[] = [
      {
        id: 'Q-CORE',
        syllabus: 'C-A.a',
        paper: 'P1A',
        type: 'mcq',
        difficulty: 'dse_standard',
        status: 'verified',
        promptPreview: 'Core item',
        attempted: false,
        mastered: false,
        lastOutcome: 'unseen',
      },
      {
        id: 'Q-EXT',
        syllabus: 'C-A.a',
        paper: 'P1B',
        type: 'fill_in_the_blank',
        difficulty: 'extension_5star',
        status: 'verified',
        promptPreview: 'Stretch item',
        attempted: false,
        mastered: false,
        lastOutcome: 'unseen',
      },
    ];

    // Default (includeExtension omitted / false): excludes extension_5star
    const coreOnly = filterQuestionsBySmartScope(summaries, { modules: [] }, syllabus);
    expect(coreOnly.map((q) => q.id)).toEqual(['Q-CORE']);

    // Opt-in toggle ON: includes extension_5star
    const withExt = filterQuestionsBySmartScope(
      summaries,
      { modules: [], includeExtension: true },
      syllabus,
    );
    expect(withExt.map((q) => q.id)).toEqual(['Q-CORE', 'Q-EXT']);

    // Explicitly filtering by extension_5star selects it directly
    const onlyExt = selectNextSmartQuestion(
      summaries,
      { modules: [], difficulties: ['extension_5star'] },
      { syllabus, rng: () => 0 },
    );
    expect(onlyExt.question?.id).toBe('Q-EXT');
  });

  it('parses v3 parenthesized blank IDs and legacy bare IDs cleanly in both prompt and code', () => {
    expect(formatBlankBadge('(1)')).toBe('(1)');
    expect(formatBlankBadge('1')).toBe('(1)');

    const v3Blanks = [{ id: '(1)' }, { id: '(2)' }];
    const prompt = 'IPv4 uses ___(1)___ bits while IPv6 uses ___(2)___ bits.';
    expect(blankPlaceholderExistsInText('(1)', prompt)).toBe(true);
    expect(blankPlaceholderExistsInText('(2)', prompt)).toBe(true);
    expect(blankPlaceholderExistsInText('(3)', prompt)).toBe(false);

    const segments = splitBlankPlaceholders(prompt, v3Blanks);
    expect(segments).toEqual([
      { kind: 'text', value: 'IPv4 uses ' },
      { kind: 'blank', raw: '___(1)___', blankId: '(1)', badge: '(1)' },
      { kind: 'text', value: ' bits while IPv6 uses ' },
      { kind: 'blank', raw: '___(2)___', blankId: '(2)', badge: '(2)' },
      { kind: 'text', value: ' bits.' },
    ]);

    // Legacy bare id "1" still matches ___(1)___
    const legacySegments = splitBlankPlaceholders('x = ___(1)___', [{ id: '1' }]);
    expect(legacySegments[1]).toEqual({
      kind: 'blank',
      raw: '___(1)___',
      blankId: '1',
      badge: '(1)',
    });
  });

  it('migrates 5-type SQLite DB to python_lab, serves python_lab APIs, and enforces extension mastery toggle', async () => {
    const dir = mkDir('ict-v3-py-');
    const dbPath = path.join(dir, 'app.db');

    // Seed a 5-type v2 DB (has fill_in_the_blank, lacks python_lab)
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE classes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        academic_year TEXT NOT NULL DEFAULT '2026-2027',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('student', 'teacher', 'admin')),
        class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        question_id TEXT NOT NULL,
        syllabus_code TEXT NOT NULL,
        question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'sql_lab', 'trace_table', 'short_structured', 'fill_in_the_blank')),
        is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
        score REAL NOT NULL CHECK (score >= 0),
        max_score REAL NOT NULL CHECK (max_score > 0),
        payload_json TEXT NOT NULL,
        feedback_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    const adminHash = await hashPassword('AdminPassword!2026');
    legacy
      .prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin', 'Admin', ?, 'admin')")
      .run(adminHash);
    legacy.close();

    const rt = await createPlatformRuntime({
      config: loadConfig(
        {
          NODE_ENV: 'test',
          DATA_DIR: dir,
          CONTENT_SOURCE: 'local',
          CONTENT_DIR: path.resolve('fixtures/golden-content'),
          SESSION_SECRET: 'test-secret-for-v3-python-lab-integration-2026',
        },
        process.cwd(),
      ),
    });

    const agent = request.agent(rt.app);
    const login = await agent
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'AdminPassword!2026' });
    expect(login.status).toBe(200);
    const csrf = login.body.csrfToken as string;

    // 1. Verify learner detail for python_lab withholds reference_solution & hidden test cases
    const detail = await agent.get('/api/content/questions/CD-PY-001');
    expect(detail.status).toBe(200);
    expect(detail.body.question.type).toBe('python_lab');
    expect(detail.body.question.visibleTestCases).toHaveLength(2);
    expect(detail.body.question.hiddenTestCount).toBe(2);
    expect(detail.body.question.reference_solution).toBeUndefined();
    expect(detail.body.question.explanation).toBeUndefined();

    // 2. Verify harness returns all 4 test cases (for client-side Pyodide execution) without solution
    const harness = await agent
      .post('/api/practice/python/harness')
      .set('X-CSRF-Token', csrf)
      .send({ questionId: 'CD-PY-001' });
    expect(harness.status).toBe(200);
    expect(harness.body.test_cases).toHaveLength(4);
    expect(harness.body.reference_solution).toBeUndefined();

    // 3. Verify reveal returns reference_solution + all test_cases for Self-Check mode
    const reveal = await agent
      .post('/api/practice/python/reveal')
      .set('X-CSRF-Token', csrf)
      .send({ questionId: 'CD-PY-001' });
    expect(reveal.status).toBe(200);
    expect(reveal.body.reference_solution).toContain('def count_passing');
    expect(reveal.body.test_cases).toHaveLength(4);

    // 4. Record pyodide pass into migrated SQLite attempts table
    const recorded = await agent
      .post('/api/practice/python/record')
      .set('X-CSRF-Token', csrf)
      .send({
        questionId: 'CD-PY-001',
        code: reveal.body.reference_solution,
        mode: 'pyodide',
        passedCount: 4,
        totalCount: 4,
        isCorrect: true,
      });
    expect(recorded.status).toBe(200);
    expect(recorded.body.correct).toBe(true);
    expect(recorded.body.score).toBe(4);
    expect(recorded.body.maxScore).toBe(4);
    expect(recorded.body.referenceSolution).toContain('def count_passing');

    // 5. Verify core vs extension mastery counts and question filtering
    const coreList = await agent.get('/api/content/questions?includeExtension=false');
    expect(coreList.body.questions.some((q: QuestionSummary) => q.id === 'E2B-EXT-001')).toBe(false);
    const fullList = await agent.get('/api/content/questions?includeExtension=true');
    expect(fullList.body.questions.some((q: QuestionSummary) => q.id === 'E2B-EXT-001')).toBe(true);

    const coreMastery = await agent.get('/api/analytics/mastery');
    const extMastery = await agent.get('/api/analytics/mastery?includeExtension=true');
    expect(coreMastery.body.summary.includesExtension).toBe(false);
    expect(coreMastery.body.summary.extensionQuestionCount).toBe(1);
    expect(extMastery.body.summary.includesExtension).toBe(true);
    expect(extMastery.body.summary.totalQuestions).toBe(coreMastery.body.summary.totalQuestions + 1);

    rt.close();
  });

  it('supports StaticPlatformClient python_lab Pyodide grading and offline Self-Check fallback', async () => {
    const sandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });
    const loaded = await new LocalContentSource(path.resolve('fixtures/golden-content'), sandbox).load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const bundle: StaticContentBundle = {
      generatedAt: new Date().toISOString(),
      sourceLabel: 'local:golden-content',
      commitSha: 'v3-test',
      syllabus: loaded.snapshot.syllabus,
      questions: [...loaded.snapshot.questions],
      datasets: {},
    };

    // Case A: Working Pyodide mock passes all 4 test cases
    const okClient = new StaticPlatformClient({
      progressStore: new LocalProgressStore(makeMemoryStorage()),
      bundleLoader: async () => bundle,
      pythonRunner: makeMockPythonRunner(async (_code, cases) => ({
        ok: true,
        stdout: 'debug line\n',
        durationMs: 12,
        testResults: cases.map((tc) =>
          isPythonIoTestCase(tc)
            ? {
                kind: 'io',
                name: tc.name,
                hidden: tc.hidden,
                passed: true,
                stdin: tc.hidden ? undefined : tc.stdin,
                setupCode: tc.hidden ? undefined : tc.setup_code,
                expectedStdout: tc.hidden ? undefined : tc.expected_stdout,
                actualStdout: tc.hidden ? undefined : tc.expected_stdout,
              }
            : {
                kind: 'function',
                name: tc.name,
                hidden: tc.hidden,
                passed: true,
                call: tc.hidden ? undefined : tc.call,
                expectedRepr: tc.hidden ? undefined : tc.expected_return,
                actualRepr: tc.hidden ? undefined : tc.expected_return,
              },
        ),
      })),
    });

    const visibleRun = await okClient.runPython('CD-PY-001', 'def count_passing(s, t): return 0');
    expect(visibleRun.ok).toBe(true);
    expect(visibleRun.testResults).toHaveLength(2); // Only visible test cases

    const graded = await okClient.gradePython('CD-PY-001', 'def count_passing(s, t): ...');
    expect(graded.correct).toBe(true);
    expect(graded.score).toBe(4);
    expect(graded.maxScore).toBe(4);
    expect(graded.referenceSolution).toContain('def count_passing');

    // Case B: Offline Pyodide -> graceful runtimeUnavailable + Self-Check fallback
    const offlineClient = new StaticPlatformClient({
      progressStore: new LocalProgressStore(makeMemoryStorage()),
      bundleLoader: async () => bundle,
      pythonRunner: makeMockPythonRunner(async () => ({
        ok: false,
        runtimeUnavailable: true,
        stdout: '',
        error: 'Network offline',
        durationMs: 0,
        testResults: [],
      })),
    });

    const offlineAttempt = await offlineClient.gradePython('CD-PY-001', 'pass');
    expect(offlineAttempt.runtimeUnavailable).toBe(true);
    expect(offlineAttempt.attemptId).toBe(0);

    const revealed = await offlineClient.revealPython('CD-PY-001');
    expect(revealed.test_cases).toHaveLength(4);

    const selfChecked = await offlineClient.savePythonSelfCheck({
      questionId: 'CD-PY-001',
      code: revealed.reference_solution,
      isCorrect: true,
    });
    expect(selfChecked.isCorrect).toBe(true);
    expect(selfChecked.score).toBe(4);

    const masteryCore = await offlineClient.getMasteryOverview(false);
    const masteryAll = await offlineClient.getMasteryOverview(true);
    expect(masteryCore.summary.masteredQuestions).toBe(1);
    expect(masteryCore.summary.extensionQuestionCount).toBe(1);
    expect(masteryAll.summary.totalQuestions).toBe(masteryCore.summary.totalQuestions + 1);
  });

  it('validates the full local v3 private Question Bank cleanly when present locally', async () => {
    const bankDir = path.resolve('..', 'DSE-ICT-Question-Bank');
    if (!fs.existsSync(path.join(bankDir, 'syllabus.yaml'))) {
      return;
    }

    const sandbox = new SqlSandboxRunner({ timeoutMs: 3000, maxRows: 500 });
    const loaded = await new LocalContentSource(bankDir, sandbox).load();
    expect(loaded.ok, loaded.ok ? '' : loaded.diagnostics.join('\n')).toBe(true);
    if (!loaded.ok) return;

    expect(loaded.snapshot.syllabus.schema_version).toBe('3.0');
    expect(loaded.snapshot.questions.length).toBeGreaterThanOrEqual(600);
    expect(loaded.snapshot.questions.filter((q) => q.type === 'fill_in_the_blank').length).toBeGreaterThanOrEqual(100);
    expect(loaded.snapshot.questions.filter((q) => q.type === 'python_lab').length).toBeGreaterThanOrEqual(35);
    expect(loaded.snapshot.questions.filter((q) => q.type === 'sql_lab').length).toBeGreaterThanOrEqual(69);
    expect(loaded.snapshot.questions.filter((q) => q.difficulty === 'extension_5star').length).toBeGreaterThanOrEqual(20);
  }, 30000);
});
