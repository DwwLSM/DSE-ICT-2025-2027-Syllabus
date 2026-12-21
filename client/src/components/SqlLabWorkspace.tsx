import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  Lightbulb,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Send,
} from 'lucide-react';
import { formatDifficultyLabel } from '../../../shared/smartPractice.js';
import type {
  DatasetInspectorPayload,
  LearnerQuestionDetail,
  SqlCellValue,
  SqlGradeResponse,
  SqlResultSet,
  SqlRunResponse,
} from '../../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { SqlEditor } from './SqlEditor';

type SqlQuestionDetail = Extract<LearnerQuestionDetail, { type: 'sql_lab' }>;

function renderSqlCell(val: SqlCellValue): React.ReactNode {
  if (val === null || val === undefined) {
    return <span className="null-cell">NULL</span>;
  }
  return String(val);
}

const ResultTable: React.FC<{ result: SqlResultSet }> = ({ result }) => {
  if (result.columns.length === 0) {
    return <p className="muted">Statement executed cleanly with no tabular output.</p>;
  }
  return (
    <div className="stack-sm">
      <div className="row-between">
        <span className="muted">
          {result.rows.length} row(s) · {result.columns.length} column(s) · {result.durationMs} ms
          {result.truncated ? ' (capped at sandbox row limit)' : ''}
        </span>
      </div>
      <div className="data-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              {result.columns.map((col, idx) => (
                <th key={`${col}-${idx}`}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.length === 0 ? (
              <tr>
                <td colSpan={result.columns.length} className="muted">
                  0 rows returned
                </td>
              </tr>
            ) : (
              result.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {result.columns.map((_, cIdx) => (
                    <td key={cIdx}>{renderSqlCell(row[cIdx] ?? null)}</td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export interface SqlLabWorkspaceProps {
  question: SqlQuestionDetail;
  onProgressUpdated: () => void;
}

export const SqlLabWorkspace: React.FC<SqlLabWorkspaceProps> = ({
  question,
  onProgressUpdated,
}) => {
  const [sql, setSql] = useState('');
  const [schemaOpen, setSchemaOpen] = useState(true);
  const [datasetInfo, setDatasetInfo] = useState<DatasetInspectorPayload | null>(null);
  const [expandedSamples, setExpandedSamples] = useState<Record<string, boolean>>({});
  const [hintsShown, setHintsShown] = useState(0);

  const [running, setRunning] = useState(false);
  const [grading, setGrading] = useState(false);
  const [runOutcome, setRunOutcome] = useState<SqlRunResponse | null>(null);
  const [gradeOutcome, setGradeOutcome] = useState<SqlGradeResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setSql('');
    setRunOutcome(null);
    setGradeOutcome(null);
    setErrorMsg(null);
    setHintsShown(0);
    setExpandedSamples({});

    let active = true;
    api
      .inspectDataset(question.dataset)
      .then((data) => {
        if (active) setDatasetInfo(data);
      })
      .catch(() => {
        if (active) setDatasetInfo(null);
      });
    return () => {
      active = false;
    };
  }, [question.id, question.dataset]);

  const handleRun = async (): Promise<void> => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await api.runSql(question.id, sql);
      setRunOutcome(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not run SQL.');
    } finally {
      setRunning(false);
    }
  };

  const handleGrade = async (revealSolution = false): Promise<void> => {
    setGrading(true);
    setErrorMsg(null);
    try {
      const res = await api.gradeSql(question.id, sql, revealSolution);
      setGradeOutcome(res);
      if (res.studentResult) {
        setRunOutcome({ ok: true, result: res.studentResult });
      }
      onProgressUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not grade SQL.');
    } finally {
      setGrading(false);
    }
  };

  return (
    <div className={`sql-lab-grid ${schemaOpen ? '' : 'schema-collapsed'}`}>
      {schemaOpen && (
        <aside className="card schema-pane" aria-label="Database Schema Inspector">
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div className="row-gap">
              <Database size={16} />
              <strong style={{ fontSize: 14 }}>{question.dataset}</strong>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setSchemaOpen(false)}
              title="Collapse schema inspector"
            >
              <PanelLeftClose size={15} />
            </button>
          </div>

          {!datasetInfo ? (
            <p className="muted">Loading dataset schema…</p>
          ) : (
            datasetInfo.tables.map((tbl) => {
              const showRows = Boolean(expandedSamples[tbl.name]);
              return (
                <div key={tbl.name} className="schema-table-card">
                  <div className="schema-table-head">
                    <span>{tbl.name}</span>
                    <span className="muted" style={{ fontWeight: 500, fontSize: 11.5 }}>
                      {tbl.totalRowCount} rows
                    </span>
                  </div>
                  <ul className="schema-cols">
                    {tbl.columns.map((col) => {
                      const fk = tbl.foreignKeys.find((f) => f.from === col.name);
                      return (
                        <li key={col.name}>
                          <span>
                            <code>{col.name}</code>{' '}
                            {col.primaryKey && <span className="chip chip-accent">PK</span>}{' '}
                            {fk && (
                              <span className="chip" title={`References ${fk.table}.${fk.to}`}>
                                FK→{fk.table}
                              </span>
                            )}
                          </span>
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            {col.type}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  <div style={{ padding: '6px 10px', borderTop: '1px solid var(--border)' }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ width: '100%', justifyContent: 'flex-start', padding: '3px 4px' }}
                      onClick={() =>
                        setExpandedSamples((prev) => ({ ...prev, [tbl.name]: !prev[tbl.name] }))
                      }
                    >
                      {showRows ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      Sample rows ({tbl.sampleRows.length})
                    </button>
                    {showRows && (
                      <div className="data-table-wrap" style={{ marginTop: 6 }}>
                        <table className="data-table" style={{ fontSize: 11.5 }}>
                          <thead>
                            <tr>
                              {tbl.columns.map((c) => (
                                <th key={c.name}>{c.name}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {tbl.sampleRows.map((row, idx) => (
                              <tr key={idx}>
                                {row.map((val, cIdx) => (
                                  <td key={cIdx}>{renderSqlCell(val)}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </aside>
      )}

      <div className="stack-md">
        <div className="card card-pad stack-md">
          <div className="row-between">
            <div className="chip-row">
              {!schemaOpen && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSchemaOpen(true)}
                >
                  <PanelLeftOpen size={14} /> Schema
                </button>
              )}
              <span className="chip chip-accent">{question.syllabus}</span>
              <span className="chip">{question.paper}</span>
              <span className={`chip ${question.difficulty === 'extension_5star' ? 'chip-extension' : ''}`}>
                {formatDifficultyLabel(question.difficulty)}
              </span>
              {question.status === 'draft' && <span className="chip chip-warn">Draft Preview</span>}
              {question.grading.order_matters && <span className="chip">Order checked</span>}
              {question.grading.check_column_names && <span className="chip">Column names checked</span>}
              {question.grading.has_verify_sql && <span className="chip">View / DML verified</span>}
            </div>
            <span className="q-id">{question.id}</span>
          </div>

          <MarkdownView content={question.prompt} />

          {question.hints && question.hints.length > 0 && (
            <div className="stack-sm">
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setHintsShown((n) => Math.min(question.hints?.length ?? 0, n + 1))
                  }
                  disabled={hintsShown >= question.hints.length}
                >
                  <Lightbulb size={14} />
                  {hintsShown === 0
                    ? 'Show Hint'
                    : hintsShown < question.hints.length
                      ? `Show Next Hint (${hintsShown}/${question.hints.length})`
                      : 'All Hints Shown'}
                </button>
              </div>
              {hintsShown > 0 && (
                <div className="banner banner-warn stack-sm">
                  {question.hints.slice(0, hintsShown).map((hint, idx) => (
                    <div key={idx}>
                      <strong>Hint {idx + 1}:</strong> {hint}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <SqlEditor value={sql} onChange={setSql} onRunShortcut={() => void handleRun()} />

          <div className="row-between">
            <span className="muted" style={{ fontSize: 12.5 }}>
              Shortcut: <code>Ctrl/Cmd + Enter</code> runs in an isolated in-memory SQLite sandbox.
            </span>
            <div className="row-gap">
              <button
                type="button"
                className="btn"
                onClick={() => void handleRun()}
                disabled={running || grading}
              >
                <Play size={14} /> {running ? 'Running…' : 'Run Query'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleGrade(false)}
                disabled={running || grading}
              >
                <Send size={14} /> {grading ? 'Grading…' : 'Submit & Grade'}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="banner banner-fail">
              <div className="banner-title">
                <AlertCircle size={16} /> {errorMsg}
              </div>
            </div>
          )}

          {gradeOutcome && (
            <div className={`banner ${gradeOutcome.correct ? 'banner-pass' : 'banner-fail'}`}>
              <div className="row-between">
                <div className="banner-title">
                  {gradeOutcome.correct ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
                  {gradeOutcome.correct ? 'Passed — Result Set Matches' : gradeOutcome.diagnostic.summary}
                </div>
                {!gradeOutcome.correct && !gradeOutcome.referenceSql && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleGrade(true)}
                  >
                    <Eye size={14} /> Reveal Model Solution
                  </button>
                )}
              </div>

              {gradeOutcome.diagnostic.details && (
                <p className="banner-detail" style={{ marginBottom: 0 }}>
                  {gradeOutcome.diagnostic.details}
                </p>
              )}

              {gradeOutcome.diagnostic.expectedRow && gradeOutcome.diagnostic.actualRow && (
                <div className="banner-detail" style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
                  <div>
                    Expected row #{(gradeOutcome.diagnostic.firstDiffRowIndex ?? 0) + 1}:{' '}
                    [{gradeOutcome.diagnostic.expectedRow.map((v) => (v === null ? 'NULL' : String(v))).join(', ')}]
                  </div>
                  <div>
                    Your row #{(gradeOutcome.diagnostic.firstDiffRowIndex ?? 0) + 1}:{' '}
                    [{gradeOutcome.diagnostic.actualRow.map((v) => (v === null ? 'NULL' : String(v))).join(', ')}]
                  </div>
                </div>
              )}

              {gradeOutcome.explanation && (
                <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                  <strong style={{ fontSize: 13 }}>Explanation</strong>
                  <MarkdownView content={gradeOutcome.explanation} />
                </div>
              )}

              {gradeOutcome.referenceSql && (
                <div style={{ marginTop: 10 }}>
                  <strong style={{ fontSize: 13 }}>Reference SQL</strong>
                  <pre className="trace-code-box" style={{ marginTop: 6 }}>
                    {gradeOutcome.referenceSql.trim()}
                  </pre>
                </div>
              )}
            </div>
          )}

          {runOutcome && !runOutcome.ok && (
            <div className="banner banner-fail">
              <div className="banner-title">
                <AlertCircle size={16} />
                {runOutcome.timedOut ? 'Sandbox Execution Timed Out' : 'SQLite Error'}
              </div>
              <p className="banner-detail" style={{ marginBottom: 0 }}>
                {runOutcome.error}
              </p>
            </div>
          )}

          {runOutcome?.ok && runOutcome.result && (
            <div>
              <h3 className="section-heading" style={{ fontSize: 15 }}>
                Query Result
              </h3>
              <ResultTable result={runOutcome.result} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
