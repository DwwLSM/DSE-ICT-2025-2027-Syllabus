/**
 * Content Source Adapter Contract & Immutable Snapshot Types
 *
 * State Invariants:
 * - A `ContentSnapshot` is immutable once constructed and guaranteed to have passed full schema, syllabus, and SQLite dataset validation.
 * - `questionsById` and `datasets` maps correspond 1-to-1 with `questions` array.
 *
 * Ownership & Boundaries:
 * - Defines the narrow `ContentSource` seam separating local/GitHub fetching from the core engine.
 *
 * Concurrency & Performance:
 * - Snapshots are swapped atomically by reference in `ContentManager`; readers never observe half-loaded content.
 *
 * Non-Goals / Anti-Patterns:
 * - Never expose raw unvalidated YAML objects outside `server/content/`.
 */

import type { Question, SyllabusTree } from '../../shared/types.js';
import type { DatasetSqlFiles } from '../sandbox/sqlSandboxRunner.js';

export interface ContentSnapshot {
  sourceType: 'local' | 'github';
  contentDir: string;
  repo: string | null;
  ref: string | null;
  commitSha: string | null;
  loadedAt: string;
  syllabus: SyllabusTree;
  topicCodes: ReadonlySet<string>;
  questions: readonly Question[];
  questionsById: ReadonlyMap<string, Question>;
  datasets: ReadonlyMap<string, DatasetSqlFiles>;
}

export interface ContentLoadSuccess {
  ok: true;
  snapshot: ContentSnapshot;
  diagnostics: string[];
}

export interface ContentLoadFailure {
  ok: false;
  error: string;
  diagnostics: string[];
  httpStatus?: number;
}

export type ContentLoadResult = ContentLoadSuccess | ContentLoadFailure;

export interface ContentSource {
  readonly kind: 'local' | 'github';
  readonly repo: string | null;
  readonly ref: string | null;
  load(): Promise<ContentLoadResult>;
}
