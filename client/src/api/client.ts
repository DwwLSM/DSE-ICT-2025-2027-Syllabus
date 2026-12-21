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
  }) => {
    const qs = new URLSearchParams();
    if (params.module) qs.set('module', params.module);
    if (params.syllabus) qs.set('syllabus', params.syllabus);
    if (params.paper) qs.set('paper', params.paper);
    if (params.type) qs.set('type', params.type);
    if (params.difficulty) qs.set('difficulty', params.difficulty);
    if (params.q) qs.set('q', params.q);
    if (params.includeDrafts) qs.set('includeDrafts', 'true');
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

  getMasteryOverview: () => requestJson<MasteryOverviewResponse>('/api/analytics/mastery'),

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
