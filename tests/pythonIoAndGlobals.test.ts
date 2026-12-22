import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalProgressStore } from '../client/src/runtime/localProgressStore.js';
import type { KeyValueStorage } from '../client/src/runtime/localProgressStore.js';
import { StaticPlatformClient } from '../client/src/runtime/staticClient.js';
import { createPlatformRuntime } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { LocalContentSource } from '../server/content/localSource.js';
import { validateContentDirectory } from '../server/content/validator.js';
import { SqlSandboxRunner } from '../server/sandbox/sqlSandboxRunner.js';
import { toLearnerDetail } from '../shared/contentHelpers.js';
import { PYTHON_HARNESS_DEFINITIONS } from '../shared/pythonHarness.js';
import {
  isPythonFunctionTestCase,
  isPythonIoTestCase,
  normalizePythonStdout,
  validatePythonTestCaseShape,
} from '../shared/pythonHelpers.js';
import type {
  PythonLabQuestion,
  PythonTestCase,
  PythonTestCaseResult,
  StaticContentBundle,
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

function findPythonBinary(): string | null {
  for (const cmd of ['python3', 'python']) {
    const res = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (res.status === 0) return cmd;
  }
  return null;
}

interface HarnessExecOutput {
  ok: boolean;
  error?: string | null;
  stdout: string;
  testResults: PythonTestCaseResult[];
}

function runPythonHarnessViaCli(
  pythonBin: string,
  studentCode: string,
  testCases: PythonTestCase[],
): HarnessExecOutput {
  const driver = `${PYTHON_HARNESS_DEFINITIONS}
import sys as _sys
_payload = json.loads(_sys.stdin.read())
print(_ict_run_harness(_payload['code'], json.dumps(_payload['cases'])))
`;
  const res = spawnSync(pythonBin, ['-c', driver], {
    input: JSON.stringify({ code: studentCode, cases: testCases }),
    encoding: 'utf8',
    timeout: 10000,
  });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout.trim()) as HarnessExecOutput;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Python Lab I/O-Stream (input/print) & Pre-Defined Globals Support', () => {
  it('normalizes stdout consistently and validates all three test-case shapes', () => {
    // Trailing spaces/tabs per line & trailing blank lines stripped; leading indentation & internal blank lines preserved
    expect(normalizePythonStdout('  *  \r\n ***\t\r\n*****\n\n\n')).toBe('  *\n ***\n*****');
    expect(normalizePythonStdout('\nCount: 0   \n\n')).toBe('\nCount: 0');
    expect(normalizePythonStdout('   \n\n')).toBe('');

    const fnCase: PythonTestCase = {
      name: 'fn',
      call: 'f(1)',
      expected_return: '2',
      hidden: false,
    };
    const ioCase: PythonTestCase = {
      name: 'io',
      stdin: '5\n',
      expected_stdout: '5\n',
      hidden: false,
    };
    const globalsCase: PythonTestCase = {
      name: 'globals',
      setup_code: 'ARR = [3, 1, 2]',
      expected_stdout: '1 2 3\n',
      hidden: true,
    };

    expect(isPythonFunctionTestCase(fnCase)).toBe(true);
    expect(isPythonIoTestCase(fnCase)).toBe(false);
    expect(isPythonIoTestCase(ioCase)).toBe(true);
    expect(isPythonIoTestCase(globalsCase)).toBe(true);

    expect(validatePythonTestCaseShape(fnCase)).toBeNull();
    expect(validatePythonTestCaseShape(ioCase)).toBeNull();
    expect(validatePythonTestCaseShape(globalsCase)).toBeNull();

    // Reject mixed function + I/O fields
    expect(
      validatePythonTestCaseShape({
        name: 'mixed',
        call: 'f(1)',
        expected_return: '1',
        expected_stdout: '1\n',
        hidden: false,
      }),
    ).toMatch(/cannot mix/i);

    // Reject I/O case missing expected_stdout
    expect(
      validatePythonTestCaseShape({
        name: 'missing-out',
        stdin: '1\n',
        hidden: false,
      }),
    ).toMatch(/expected_stdout/);
  });

  it('executes the exact Pyodide harness cleanly for input()/print(), EOFError, global isolation, and function mode', async () => {
    const pyBin = findPythonBinary();
    if (!pyBin) return;

    const sandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });
    const loaded = await new LocalContentSource(path.resolve('fixtures/golden-content'), sandbox).load();
    expect(loaded.ok, loaded.ok ? '' : loaded.diagnostics.join('\n')).toBe(true);
    if (!loaded.ok) return;

    const fnQ = loaded.snapshot.questionsById.get('CD-PY-001') as PythonLabQuestion;
    const ioQ = loaded.snapshot.questionsById.get('CD-PY-IO-001') as PythonLabQuestion;
    const globalsQ = loaded.snapshot.questionsById.get('CD-PY-GLOBALS-001') as PythonLabQuestion;
    expect(fnQ).toBeDefined();
    expect(ioQ).toBeDefined();
    expect(globalsQ).toBeDefined();

    // 1. I/O-stream mode with interactive input("Enter mark: ") prompts -> prompt noise suppressed, all 4 pass
    const ioPass = runPythonHarnessViaCli(pyBin, ioQ.reference_solution, ioQ.test_cases);
    expect(ioPass.ok).toBe(true);
    expect(ioPass.testResults).toHaveLength(4);
    expect(ioPass.testResults.every((r) => r.passed)).toBe(true);
    // Visible case exposes stdin & stdout; hidden case conceals them
    expect(ioPass.testResults[0]?.kind).toBe('io');
    expect(ioPass.testResults[0]?.stdin).toBe('4\n45\n50\n88\n62\n');
    expect(ioPass.testResults[0]?.actualStdout).toBe('3\n88\n');
    expect(ioPass.testResults[2]?.hidden).toBe(true);
    expect(ioPass.testResults[2]?.stdin).toBeUndefined();
    expect(ioPass.testResults[2]?.expectedStdout).toBeUndefined();
    expect(ioPass.testResults[2]?.actualStdout).toBeUndefined();

    // Trailing spaces and extra blank lines in student print() still match expected_stdout
    const ioWithTrailingSpace = runPythonHarnessViaCli(
      pyBin,
      `${ioQ.reference_solution}\nprint("")`,
      ioQ.test_cases,
    );
    expect(ioWithTrailingSpace.testResults.every((r) => r.passed)).toBe(true);

    // 2. Reading past EOF surfaces a clean EOFError diagnostic without hanging
    const eofRun = runPythonHarnessViaCli(
      pyBin,
      'a = input("Prompt 1: ")\nb = input("Prompt 2: ")\nprint(a, b)\n',
      [{ name: 'Short stdin', stdin: 'only_one_line\n', expected_stdout: 'only_one_line\n', hidden: false }],
    );
    expect(eofRun.ok).toBe(true);
    expect(eofRun.testResults[0]?.passed).toBe(false);
    expect(eofRun.testResults[0]?.error).toContain('EOFError');

    // 3. Pre-defined globals mode (`setup_code`): reference mutates SCORES.sort() across all 4 cases cleanly
    const globalsPass = runPythonHarnessViaCli(pyBin, globalsQ.reference_solution, globalsQ.test_cases);
    expect(globalsPass.ok).toBe(true);
    expect(globalsPass.testResults).toHaveLength(4);
    expect(globalsPass.testResults.every((r) => r.passed)).toBe(true);
    expect(globalsPass.testResults[0]?.setupCode).toContain('SCORES = [72, 48, 91, 50, 64]');
    expect(globalsPass.testResults[2]?.setupCode).toBeUndefined(); // hidden

    // Explicit namespace isolation check: mutating SCORES and defining LEAK in case 1 must NEVER leak into case 2
    const isolationRun = runPythonHarnessViaCli(
      pyBin,
      `
assert 'LEAK' not in globals(), 'leaked global across test cases!'
SCORES.append(999)
LEAK = 'should_not_persist'
print(len(SCORES), SCORES[0])
SCORES.clear()
`,
      [
        { name: 'Case 1', setup_code: 'SCORES = [10, 20]', expected_stdout: '3 10\n', hidden: false },
        { name: 'Case 2', setup_code: 'SCORES = [7]', expected_stdout: '2 7\n', hidden: false },
      ],
    );
    expect(isolationRun.ok).toBe(true);
    expect(isolationRun.testResults.every((r) => r.passed)).toBe(true);

    // 4. Function mode backwards compatibility + strict value & type equality + top-level input() safety
    const fnPass = runPythonHarnessViaCli(pyBin, fnQ.reference_solution, fnQ.test_cases);
    expect(fnPass.ok).toBe(true);
    expect(fnPass.testResults).toHaveLength(4);
    expect(fnPass.testResults.every((r) => r.passed)).toBe(true);

    // Strict type check: returning True instead of 1 fails
    const fnTypeMismatch = runPythonHarnessViaCli(
      pyBin,
      'def f():\n    return True\n',
      [{ name: 'Strict int vs bool', call: 'f()', expected_return: '1', hidden: false }],
    );
    expect(fnTypeMismatch.testResults[0]?.passed).toBe(false);
  });

  it('validates golden fixtures, rejects mixed test cases, and serves I/O python_lab via REST API & StaticClient', async () => {
    const sandbox = new SqlSandboxRunner({ timeoutMs: 2000, maxRows: 200 });

    // 1. Reject mixed function/IO schema in validator
    const badDir = mkDir('ict-bad-py-');
    fs.cpSync(path.resolve('fixtures/golden-content'), badDir, { recursive: true });
    fs.writeFileSync(
      path.join(badDir, 'questions', 'z_bad_python.yaml'),
      `module: C-D
questions:
  - id: CD-PY-BAD-001
    syllabus: C-D.c
    paper: P1B
    type: python_lab
    difficulty: foundation
    status: verified
    prompt: "Invalid mixed python test case."
    starter_code: "print(1)\\n"
    reference_solution: "print(1)\\n"
    test_cases:
      - name: "Mixed"
        call: "foo()"
        expected_return: "1"
        expected_stdout: "1\\n"
        hidden: false
    explanation: "Should fail schema and validator."
`,
      'utf8',
    );
    const badResult = await validateContentDirectory({
      contentDir: badDir,
      sourceType: 'local',
      repo: null,
      ref: null,
      commitSha: null,
      sandbox,
    });
    expect(badResult.ok).toBe(false);

    // 2. Verify learner detail projections for CD-PY-IO-001 & CD-PY-GLOBALS-001 conceal hidden cases
    const loaded = await new LocalContentSource(path.resolve('fixtures/golden-content'), sandbox).load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const ioDetail = toLearnerDetail(loaded.snapshot.questionsById.get('CD-PY-IO-001')!);
    expect(ioDetail.type).toBe('python_lab');
    if (ioDetail.type === 'python_lab') {
      expect(ioDetail.visibleTestCases).toHaveLength(2);
      expect(ioDetail.hiddenTestCount).toBe(2);
      expect(ioDetail.visibleTestCases[0]?.kind).toBe('io');
    }

    const globalsDetail = toLearnerDetail(loaded.snapshot.questionsById.get('CD-PY-GLOBALS-001')!);
    expect(globalsDetail.type).toBe('python_lab');
    if (globalsDetail.type === 'python_lab') {
      expect(globalsDetail.visibleTestCases).toHaveLength(2);
      expect(globalsDetail.visibleTestCases[0]?.kind).toBe('io');
      if (globalsDetail.visibleTestCases[0]?.kind === 'io') {
        expect(globalsDetail.visibleTestCases[0].setup_code).toContain('SCORES');
      }
    }

    // 3. Full-stack REST API serves CD-PY-IO-001 detail, harness, reveal, and records attempt
    const dir = mkDir('ict-py-io-api-');
    const rt = await createPlatformRuntime({
      config: loadConfig(
        {
          NODE_ENV: 'test',
          DATA_DIR: dir,
          CONTENT_SOURCE: 'local',
          CONTENT_DIR: path.resolve('fixtures/golden-content'),
          SESSION_SECRET: 'test-secret-for-python-io-and-globals-2026',
        },
        process.cwd(),
      ),
    });

    const agent = request.agent(rt.app);
    const boot = await agent.post('/api/auth/bootstrap').send({
      username: 'admin',
      password: 'AdminPassword!2026',
      displayName: 'Admin',
    });
    expect(boot.status).toBe(201);
    const csrf = boot.body.csrfToken as string;

    const apiDetail = await agent.get('/api/content/questions/CD-PY-IO-001');
    expect(apiDetail.status).toBe(200);
    expect(apiDetail.body.question.visibleTestCases[0].kind).toBe('io');
    expect(apiDetail.body.question.reference_solution).toBeUndefined();

    const apiHarness = await agent
      .post('/api/practice/python/harness')
      .set('X-CSRF-Token', csrf)
      .send({ questionId: 'CD-PY-IO-001' });
    expect(apiHarness.status).toBe(200);
    expect(apiHarness.body.test_cases).toHaveLength(4);

    const apiRecord = await agent
      .post('/api/practice/python/record')
      .set('X-CSRF-Token', csrf)
      .send({
        questionId: 'CD-PY-IO-001',
        code: 'print(0)\nprint(0)\n',
        mode: 'pyodide',
        passedCount: 4,
        totalCount: 4,
        isCorrect: true,
      });
    expect(apiRecord.status).toBe(200);
    expect(apiRecord.body.correct).toBe(true);
    expect(apiRecord.body.referenceSolution).toContain('input(');
    rt.close();

    // 4. StaticPlatformClient grades CD-PY-GLOBALS-001 cleanly using the real Python harness (when python3 is present)
    const pyBin = findPythonBinary();
    const bundle: StaticContentBundle = {
      generatedAt: new Date().toISOString(),
      sourceLabel: 'local:golden-content',
      commitSha: 'io-test',
      syllabus: loaded.snapshot.syllabus,
      questions: [...loaded.snapshot.questions],
      datasets: {},
    };
    const staticClient = new StaticPlatformClient({
      progressStore: new LocalProgressStore(makeMemoryStorage()),
      bundleLoader: async () => bundle,
      pythonRunner: {
        getState: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        warmup: async () => ({ status: 'ready', error: null }),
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
          if (pyBin) {
            const out = runPythonHarnessViaCli(pyBin, code, cases);
            return {
              ok: out.ok,
              stdout: out.stdout,
              error: out.error ?? undefined,
              durationMs: 10,
              testResults: out.testResults,
            };
          }
          return {
            ok: true,
            stdout: '',
            durationMs: 5,
            testResults: cases.map((tc) => ({
              kind: isPythonIoTestCase(tc) ? 'io' : 'function',
              name: tc.name,
              hidden: tc.hidden,
              passed: true,
            })),
          };
        },
      },
    });

    const globalsQ = loaded.snapshot.questionsById.get('CD-PY-GLOBALS-001') as PythonLabQuestion;
    const staticGrade = await staticClient.gradePython('CD-PY-GLOBALS-001', globalsQ.reference_solution);
    expect(staticGrade.correct).toBe(true);
    expect(staticGrade.score).toBe(4);
    expect(staticGrade.maxScore).toBe(4);
  });
});
