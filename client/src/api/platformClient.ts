/**
 * Narrow PlatformClient Interface & Capability Contract
 *
 * State Invariants:
 * - Both `HttpPlatformClient` (full-stack Express) and `StaticPlatformClient` (GitHub Pages serverless) implement this exact contract.
 * - Workspace components consume `PlatformClient` exclusively, staying 100% decoupled from transport or storage mechanics.
 *
 * Ownership & Boundaries:
 * - Pure TypeScript interface shared across `client/src/api/` and `client/src/runtime/`.
 *
 * Concurrency & Performance:
 * - Zero runtime overhead.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not scatter `VITE_STATIC_MODE` checks across UI components; query `capabilities` instead.
 */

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

export interface PlatformClient {
  readonly capabilities: PlatformCapabilities;

  getAuthState(): Promise<AuthStateResponse>;
  getPublicConfig(): Promise<PublicClientConfig>;
  getPublicClasses(): Promise<{
    classes: Array<{ id: number; code: string; name: string; academicYear: string }>;
  }>;
  bootstrapAdmin(body: {
    username: string;
    password: string;
    displayName: string;
  }): Promise<{ user: AuthUser; csrfToken: string }>;
  registerStudent(body: {
    username: string;
    password: string;
    displayName: string;
    classCode?: string;
  }): Promise<{ user: AuthUser; csrfToken: string }>;
  login(body: { username: string; password: string }): Promise<{ user: AuthUser; csrfToken: string }>;
  logout(): Promise<{ ok: boolean }>;

  getSyllabus(): Promise<{ syllabus: SyllabusTree }>;
  listQuestions(params: {
    module?: string;
    syllabus?: string;
    paper?: string;
    type?: string;
    difficulty?: string;
    q?: string;
    includeDrafts?: boolean;
    includeExtension?: boolean;
  }): Promise<{ questions: QuestionSummary[]; includeDrafts: boolean }>;
  getQuestionDetail(id: string): Promise<{
    question: LearnerQuestionDetail;
    recentAttempts: Array<{
      id: number;
      isCorrect: boolean;
      score: number;
      maxScore: number;
      createdAt: string;
    }>;
  }>;
  inspectDataset(name: string): Promise<DatasetInspectorPayload>;

  runSql(questionId: string, sql: string): Promise<SqlRunResponse>;
  gradeSql(questionId: string, sql: string, revealSolution?: boolean): Promise<SqlGradeResponse>;
  gradeMcq(questionId: string, option: McqOptionKey): Promise<McqGradeResponse>;
  gradeTrace(questionId: string, rows: string[][]): Promise<TraceGradeResponse>;
  revealStructured(questionId: string): Promise<StructuredRevealResponse>;
  saveStructuredSelfCheck(body: {
    questionId: string;
    answerText: string;
    checkedIndices: number[];
    reflection: string;
  }): Promise<StructuredSelfCheckResponse>;
  gradeFillBlank(
    questionId: string,
    answers: Record<string, string>,
  ): Promise<FillBlankGradeResponse>;

  getPythonRuntimeState(): PythonRuntimeState;
  subscribePythonRuntime(listener: (state: PythonRuntimeState) => void): () => void;
  warmupPythonRuntime(): Promise<PythonRuntimeState>;
  tracePython(options: TraceRunOptions): Promise<ExecutionTrace>;
  runPython(questionId: string, code: string): Promise<PythonRunResponse>;
  gradePython(
    questionId: string,
    code: string,
    revealSolution?: boolean,
  ): Promise<PythonGradeResponse>;
  revealPython(questionId: string): Promise<PythonRevealResponse>;
  savePythonSelfCheck(body: {
    questionId: string;
    code: string;
    isCorrect: boolean;
  }): Promise<PythonSelfCheckResponse>;

  getMasteryOverview(includeExtension?: boolean): Promise<MasteryOverviewResponse>;
  getTeacherProgress(classCode?: string): Promise<{
    classes: ClassRecord[];
    moduleCodes: string[];
    totalVerifiedQuestions: number;
    students: TeacherStudentRow[];
  }>;

  getContentStatus(): Promise<ContentStatusResponse>;
  triggerContentSync(): Promise<{
    ok: boolean;
    error?: string;
    diagnostics: string[];
    status: ContentStatusResponse;
  }>;
  listAdminUsers(): Promise<{
    users: Array<AuthUser & { createdAt: string }>;
    classes: ClassRecord[];
  }>;
  createClass(body: {
    code: string;
    name: string;
    academicYear: string;
  }): Promise<{ class: ClassRecord }>;
  updateUserRoleAndClass(
    userId: number,
    body: { role: UserRole; classId: number | null; planTier?: PlanTier; isAdFree?: boolean },
  ): Promise<{ user: AuthUser }>;

  // Optional static-mode local progress tools
  exportLocalProgress?(): string;
  importLocalProgress?(jsonText: string): { importedAttempts: number };
  resetLocalProgress?(): void;
}
