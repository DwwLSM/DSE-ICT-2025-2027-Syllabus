import { describe, expect, it } from 'vitest';
import type {
  McqQuestion,
  ShortStructuredQuestion,
  TraceTableQuestion,
} from '../shared/types.js';
import {
  evaluateStructuredSelfCheck,
  gradeMcq,
  gradeTraceTable,
} from '../server/grading/graders.js';

describe('Pure Graders (MCQ, Trace Table, Structured Self-Check)', () => {
  const sampleMcq: McqQuestion = {
    id: 'CA-MCQ-001',
    syllabus: 'C-A.c',
    paper: 'P1A',
    type: 'mcq',
    difficulty: 'foundation',
    status: 'verified',
    prompt: 'Two complement test',
    options: { A: '-20', B: '-108', C: '-19', D: '236' },
    answer: 'A',
    explanation: 'Invert and add 1.',
    distractor_notes: { B: 'Sign magnitude confusion' },
  };

  it('grades MCQ correctly and exposes distractor notes', () => {
    const pass = gradeMcq(sampleMcq, 'A');
    expect(pass.correct).toBe(true);
    expect(pass.score).toBe(1);
    expect(pass.distractorNotes?.B).toContain('Sign magnitude');

    const fail = gradeMcq(sampleMcq, 'B');
    expect(fail.correct).toBe(false);
    expect(fail.score).toBe(0);
    expect(fail.correctOption).toBe('A');
  });

  const sampleTrace: TraceTableQuestion = {
    id: 'CD-TRACE-001',
    syllabus: 'C-D.d',
    paper: 'P1B',
    type: 'trace_table',
    difficulty: 'dse_standard',
    status: 'verified',
    prompt: 'Trace loop',
    code: 'FOR i <- 1 TO 3',
    columns: ['i', 'A[i]', 'best', 'count'],
    expected_rows: [
      ['1', '7', '7', '1'],
      ['2', '2', '7', '1'],
      ['3', '9', '9', '2'],
    ],
    explanation: 'Tracks running maximum.',
  };

  it('grades exact trace table match (ignoring surrounding whitespace)', () => {
    const res = gradeTraceTable(sampleTrace, [
      [' 1 ', '7', '7', '1'],
      ['2', '2', '7', '1'],
      ['3', '9', '9', '2'],
    ]);
    expect(res.correct).toBe(true);
    expect(res.firstDivergedRow).toBeNull();
    expect(res.score).toBe(12);
    expect(res.maxScore).toBe(12);
  });

  it('identifies exact first diverged row and mismatched cells in trace table', () => {
    const res = gradeTraceTable(sampleTrace, [
      ['1', '7', '7', '1'],
      ['2', '2', '2', '2'],
      ['3', '9', '9', '2'],
    ]);
    expect(res.correct).toBe(false);
    expect(res.firstDivergedRow).toBe(1);
    expect(res.rowDiffs[0]?.status).toBe('match');
    expect(res.rowDiffs[1]?.status).toBe('diverged');
    expect(res.rowDiffs[1]?.cells[2]).toEqual({ actual: '2', expected: '7', match: false });
    expect(res.rowDiffs[1]?.cells[3]).toEqual({ actual: '2', expected: '1', match: false });
  });

  it('evaluates structured self-check indices safely without exceeding max marks', () => {
    const structured: ShortStructuredQuestion = {
      id: 'E2B-STRUCT-001',
      syllabus: 'E-2B.b',
      paper: 'P2B',
      type: 'short_structured',
      difficulty: 'dse_standard',
      status: 'verified',
      prompt: 'Cookie attributes',
      marks: 4,
      marking_scheme: [
        { point: 'HttpOnly', marks: 1 },
        { point: 'Blocks JS access', marks: 1 },
        { point: 'Secure', marks: 1 },
        { point: 'HTTPS only', marks: 1 },
      ],
      sample_answer: 'HttpOnly + Secure',
    };

    const out = evaluateStructuredSelfCheck(structured, [0, 0, 2, 99, -1]);
    expect(out.checkedIndices).toEqual([0, 2]);
    expect(out.awardedMarks).toBe(2);
    expect(out.maxMarks).toBe(4);
  });
});
