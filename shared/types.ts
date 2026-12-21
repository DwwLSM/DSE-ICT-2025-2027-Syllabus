/**
 * Shared Domain Contracts & Compile-Time Locks
 *
 * State Invariants:
 * - Every Question is a closed discriminated union over `type` (`mcq | sql_lab | trace_table | short_structured | fill_in_the_blank | python_lab`).
 * - Field names strictly mirror `schemas/question.schema.json` and `syllabus.yaml` (1-to-1 compatibility, including v3 `schema_version: "3.0"`).
 * - Public student payloads (`LearnerQuestionDetail`) never leak answer keys (`answer`, `reference_sql`, `expected_rows`, `accepted_answers`, `reference_solution`, hidden `test_cases`) before grading/reveal.
 *
 * Ownership & Boundaries:
 * - Pure TypeScript types only; zero runtime dependencies, zero I/O, imported by both `server/` and `client/`.
 *
 * Concurrency & Performance:
 * - Zero runtime overhead (erased completely at TypeScript compile time).
 *
 * Non-Goals / Anti-Patterns:
 * - Do not place Express, SQLite, or React types here.
 * - Do not introduce loose `Record<string, any>` escape hatches for question fields.
 */

export type PaperCode = 'P1A' | 'P1B' | 'P2A' | 'P2B' | 'P2C';
export type QuestionType =
  | 'mcq'
  | 'sql_lab'
  | 'trace_table'
  | 'short_structured'
  | 'fill_in_the_blank'
  | 'python_lab';
export type Difficulty = 'foundation' | 'dse_standard' | 'challenge' | 'extension_5star';
export type QuestionStatus = 'draft' | 'verified';
export type McqOptionKey = 'A' | 'B' | 'C' | 'D';
export type UserRole = 'student' | 'teacher' | 'admin';
export type PlanTier = 'free' | 'supporter' | 'school_licensed';
export type AdProviderType = 'placeholder' | 'adsense' | 'sponsor' | 'none';
export type AttemptOutcome = 'unseen' | 'wrong' | 'correct';

export interface SyllabusTopic {
  code: string;
  name: string;
  summary: string;
}

export interface SyllabusModule {
  code: string;
  name: string;
  icon?: string;
  default_selected?: boolean;
  topics: SyllabusTopic[];
}

export interface SyllabusPart {
  code: 'P1' | 'P2' | string;
  name: string;
  description: string;
  default_selected?: boolean;
  modules: SyllabusModule[];
}

export interface SyllabusDifficultyTier {
  code: Difficulty;
  label: string;
  description: string;
  default_included: boolean;
}

export interface SyllabusTree {
  schema_version?: string;
  version: string;
  title: string;
  authority: string;
  parts: SyllabusPart[];
  difficulty_tiers?: SyllabusDifficultyTier[];
}

export interface QuestionBase {
  id: string;
  syllabus: string;
  paper: PaperCode;
  type: QuestionType;
  difficulty: Difficulty;
  status: QuestionStatus;
  exam_languages?: string[];
  prompt: string;
}

export interface McqQuestion extends QuestionBase {
  type: 'mcq';
  options: Record<McqOptionKey, string>;
  answer: McqOptionKey;
  explanation: string;
  distractor_notes?: Partial<Record<McqOptionKey, string>>;
}

export interface SqlGradingSpec {
  reference_sql: string;
  verify_sql?: string;
  order_matters: boolean;
  check_column_names: boolean;
}

export interface SqlLabQuestion extends QuestionBase {
  type: 'sql_lab';
  dataset: string;
  grading: SqlGradingSpec;
  hints?: string[];
  explanation: string;
}

export interface TraceTableQuestion extends QuestionBase {
  type: 'trace_table';
  code: string;
  columns: string[];
  expected_rows: string[][];
  explanation: string;
}

export interface MarkingSchemePoint {
  point: string;
  marks: number;
}

export interface ShortStructuredQuestion extends QuestionBase {
  type: 'short_structured';
  marks: number;
  marking_scheme: MarkingSchemePoint[];
  sample_answer: string;
  common_pitfalls?: string[];
  explanation?: string;
}

export interface FillBlankSpec {
  id: string;
  label?: string;
  accepted_answers: string[];
  case_sensitive?: boolean;
  trim_whitespace?: boolean;
  hint?: string;
}

export interface FillInTheBlankQuestion extends QuestionBase {
  type: 'fill_in_the_blank';
  code?: string;
  blanks: FillBlankSpec[];
  hints?: string[];
  explanation: string;
}

export interface PythonFunctionTestCase {
  name: string;
  call: string;
  expected_return: string;
  hidden: boolean;
}

export interface PythonIoTestCase {
  name: string;
  stdin?: string;
  setup_code?: string;
  expected_stdout: string;
  hidden: boolean;
}

export type PythonTestCase = PythonFunctionTestCase | PythonIoTestCase;

export interface PythonLabQuestion extends QuestionBase {
  type: 'python_lab';
  starter_code: string;
  reference_solution: string;
  test_cases: PythonTestCase[];
  hints?: string[];
  explanation: string;
}

export type Question =
  | McqQuestion
  | SqlLabQuestion
  | TraceTableQuestion
  | ShortStructuredQuestion
  | FillInTheBlankQuestion
  | PythonLabQuestion;

/** Question summary for sidebar/catalog browsing */
export interface QuestionSummary {
  id: string;
  syllabus: string;
  paper: PaperCode;
  type: QuestionType;
  difficulty: Difficulty;
  status: QuestionStatus;
  exam_languages?: string[];
  promptPreview: string;
  dataset?: string;
  marks?: number;
  attempted: boolean;
  mastered: boolean;
  lastOutcome: AttemptOutcome;
  lastAttemptAt?: string | null;
}

export interface LearnerFillBlankSpec {
  id: string;
  label?: string;
  hint?: string;
  case_sensitive: boolean;
  trim_whitespace: boolean;
}

export type LearnerPythonTestCase =
  | {
      kind: 'function';
      name: string;
      call: string;
      expected_return: string;
    }
  | {
      kind: 'io';
      name: string;
      stdin?: string;
      setup_code?: string;
      expected_stdout: string;
    };

/** Question detail returned to learner workspace (answer keys withheld until graded/revealed) */
export type LearnerQuestionDetail =
  | Omit<McqQuestion, 'answer' | 'explanation' | 'distractor_notes'>
  | (Omit<SqlLabQuestion, 'grading' | 'explanation'> & {
      grading: {
        order_matters: boolean;
        check_column_names: boolean;
        has_verify_sql: boolean;
      };
    })
  | (Omit<TraceTableQuestion, 'expected_rows' | 'explanation'> & {
      expected_row_count: number;
    })
  | Omit<ShortStructuredQuestion, 'marking_scheme' | 'sample_answer' | 'common_pitfalls' | 'explanation'>
  | (Omit<FillInTheBlankQuestion, 'blanks' | 'explanation'> & {
      blanks: LearnerFillBlankSpec[];
    })
  | (Omit<PythonLabQuestion, 'reference_solution' | 'test_cases' | 'explanation'> & {
      visibleTestCases: LearnerPythonTestCase[];
      hiddenTestCount: number;
      totalTestCount: number;
    });

export type SqlCellValue = string | number | null;

export interface SqlResultSet {
  columns: string[];
  rows: SqlCellValue[][];
  truncated: boolean;
  totalRowsBeforeCap?: number;
  durationMs: number;
}

export interface SqlDiffDiagnostic {
  kind:
    | 'match'
    | 'syntax_error'
    | 'timeout'
    | 'no_result_set'
    | 'column_count_mismatch'
    | 'column_name_mismatch'
    | 'row_count_mismatch'
    | 'order_mismatch'
    | 'value_mismatch';
  summary: string;
  details?: string;
  expectedColumns?: string[];
  actualColumns?: string[];
  expectedRowCount?: number;
  actualRowCount?: number;
  firstDiffRowIndex?: number;
  expectedRow?: SqlCellValue[];
  actualRow?: SqlCellValue[];
}

export interface SqlRunResponse {
  ok: boolean;
  result?: SqlResultSet;
  error?: string;
  timedOut?: boolean;
}

export interface SqlGradeResponse {
  attemptId: number;
  correct: boolean;
  score: number;
  maxScore: number;
  diagnostic: SqlDiffDiagnostic;
  studentResult?: SqlResultSet;
  expectedPreview?: {
    columns: string[];
    rowCount: number;
    sampleRows: SqlCellValue[][];
  };
  explanation?: string;
  referenceSql?: string;
}

export interface McqGradeResponse {
  attemptId: number;
  correct: boolean;
  score: number;
  maxScore: number;
  selectedOption: McqOptionKey;
  correctOption: McqOptionKey;
  explanation: string;
  distractorNotes?: Partial<Record<McqOptionKey, string>>;
}

export interface TraceCellDiff {
  actual: string;
  expected: string;
  match: boolean;
}

export interface TraceRowDiff {
  rowIndex: number;
  status: 'match' | 'diverged' | 'missing' | 'extra';
  cells: TraceCellDiff[];
}

export interface TraceGradeResponse {
  attemptId: number;
  correct: boolean;
  score: number;
  maxScore: number;
  firstDivergedRow: number | null;
  rowDiffs: TraceRowDiff[];
  expectedRows: string[][];
  explanation: string;
}

export interface StructuredRevealResponse {
  questionId: string;
  marks: number;
  marking_scheme: MarkingSchemePoint[];
  sample_answer: string;
  common_pitfalls?: string[];
}

export interface StructuredSelfCheckResponse {
  attemptId: number;
  awardedMarks: number;
  maxMarks: number;
  isCorrect: boolean;
}

export interface FillBlankItemResult {
  id: string;
  label?: string;
  actual: string;
  matched: boolean;
  acceptedAnswers: string[];
}

export interface FillBlankGradeResponse {
  attemptId: number;
  correct: boolean;
  score: number;
  maxScore: number;
  blankResults: FillBlankItemResult[];
  explanation: string;
}

export type PythonRuntimeStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

export interface PythonRuntimeState {
  status: PythonRuntimeStatus;
  error?: string | null;
}

export interface PythonTestCaseResult {
  kind?: 'function' | 'io';
  name: string;
  hidden: boolean;
  passed: boolean;
  call?: string;
  expectedRepr?: string;
  actualRepr?: string;
  stdin?: string;
  setupCode?: string;
  expectedStdout?: string;
  actualStdout?: string;
  error?: string;
}

export interface PythonRunResponse {
  ok: boolean;
  runtimeUnavailable?: boolean;
  timedOut?: boolean;
  stdout: string;
  error?: string;
  durationMs: number;
  testResults: PythonTestCaseResult[];
}

export interface PythonGradeResponse {
  attemptId: number;
  correct: boolean;
  score: number;
  maxScore: number;
  mode: 'pyodide' | 'self_check';
  stdout: string;
  error?: string;
  timedOut?: boolean;
  runtimeUnavailable?: boolean;
  durationMs: number;
  testResults: PythonTestCaseResult[];
  referenceSolution?: string;
  explanation?: string;
}

export interface PythonRevealResponse {
  questionId: string;
  reference_solution: string;
  test_cases: PythonTestCase[];
  explanation: string;
}

export interface PythonSelfCheckResponse {
  attemptId: number;
  isCorrect: boolean;
  score: number;
  maxScore: number;
}

export interface DatasetTableSchema {
  name: string;
  columns: Array<{
    name: string;
    type: string;
    notNull: boolean;
    primaryKey: boolean;
  }>;
  foreignKeys: Array<{
    from: string;
    table: string;
    to: string;
  }>;
  sampleRows: SqlCellValue[][];
  totalRowCount: number;
}

export interface DatasetInspectorPayload {
  dataset: string;
  tables: DatasetTableSchema[];
}

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  classId: number | null;
  classCode: string | null;
  email: string | null;
  avatarUrl: string | null;
  authProvider: 'local' | 'google';
  planTier: PlanTier;
  isAdFree: boolean;
}

export interface PublicAdSponsorConfig {
  label: string;
  headline: string;
  url: string | null;
}

export interface PublicAdConfig {
  enabled: boolean;
  provider: AdProviderType;
  adsenseClientId: string | null;
  slots: {
    left: string | null;
    right: string | null;
  };
  sponsor: PublicAdSponsorConfig | null;
}

export interface PublicSiteConfig {
  title: string;
  subtitle: string;
  brandMark: string;
  defaultTheme: 'light' | 'dark';
}

export interface PublicClientConfig {
  site: PublicSiteConfig;
  auth: {
    googleEnabled: boolean;
    googleConfigured: boolean;
  };
  ads: PublicAdConfig;
}

export interface AuthStateResponse {
  needsBootstrap: boolean;
  user: AuthUser | null;
  csrfToken: string | null;
  publicConfig: PublicClientConfig;
}

export interface ClassRecord {
  id: number;
  code: string;
  name: string;
  academicYear: string;
  studentCount: number;
}

export interface TopicMasteryMetric {
  topicCode: string;
  moduleCode: string;
  totalQuestions: number;
  attemptedQuestions: number;
  masteredQuestions: number;
  averageScoreRatio: number;
}

export interface MasteryOverviewResponse {
  syllabus: SyllabusTree;
  topics: TopicMasteryMetric[];
  summary: {
    totalQuestions: number;
    attemptedQuestions: number;
    masteredQuestions: number;
    overallMasteryPercent: number;
    includesExtension?: boolean;
    extensionQuestionCount?: number;
  };
}

export interface TeacherStudentRow {
  userId: number;
  username: string;
  displayName: string;
  classCode: string | null;
  totalAttempts: number;
  distinctAttempted: number;
  distinctMastered: number;
  averageScorePercent: number;
  lastActiveAt: string | null;
  moduleMastery: Record<string, number>;
}

export interface ContentSyncAuditRecord {
  id: number;
  sourceType: 'local' | 'github';
  repo: string | null;
  ref: string | null;
  commitSha: string | null;
  status: 'ok' | 'failed';
  questionCount: number;
  diagnostics: string[];
  triggeredByUsername: string | null;
  createdAt: string;
}

export interface ContentStatusResponse {
  sourceType: 'local' | 'github';
  repo: string | null;
  ref: string | null;
  activeCommitSha: string | null;
  loadedAt: string;
  totalQuestions: number;
  verifiedQuestions: number;
  draftQuestions: number;
  datasets: string[];
  lastError: string | null;
  lastDiagnostics: string[];
  history: ContentSyncAuditRecord[];
}

export interface PlatformCapabilities {
  mode: 'fullstack' | 'static';
  supportsAuth: boolean;
  supportsTeacherConsole: boolean;
  supportsAdminConsole: boolean;
  supportsLocalProgressTools: boolean;
}

export interface StaticDatasetBundleEntry {
  name: string;
  schemaSql: string;
  seedSql: string;
}

export interface StaticContentBundle {
  generatedAt: string;
  sourceLabel: string;
  commitSha: string | null;
  syllabus: SyllabusTree;
  questions: Question[];
  datasets: Record<string, StaticDatasetBundleEntry>;
}

export interface QuestionProgressSnapshot {
  questionId: string;
  syllabusCode: string;
  attempts: number;
  bestScore: number;
  maxScore: number;
  mastered: boolean;
  lastOutcome: AttemptOutcome;
  lastAttemptAt: string;
}
