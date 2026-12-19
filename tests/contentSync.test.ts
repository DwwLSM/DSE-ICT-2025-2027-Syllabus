import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, describe, expect, it } from 'vitest';
import { ContentManager } from '../server/content/contentManager.js';
import { GitHubContentSource } from '../server/content/githubSource.js';
import { LocalContentSource } from '../server/content/localSource.js';
import { AppStore } from '../server/db/appStore.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';

const GOLDEN_DIR = path.resolve('fixtures/golden-content');
const tmpDirs: string[] = [];

function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function buildTarballBuffer(sourceDir: string, rootFolderName: string): Promise<Buffer> {
  const workDir = mkTempDir('ict-tar-src-');
  const wrapped = path.join(workDir, rootFolderName);
  fs.cpSync(sourceDir, wrapped, { recursive: true });
  const tarPath = path.join(workDir, 'bundle.tar.gz');
  await tar.c(
    {
      gzip: true,
      file: tarPath,
      cwd: workDir,
    },
    [rootFolderName],
  );
  return fs.readFileSync(tarPath);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ContentSource Adapter (local + HTTP-mocked GitHub sync)', () => {
  const sandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });

  it('boots cleanly offline with CONTENT_SOURCE=local and zero network calls', async () => {
    const dir = mkTempDir('ict-local-');
    const store = new AppStore(path.join(dir, 'app.db'));
    const localSource = new LocalContentSource(GOLDEN_DIR, sandbox);
    const manager = new ContentManager({ primarySource: localSource, store });

    await manager.initialize();
    const snap = manager.getSnapshot();
    expect(snap.sourceType).toBe('local');
    expect(snap.questions.length).toBeGreaterThanOrEqual(6);
    expect(snap.datasets.has('school_library')).toBe(true);
    store.close();
  });

  it('performs atomic swap on valid GitHub tarball and preserves prior cache on 401/403, 404, malformed YAML, and offline failure', async () => {
    const dataDir = mkTempDir('ict-gh-data-');
    const store = new AppStore(path.join(dataDir, 'app.db'));

    const validTarball = await buildTarballBuffer(GOLDEN_DIR, 'DwwLSM-DSE-ICT-Question-Bank-a1b2c3d');

    // Prepare a broken bank copy with malformed YAML
    const brokenDir = mkTempDir('ict-broken-bank-');
    fs.cpSync(GOLDEN_DIR, brokenDir, { recursive: true });
    fs.writeFileSync(
      path.join(brokenDir, 'questions', 'broken.yaml'),
      'questions:\n  - id: [unclosed_yaml\n',
      'utf8',
    );
    const brokenTarball = await buildTarballBuffer(brokenDir, 'DwwLSM-DSE-ICT-Question-Bank-bad0001');

    let mode: 'ok' | '401' | '403' | '404' | 'malformed' | 'offline' = 'ok';
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer test-readonly-token');

      if (mode === 'offline') {
        throw new TypeError('fetch failed: ENOTFOUND api.github.com');
      }
      if (mode === '401') return new Response('Unauthorized', { status: 401 });
      if (mode === '403') return new Response('Forbidden', { status: 403 });
      if (mode === '404') return new Response('Not Found', { status: 404 });
      if (mode === 'malformed') {
        return new Response(new Uint8Array(brokenTarball), { status: 200 });
      }
      return new Response(new Uint8Array(validTarball), { status: 200 });
    };

    const ghSource = new GitHubContentSource({
      repo: 'DwwLSM/DSE-ICT-Question-Bank',
      ref: 'main',
      token: 'test-readonly-token',
      dataDir,
      sandbox,
      fetchImpl: mockFetch,
    });
    const localFallback = new LocalContentSource(GOLDEN_DIR, sandbox);
    const manager = new ContentManager({
      primarySource: ghSource,
      fallbackLocalSource: localFallback,
      store,
    });

    // 1. Valid initial atomic swap
    await manager.initialize();
    expect(manager.getSnapshot().sourceType).toBe('github');
    expect(manager.getSnapshot().commitSha).toBe('a1b2c3d');
    const initialCount = manager.getSnapshot().questions.length;
    expect(initialCount).toBeGreaterThanOrEqual(6);

    // 2. 401 failure preserves active cache
    mode = '401';
    const res401 = await manager.syncNow(null);
    expect(res401.ok).toBe(false);
    expect(manager.getSnapshot().commitSha).toBe('a1b2c3d');
    expect(manager.getStatus().lastError).toContain('401');

    // 3. 403 failure preserves active cache
    mode = '403';
    const res403 = await manager.syncNow(null);
    expect(res403.ok).toBe(false);
    expect(manager.getSnapshot().commitSha).toBe('a1b2c3d');

    // 4. 404 failure preserves active cache
    mode = '404';
    const res404 = await manager.syncNow(null);
    expect(res404.ok).toBe(false);
    expect(manager.getStatus().lastError).toContain('404');

    // 5. Malformed YAML tarball is rejected at staging; active cache untouched
    mode = 'malformed';
    const resBad = await manager.syncNow(null);
    expect(resBad.ok).toBe(false);
    expect(manager.getSnapshot().commitSha).toBe('a1b2c3d');
    expect(manager.getSnapshot().questions.length).toBe(initialCount);

    // 6. Offline boot fallback loads previously validated on-disk active cache
    mode = 'offline';
    const managerRestarted = new ContentManager({
      primarySource: ghSource,
      fallbackLocalSource: localFallback,
      store,
    });
    await managerRestarted.initialize();
    expect(managerRestarted.getSnapshot().sourceType).toBe('github');
    expect(managerRestarted.getSnapshot().commitSha).toBe('a1b2c3d');
    expect(managerRestarted.getStatus().lastDiagnostics.some((d) => d.includes('Offline fallback'))).toBe(true);

    store.close();
  });
});
