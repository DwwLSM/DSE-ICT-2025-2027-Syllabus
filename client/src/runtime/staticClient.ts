/**
 * Serverless Static Platform Client (GitHub Pages Mode)
 *
 * State Invariants:
 * - Implements the exact `PlatformClient` interface with ZERO `/api/*` network requests.
 * - Loads the build-time validated `content-bundle.json` once and caches dataset schemas in memory.
 * - Reuses `shared/graders.ts`, `shared/contentHelpers.ts`, and `BrowserSqlRunner` (WASM Web Worker) for 1-to-1 grading fidelity with the full-stack server.
 *
 * Ownership & Boundaries:
 * - Exclusively owns static-mode data loading, in-browser grading orchestration, and `LocalProgressStore` wiring.
 *
 * Concurrency & Performance:
 * - Single static JSON fetch (`content-bundle.json`) at startup; subsequent catalog/grading operations run locally with sub-millisecond latency.
 *
 * Non-Goals / Anti-Patterns:
 * - Never embeds GitHub tokens or calls `/api/*`.
 */

import {
  computeMasteryOverview,
  filterQuestionSummaries,
  toLearnerDetail,
} from '../../../shared/contentHelpers.js';
import {
  evaluateStructuredSelfCheck,
  gradeFillInTheBlank,
  gradeMcq,
  gradeTraceTable,
} from '../../../shared/graders.js';
import type { ExecutionTrace, TraceRunOptions } from '../../../shared/executionTrace.js';
import type {
  AdProviderType,
  AuthStateResponse,
  AuthUser,
  DatasetInspectorPayload,
  FillBlankGradeResponse,
  MasteryOverviewResponse,
  McqGradeResponse,
  McqOptionKey,
  PlatformCapabilities,
  PublicClientConfig,
  PythonGradeResponse,
  PythonRevealResponse,
  PythonRunResponse,
  PythonRuntimeState,
  PythonSelfCheckResponse,
  Question,
  QuestionSummary,
  SqlGradeResponse,
  SqlRunResponse,
  StaticContentBundle,
  StaticDatasetBundleEntry,
  StructuredRevealResponse,
  StructuredSelfCheckResponse,
  SyllabusTree,
  TraceGradeResponse,
} from '../../../shared/types';
import type { PlatformClient } from '../api/platformClient';
import { getSharedPythonRunner } from './browserPythonRunner';
import type { PythonExecutorLike } from './browserPythonRunner';
import { BrowserSqlRunner } from './browserSqlRunner';
import type { BrowserGradeOutcome } from './browserSqlRunner';
import { LocalProgressStore } from './localProgressStore';

export interface StaticSqlExecutorLike {
  inspectDataset(dataset: StaticDatasetBundleEntry): Promise<DatasetInspectorPayload>;
  runQuery(
    dataset: StaticDatasetBundleEntry,
    studentSql: string,
    verifySql?: string,
  ): Promise<SqlRunResponse>;
  gradeQuestion(
    dataset: StaticDatasetBundleEntry,
    question: Extract<Question, { type: 'sql_lab' }>,
    studentSql: string,
  ): Promise<BrowserGradeOutcome>;
}

const STATIC_LEARNER_USER: AuthUser = {
  id: 0,
  username: 'local-learner',
  displayName: 'Local Study Mode',
  role: 'student',
  classId: null,
  classCode: null,
  email: null,
  avatarUrl: null,
  authProvider: 'local',
  planTier: 'free',
  isAdFree: false,
};

function readStaticPublicConfig(): PublicClientConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const enabledRaw = (env.VITE_ADS_ENABLED ?? 'true').trim().toLowerCase();
  const enabled = enabledRaw !== 'false' && enabledRaw !== '0';

  const rawProvider = (env.VITE_AD_PROVIDER ?? 'placeholder').trim().toLowerCase();
  const provider: AdProviderType =
    rawProvider === 'adsense' || rawProvider === 'sponsor' || rawProvider === 'none'
      ? rawProvider
      : 'placeholder';

  const sponsorLabel = env.VITE_AD_SPONSOR_LABEL?.trim() || null;
  const sponsorHeadline = env.VITE_AD_SPONSOR_HEADLINE?.trim() || null;
  const sponsorUrl = env.VITE_AD_SPONSOR_URL?.trim() || null;

  const siteTitle = env.VITE_SITE_TITLE?.trim() || 'HKDSE ICT Studio';
  const siteSubtitle = env.VITE_SITE_SUBTITLE?.trim() || '2025–2027 Syllabus';
  const siteBrandMark = env.VITE_SITE_BRAND_MARK?.trim().slice(0, 6) || 'ICT';
  const defaultTheme: 'light' | 'dark' =
    env.VITE_DEFAULT_THEME?.trim().toLowerCase() === 'dark' ? 'dark' : 'light';

  return {
    site: {
      title: siteTitle,
      subtitle: siteSubtitle,
      brandMark: siteBrandMark,
      defaultTheme,
    },
    auth: {
      googleEnabled: false,
      googleConfigured: false,
    },
    ads: {
      enabled,
      provider,
      adsenseClientId: env.VITE_ADSENSE_CLIENT_ID?.trim() || null,
      slots: {
        left: env.VITE_ADSENSE_SLOT_LEFT?.trim() || null,
        right: env.VITE_ADSENSE_SLOT_RIGHT?.trim() || null,
      },
      sponsor:
        sponsorLabel || sponsorHeadline
          ? {
              label: sponsorLabel ?? 'Education Partner',
              headline: sponsorHeadline ?? 'Supporting HKDSE ICT learners across Hong Kong.',
              url: sponsorUrl,
            }
          : null,
    },
  };
}

function getBasePath(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const raw = env.BASE_URL ?? '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

export class StaticPlatformClient implements PlatformClient {
  public readonly capabilities: PlatformCapabilities = {
    mode: 'static',
    supportsAuth: false,
    supportsTeacherConsole: false,
    supportsAdminConsole: false,
    supportsLocalProgressTools: true,
  };

  private readonly publicConfig: PublicClientConfig;
  private readonly progressStore: LocalProgressStore;
  private readonly sqlRunner: StaticSqlExecutorLike;
  private readonly pythonRunner: PythonExecutorLike;
  private readonly bundleLoader: () => Promise<StaticContentBundle>;
  private bundlePromise: Promise<StaticContentBundle> | null = null;
  private questionsByIdCache: Map<string, Question> | null = null;
  private readonly datasetInspectorCache = new Map<string, DatasetInspectorPayload>();

  constructor(options?: {
    publicConfig?: PublicClientConfig;
    progressStore?: LocalProgressStore;
    sqlRunner?: StaticSqlExecutorLike;
    pythonRunner?: PythonExecutorLike;
    bundleLoader?: () => Promise<StaticContentBundle>;
  }) {
    const base = getBasePath();
    this.publicConfig = options?.publicConfig ?? readStaticPublicConfig();
    this.progressStore = options?.progressStore ?? new LocalProgressStore();
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    this.sqlRunner =
      options?.sqlRunner ??
      new BrowserSqlRunner({
        wasmUrl: new URL(`${base}sql-wasm-browser.wasm`, origin).toString(),
        timeoutMs: 1000,
        maxRows: 500,
      });
    this.pythonRunner = options?.pythonRunner ?? getSharedPythonRunner();
    this.bundleLoader =
      options?.bundleLoader ??
      (async () => {
        const res = await fetch(`${base}content-bundle.json`, { cache: 'no-cache' });
        if (!res.ok) {
          throw new Error(`Failed to load static question bank bundle (HTTP ${res.status}).`);
        }
        return (await res.json()) as StaticContentBundle;
      });
  }

  private async getBundle(): Promise<{
    bundle: StaticContentBundle;
    questionsById: Map<string, Question>;
  }> {
    if (!this.bundlePromise) {
      this.bundlePromise = this.bundleLoader();
    }
    const bundle = await this.bundlePromise;
    if (!this.questionsByIdCache) {
      this.questionsByIdCache = new Map(bundle.questions.map((q) => [q.id, q]));
    }
    return { bundle, questionsById: this.questionsByIdCache };
  }

  public async getAuthState(): Promise<AuthStateResponse> {
    return {
      needsBootstrap: false,
      user: STATIC_LEARNER_USER,
      csrfToken: null,
      publicConfig: this.publicConfig,
    };
  }

  public async getPublicConfig(): Promise<PublicClientConfig> {
    return this.publicConfig;
  }

  public async getPublicClasses() {
    return { classes: [] };
  }

  public async bootstrapAdmin(): Promise<never> {
    throw new Error('Account setup is not available in Static Edition.');
  }

  public async registerStudent(): Promise<never> {
    throw new Error('Registration is not available in Static Edition.');
  }

  public async login(): Promise<never> {
    throw new Error('Sign-in is not available in Static Edition.');
  }

  public async logout() {
    return { ok: true };
  }

  public async getSyllabus(): Promise<{ syllabus: SyllabusTree }> {
    const { bundle } = await this.getBundle();
    return { syllabus: bundle.syllabus };
  }

  public async listQuestions(params: {
    module?: string;
    syllabus?: string;
    paper?: string;
    type?: string;
    difficulty?: string;
    q?: string;
    includeDrafts?: boolean;
    includeExtension?: boolean;
  }): Promise<{ questions: QuestionSummary[]; includeDrafts: boolean }> {
    const { bundle } = await this.getBundle();
    const stats = this.progressStore.getStatsMap();
    const questions = filterQuestionSummaries(bundle.questions, stats, {
      ...params,
      includeDrafts: false,
      syllabusTree: bundle.syllabus,
    });
    return { questions, includeDrafts: false };
  }

  public async getQuestionDetail(id: string) {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(id);
    if (!q || q.status === 'draft') {
      throw new Error(`Question "${id}" not found.`);
    }
    const recent = this.progressStore.getRecentAttempts(id, 5);
    return {
      question: toLearnerDetail(q),
      recentAttempts: recent.map((a) => ({
        id: a.id,
        isCorrect: a.isCorrect,
        score: a.score,
        maxScore: a.maxScore,
        createdAt: a.createdAt,
      })),
    };
  }

  public async inspectDataset(name: string): Promise<DatasetInspectorPayload> {
    const cached = this.datasetInspectorCache.get(name);
    if (cached) return cached;

    const { bundle } = await this.getBundle();
    const ds = bundle.datasets[name];
    if (!ds) {
      throw new Error(`Dataset "${name}" not found.`);
    }
    const inspected = await this.sqlRunner.inspectDataset(ds);
    this.datasetInspectorCache.set(name, inspected);
    return inspected;
  }

  public async runSql(questionId: string, sql: string): Promise<SqlRunResponse> {
    const { bundle, questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'sql_lab') {
      throw new Error('SQL Lab question not found.');
    }
    const ds = bundle.datasets[q.dataset];
    if (!ds) {
      throw new Error(`Dataset "${q.dataset}" is unavailable.`);
    }
    return this.sqlRunner.runQuery(ds, sql, q.grading.verify_sql);
  }

  public async gradeSql(
    questionId: string,
    sql: string,
    revealSolution = false,
  ): Promise<SqlGradeResponse> {
    const { bundle, questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'sql_lab') {
      throw new Error('SQL Lab question not found.');
    }
    const ds = bundle.datasets[q.dataset];
    if (!ds) {
      throw new Error(`Dataset "${q.dataset}" is unavailable.`);
    }
    const outcome = await this.sqlRunner.gradeQuestion(ds, q, sql);
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'sql_lab',
      isCorrect: outcome.correct,
      score: outcome.correct ? 1 : 0,
      maxScore: 1,
    });

    const showModelSolution = outcome.correct || revealSolution;
    return {
      attemptId,
      correct: outcome.correct,
      score: outcome.correct ? 1 : 0,
      maxScore: 1,
      diagnostic: outcome.diagnostic,
      studentResult: outcome.studentResult,
      expectedPreview: outcome.expectedPreview,
      explanation: showModelSolution ? q.explanation : undefined,
      referenceSql: showModelSolution ? q.grading.reference_sql : undefined,
    };
  }

  public async gradeMcq(questionId: string, option: McqOptionKey): Promise<McqGradeResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'mcq') {
      throw new Error('MCQ question not found.');
    }
    const result = gradeMcq(q, option);
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'mcq',
      isCorrect: result.correct,
      score: result.score,
      maxScore: result.maxScore,
    });
    return { attemptId, ...result };
  }

  public async gradeTrace(questionId: string, rows: string[][]): Promise<TraceGradeResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'trace_table') {
      throw new Error('Trace table question not found.');
    }
    const result = gradeTraceTable(q, rows);
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'trace_table',
      isCorrect: result.correct,
      score: result.score,
      maxScore: result.maxScore,
    });
    return { attemptId, ...result };
  }

  public async revealStructured(questionId: string): Promise<StructuredRevealResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'short_structured') {
      throw new Error('Structured question not found.');
    }
    return {
      questionId: q.id,
      marks: q.marks,
      marking_scheme: q.marking_scheme,
      sample_answer: q.sample_answer,
      common_pitfalls: q.common_pitfalls,
    };
  }

  public async saveStructuredSelfCheck(body: {
    questionId: string;
    answerText: string;
    checkedIndices: number[];
    reflection: string;
  }): Promise<StructuredSelfCheckResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(body.questionId);
    if (!q || q.type !== 'short_structured') {
      throw new Error('Structured question not found.');
    }
    const evaluated = evaluateStructuredSelfCheck(q, body.checkedIndices);
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'short_structured',
      isCorrect: evaluated.isCorrect,
      score: evaluated.awardedMarks,
      maxScore: evaluated.maxMarks,
    });
    return {
      attemptId,
      awardedMarks: evaluated.awardedMarks,
      maxMarks: evaluated.maxMarks,
      isCorrect: evaluated.isCorrect,
    };
  }

  public async gradeFillBlank(
    questionId: string,
    answers: Record<string, string>,
  ): Promise<FillBlankGradeResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'fill_in_the_blank') {
      throw new Error('Fill-in-the-blank question not found.');
    }
    const result = gradeFillInTheBlank(q, answers);
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'fill_in_the_blank',
      isCorrect: result.correct,
      score: result.score,
      maxScore: result.maxScore,
    });
    return { attemptId, ...result };
  }

  public getPythonRuntimeState(): PythonRuntimeState {
    return this.pythonRunner.getState();
  }

  public subscribePythonRuntime(listener: (state: PythonRuntimeState) => void): () => void {
    return this.pythonRunner.subscribe(listener);
  }

  public warmupPythonRuntime(): Promise<PythonRuntimeState> {
    return this.pythonRunner.warmup();
  }

  public tracePython(options: TraceRunOptions): Promise<ExecutionTrace> {
    return this.pythonRunner.trace(options);
  }

  public async runPython(questionId: string, code: string): Promise<PythonRunResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'python_lab') {
      throw new Error('Python Lab question not found.');
    }
    const visibleCases = q.test_cases.filter((tc) => !tc.hidden);
    return this.pythonRunner.execute(code, visibleCases);
  }

  public async gradePython(
    questionId: string,
    code: string,
    revealSolution = false,
  ): Promise<PythonGradeResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'python_lab') {
      throw new Error('Python Lab question not found.');
    }
    const run = await this.pythonRunner.execute(code, q.test_cases);
    const maxScore = Math.max(1, q.test_cases.length);
    if (run.runtimeUnavailable) {
      return {
        attemptId: 0,
        correct: false,
        score: 0,
        maxScore,
        mode: 'pyodide',
        stdout: '',
        error: run.error,
        runtimeUnavailable: true,
        durationMs: 0,
        testResults: [],
      };
    }

    const passedCount = run.testResults.filter((r) => r.passed).length;
    const allPassed = run.ok && !run.timedOut && passedCount === q.test_cases.length;
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'python_lab',
      isCorrect: allPassed,
      score: passedCount,
      maxScore,
    });

    const showModelSolution = allPassed || revealSolution;
    return {
      attemptId,
      correct: allPassed,
      score: passedCount,
      maxScore,
      mode: 'pyodide',
      stdout: run.stdout,
      error: run.error,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      testResults: run.testResults,
      referenceSolution: showModelSolution ? q.reference_solution : undefined,
      explanation: showModelSolution ? q.explanation : undefined,
    };
  }

  public async revealPython(questionId: string): Promise<PythonRevealResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(questionId);
    if (!q || q.type !== 'python_lab') {
      throw new Error('Python Lab question not found.');
    }
    return {
      questionId: q.id,
      reference_solution: q.reference_solution,
      test_cases: q.test_cases,
      explanation: q.explanation,
    };
  }

  public async savePythonSelfCheck(body: {
    questionId: string;
    code: string;
    isCorrect: boolean;
  }): Promise<PythonSelfCheckResponse> {
    const { questionsById } = await this.getBundle();
    const q = questionsById.get(body.questionId);
    if (!q || q.type !== 'python_lab') {
      throw new Error('Python Lab question not found.');
    }
    const maxScore = Math.max(1, q.test_cases.length);
    const score = body.isCorrect ? maxScore : 0;
    const attemptId = this.progressStore.recordAttempt({
      questionId: q.id,
      syllabusCode: q.syllabus,
      questionType: 'python_lab',
      isCorrect: body.isCorrect,
      score,
      maxScore,
    });
    return {
      attemptId,
      isCorrect: body.isCorrect,
      score,
      maxScore,
    };
  }

  public async getMasteryOverview(includeExtension = false): Promise<MasteryOverviewResponse> {
    const { bundle } = await this.getBundle();
    const stats = this.progressStore.getStatsMap();
    return computeMasteryOverview(bundle.syllabus, bundle.questions, stats, { includeExtension });
  }

  public async getTeacherProgress(): Promise<never> {
    throw new Error('Teacher Console requires full-stack server deployment.');
  }

  public async getContentStatus(): Promise<never> {
    throw new Error('Admin Console requires full-stack server deployment.');
  }

  public async triggerContentSync(): Promise<never> {
    throw new Error('Live content sync requires full-stack server deployment.');
  }

  public async listAdminUsers(): Promise<never> {
    throw new Error('User management requires full-stack server deployment.');
  }

  public async createClass(): Promise<never> {
    throw new Error('Class management requires full-stack server deployment.');
  }

  public async updateUserRoleAndClass(): Promise<never> {
    throw new Error('User management requires full-stack server deployment.');
  }

  public exportLocalProgress(): string {
    return this.progressStore.exportJson();
  }

  public importLocalProgress(jsonText: string): { importedAttempts: number } {
    return this.progressStore.importJson(jsonText);
  }

  public resetLocalProgress(): void {
    this.progressStore.reset();
  }
}
