/**
 * Content Manager (Active Snapshot Holder, Fallback & Sync Audit)
 *
 * State Invariants:
 * - Always maintains a valid `ContentSnapshot` in memory once `initialize()` succeeds.
 * - Failed `syncNow()` attempts NEVER clear or corrupt the currently active snapshot.
 * - When `CONTENT_SOURCE=github` boots offline, gracefully falls back in priority order:
 *   1. Fresh GitHub tarball download -> atomic swap
 *   2. Existing validated on-disk cache (`/data/content/active`)
 *   3. Local golden fixtures (`CONTENT_DIR`), surfacing the exact sync error in admin diagnostics.
 * - Every sync attempt (success or failure) is recorded in `AppStore.sync_audit`.
 *
 * Ownership & Boundaries:
 * - Owns in-memory `activeSnapshot` reference and serializes concurrent `syncNow()` calls.
 * - Delegates fetching/validation to `ContentSource` implementations and persistence to `AppStore`.
 *
 * Concurrency & Performance:
 * - Hot-path reads (`getSnapshot()`) are O(1) lock-free memory references.
 * - Concurrent `syncNow()` calls coalesce onto the in-flight promise so two admins cannot race staging swaps.
 *
 * Non-Goals / Anti-Patterns:
 * - Never trigger network syncs implicitly on student question fetches.
 */

import type { ContentStatusResponse } from '../../shared/types.js';
import type { AppStore } from '../db/appStore.js';
import type { GitHubContentSource } from './githubSource.js';
import type { LocalContentSource } from './localSource.js';
import type { ContentLoadResult, ContentSnapshot, ContentSource } from './types.js';

export class ContentManager {
  private readonly primarySource: ContentSource;
  private readonly fallbackLocalSource: LocalContentSource | null;
  private readonly store: AppStore;

  private activeSnapshot: ContentSnapshot | null = null;
  private lastError: string | null = null;
  private lastDiagnostics: string[] = [];
  private inFlightSync: Promise<ContentLoadResult> | null = null;

  constructor(options: {
    primarySource: ContentSource;
    fallbackLocalSource?: LocalContentSource | null;
    store: AppStore;
  }) {
    this.primarySource = options.primarySource;
    this.fallbackLocalSource = options.fallbackLocalSource ?? null;
    this.store = options.store;
  }

  public getSnapshot(): ContentSnapshot {
    if (!this.activeSnapshot) {
      throw new Error('ContentManager has not been initialized yet.');
    }
    return this.activeSnapshot;
  }

  public async initialize(): Promise<void> {
    const result = await this.primarySource.load();
    if (result.ok) {
      this.activeSnapshot = result.snapshot;
      this.lastError = null;
      this.lastDiagnostics = result.diagnostics;
      this.store.recordSyncAudit({
        sourceType: this.primarySource.kind,
        repo: result.snapshot.repo,
        ref: result.snapshot.ref,
        commitSha: result.snapshot.commitSha,
        status: 'ok',
        questionCount: result.snapshot.questions.length,
        diagnostics: result.diagnostics,
        triggeredByUserId: null,
      });
      return;
    }

    // Record primary boot failure
    this.lastError = result.error;
    this.lastDiagnostics = result.diagnostics;
    this.store.recordSyncAudit({
      sourceType: this.primarySource.kind,
      repo: this.primarySource.repo,
      ref: this.primarySource.ref,
      commitSha: null,
      status: 'failed',
      questionCount: 0,
      diagnostics: [result.error, ...result.diagnostics],
      triggeredByUserId: null,
    });

    // Fallback 1: If GitHub source, attempt last valid on-disk cache
    if (this.primarySource.kind === 'github') {
      const gh = this.primarySource as GitHubContentSource;
      const cached = await gh.loadCached();
      if (cached?.ok) {
        this.activeSnapshot = cached.snapshot;
        this.lastDiagnostics = [
          ...result.diagnostics,
          `Offline fallback: loaded previously cached snapshot (${cached.snapshot.questions.length} questions).`,
        ];
        return;
      }
    }

    // Fallback 2: Local golden content fixtures
    if (this.fallbackLocalSource) {
      const localRes = await this.fallbackLocalSource.load();
      if (localRes.ok) {
        this.activeSnapshot = localRes.snapshot;
        this.lastDiagnostics = [
          ...result.diagnostics,
          `Fallback: loaded local content fixtures (${localRes.snapshot.questions.length} questions).`,
        ];
        return;
      }
    }

    throw new Error(`Unable to initialize any valid content source: ${result.error} (${result.diagnostics.join('; ')})`);
  }

  public async syncNow(triggeredByUserId: number | null): Promise<ContentLoadResult> {
    if (this.inFlightSync) {
      return this.inFlightSync;
    }

    this.inFlightSync = (async () => {
      const result = await this.primarySource.load();
      if (result.ok) {
        this.activeSnapshot = result.snapshot;
        this.lastError = null;
        this.lastDiagnostics = result.diagnostics;
        this.store.recordSyncAudit({
          sourceType: this.primarySource.kind,
          repo: result.snapshot.repo,
          ref: result.snapshot.ref,
          commitSha: result.snapshot.commitSha,
          status: 'ok',
          questionCount: result.snapshot.questions.length,
          diagnostics: result.diagnostics,
          triggeredByUserId,
        });
      } else {
        this.lastError = result.error;
        this.lastDiagnostics = result.diagnostics;
        this.store.recordSyncAudit({
          sourceType: this.primarySource.kind,
          repo: this.primarySource.repo,
          ref: this.primarySource.ref,
          commitSha: this.activeSnapshot?.commitSha ?? null,
          status: 'failed',
          questionCount: this.activeSnapshot?.questions.length ?? 0,
          diagnostics: [result.error, ...result.diagnostics],
          triggeredByUserId,
        });
      }
      return result;
    })();

    try {
      return await this.inFlightSync;
    } finally {
      this.inFlightSync = null;
    }
  }

  public getStatus(): ContentStatusResponse {
    const snap = this.getSnapshot();
    const verifiedQuestions = snap.questions.filter((q) => q.status === 'verified').length;
    const draftQuestions = snap.questions.length - verifiedQuestions;
    return {
      sourceType: this.primarySource.kind,
      repo: this.primarySource.repo ?? snap.repo,
      ref: this.primarySource.ref ?? snap.ref,
      activeCommitSha: snap.commitSha,
      loadedAt: snap.loadedAt,
      totalQuestions: snap.questions.length,
      verifiedQuestions,
      draftQuestions,
      datasets: Array.from(snap.datasets.keys()).sort(),
      lastError: this.lastError,
      lastDiagnostics: this.lastDiagnostics,
      history: this.store.listSyncAudit(15),
    };
  }
}
