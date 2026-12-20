/**
 * Private GitHub Repository Content Source (`CONTENT_SOURCE=github`)
 *
 * State Invariants:
 * - Downloads tarball via `GET {apiBase}/repos/{owner}/{repo}/tarball/{ref}`, extracts safely into an isolated staging directory, validates the full schema + SQLite datasets, and ONLY THEN atomically swaps into `<dataDir>/content/active`.
 * - On ANY network, auth (401/403), missing repo/ref (404), tarball, or validation failure, the previously active `<dataDir>/content/active` directory remains completely intact and staging files are cleaned up.
 * - Also supports loading directly from the last valid on-disk cache (`loadCached()`) for offline fallback after restarts.
 *
 * Ownership & Boundaries:
 * - Exclusively owns `<dataDir>/content/` (`active`, `staging-*`, `backup-*`, `meta.json`).
 * - Never logs or includes `githubToken` in error messages or diagnostics.
 *
 * Concurrency & Performance:
 * - Cold-path operation triggered at boot or explicitly by an Admin; never runs during student requests.
 * - Uses injected `fetchImpl` so HTTP failure modes (401/403, 404, malformed tarball, offline) are 100% deterministically testable without real network traffic.
 *
 * Non-Goals / Anti-Patterns:
 * - Never extract directly over `<dataDir>/content/active` before validation completes.
 * - Never shell out to `git clone` or expose tokens in URLs or logs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import type { SqlSandboxRunner } from '../sandbox/sqlSandboxRunner.js';
import type { ContentLoadResult, ContentSource } from './types.js';
import { validateContentDirectory } from './validator.js';

export interface GitHubSourceOptions {
  repo: string;
  ref: string;
  token: string | null;
  apiBaseUrl?: string;
  dataDir: string;
  sandbox: SqlSandboxRunner;
  fallbackSchemaPath?: string;
  fetchImpl?: typeof fetch;
}

interface CacheMetadata {
  repo: string;
  ref: string;
  commitSha: string | null;
  syncedAt: string;
}

function extractCommitShaFromTarRoot(rootDirName: string | undefined): string | null {
  if (!rootDirName) return null;
  // GitHub tarball top-level folders follow `<owner>-<repo>-<shortSha>`
  const match = /-([0-9a-f]{7,40})$/i.exec(rootDirName.replace(/\/+$/, ''));
  return match?.[1] ?? null;
}

export class GitHubContentSource implements ContentSource {
  public readonly kind = 'github' as const;
  public readonly repo: string;
  public readonly ref: string;

  private readonly token: string | null;
  private readonly apiBaseUrl: string;
  private readonly contentRoot: string;
  private readonly activeDir: string;
  private readonly metaPath: string;
  private readonly sandbox: SqlSandboxRunner;
  private readonly fallbackSchemaPath?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GitHubSourceOptions) {
    this.repo = options.repo;
    this.ref = options.ref;
    this.token = options.token;
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.contentRoot = path.join(path.resolve(options.dataDir), 'content');
    this.activeDir = path.join(this.contentRoot, 'active');
    this.metaPath = path.join(this.contentRoot, 'meta.json');
    this.sandbox = options.sandbox;
    this.fallbackSchemaPath = options.fallbackSchemaPath;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  public getActiveDir(): string {
    return this.activeDir;
  }

  public async loadCached(): Promise<ContentLoadResult | null> {
    if (!fs.existsSync(this.activeDir)) {
      return null;
    }
    let meta: CacheMetadata | null = null;
    if (fs.existsSync(this.metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(this.metaPath, 'utf8')) as CacheMetadata;
      } catch {
        meta = null;
      }
    }
    return validateContentDirectory({
      contentDir: this.activeDir,
      sourceType: 'github',
      repo: meta?.repo ?? this.repo,
      ref: meta?.ref ?? this.ref,
      commitSha: meta?.commitSha ?? null,
      sandbox: this.sandbox,
      fallbackSchemaPath: this.fallbackSchemaPath,
    });
  }

  public async load(): Promise<ContentLoadResult> {
    if (!this.repo || !this.repo.includes('/')) {
      return {
        ok: false,
        error: 'CONTENT_REPO is missing or invalid (expected "owner/repo").',
        diagnostics: ['Configure CONTENT_REPO in .env as "owner/repo", e.g. DwwLSM/DSE-ICT-Question-Bank.'],
      };
    }

    const [owner, repoName] = this.repo.split('/');
    const encodedRef = encodeURIComponent(this.ref);
    const url = `${this.apiBaseUrl}/repos/${encodeURIComponent(owner ?? '')}/${encodeURIComponent(repoName ?? '')}/tarball/${encodedRef}`;

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'hkdse-ict-learning-platform/2.0',
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    fs.mkdirSync(this.contentRoot, { recursive: true });
    const runId = crypto.randomBytes(6).toString('hex');
    const stagingBase = path.join(this.contentRoot, `staging-${runId}`);
    const stagingExtracted = path.join(stagingBase, 'extracted');
    const tarballPath = path.join(stagingBase, 'bundle.tar.gz');

    fs.mkdirSync(stagingExtracted, { recursive: true });

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'GET',
          headers,
          redirect: 'follow',
        });
      } catch (err) {
        return {
          ok: false,
          error: 'Could not reach GitHub to download the question bank (offline or DNS/network failure).',
          diagnostics: [
            `Network request to GitHub failed: ${err instanceof Error ? err.message : String(err)}`,
            'The previously active content cache remains active.',
          ],
        };
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          httpStatus: response.status,
          error: `GitHub authentication/permission denied (HTTP ${response.status}).`,
          diagnostics: [
            `GitHub returned HTTP ${response.status} for ${this.repo}@${this.ref}.`,
            'Verify CONTENT_GITHUB_TOKEN is valid and has "Contents: Read-only" permission on the private question-bank repository.',
          ],
        };
      }

      if (response.status === 404) {
        return {
          ok: false,
          httpStatus: 404,
          error: `GitHub repository or ref not found (HTTP 404) for ${this.repo}@${this.ref}.`,
          diagnostics: [
            `Check CONTENT_REPO ("${this.repo}") and CONTENT_REF ("${this.ref}").`,
            'For private repositories, GitHub also returns 404 when the token lacks repository access.',
          ],
        };
      }

      if (!response.ok || !response.body) {
        return {
          ok: false,
          httpStatus: response.status,
          error: `GitHub returned unexpected HTTP ${response.status}.`,
          diagnostics: [`Tarball download failed with status ${response.status} ${response.statusText}.`],
        };
      }

      // Stream tarball to staging file
      const nodeReadable = Readable.fromWeb(response.body as unknown as WebReadableStream);
      await pipeline(nodeReadable, fs.createWriteStream(tarballPath));

      // Detect top-level folder name inside tarball for commit SHA extraction & safe stripping
      let topLevelDir: string | undefined;
      await tar.t({
        file: tarballPath,
        onReadEntry: (entry) => {
          if (!topLevelDir) {
            const firstSeg = entry.path.split('/')[0];
            if (firstSeg && firstSeg !== '.') {
              topLevelDir = firstSeg;
            }
          }
        },
      });

      const stripCount = topLevelDir ? 1 : 0;
      await tar.x({
        file: tarballPath,
        cwd: stagingExtracted,
        strip: stripCount,
        strict: true,
        preservePaths: false,
        filter: (_entryPath, entry) => {
          // Reject symlinks/hardlinks/device files in question bank tarballs for safety
          const t = (entry as { type?: string }).type;
          return t === 'File' || t === 'Directory';
        },
      });

      const commitSha =
        response.headers.get('x-github-commit-sha') ??
        extractCommitShaFromTarRoot(topLevelDir) ??
        this.ref;

      // Full validation BEFORE swapping into active directory
      const validated = await validateContentDirectory({
        contentDir: stagingExtracted,
        sourceType: 'github',
        repo: this.repo,
        ref: this.ref,
        commitSha,
        sandbox: this.sandbox,
        fallbackSchemaPath: this.fallbackSchemaPath,
      });

      if (!validated.ok) {
        return {
          ok: false,
          error: `Downloaded bundle from ${this.repo}@${this.ref} failed validation; active cache preserved.`,
          diagnostics: validated.diagnostics,
        };
      }

      // Atomic swap with rollback protection
      const backupDir = path.join(this.contentRoot, `backup-${runId}`);
      const hadActive = fs.existsSync(this.activeDir);

      try {
        if (hadActive) {
          fs.renameSync(this.activeDir, backupDir);
        }
        fs.renameSync(stagingExtracted, this.activeDir);

        const meta: CacheMetadata = {
          repo: this.repo,
          ref: this.ref,
          commitSha,
          syncedAt: new Date().toISOString(),
        };
        const tmpMeta = `${this.metaPath}.${runId}.tmp`;
        fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2), 'utf8');
        fs.renameSync(tmpMeta, this.metaPath);

        if (hadActive && fs.existsSync(backupDir)) {
          fs.rmSync(backupDir, { recursive: true, force: true });
        }
      } catch (swapErr) {
        // Roll back to prior valid active directory if swap fails mid-way
        if (hadActive && !fs.existsSync(this.activeDir) && fs.existsSync(backupDir)) {
          fs.renameSync(backupDir, this.activeDir);
        }
        return {
          ok: false,
          error: `Atomic content swap failed: ${swapErr instanceof Error ? swapErr.message : String(swapErr)}`,
          diagnostics: ['Rolled back cleanly to previously active content cache.'],
        };
      }

      // Update snapshot contentDir to point at the swapped active path
      return {
        ok: true,
        snapshot: {
          ...validated.snapshot,
          contentDir: this.activeDir,
        },
        diagnostics: [
          ...validated.diagnostics,
          `Atomically activated ${this.repo}@${this.ref} (${commitSha ?? 'unknown-sha'}).`,
        ],
      };
    } catch (err) {
      return {
        ok: false,
        error: `Failed to process GitHub content bundle: ${err instanceof Error ? err.message : String(err)}`,
        diagnostics: ['Check tarball integrity and repository layout; prior active content remains live.'],
      };
    } finally {
      fs.rmSync(stagingBase, { recursive: true, force: true });
    }
  }
}
