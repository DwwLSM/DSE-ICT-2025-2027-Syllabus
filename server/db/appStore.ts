/**
 * Persistent SQLite Application Store (`/data/app.db`)
 *
 * State Invariants:
 * - Always runs with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000`.
 * - Schema migrations are idempotent and applied atomically inside a transaction on boot.
 * - Multi-step writes (e.g., recording a structured self-assessment alongside an attempt) execute in explicit transactions.
 * - Password hashes are stored as salted scrypt digests; plaintext passwords never enter this module.
 *
 * Ownership & Boundaries:
 * - Exclusively owns `/data/app.db` (users, classes, sessions, attempts, self_assessments, sync_audit).
 * - Never executes student SQL or reads question-bank SQLite datasets.
 *
 * Concurrency & Performance:
 * - Synchronous `node:sqlite` (`DatabaseSync`) with WAL mode allows concurrent readers and serialized short transactions within the single Node process.
 * - Indexes cover `(user_id, question_id)`, `(user_id, syllabus_code)`, and session expiration lookups.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not store question bank YAML content inside `app.db`; questions live in the validated content directory.
 * - Do not construct SQL queries with interpolated user strings; always use bound parameters.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AttemptOutcome,
  AuthUser,
  ClassRecord,
  ContentSyncAuditRecord,
  PlanTier,
  QuestionType,
  TeacherStudentRow,
  UserRole,
} from '../../shared/types.js';

export const OAUTH_ONLY_PASSWORD_SENTINEL = '!oauth_only!';

export interface StoredUserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  class_id: number | null;
  class_code: string | null;
  google_sub: string | null;
  email: string | null;
  avatar_url: string | null;
  plan_tier: PlanTier;
  is_ad_free: number;
  created_at: string;
}

export interface StoredSessionRow {
  id: string;
  user_id: number;
  csrf_token: string;
  expires_at: string;
}

export interface AttemptRecord {
  id: number;
  userId: number;
  questionId: string;
  syllabusCode: string;
  questionType: QuestionType;
  isCorrect: boolean;
  score: number;
  maxScore: number;
  payload: unknown;
  feedback: unknown;
  createdAt: string;
}

export interface UserQuestionStats {
  questionId: string;
  syllabusCode: string;
  attempts: number;
  bestScore: number;
  maxScore: number;
  mastered: boolean;
  lastOutcome: AttemptOutcome;
  lastAttemptAt: string;
}

export class AppStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS classes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          academic_year TEXT NOT NULL DEFAULT '2026-2027',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('student', 'teacher', 'admin')),
          class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          csrf_token TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS attempts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          question_id TEXT NOT NULL,
          syllabus_code TEXT NOT NULL,
          question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'sql_lab', 'trace_table', 'short_structured', 'fill_in_the_blank', 'python_lab')),
          is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
          score REAL NOT NULL CHECK (score >= 0),
          max_score REAL NOT NULL CHECK (max_score > 0),
          payload_json TEXT NOT NULL,
          feedback_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS self_assessments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          attempt_id INTEGER NOT NULL UNIQUE REFERENCES attempts(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          question_id TEXT NOT NULL,
          checked_indices_json TEXT NOT NULL,
          awarded_marks INTEGER NOT NULL CHECK (awarded_marks >= 0),
          max_marks INTEGER NOT NULL CHECK (max_marks > 0),
          reflection TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS sync_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_type TEXT NOT NULL CHECK (source_type IN ('local', 'github')),
          repo TEXT,
          ref TEXT,
          commit_sha TEXT,
          status TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
          question_count INTEGER NOT NULL DEFAULT 0,
          diagnostics_json TEXT NOT NULL DEFAULT '[]',
          triggered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_attempts_user_question ON attempts(user_id, question_id);
        CREATE INDEX IF NOT EXISTS idx_attempts_user_syllabus ON attempts(user_id, syllabus_code);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE INDEX IF NOT EXISTS idx_sync_audit_created ON sync_audit(created_at DESC);
      `);

      // Non-destructive column migrations for OAuth identity & ad-free entitlements
      const existingCols = new Set(
        (
          this.db.prepare('PRAGMA table_info(users);').all() as Array<{ name: string }>
        ).map((c) => c.name),
      );
      if (!existingCols.has('google_sub')) {
        this.db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT;');
      }
      if (!existingCols.has('email')) {
        this.db.exec('ALTER TABLE users ADD COLUMN email TEXT;');
      }
      if (!existingCols.has('avatar_url')) {
        this.db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT;');
      }
      if (!existingCols.has('plan_tier')) {
        this.db.exec(
          "ALTER TABLE users ADD COLUMN plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'supporter', 'school_licensed'));",
        );
      }
      if (!existingCols.has('is_ad_free')) {
        this.db.exec(
          'ALTER TABLE users ADD COLUMN is_ad_free INTEGER NOT NULL DEFAULT 0 CHECK (is_ad_free IN (0, 1));',
        );
      }
      this.db.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;',
      );
    });

    // Non-destructive CHECK constraint migration for existing databases lacking `fill_in_the_blank` or `python_lab`
    const attemptsDef = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attempts';")
      .get() as { sql?: string } | undefined;
    if (
      attemptsDef?.sql &&
      (!attemptsDef.sql.includes('fill_in_the_blank') || !attemptsDef.sql.includes('python_lab'))
    ) {
      this.db.exec('PRAGMA foreign_keys = OFF;');
      try {
        this.transaction(() => {
          this.db.exec(`
            CREATE TABLE attempts_v3 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              question_id TEXT NOT NULL,
              syllabus_code TEXT NOT NULL,
              question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'sql_lab', 'trace_table', 'short_structured', 'fill_in_the_blank', 'python_lab')),
              is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
              score REAL NOT NULL CHECK (score >= 0),
              max_score REAL NOT NULL CHECK (max_score > 0),
              payload_json TEXT NOT NULL,
              feedback_json TEXT NOT NULL,
              created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            INSERT INTO attempts_v3 SELECT * FROM attempts;
            DROP TABLE attempts;
            ALTER TABLE attempts_v3 RENAME TO attempts;
            CREATE INDEX IF NOT EXISTS idx_attempts_user_question ON attempts(user_id, question_id);
            CREATE INDEX IF NOT EXISTS idx_attempts_user_syllabus ON attempts(user_id, syllabus_code);
          `);
        });
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  public close(): void {
    this.db.close();
  }

  public getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get() as { journal_mode?: string } | undefined;
    return String(row?.journal_mode ?? '').toLowerCase();
  }

  public getUserCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return Number(row.cnt);
  }

  public createClass(code: string, name: string, academicYear = '2026-2027'): ClassRecord {
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    const res = this.db
      .prepare('INSERT INTO classes (code, name, academic_year) VALUES (?, ?, ?)')
      .run(cleanCode, cleanName, academicYear.trim() || '2026-2027');
    return {
      id: Number(res.lastInsertRowid),
      code: cleanCode,
      name: cleanName,
      academicYear: academicYear.trim() || '2026-2027',
      studentCount: 0,
    };
  }

  public listClasses(): ClassRecord[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.code, c.name, c.academic_year,
                COUNT(u.id) AS student_count
         FROM classes c
         LEFT JOIN users u ON u.class_id = c.id AND u.role = 'student'
         GROUP BY c.id
         ORDER BY c.code ASC`,
      )
      .all() as Array<{
      id: number;
      code: string;
      name: string;
      academic_year: string;
      student_count: number;
    }>;

    return rows.map((r) => ({
      id: Number(r.id),
      code: r.code,
      name: r.name,
      academicYear: r.academic_year,
      studentCount: Number(r.student_count),
    }));
  }

  public findClassByCode(code: string): { id: number; code: string; name: string } | null {
    const row = this.db
      .prepare('SELECT id, code, name FROM classes WHERE UPPER(code) = UPPER(?)')
      .get(code.trim()) as { id: number; code: string; name: string } | undefined;
    return row ? { id: Number(row.id), code: row.code, name: row.name } : null;
  }

  public createUser(params: {
    username: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
    classId?: number | null;
  }): AuthUser {
    const res = this.db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, class_id)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        params.username.trim(),
        params.displayName.trim(),
        params.passwordHash,
        params.role,
        params.classId ?? null,
      );

    const created = this.findUserById(Number(res.lastInsertRowid));
    if (!created) {
      throw new Error('Failed to load newly created user.');
    }
    return this.toAuthUser(created);
  }

  public findUserByUsername(username: string): StoredUserRow | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.password_hash, u.role, u.class_id,
                c.code AS class_code, u.google_sub, u.email, u.avatar_url,
                u.plan_tier, u.is_ad_free, u.created_at
         FROM users u
         LEFT JOIN classes c ON c.id = u.class_id
         WHERE u.username = ? COLLATE NOCASE`,
      )
      .get(username.trim()) as StoredUserRow | undefined;
    return row ? this.normalizeUserRow(row) : null;
  }

  public findUserById(id: number): StoredUserRow | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.password_hash, u.role, u.class_id,
                c.code AS class_code, u.google_sub, u.email, u.avatar_url,
                u.plan_tier, u.is_ad_free, u.created_at
         FROM users u
         LEFT JOIN classes c ON c.id = u.class_id
         WHERE u.id = ?`,
      )
      .get(id) as StoredUserRow | undefined;
    return row ? this.normalizeUserRow(row) : null;
  }

  public findUserByGoogleSub(googleSub: string): StoredUserRow | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.password_hash, u.role, u.class_id,
                c.code AS class_code, u.google_sub, u.email, u.avatar_url,
                u.plan_tier, u.is_ad_free, u.created_at
         FROM users u
         LEFT JOIN classes c ON c.id = u.class_id
         WHERE u.google_sub = ?`,
      )
      .get(googleSub) as StoredUserRow | undefined;
    return row ? this.normalizeUserRow(row) : null;
  }

  private normalizeUserRow(row: StoredUserRow): StoredUserRow {
    return {
      ...row,
      id: Number(row.id),
      class_id: row.class_id === null ? null : Number(row.class_id),
      google_sub: row.google_sub ?? null,
      email: row.email ?? null,
      avatar_url: row.avatar_url ?? null,
      plan_tier: (row.plan_tier ?? 'free') as PlanTier,
      is_ad_free: Number(row.is_ad_free ?? 0),
    };
  }

  public upsertGoogleUser(params: {
    googleSub: string;
    email: string | null;
    displayName: string;
    avatarUrl: string | null;
  }): AuthUser {
    return this.transaction(() => {
      const existing = this.findUserByGoogleSub(params.googleSub);
      if (existing) {
        this.db
          .prepare(
            `UPDATE users
             SET email = COALESCE(?, email),
                 display_name = CASE WHEN length(trim(?)) >= 2 THEN ? ELSE display_name END,
                 avatar_url = ?
             WHERE id = ?`,
          )
          .run(params.email, params.displayName, params.displayName, params.avatarUrl, existing.id);
        const refreshed = this.findUserById(existing.id);
        if (!refreshed) throw new Error('Failed to reload Google user.');
        return this.toAuthUser(refreshed);
      }

      // Derive clean unique local username from email prefix or google_sub
      const emailPrefix = (params.email?.split('@')[0] ?? 'learner')
        .replace(/[^A-Za-z0-9._-]/g, '')
        .slice(0, 20);
      const base = emailPrefix.length >= 3 ? emailPrefix : `g_${params.googleSub.slice(-8)}`;
      let candidate = base;
      let suffix = 1;
      while (this.findUserByUsername(candidate)) {
        candidate = `${base.slice(0, 24)}_${suffix}`;
        suffix += 1;
      }

      const res = this.db
        .prepare(
          `INSERT INTO users (
             username, display_name, password_hash, role, class_id,
             google_sub, email, avatar_url, plan_tier, is_ad_free
           ) VALUES (?, ?, ?, 'student', NULL, ?, ?, ?, 'free', 0)`,
        )
        .run(
          candidate,
          params.displayName.trim().slice(0, 64) || candidate,
          OAUTH_ONLY_PASSWORD_SENTINEL,
          params.googleSub,
          params.email,
          params.avatarUrl,
        );

      const created = this.findUserById(Number(res.lastInsertRowid));
      if (!created) throw new Error('Failed to load newly created Google user.');
      return this.toAuthUser(created);
    });
  }

  public listUsers(): Array<AuthUser & { createdAt: string }> {
    const rows = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.password_hash, u.role, u.class_id,
                c.code AS class_code, u.google_sub, u.email, u.avatar_url,
                u.plan_tier, u.is_ad_free, u.created_at
         FROM users u
         LEFT JOIN classes c ON c.id = u.class_id
         ORDER BY CASE u.role WHEN 'admin' THEN 1 WHEN 'teacher' THEN 2 ELSE 3 END, u.username ASC`,
      )
      .all() as unknown as StoredUserRow[];

    return rows.map((r) => ({
      ...this.toAuthUser(this.normalizeUserRow(r)),
      createdAt: r.created_at,
    }));
  }

  public updateUserRoleAndClass(
    userId: number,
    role: UserRole,
    classId: number | null,
    entitlement?: { planTier?: PlanTier; isAdFree?: boolean },
  ): AuthUser | null {
    if (entitlement && (entitlement.planTier !== undefined || entitlement.isAdFree !== undefined)) {
      const existing = this.findUserById(userId);
      if (!existing) return null;
      const nextPlan: PlanTier = entitlement.planTier ?? existing.plan_tier;
      const nextAdFree =
        entitlement.isAdFree !== undefined
          ? entitlement.isAdFree
          : nextPlan !== 'free'
            ? true
            : existing.is_ad_free === 1;

      this.db
        .prepare('UPDATE users SET role = ?, class_id = ?, plan_tier = ?, is_ad_free = ? WHERE id = ?')
        .run(role, classId, nextPlan, nextAdFree ? 1 : 0, userId);
    } else {
      this.db
        .prepare('UPDATE users SET role = ?, class_id = ? WHERE id = ?')
        .run(role, classId, userId);
    }
    const row = this.findUserById(userId);
    return row ? this.toAuthUser(row) : null;
  }

  public toAuthUser(row: StoredUserRow): AuthUser {
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      classId: row.class_id,
      classCode: row.class_code,
      email: row.email,
      avatarUrl: row.avatar_url,
      authProvider: row.google_sub ? 'google' : 'local',
      planTier: row.plan_tier,
      isAdFree: row.is_ad_free === 1 || row.plan_tier !== 'free',
    };
  }

  public createSession(sessionId: string, userId: number, csrfToken: string, expiresAtIso: string): void {
    this.db
      .prepare('INSERT INTO sessions (id, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)')
      .run(sessionId, userId, csrfToken, expiresAtIso);
  }

  public getValidSession(sessionId: string): { session: StoredSessionRow; user: AuthUser } | null {
    const nowIso = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT s.id AS sid, s.user_id, s.csrf_token, s.expires_at,
                u.username, u.display_name, u.password_hash, u.role, u.class_id,
                c.code AS class_code, u.google_sub, u.email, u.avatar_url,
                u.plan_tier, u.is_ad_free, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN classes c ON c.id = u.class_id
         WHERE s.id = ? AND s.expires_at > ?`,
      )
      .get(sessionId, nowIso) as
      | (StoredUserRow & {
          sid: string;
          user_id: number;
          csrf_token: string;
          expires_at: string;
        })
      | undefined;

    if (!row) return null;

    const normalized = this.normalizeUserRow({ ...row, id: Number(row.user_id) });
    return {
      session: {
        id: row.sid,
        user_id: Number(row.user_id),
        csrf_token: row.csrf_token,
        expires_at: row.expires_at,
      },
      user: this.toAuthUser(normalized),
    };
  }

  public deleteSession(sessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  }

  public purgeExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
  }

  public recordAttempt(params: {
    userId: number;
    questionId: string;
    syllabusCode: string;
    questionType: QuestionType;
    isCorrect: boolean;
    score: number;
    maxScore: number;
    payload: unknown;
    feedback: unknown;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO attempts (
           user_id, question_id, syllabus_code, question_type,
           is_correct, score, max_score, payload_json, feedback_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.userId,
        params.questionId,
        params.syllabusCode,
        params.questionType,
        params.isCorrect ? 1 : 0,
        params.score,
        params.maxScore,
        JSON.stringify(params.payload),
        JSON.stringify(params.feedback),
      );
    return Number(res.lastInsertRowid);
  }

  public recordStructuredSelfAssessment(params: {
    userId: number;
    questionId: string;
    syllabusCode: string;
    answerText: string;
    checkedIndices: number[];
    awardedMarks: number;
    maxMarks: number;
    reflection: string;
  }): { attemptId: number; isCorrect: boolean } {
    const isCorrect = params.awardedMarks >= Math.ceil(params.maxMarks * 0.7);
    return this.transaction(() => {
      const attemptId = this.recordAttempt({
        userId: params.userId,
        questionId: params.questionId,
        syllabusCode: params.syllabusCode,
        questionType: 'short_structured',
        isCorrect,
        score: params.awardedMarks,
        maxScore: params.maxMarks,
        payload: { answerText: params.answerText, checkedIndices: params.checkedIndices },
        feedback: { awardedMarks: params.awardedMarks, maxMarks: params.maxMarks },
      });

      this.db
        .prepare(
          `INSERT INTO self_assessments (
             attempt_id, user_id, question_id, checked_indices_json,
             awarded_marks, max_marks, reflection
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          attemptId,
          params.userId,
          params.questionId,
          JSON.stringify(params.checkedIndices),
          params.awardedMarks,
          params.maxMarks,
          params.reflection,
        );

      return { attemptId, isCorrect };
    });
  }

  public getUserQuestionStats(userId: number): Map<string, UserQuestionStats> {
    const rows = this.db
      .prepare(
        `SELECT a.question_id,
                a.syllabus_code,
                COUNT(*) AS attempts,
                MAX(a.score) AS best_score,
                MAX(a.max_score) AS max_score,
                MAX(a.is_correct) AS mastered,
                MAX(a.created_at) AS last_attempt_at,
                (
                  SELECT a2.is_correct
                  FROM attempts a2
                  WHERE a2.user_id = a.user_id AND a2.question_id = a.question_id
                  ORDER BY a2.id DESC
                  LIMIT 1
                ) AS last_is_correct
         FROM attempts a
         WHERE a.user_id = ?
         GROUP BY a.question_id`,
      )
      .all(userId) as Array<{
      question_id: string;
      syllabus_code: string;
      attempts: number;
      best_score: number;
      max_score: number;
      mastered: number;
      last_attempt_at: string;
      last_is_correct: number;
    }>;

    const map = new Map<string, UserQuestionStats>();
    for (const r of rows) {
      map.set(r.question_id, {
        questionId: r.question_id,
        syllabusCode: r.syllabus_code,
        attempts: Number(r.attempts),
        bestScore: Number(r.best_score),
        maxScore: Number(r.max_score),
        mastered: Number(r.mastered) === 1,
        lastOutcome: Number(r.last_is_correct) === 1 ? 'correct' : 'wrong',
        lastAttemptAt: r.last_attempt_at,
      });
    }
    return map;
  }

  public listRecentAttempts(userId: number, questionId?: string, limit = 20): AttemptRecord[] {
    const rows = questionId
      ? (this.db
          .prepare(
            `SELECT * FROM attempts
             WHERE user_id = ? AND question_id = ?
             ORDER BY id DESC LIMIT ?`,
          )
          .all(userId, questionId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM attempts
             WHERE user_id = ?
             ORDER BY id DESC LIMIT ?`,
          )
          .all(userId, limit) as Array<Record<string, unknown>>);

    return rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      questionId: String(r.question_id),
      syllabusCode: String(r.syllabus_code),
      questionType: String(r.question_type) as QuestionType,
      isCorrect: Number(r.is_correct) === 1,
      score: Number(r.score),
      maxScore: Number(r.max_score),
      payload: JSON.parse(String(r.payload_json)),
      feedback: JSON.parse(String(r.feedback_json)),
      createdAt: String(r.created_at),
    }));
  }

  public getTeacherClassProgress(
    classCode: string | null,
    moduleQuestionCounts: Map<string, number>,
  ): TeacherStudentRow[] {
    const studentQuery = classCode
      ? this.db.prepare(
          `SELECT u.id, u.username, u.display_name, c.code AS class_code
           FROM users u
           LEFT JOIN classes c ON c.id = u.class_id
           WHERE u.role = 'student' AND UPPER(c.code) = UPPER(?)
           ORDER BY c.code ASC, u.username ASC`,
        )
      : this.db.prepare(
          `SELECT u.id, u.username, u.display_name, c.code AS class_code
           FROM users u
           LEFT JOIN classes c ON c.id = u.class_id
           WHERE u.role = 'student'
           ORDER BY c.code ASC, u.username ASC`,
        );

    const students = (classCode ? studentQuery.all(classCode) : studentQuery.all()) as Array<{
      id: number;
      username: string;
      display_name: string;
      class_code: string | null;
    }>;

    const aggStmt = this.db.prepare(
      `SELECT COUNT(*) AS total_attempts,
              COUNT(DISTINCT question_id) AS distinct_attempted,
              MAX(created_at) AS last_active_at
       FROM attempts
       WHERE user_id = ?`,
    );

    const perQuestionStmt = this.db.prepare(
      `SELECT question_id,
              syllabus_code,
              MAX(is_correct) AS mastered,
              MAX(score * 1.0 / max_score) AS best_ratio
       FROM attempts
       WHERE user_id = ?
       GROUP BY question_id`,
    );

    return students.map((s) => {
      const uid = Number(s.id);
      const agg = aggStmt.get(uid) as {
        total_attempts: number;
        distinct_attempted: number;
        last_active_at: string | null;
      };
      const perQ = perQuestionStmt.all(uid) as Array<{
        question_id: string;
        syllabus_code: string;
        mastered: number;
        best_ratio: number;
      }>;

      let distinctMastered = 0;
      let sumRatio = 0;
      const masteredPerModule = new Map<string, number>();

      for (const row of perQ) {
        sumRatio += Number(row.best_ratio);
        if (Number(row.mastered) === 1) {
          distinctMastered += 1;
          const modCode = row.syllabus_code.split('.')[0] ?? row.syllabus_code;
          masteredPerModule.set(modCode, (masteredPerModule.get(modCode) ?? 0) + 1);
        }
      }

      const moduleMastery: Record<string, number> = {};
      for (const [modCode, totalInMod] of moduleQuestionCounts.entries()) {
        const m = masteredPerModule.get(modCode) ?? 0;
        moduleMastery[modCode] = totalInMod > 0 ? Math.round((m / totalInMod) * 100) : 0;
      }

      return {
        userId: uid,
        username: s.username,
        displayName: s.display_name,
        classCode: s.class_code ?? null,
        totalAttempts: Number(agg.total_attempts),
        distinctAttempted: Number(agg.distinct_attempted),
        distinctMastered,
        averageScorePercent: perQ.length > 0 ? Math.round((sumRatio / perQ.length) * 100) : 0,
        lastActiveAt: agg.last_active_at ?? null,
        moduleMastery,
      };
    });
  }

  public recordSyncAudit(params: {
    sourceType: 'local' | 'github';
    repo: string | null;
    ref: string | null;
    commitSha: string | null;
    status: 'ok' | 'failed';
    questionCount: number;
    diagnostics: string[];
    triggeredByUserId: number | null;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO sync_audit (
           source_type, repo, ref, commit_sha, status,
           question_count, diagnostics_json, triggered_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.sourceType,
        params.repo,
        params.ref,
        params.commitSha,
        params.status,
        params.questionCount,
        JSON.stringify(params.diagnostics),
        params.triggeredByUserId,
      );
    return Number(res.lastInsertRowid);
  }

  public listSyncAudit(limit = 15): ContentSyncAuditRecord[] {
    const rows = this.db
      .prepare(
        `SELECT a.id, a.source_type, a.repo, a.ref, a.commit_sha, a.status,
                a.question_count, a.diagnostics_json, a.created_at,
                u.username AS triggered_by_username
         FROM sync_audit a
         LEFT JOIN users u ON u.id = a.triggered_by
         ORDER BY a.id DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      source_type: 'local' | 'github';
      repo: string | null;
      ref: string | null;
      commit_sha: string | null;
      status: 'ok' | 'failed';
      question_count: number;
      diagnostics_json: string;
      created_at: string;
      triggered_by_username: string | null;
    }>;

    return rows.map((r) => ({
      id: Number(r.id),
      sourceType: r.source_type,
      repo: r.repo,
      ref: r.ref,
      commitSha: r.commit_sha,
      status: r.status,
      questionCount: Number(r.question_count),
      diagnostics: JSON.parse(r.diagnostics_json) as string[],
      triggeredByUsername: r.triggered_by_username ?? null,
      createdAt: r.created_at,
    }));
  }
}
