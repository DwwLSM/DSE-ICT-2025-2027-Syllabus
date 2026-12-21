/**
 * Content Directory Validator (Schema + Syllabus + Live SQLite Execution)
 *
 * State Invariants:
 * - A directory is accepted ONLY if:
 *   1. `syllabus.yaml` parses cleanly with unique non-empty topic codes.
 *   2. Every `questions/*.yaml` file conforms to `schemas/question.schema.json` (via AJV) and structural invariants (`marking_scheme` sum == `marks`, trace row widths match `columns`, unique `id`, valid `syllabus` code).
 *   3. Every `sql_lab` question references an existing `sql-datasets/<dataset>/{schema.sql,seed.sql}` whose `reference_sql` (and optional `verify_sql`) executes cleanly in `SqlSandboxRunner` with `PRAGMA foreign_keys = ON`.
 * - Returns either a fully immutable `ContentSnapshot` or a detailed diagnostics array (never throws silently or loads partial files).
 *
 * Ownership & Boundaries:
 * - Reads files strictly inside the provided `contentDir` (canonicalized) and invokes `SqlSandboxRunner.validateReferenceQuery()`.
 * - Never mutates `contentDir`, never accesses GitHub, never touches `app.db`.
 *
 * Concurrency & Performance:
 * - Runs on the cold path (server boot and explicit admin sync), never on student read requests.
 *
 * Non-Goals / Anti-Patterns:
 * - Do not skip malformed files and partially load the rest; atomic all-or-nothing validation prevents subtle broken banks.
 */

import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { blankPlaceholderExistsInText } from '../../shared/fillBlankHelpers.js';
import type { Question, SyllabusTree } from '../../shared/types.js';
import type { DatasetSqlFiles, SqlSandboxRunner } from '../sandbox/sqlSandboxRunner.js';
import type { ContentLoadResult } from './types.js';

export interface ValidateContentOptions {
  contentDir: string;
  sourceType: 'local' | 'github';
  repo: string | null;
  ref: string | null;
  commitSha: string | null;
  sandbox: SqlSandboxRunner;
  fallbackSchemaPath?: string;
}

function loadYamlFile(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, 'utf8');
  return yaml.load(raw);
}

function parseSyllabus(syllabusPath: string, errors: string[]): { syllabus: SyllabusTree | null; topicCodes: Set<string> } {
  if (!fs.existsSync(syllabusPath)) {
    errors.push(`Missing required file: syllabus.yaml`);
    return { syllabus: null, topicCodes: new Set() };
  }

  let raw: unknown;
  try {
    raw = loadYamlFile(syllabusPath);
  } catch (err) {
    errors.push(`Failed to parse syllabus.yaml: ${err instanceof Error ? err.message : String(err)}`);
    return { syllabus: null, topicCodes: new Set() };
  }

  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { parts?: unknown }).parts)) {
    errors.push(`syllabus.yaml must be an object containing a "parts" array.`);
    return { syllabus: null, topicCodes: new Set() };
  }

  const tree = raw as SyllabusTree;
  const topicCodes = new Set<string>();

  for (const part of tree.parts) {
    if (!part || !Array.isArray(part.modules)) {
      errors.push(`syllabus.yaml part "${part?.code ?? '?'}" is missing a modules array.`);
      continue;
    }
    for (const mod of part.modules) {
      if (!mod || !Array.isArray(mod.topics)) {
        errors.push(`syllabus.yaml module "${mod?.code ?? '?'}" is missing a topics array.`);
        continue;
      }
      for (const topic of mod.topics) {
        if (!topic || typeof topic.code !== 'string' || topic.code.trim() === '') {
          errors.push(`Invalid topic code in syllabus.yaml under module "${mod.code}".`);
          continue;
        }
        if (topicCodes.has(topic.code)) {
          errors.push(`Duplicate syllabus topic code "${topic.code}" in syllabus.yaml.`);
        }
        topicCodes.add(topic.code);
      }
    }
  }

  if (topicCodes.size === 0) {
    errors.push(`syllabus.yaml defines zero syllabus topics.`);
  }

  if (tree.difficulty_tiers !== undefined) {
    if (!Array.isArray(tree.difficulty_tiers) || tree.difficulty_tiers.length === 0) {
      errors.push(`syllabus.yaml difficulty_tiers must be a non-empty array when provided.`);
    } else {
      const seenTiers = new Set<string>();
      for (const tier of tree.difficulty_tiers) {
        if (!tier || typeof tier.code !== 'string' || !tier.code.trim()) {
          errors.push(`syllabus.yaml difficulty_tiers entry is missing a valid code.`);
          continue;
        }
        if (seenTiers.has(tier.code)) {
          errors.push(`Duplicate difficulty tier code "${tier.code}" in syllabus.yaml.`);
        }
        seenTiers.add(tier.code);
        if (typeof tier.label !== 'string' || !tier.label.trim()) {
          errors.push(`syllabus.yaml difficulty tier "${tier.code}" is missing a label.`);
        }
        if (typeof tier.default_included !== 'boolean') {
          errors.push(`syllabus.yaml difficulty tier "${tier.code}" requires boolean default_included.`);
        }
      }
    }
  }

  return { syllabus: tree, topicCodes };
}

function loadDatasets(datasetsDir: string, errors: string[]): Map<string, DatasetSqlFiles> {
  const map = new Map<string, DatasetSqlFiles>();
  if (!fs.existsSync(datasetsDir)) {
    return map;
  }

  const entries = fs.readdirSync(datasetsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dsDir = path.join(datasetsDir, entry.name);
    const schemaPath = path.join(dsDir, 'schema.sql');
    const seedPath = path.join(dsDir, 'seed.sql');
    if (!fs.existsSync(schemaPath) || !fs.existsSync(seedPath)) {
      errors.push(`Dataset "${entry.name}" must contain both schema.sql and seed.sql.`);
      continue;
    }
    map.set(entry.name, {
      name: entry.name,
      schemaSql: fs.readFileSync(schemaPath, 'utf8'),
      seedSql: fs.readFileSync(seedPath, 'utf8'),
    });
  }
  return map;
}

export async function validateContentDirectory(options: ValidateContentOptions): Promise<ContentLoadResult> {
  const errors: string[] = [];
  const rootDir = path.resolve(options.contentDir);

  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    return {
      ok: false,
      error: `Content directory does not exist: ${rootDir}`,
      diagnostics: [`Directory not found: ${rootDir}`],
    };
  }

  // 1. Validate syllabus.yaml
  const { syllabus, topicCodes } = parseSyllabus(path.join(rootDir, 'syllabus.yaml'), errors);

  // 2. Compile JSON Schema
  const schemaCandidates = [
    path.join(rootDir, 'schemas', 'question.schema.json'),
    ...(options.fallbackSchemaPath ? [options.fallbackSchemaPath] : []),
  ];
  const schemaPath = schemaCandidates.find((p) => fs.existsSync(p));
  let ajvValidate: ReturnType<Ajv2020['compile']> | null = null;

  if (!schemaPath) {
    errors.push('Missing schemas/question.schema.json.');
  } else {
    try {
      const schemaJson = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
      const ajv = new Ajv2020({ allErrors: true, strict: false });
      ajvValidate = ajv.compile(schemaJson);
    } catch (err) {
      errors.push(
        `Failed to compile schemas/question.schema.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 3. Load SQL datasets
  const datasets = loadDatasets(path.join(rootDir, 'sql-datasets'), errors);

  // 4. Parse & validate all question YAML files
  const questionsDir = path.join(rootDir, 'questions');
  const questions: Question[] = [];
  const questionsById = new Map<string, Question>();
  const pendingSqlChecks: Array<{
    loc: string;
    dataset: DatasetSqlFiles;
    referenceSql: string;
    verifySql?: string;
  }> = [];

  if (!fs.existsSync(questionsDir) || !fs.statSync(questionsDir).isDirectory()) {
    errors.push('Missing required directory: questions/');
  } else {
    const files = fs
      .readdirSync(questionsDir)
      .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
      .sort();

    if (files.length === 0) {
      errors.push('No .yaml or .yml question files found under questions/.');
    }

    for (const file of files) {
      const fullPath = path.join(questionsDir, file);
      const rel = `questions/${file}`;
      let doc: unknown;
      try {
        doc = loadYamlFile(fullPath);
      } catch (err) {
        errors.push(`${rel}: YAML syntax error — ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      if (ajvValidate) {
        const valid = ajvValidate(doc);
        if (!valid && ajvValidate.errors) {
          for (const e of ajvValidate.errors) {
            const loc = e.instancePath || '<root>';
            errors.push(`${rel} [${loc}]: ${e.message ?? 'schema violation'}`);
          }
          continue;
        }
      }

      if (!doc || typeof doc !== 'object' || !Array.isArray((doc as { questions?: unknown }).questions)) {
        errors.push(`${rel}: root document must contain a "questions" array.`);
        continue;
      }

      const fileQuestions = (doc as { questions: Question[] }).questions;
      for (let i = 0; i < fileQuestions.length; i += 1) {
        const q = fileQuestions[i];
        if (!q) continue;
        const loc = `${rel}#questions[${i}] (${q.id ?? 'unknown'})`;

        if (questionsById.has(q.id)) {
          errors.push(`${loc}: duplicate question id "${q.id}".`);
          continue;
        }

        if (topicCodes.size > 0 && !topicCodes.has(q.syllabus)) {
          errors.push(`${loc}: syllabus code "${q.syllabus}" is not defined in syllabus.yaml.`);
        }

        if (q.type === 'trace_table') {
          for (let r = 0; r < q.expected_rows.length; r += 1) {
            const row = q.expected_rows[r];
            if (!row || row.length !== q.columns.length) {
              errors.push(
                `${loc}: expected_rows[${r}] has ${row?.length ?? 0} cells, expected ${q.columns.length} to match columns.`,
              );
            }
          }
        }

        if (q.type === 'short_structured') {
          const sum = q.marking_scheme.reduce((acc, item) => acc + item.marks, 0);
          if (sum !== q.marks) {
            errors.push(
              `${loc}: marking_scheme sum (${sum}) does not equal declared marks (${q.marks}).`,
            );
          }
        }

        if (q.type === 'fill_in_the_blank') {
          const seenBlanks = new Set<string>();
          const haystack = `${q.prompt}\n${q.code ?? ''}`;
          for (let bIdx = 0; bIdx < q.blanks.length; bIdx += 1) {
            const b = q.blanks[bIdx];
            if (!b) continue;
            if (seenBlanks.has(b.id)) {
              errors.push(`${loc}: duplicate blank id "${b.id}" in blanks[${bIdx}].`);
            }
            seenBlanks.add(b.id);
            if (!blankPlaceholderExistsInText(b.id, haystack)) {
              errors.push(`${loc}: placeholder "___${b.id}___" not found in prompt or code.`);
            }
            if (!b.accepted_answers || b.accepted_answers.length === 0) {
              errors.push(`${loc}: blanks[${bIdx}] ("${b.id}") requires at least one accepted answer.`);
            }
          }
        }

        if (q.type === 'python_lab') {
          if (!q.starter_code || !q.starter_code.trim()) {
            errors.push(`${loc}: python_lab requires non-empty starter_code.`);
          }
          if (!q.reference_solution || !q.reference_solution.trim()) {
            errors.push(`${loc}: python_lab requires non-empty reference_solution.`);
          }
          if (!Array.isArray(q.test_cases) || q.test_cases.length === 0) {
            errors.push(`${loc}: python_lab requires at least one test_case.`);
          } else {
            for (let tIdx = 0; tIdx < q.test_cases.length; tIdx += 1) {
              const tc = q.test_cases[tIdx];
              if (
                !tc ||
                typeof tc.name !== 'string' ||
                !tc.name.trim() ||
                typeof tc.call !== 'string' ||
                !tc.call.trim() ||
                typeof tc.expected_return !== 'string' ||
                !tc.expected_return.trim() ||
                typeof tc.hidden !== 'boolean'
              ) {
                errors.push(`${loc}: invalid python_lab test_cases[${tIdx}].`);
              }
            }
          }
        }

        if (q.type === 'sql_lab') {
          const ds = datasets.get(q.dataset);
          if (!ds) {
            errors.push(`${loc}: references unknown sql dataset "${q.dataset}".`);
          } else {
            pendingSqlChecks.push({
              loc,
              dataset: ds,
              referenceSql: q.grading.reference_sql,
              verifySql: q.grading.verify_sql,
            });
          }
        }

        questionsById.set(q.id, q);
        questions.push(q);
      }
    }
  }

  // Validate SQL lab reference queries with bounded concurrency (pool of 4 workers)
  const CONCURRENCY = 4;
  let nextIdx = 0;
  const runWorker = async (): Promise<void> => {
    while (nextIdx < pendingSqlChecks.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const job = pendingSqlChecks[idx];
      if (!job) continue;
      const sqlCheck = await options.sandbox.validateReferenceQuery(
        job.dataset,
        job.referenceSql,
        job.verifySql,
      );
      if (!sqlCheck.ok) {
        errors.push(`${job.loc}: SQLite validation failed — ${sqlCheck.error}`);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, pendingSqlChecks.length) }, () => runWorker()),
  );

  if (errors.length > 0 || !syllabus) {
    return {
      ok: false,
      error: `Content validation failed with ${errors.length} error(s).`,
      diagnostics: errors,
    };
  }

  return {
    ok: true,
    snapshot: {
      sourceType: options.sourceType,
      contentDir: rootDir,
      repo: options.repo,
      ref: options.ref,
      commitSha: options.commitSha,
      loadedAt: new Date().toISOString(),
      syllabus,
      topicCodes,
      questions,
      questionsById,
      datasets,
    },
    diagnostics: [
      `Validated ${questions.length} question(s) and ${datasets.size} SQL dataset(s) from ${options.sourceType} source.`,
    ],
  };
}
