import type { ExecutionTrace, TraceRunOptions } from '../../../shared/executionTrace.js';
import type {
  AuthStateResponse,
  AuthUser,
  ClassRecord,
  ContentStatusResponse,
  DatasetInspectorPayload,
  FillBlankGradeResponse,
  LearnerQuestionDetail,
  MasteryOverviewResponse,
  McqGradeResponse,
  McqOptionKey,
  PlanTier,
  PlatformCapabilities,
  PublicClientConfig,
  PythonGradeResponse,
  PythonRevealResponse,
  PythonRunResponse,
  PythonRuntimeState,
  PythonSelfCheckResponse,
  PythonTestCase,
  QuestionSummary,
  SqlGradeResponse,
  SqlRunResponse,
  StructuredRevealResponse,
  StructuredSelfCheckResponse,
  SyllabusTree,
  TeacherStudentRow,
  TraceGradeResponse,
  UserRole,
} from '../../../shared/types';
import { getSharedPythonRunner } from '../runtime/browserPythonRunner';
import { StaticPlatformClient } from '../runtime/staticClient';
import type { PlatformClient } from './platformClient';

let currentCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  currentCsrfToken = token;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (init.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && currentCsrfToken) {
    headers.set('X-CSRF-Token', currentCsrfToken);
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }

  if (!res.ok) {
    const msg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request failed (HTTP ${res.status})`;
    throw new ApiError(msg, res.status, parsed);
  }

  return parsed as T;
}

const fullStackCapabilities: PlatformCapabilities = {
  mode: 'fullstack',
  supportsAuth: true,
  supportsTeacherConsole: true,
  supportsAdminConsole: true,
  supportsLocalProgressTools: false,
};

const httpPlatformClient: PlatformClient = {
  capabilities: fullStackCapabilities,

  getAuthState: () => requestJson<AuthStateResponse>('/api/auth/me'),

  getPublicConfig: () => requestJson<PublicClientConfig>('/api/config/public'),

  getPublicClasses: () =>
    requestJson<{ classes: Array<{ id: number; code: string; name: string; academicYear: string }> }>(
      '/api/auth/classes',
    ),

  bootstrapAdmin: (body: { username: string; password: string; displayName: string }) =>
    requestJson<{ user: AuthUser; csrfToken: string }>('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  registerStudent: (body: {
    username: string;
    password: string;
    displayName: string;
    classCode?: string;
  }) =>
    requestJson<{ user: AuthUser; csrfToken: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  login: (body: { username: string; password: string }) =>
    requestJson<{ user: AuthUser; csrfToken: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getSyllabus: () => requestJson<{ syllabus: SyllabusTree }>('/api/content/syllabus'),

  listQuestions: (params: {
    module?: string;
    syllabus?: string;
    paper?: string;
    type?: string;
    difficulty?: string;
    q?: string;
    includeDrafts?: boolean;
    includeExtension?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params.module) qs.set('module', params.module);
    if (params.syllabus) qs.set('syllabus', params.syllabus);
    if (params.paper) qs.set('paper', params.paper);
    if (params.type) qs.set('type', params.type);
    if (params.difficulty) qs.set('difficulty', params.difficulty);
    if (params.q) qs.set('q', params.q);
    if (params.includeDrafts) qs.set('includeDrafts', 'true');
    if (params.includeExtension === false) qs.set('includeExtension', 'false');
    if (params.includeExtension === true) qs.set('includeExtension', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ questions: QuestionSummary[]; includeDrafts: boolean }>(
      `/api/content/questions${suffix}`,
    );
  },

  getQuestionDetail: (id: string) =>
    requestJson<{
      question: LearnerQuestionDetail;
      recentAttempts: Array<{
        id: number;
        isCorrect: boolean;
        score: number;
        maxScore: number;
        createdAt: string;
      }>;
    }>(`/api/content/questions/${encodeURIComponent(id)}`),

  inspectDataset: (name: string) =>
    requestJson<DatasetInspectorPayload>(`/api/content/datasets/${encodeURIComponent(name)}`),

  runSql: (questionId: string, sql: string) =>
    requestJson<SqlRunResponse>('/api/practice/sql/run', {
      method: 'POST',
      body: JSON.stringify({ questionId, sql }),
    }),

  gradeSql: (questionId: string, sql: string, revealSolution = false) =>
    requestJson<SqlGradeResponse>('/api/practice/sql/grade', {
      method: 'POST',
      body: JSON.stringify({ questionId, sql, revealSolution }),
    }),

  gradeMcq: (questionId: string, option: McqOptionKey) =>
    requestJson<McqGradeResponse>('/api/practice/mcq/grade', {
      method: 'POST',
      body: JSON.stringify({ questionId, option }),
    }),

  gradeTrace: (questionId: string, rows: string[][]) =>
    requestJson<TraceGradeResponse>('/api/practice/trace/grade', {
      method: 'POST',
      body: JSON.stringify({ questionId, rows }),
    }),

  revealStructured: (questionId: string) =>
    requestJson<StructuredRevealResponse>('/api/practice/structured/reveal', {
      method: 'POST',
      body: JSON.stringify({ questionId }),
    }),

  saveStructuredSelfCheck: (body: {
    questionId: string;
    answerText: string;
    checkedIndices: number[];
    reflection: string;
  }) =>
    requestJson<StructuredSelfCheckResponse>('/api/practice/structured/self-check', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  gradeFillBlank: (questionId: string, answers: Record<string, string>) =>
    requestJson<FillBlankGradeResponse>('/api/practice/fill-blank/grade', {
      method: 'POST',
      body: JSON.stringify({ questionId, answers }),
    }),

  getPythonRuntimeState: (): PythonRuntimeState => getSharedPythonRunner().getState(),

  subscribePythonRuntime: (listener: (state: PythonRuntimeState) => void) =>
    getSharedPythonRunner().subscribe(listener),

  warmupPythonRuntime: () => getSharedPythonRunner().warmup(),

  tracePython: (options: TraceRunOptions): Promise<ExecutionTrace> =>
    getSharedPythonRunner().trace(options),

  runPython: async (questionId: string, code: string): Promise<PythonRunResponse> => {
    const harness = await requestJson<{ questionId: string; test_cases: PythonTestCase[] }>(
      '/api/practice/python/harness',
      {
        method: 'POST',
        body: JSON.stringify({ questionId }),
      },
    );
    const visibleCases = harness.test_cases.filter((tc) => !tc.hidden);
    return getSharedPythonRunner().execute(code, visibleCases);
  },

  gradePython: async (
    questionId: string,
    code: string,
    revealSolution = false,
  ): Promise<PythonGradeResponse> => {
    const harness = await requestJson<{ questionId: string; test_cases: PythonTestCase[] }>(
      '/api/practice/python/harness',
      {
        method: 'POST',
        body: JSON.stringify({ questionId }),
      },
    );
    const run = await getSharedPythonRunner().execute(code, harness.test_cases);
    if (run.runtimeUnavailable) {
      return {
        attemptId: 0,
        correct: false,
        score: 0,
        maxScore: Math.max(1, harness.test_cases.length),
        mode: 'pyodide',
        stdout: '',
        error: run.error,
        runtimeUnavailable: true,
        durationMs: 0,
        testResults: [],
      };
    }

    const passedCount = run.testResults.filter((r) => r.passed).length;
    const totalCount = Math.max(1, harness.test_cases.length);
    const allPassed = run.ok && !run.timedOut && passedCount === harness.test_cases.length;

    const saved = await requestJson<{
      attemptId: number;
      correct: boolean;
      score: number;
      maxScore: number;
      mode: 'pyodide' | 'self_check';
      referenceSolution?: string;
      explanation?: string;
    }>('/api/practice/python/record', {
      method: 'POST',
      body: JSON.stringify({
        questionId,
        code,
        mode: 'pyodide',
        passedCount,
        totalCount,
        isCorrect: allPassed,
        revealSolution,
      }),
    });

    return {
      attemptId: saved.attemptId,
      correct: saved.correct,
      score: saved.score,
      maxScore: saved.maxScore,
      mode: 'pyodide',
      stdout: run.stdout,
      error: run.error,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      testResults: run.testResults,
      referenceSolution: saved.referenceSolution,
      explanation: saved.explanation,
    };
  },

  revealPython: (questionId: string) =>
    requestJson<PythonRevealResponse>('/api/practice/python/reveal', {
      method: 'POST',
      body: JSON.stringify({ questionId }),
    }),

  savePythonSelfCheck: async (body: {
    questionId: string;
    code: string;
    isCorrect: boolean;
  }): Promise<PythonSelfCheckResponse> => {
    const saved = await requestJson<{
      attemptId: number;
      correct: boolean;
      score: number;
      maxScore: number;
    }>('/api/practice/python/record', {
      method: 'POST',
      body: JSON.stringify({
        questionId: body.questionId,
        code: body.code,
        mode: 'self_check',
        isCorrect: body.isCorrect,
        revealSolution: true,
      }),
    });
    return {
      attemptId: saved.attemptId,
      isCorrect: saved.correct,
      score: saved.score,
      maxScore: saved.maxScore,
    };
  },

  getMasteryOverview: (includeExtension = false) =>
    requestJson<MasteryOverviewResponse>(
      `/api/analytics/mastery${includeExtension ? '?includeExtension=true' : ''}`,
    ),

  getTeacherProgress: (classCode?: string) => {
    const suffix = classCode ? `?classCode=${encodeURIComponent(classCode)}` : '';
    return requestJson<{
      classes: ClassRecord[];
      moduleCodes: string[];
      totalVerifiedQuestions: number;
      students: TeacherStudentRow[];
    }>(`/api/analytics/teacher/progress${suffix}`);
  },

  getContentStatus: () => requestJson<ContentStatusResponse>('/api/admin/content/status'),

  triggerContentSync: () =>
    requestJson<{
      ok: boolean;
      error?: string;
      diagnostics: string[];
      status: ContentStatusResponse;
    }>('/api/admin/content/sync', { method: 'POST' }),

  listAdminUsers: () =>
    requestJson<{
      users: Array<AuthUser & { createdAt: string }>;
      classes: ClassRecord[];
    }>('/api/admin/users'),

  createClass: (body: { code: string; name: string; academicYear: string }) =>
    requestJson<{ class: ClassRecord }>('/api/admin/classes', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateUserRoleAndClass: (
    userId: number,
    body: { role: UserRole; classId: number | null; planTier?: PlanTier; isAdFree?: boolean },
  ) =>
    requestJson<{ user: AuthUser }>(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
};

const isStaticBuild =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_STATIC_MODE ===
  'true';

export const api: PlatformClient = isStaticBuild
  ? new StaticPlatformClient()
  : httpPlatformClient;
