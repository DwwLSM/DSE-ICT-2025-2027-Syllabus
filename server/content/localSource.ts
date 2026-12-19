/**
 * Local Filesystem Content Source (`CONTENT_SOURCE=local`)
 *
 * State Invariants:
 * - Loads strictly from `contentDir` with zero network calls and zero tokens required.
 * - Delegates all structural and SQLite verification to `validateContentDirectory`.
 *
 * Ownership & Boundaries:
 * - Read-only access to `contentDir`.
 *
 * Concurrency & Performance:
 * - Fast local I/O; safe to invoke repeatedly for live reload in development or tests.
 *
 * Non-Goals / Anti-Patterns:
 * - Never performs HTTP requests or writes files into `contentDir`.
 */

import type { SqlSandboxRunner } from '../sandbox/sqlSandboxRunner.js';
import type { ContentLoadResult, ContentSource } from './types.js';
import { validateContentDirectory } from './validator.js';

export class LocalContentSource implements ContentSource {
  public readonly kind = 'local' as const;
  public readonly repo = null;
  public readonly ref = null;

  private readonly contentDir: string;
  private readonly sandbox: SqlSandboxRunner;

  constructor(contentDir: string, sandbox: SqlSandboxRunner) {
    this.contentDir = contentDir;
    this.sandbox = sandbox;
  }

  public async load(): Promise<ContentLoadResult> {
    return validateContentDirectory({
      contentDir: this.contentDir,
      sourceType: 'local',
      repo: null,
      ref: null,
      commitSha: 'local',
      sandbox: this.sandbox,
    });
  }
}
