/**
 * Build-Time Static Content Bundler
 *
 * State Invariants:
 * - Resolves content from `CONTENT_LOCAL_PATH` OR private GitHub repo (`CONTENT_REPO` + `CONTENT_REF` + `CONTENT_GITHUB_TOKEN`) OR local fallback (`../DSE-ICT-Question-Bank` -> `./fixtures/golden-content`).
 * - Runs full AJV JSON Schema + syllabus + live WASM SQLite validation via `validateContentDirectory`; aborts build on any validation error.
 * - Publishes strictly `status === 'verified'` questions into gitignored `build-static-public/content-bundle.json` and copies `sql-wasm-browser.wasm`.
 * - NEVER writes, embeds, or logs `CONTENT_GITHUB_TOKEN`.
 *
 * Ownership & Boundaries:
 * - Build-time CLI utility executed only during `npm run build:static` / GitHub Actions CI.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitHubContentSource } from '../dist/server/server/content/githubSource.js';
import { LocalContentSource } from '../dist/server/server/content/localSource.js';
import { SqlSandboxRunner } from '../dist/server/server/sandbox/sqlSandboxRunner.js';

const ROOT = process.cwd();
const OUT_PUBLIC_DIR = path.resolve(ROOT, 'build-static-public');
const WASM_SRC = path.resolve(ROOT, 'node_modules/sql.js/dist/sql-wasm-browser.wasm');

async function main() {
  const sandbox = new SqlSandboxRunner({ timeoutMs: 2500, maxRows: 500 });
  const localPathEnv = process.env.CONTENT_LOCAL_PATH?.trim();
  const repoEnv = process.env.CONTENT_REPO?.trim();
  const refEnv = process.env.CONTENT_REF?.trim() || 'main';
  const tokenEnv = process.env.CONTENT_GITHUB_TOKEN?.trim() || null;

  let loadResult;
  let sourceLabel = '';
  let tempDataDir = null;

  try {
    if (localPathEnv) {
      const resolved = path.resolve(ROOT, localPathEnv);
      sourceLabel = `local:${path.basename(resolved)}`;
      console.log(`[static-bundle] Loading & validating content from local path: ${resolved}`);
      const src = new LocalContentSource(resolved, sandbox);
      loadResult = await src.load();
    } else if (repoEnv && tokenEnv) {
      tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ict-static-gh-'));
      sourceLabel = `github:${repoEnv}@${refEnv}`;
      console.log(`[static-bundle] Downloading & validating private bank ${repoEnv}@${refEnv}...`);
      const src = new GitHubContentSource({
        repo: repoEnv,
        ref: refEnv,
        token: tokenEnv,
        dataDir: tempDataDir,
        sandbox,
        fallbackSchemaPath: path.resolve(ROOT, 'fixtures/golden-content/schemas/question.schema.json'),
      });
      loadResult = await src.load();
    } else {
      const siblingBank = path.resolve(ROOT, '../DSE-ICT-Question-Bank');
      const fallbackDir = fs.existsSync(path.join(siblingBank, 'syllabus.yaml'))
        ? siblingBank
        : path.resolve(ROOT, 'fixtures/golden-content');
      sourceLabel = `local:${path.basename(fallbackDir)}`;
      console.log(`[static-bundle] Loading & validating local content from: ${fallbackDir}`);
      const src = new LocalContentSource(fallbackDir, sandbox);
      loadResult = await src.load();
    }

    if (!loadResult.ok) {
      console.error(`[static-bundle] Content validation FAILED: ${loadResult.error}`);
      for (const d of loadResult.diagnostics) {
        console.error(`  - ${d}`);
      }
      process.exit(1);
    }

    const snap = loadResult.snapshot;
    const verifiedQuestions = snap.questions.filter((q) => q.status === 'verified');
    if (verifiedQuestions.length === 0) {
      console.error('[static-bundle] Refusing to publish static bundle with 0 verified questions.');
      process.exit(1);
    }

    const datasetsObj = {};
    for (const [name, files] of snap.datasets.entries()) {
      datasetsObj[name] = {
        name: files.name,
        schemaSql: files.schemaSql,
        seedSql: files.seedSql,
      };
    }

    const bundle = {
      generatedAt: new Date().toISOString(),
      sourceLabel,
      commitSha: snap.commitSha,
      syllabus: snap.syllabus,
      questions: verifiedQuestions,
      datasets: datasetsObj,
    };

    fs.rmSync(OUT_PUBLIC_DIR, { recursive: true, force: true });
    fs.mkdirSync(OUT_PUBLIC_DIR, { recursive: true });

    const bundlePath = path.join(OUT_PUBLIC_DIR, 'content-bundle.json');
    fs.writeFileSync(bundlePath, JSON.stringify(bundle), 'utf8');

    if (!fs.existsSync(WASM_SRC)) {
      throw new Error(`Missing sql.js browser WASM asset at ${WASM_SRC}`);
    }
    fs.copyFileSync(WASM_SRC, path.join(OUT_PUBLIC_DIR, 'sql-wasm-browser.wasm'));

    console.log(
      `[static-bundle] Wrote ${verifiedQuestions.length} verified questions and ` +
        `${Object.keys(datasetsObj).length} SQL dataset(s) (${Object.keys(datasetsObj).join(', ')}) ` +
        `to ${path.relative(ROOT, OUT_PUBLIC_DIR)}`,
    );
  } finally {
    if (tempDataDir) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[static-bundle] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
