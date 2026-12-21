import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalProgressStore } from '../client/src/runtime/localProgressStore.js';
import type { KeyValueStorage } from '../client/src/runtime/localProgressStore.js';
import { StaticPlatformClient } from '../client/src/runtime/staticClient.js';
import { createPlatformRuntime } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { LocalContentSource } from '../server/content/localSource.js';
import { AppStore } from '../server/db/appStore.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';
import { hashPassword } from '../server/security/auth.js';
import { gradeFillInTheBlank } from '../shared/graders.js';
import { resolveDefaultScopeFromSyllabus } from '../shared/smartPractice.js';
import type {
  FillInTheBlankQuestion,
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

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Config-Driven Default Scope (syllabus.yaml) & Fill-in-the-Blank Studio', () => {
  it('resolves default_selected scope dynamically from syllabus.yaml with graceful fallbacks', () => {
    const withP1Default: SyllabusTree = {
      version: '2025-2027',
      title: 'Test Syllabus',
      authority: 'CDC',
      parts: [
        {
          code: 'P1',
          name: 'Compulsory',
          description: 'Core',
          default_selected: true,
          modules: [
            { code: 'C-A', name: 'A', topics: [] },
            { code: 'C-B', name: 'B', topics: [] },
            { code: 'C-C', name: 'C', default_selected: false, topics: [] },
          ],
        },
        {
          code: 'P2',
          name: 'Elective',
          description: 'Electives',
          modules: [
            { code: 'E-2A', name: 'DB', default_selected: true, topics: [] },
            { code: 'E-2B', name: 'Web', topics: [] },
          ],
        },
      ],
    };

    // P1 default (minus explicit opt-out C-C) + explicit module opt-in E-2A
    expect(resolveDefaultScopeFromSyllabus(withP1Default)).toEqual({
      modules: ['C-A', 'C-B', 'E-2A'],
      includeExtension: false,
    });

    // No defaults declared -> falls back to All Modules ({ modules: [], includeExtension: false })
    const noDefaults: SyllabusTree = {
      ...withP1Default,
      parts: withP1Default.parts.map((p) => ({
        ...p,
        default_selected: undefined,
        modules: p.modules.map((m) => ({ ...m, default_selected: undefined })),
      })),
    };
    expect(resolveDefaultScopeFromSyllabus(noDefaults)).toEqual({
      modules: [],
      includeExtension: false,
    });

    // All modules selected -> collapses cleanly to All Modules ({ modules: [], includeExtension: false })
    const allDefaults: SyllabusTree = {
      ...withP1Default,
      parts: withP1Default.parts.map((p) => ({
        ...p,
        default_selected: true,
        modules: p.modules.map((m) => ({ ...m, default_selected: undefined })),
      })),
    };
    expect(resolveDefaultScopeFromSyllabus(allDefaults)).toEqual({
      modules: [],
      includeExtension: false,
    });
  });

  it('auto-grades fill_in_the_blank respecting accepted_answers, case_sensitive, and trim_whitespace', () => {
    const q: FillInTheBlankQuestion = {
      id: 'E2B-FITB-TEST',
      syllabus: 'E-2B.b',
      paper: 'P2B',
      type: 'fill_in_the_blank',
      difficulty: 'dse_standard',
      status: 'verified',
      prompt: 'Complete the JS and HTTP snippet.',
      code: 'method = "___(1)___"; event.___(2)___(); tag = "___(3)___";',
      blanks: [
        {
          id: '1',
          label: 'HTTP verb',
          accepted_answers: ['POST', 'PUT'],
          case_sensitive: false,
          trim_whitespace: true,
        },
        {
          id: '2',
          label: 'DOM event method',
          accepted_answers: ['preventDefault'],
          case_sensitive: true,
        },
        {
          id: '3',
          label: 'Exact spacing token',
          accepted_answers: [' a '],
          case_sensitive: false,
          trim_whitespace: false,
        },
      ],
      explanation: 'POST/PUT submit payloads; preventDefault is camelCase.',
    };

    // Case-insensitive + trimmed match on (1), exact case match on (2), exact whitespace on (3)
    const pass = gradeFillInTheBlank(q, { '1': '  post  ', '2': 'preventDefault', '3': ' A ' });
    expect(pass.correct).toBe(true);
    expect(pass.score).toBe(3);
    expect(pass.maxScore).toBe(3);

    // Wrong case on case_sensitive blank (2) & stripped spaces on trim_whitespace:false blank (3)
    const partial = gradeFillInTheBlank(q, { '1': 'put', '2': 'preventdefault', '3': 'a' });
    expect(partial.correct).toBe(false);
    expect(partial.score).toBe(1);
    expect(partial.maxScore).toBe(3);
    expect(partial.blankResults[0]?.matched).toBe(true);
    expect(partial.blankResults[1]?.matched).toBe(false);
    expect(partial.blankResults[1]?.acceptedAnswers).toEqual(['preventDefault']);
    expect(partial.blankResults[2]?.matched).toBe(false);
  });

  it('migrates legacy 4-type SQLite attempts table cleanly and grades fill_in_the_blank via REST API and StaticClient', async () => {
    const dir = mkDir('ict-fitb-');
    const dbPath = path.join(dir, 'app.db');

    // Seed a legacy DB with the old 4-type CHECK constraint on `attempts`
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
        question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'sql_lab', 'trace_table', 'short_structured')),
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
    legacy
      .prepare(
        "INSERT INTO attempts (user_id, question_id, syllabus_code, question_type, is_correct, score, max_score, payload_json, feedback_json) VALUES (1, 'CA-MCQ-001', 'C-A.c', 'mcq', 1, 1, 1, '{}', '{}')",
      )
      .run();
    legacy.close();

    // Boot full runtime on top of the legacy DB (triggers non-destructive migration)
    const rt = await createPlatformRuntime({
      config: loadConfig(
        {
          NODE_ENV: 'test',
          DATA_DIR: dir,
          CONTENT_SOURCE: 'local',
          CONTENT_DIR: path.resolve('fixtures/golden-content'),
          SESSION_SECRET: 'test-secret-for-fitb-and-config-checks-2026',
          SITE_TITLE: 'Custom School ICT Hub',
          SITE_SUBTITLE: '2026 Cohort',
          SITE_BRAND_MARK: 'SCH',
          DEFAULT_THEME: 'dark',
        },
        process.cwd(),
      ),
    });

    // Verify centralized public site config
    const pub = await request(rt.app).get('/api/config/public');
    expect(pub.status).toBe(200);
    expect(pub.body.site).toEqual({
      title: 'Custom School ICT Hub',
      subtitle: '2026 Cohort',
      brandMark: 'SCH',
      defaultTheme: 'dark',
    });

    // Sign in and verify pre-existing MCQ attempt survived migration + fill_in_the_blank works
    const agent = request.agent(rt.app);
    const login = await agent
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'AdminPassword!2026' });
    expect(login.status).toBe(200);
    const csrf = login.body.csrfToken as string;

    // Detail endpoint withholds accepted_answers
    const detail = await agent.get('/api/content/questions/E2B-FITB-001');
    expect(detail.status).toBe(200);
    expect(detail.body.question.type).toBe('fill_in_the_blank');
    expect(detail.body.question.blanks).toHaveLength(3);
    expect(detail.body.question.blanks[0].accepted_answers).toBeUndefined();

    // Grade fill_in_the_blank via REST API (canonical v3 blank IDs)
    const graded = await agent
      .post('/api/practice/fill-blank/grade')
      .set('X-CSRF-Token', csrf)
      .send({
        questionId: 'E2B-FITB-001',
        answers: { '(1)': 'addEventListener', '(2)': 'preventDefault', '(3)': 'value' },
      });
    expect(graded.status).toBe(200);
    expect(graded.body.correct).toBe(true);
    expect(graded.body.score).toBe(3);

    const mastery = await agent.get('/api/analytics/mastery');
    expect(mastery.body.summary.masteredQuestions).toBe(2); // migrated CA-MCQ-001 + new E2B-FITB-001
    rt.close();

    // Also verify AppStore re-opening is idempotent
    const reopened = new AppStore(dbPath);
    expect(reopened.getUserQuestionStats(1).get('E2B-FITB-001')?.lastOutcome).toBe('correct');
    reopened.close();

    // Verify StaticPlatformClient grades E2B-FITB-001 identically
    const sandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });
    const loaded = await new LocalContentSource(path.resolve('fixtures/golden-content'), sandbox).load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const bundle: StaticContentBundle = {
      generatedAt: new Date().toISOString(),
      sourceLabel: 'local:golden-content',
      commitSha: 'test',
      syllabus: loaded.snapshot.syllabus,
      questions: [...loaded.snapshot.questions],
      datasets: {},
    };
    const staticClient = new StaticPlatformClient({
      progressStore: new LocalProgressStore(makeMemoryStorage()),
      bundleLoader: async () => bundle,
    });

    // Golden syllabus marks P1 Compulsory as default_selected: true
    const syl = await staticClient.getSyllabus();
    expect(resolveDefaultScopeFromSyllabus(syl.syllabus).modules).toEqual([
      'C-A',
      'C-B',
      'C-C',
      'C-D',
      'C-E',
    ]);

    const staticRes = await staticClient.gradeFillBlank('E2B-FITB-001', {
      '(1)': 'addEventListener',
      '(2)': 'wrongMethod',
      '(3)': 'value',
    });
    expect(staticRes.correct).toBe(false);
    expect(staticRes.score).toBe(2);
    expect(staticRes.maxScore).toBe(3);
  });
});
