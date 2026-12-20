/**
 * Versioned `localStorage` Progress Store (Static Mode)
 *
 * State Invariants:
 * - Persists student attempts cleanly under `hkdse_ict_static_progress_v1` with bounded history (max 1,000 attempts).
 * - Corrupt or unavailable `localStorage` (e.g., private browsing quota) degrades gracefully to an in-memory fallback without throwing.
 * - Produces the exact `Map<string, QuestionProgressSnapshot>` shape consumed by `shared/contentHelpers.ts`.
 *
 * Ownership & Boundaries:
 * - Pure storage adapter accepting an optional `Storage`-compatible backend for deterministic Vitest testing.
 *
 * Concurrency & Performance:
 * - Lightweight synchronous JSON read/write per graded attempt.
 *
 * Non-Goals / Anti-Patterns:
 * - Never store secrets, tokens, or PII in `localStorage`.
 */

import type { QuestionProgressSnapshot, QuestionType } from '../../../shared/types';

export const STATIC_PROGRESS_STORAGE_KEY = 'hkdse_ict_static_progress_v1';
const MAX_STORED_ATTEMPTS = 1000;

export interface LocalAttemptEntry {
  id: number;
  questionId: string;
  syllabusCode: string;
  questionType: QuestionType;
  isCorrect: boolean;
  score: number;
  maxScore: number;
  createdAt: string;
}

interface PersistedEnvelope {
  version: 1;
  nextId: number;
  attempts: LocalAttemptEntry[];
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function emptyEnvelope(): PersistedEnvelope {
  return { version: 1, nextId: 1, attempts: [] };
}

export class LocalProgressStore {
  private readonly storage: KeyValueStorage | null;
  private memoryFallback: PersistedEnvelope = emptyEnvelope();

  constructor(storage?: KeyValueStorage | null) {
    if (storage !== undefined) {
      this.storage = storage;
    } else if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      this.storage = window.localStorage;
    } else {
      this.storage = null;
    }
  }

  private load(): PersistedEnvelope {
    if (!this.storage) return this.memoryFallback;
    try {
      const raw = this.storage.getItem(STATIC_PROGRESS_STORAGE_KEY);
      if (!raw) return emptyEnvelope();
      const parsed = JSON.parse(raw) as Partial<PersistedEnvelope>;
      if (parsed.version !== 1 || !Array.isArray(parsed.attempts)) {
        return emptyEnvelope();
      }
      return {
        version: 1,
        nextId: typeof parsed.nextId === 'number' && parsed.nextId > 0 ? parsed.nextId : parsed.attempts.length + 1,
        attempts: parsed.attempts.filter(
          (a): a is LocalAttemptEntry =>
            Boolean(a) &&
            typeof a.questionId === 'string' &&
            typeof a.syllabusCode === 'string' &&
            typeof a.score === 'number' &&
            typeof a.maxScore === 'number',
        ),
      };
    } catch {
      return this.memoryFallback;
    }
  }

  private save(env: PersistedEnvelope): void {
    this.memoryFallback = env;
    if (!this.storage) return;
    try {
      this.storage.setItem(STATIC_PROGRESS_STORAGE_KEY, JSON.stringify(env));
    } catch {
      // Ignore quota exceeded; keep in-memory copy alive for current session
    }
  }

  public recordAttempt(params: {
    questionId: string;
    syllabusCode: string;
    questionType: QuestionType;
    isCorrect: boolean;
    score: number;
    maxScore: number;
  }): number {
    const env = this.load();
    const id = env.nextId;
    env.nextId += 1;
    env.attempts.push({
      id,
      questionId: params.questionId,
      syllabusCode: params.syllabusCode,
      questionType: params.questionType,
      isCorrect: params.isCorrect,
      score: params.score,
      maxScore: Math.max(1, params.maxScore),
      createdAt: new Date().toISOString(),
    });
    if (env.attempts.length > MAX_STORED_ATTEMPTS) {
      env.attempts = env.attempts.slice(-MAX_STORED_ATTEMPTS);
    }
    this.save(env);
    return id;
  }

  public getStatsMap(): Map<string, QuestionProgressSnapshot> {
    const env = this.load();
    const map = new Map<string, QuestionProgressSnapshot>();
    for (const a of env.attempts) {
      const outcome = a.isCorrect ? 'correct' : 'wrong';
      const prev = map.get(a.questionId);
      if (!prev) {
        map.set(a.questionId, {
          questionId: a.questionId,
          syllabusCode: a.syllabusCode,
          attempts: 1,
          bestScore: a.score,
          maxScore: a.maxScore,
          mastered: a.isCorrect,
          lastOutcome: outcome,
          lastAttemptAt: a.createdAt,
        });
      } else {
        prev.attempts += 1;
        prev.bestScore = Math.max(prev.bestScore, a.score);
        prev.maxScore = Math.max(prev.maxScore, a.maxScore);
        prev.mastered = prev.mastered || a.isCorrect;
        prev.lastOutcome = outcome;
        if (a.createdAt >= prev.lastAttemptAt) prev.lastAttemptAt = a.createdAt;
      }
    }
    return map;
  }

  public getRecentAttempts(questionId: string, limit = 5): LocalAttemptEntry[] {
    const env = this.load();
    return env.attempts
      .filter((a) => a.questionId === questionId)
      .slice(-limit)
      .reverse();
  }

  public exportJson(): string {
    return JSON.stringify(this.load(), null, 2);
  }

  public importJson(jsonText: string): { importedAttempts: number } {
    const parsed = JSON.parse(jsonText) as Partial<PersistedEnvelope>;
    if (parsed.version !== 1 || !Array.isArray(parsed.attempts)) {
      throw new Error('Invalid progress backup file format.');
    }
    const valid = parsed.attempts.filter(
      (a): a is LocalAttemptEntry =>
        Boolean(a) &&
        typeof a.questionId === 'string' &&
        typeof a.syllabusCode === 'string' &&
        typeof a.score === 'number' &&
        typeof a.maxScore === 'number' &&
        typeof a.isCorrect === 'boolean',
    );
    const maxId = valid.reduce((m, a) => Math.max(m, Number(a.id) || 0), 0);
    this.save({
      version: 1,
      nextId: maxId + 1,
      attempts: valid.slice(-MAX_STORED_ATTEMPTS),
    });
    return { importedAttempts: valid.length };
  }

  public reset(): void {
    this.memoryFallback = emptyEnvelope();
    if (!this.storage) return;
    try {
      this.storage.removeItem(STATIC_PROGRESS_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}
