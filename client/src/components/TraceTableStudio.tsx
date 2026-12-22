import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Plus, Send, Trash2, Workflow } from 'lucide-react';
import { extractTraceTablePython } from '../../../shared/pythonSnippet.js';
import { formatDifficultyLabel } from '../../../shared/smartPractice.js';
import type { LearnerQuestionDetail, TraceGradeResponse } from '../../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { useVisualizer } from './visualizer/VisualizerContext';

type TraceQuestionDetail = Extract<LearnerQuestionDetail, { type: 'trace_table' }>;

function createEmptyGrid(rows: number, cols: number): string[][] {
  return Array.from({ length: Math.max(1, rows) }, () => Array.from({ length: cols }, () => ''));
}

export interface TraceTableStudioProps {
  question: TraceQuestionDetail;
  onProgressUpdated: () => void;
}

export const TraceTableStudio: React.FC<TraceTableStudioProps> = ({
  question,
  onProgressUpdated,
}) => {
  const { openVisualizer } = useVisualizer();
  const runnablePython = useMemo(() => extractTraceTablePython(question.code), [question.code]);
  const [grid, setGrid] = useState<string[][]>(() =>
    createEmptyGrid(question.expected_row_count, question.columns.length),
  );
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<TraceGradeResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setGrid(createEmptyGrid(question.expected_row_count, question.columns.length));
    setResult(null);
    setErrorMsg(null);
  }, [question.id, question.expected_row_count, question.columns.length]);

  const updateCell = (r: number, c: number, value: string): void => {
    setGrid((prev) =>
      prev.map((row, rIdx) => (rIdx === r ? row.map((cell, cIdx) => (cIdx === c ? value : cell)) : row)),
    );
  };

  const addRow = (): void => {
    setGrid((prev) => [...prev, Array.from({ length: question.columns.length }, () => '')]);
  };

  const removeRow = (idx: number): void => {
    setGrid((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const handleGrade = async (): Promise<void> => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await api.gradeTrace(question.id, grid);
      setResult(res);
      onProgressUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to grade trace table.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="card card-pad stack-md">
      <div className="row-between">
        <div className="chip-row">
          <span className="chip chip-accent">{question.syllabus}</span>
          <span className="chip">{question.paper}</span>
          <span className={`chip ${question.difficulty === 'extension_5star' ? 'chip-extension' : ''}`}>
            {formatDifficultyLabel(question.difficulty)}
          </span>
          <span className="chip">Trace Table Studio</span>
          {question.status === 'draft' && <span className="chip chip-warn">Draft Preview</span>}
        </div>
        <span className="q-id">{question.id}</span>
      </div>

      <MarkdownView content={question.prompt} />

      <div className="trace-split">
        <div className="stack-sm">
          <strong style={{ fontSize: 13.5 }}>Pseudocode / Algorithm</strong>
          <pre className="trace-code-box">{question.code.trimEnd()}</pre>
        </div>

        <div className="stack-sm">
          <div className="row-between">
            <strong style={{ fontSize: 13.5 }}>Dry-Run Trace Grid</strong>
            <button type="button" className="btn btn-sm" onClick={addRow}>
              <Plus size={14} /> Add Iteration Row
            </button>
          </div>

          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 52 }}>Step</th>
                  {question.columns.map((col) => (
                    <th key={col}>
                      <code>{col}</code>
                    </th>
                  ))}
                  <th style={{ width: 42 }} aria-label="Row actions" />
                </tr>
              </thead>
              <tbody>
                {grid.map((row, rIdx) => {
                  const rowDiff = result?.rowDiffs.find((d) => d.rowIndex === rIdx);
                  return (
                    <tr key={rIdx}>
                      <td>
                        <span className="muted">#{rIdx + 1}</span>
                      </td>
                      {question.columns.map((col, cIdx) => {
                        const cellDiff = rowDiff?.cells[cIdx];
                        let inputClass = 'trace-cell-input';
                        if (cellDiff) {
                          inputClass += cellDiff.match ? ' trace-cell-pass' : ' trace-cell-fail';
                        }
                        return (
                          <td key={`${rIdx}-${col}`}>
                            <input
                              type="text"
                              className={inputClass}
                              aria-label={`Row ${rIdx + 1} ${col}`}
                              value={row[cIdx] ?? ''}
                              onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                            />
                            {cellDiff && !cellDiff.match && (
                              <span className="trace-expected-hint">
                                exp: {cellDiff.expected || '(none)'}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => removeRow(rIdx)}
                          disabled={grid.length <= 1}
                          title="Remove row"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="row-between" style={{ marginTop: 6 }}>
            <span className="muted" style={{ fontSize: 12.5 }}>
              Expected iterations: {question.expected_row_count} row(s).
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
              onClick={() => void handleGrade()}
            >
              <Send size={14} /> {submitting ? 'Checking…' : 'Check Trace Table'}
            </button>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="banner banner-fail">
          <div className="banner-title">
            <AlertCircle size={16} /> {errorMsg}
          </div>
        </div>
      )}

      {result && (
        <div className={`banner ${result.correct ? 'banner-pass' : 'banner-fail'}`}>
          <div className="row-between">
            <div className="banner-title">
              {result.correct ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
              {result.correct
                ? 'Exact Match — Every iteration traced accurately'
                : `Diverged at iteration #${(result.firstDivergedRow ?? 0) + 1} (${result.score}/${result.maxScore} cells matched)`}
            </div>
            {runnablePython && (
              <button
                type="button"
                className="btn btn-sm viz-launch-btn"
                onClick={() =>
                  openVisualizer({
                    title: `${question.id} · Trace Execution`,
                    code: runnablePython,
                  })
                }
              >
                <Workflow size={13} /> Visualize Execution
              </button>
            )}
          </div>
          <div className="banner-detail" style={{ marginTop: 10 }}>
            <MarkdownView content={result.explanation} />
          </div>
        </div>
      )}
    </div>
  );
};
