import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Send, Workflow } from 'lucide-react';
import { extractPythonSnippetFromMarkdown } from '../../../shared/pythonSnippet.js';
import { formatDifficultyLabel } from '../../../shared/smartPractice.js';
import type { LearnerQuestionDetail, McqGradeResponse, McqOptionKey } from '../../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { useVisualizer } from './visualizer/VisualizerContext';

type McqQuestionDetail = Extract<LearnerQuestionDetail, { type: 'mcq' }>;

const OPTION_KEYS: McqOptionKey[] = ['A', 'B', 'C', 'D'];

export interface McqWorkspaceProps {
  question: McqQuestionDetail;
  onProgressUpdated: () => void;
}

export const McqWorkspace: React.FC<McqWorkspaceProps> = ({ question, onProgressUpdated }) => {
  const { openVisualizer } = useVisualizer();
  const runnablePython = useMemo(
    () => extractPythonSnippetFromMarkdown(question.prompt),
    [question.prompt],
  );
  const [selected, setSelected] = useState<McqOptionKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<McqGradeResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setSelected(null);
    setResult(null);
    setErrorMsg(null);
  }, [question.id]);

  const handleSubmit = async (): Promise<void> => {
    if (!selected) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await api.gradeMcq(question.id, selected);
      setResult(res);
      onProgressUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to grade MCQ.');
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
          <span className="chip">Multiple Choice</span>
          {question.status === 'draft' && <span className="chip chip-warn">Draft Preview</span>}
        </div>
        <span className="q-id">{question.id}</span>
      </div>

      <MarkdownView content={question.prompt} />

      <div className="mcq-options" role="radiogroup" aria-label="Answer options">
        {OPTION_KEYS.map((key) => {
          let cls = 'mcq-option';
          if (result) {
            if (key === result.correctOption) cls += ' correct';
            else if (key === result.selectedOption && !result.correct) cls += ' wrong';
          } else if (selected === key) {
            cls += ' selected';
          }

          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={selected === key}
              className={cls}
              onClick={() => {
                setSelected(key);
                if (result) setResult(null);
              }}
            >
              <span className="mcq-letter">{key}</span>
              <div style={{ flex: 1 }}>
                <MarkdownView content={question.options[key]} />
                {result?.distractorNotes?.[key] && (
                  <div className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
                    <MarkdownView content={`**Distractor note:** ${result.distractorNotes[key]}`} />
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <div className="row-between">
        <span className="muted">Select one option and check your reasoning.</span>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!selected || submitting}
          onClick={() => void handleSubmit()}
        >
          <Send size={14} /> {submitting ? 'Checking…' : 'Check Answer'}
        </button>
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
                ? `Correct — Option ${result.correctOption}`
                : `Not quite — Correct answer is Option ${result.correctOption}`}
            </div>
            {runnablePython && (
              <button
                type="button"
                className="btn btn-sm viz-launch-btn"
                onClick={() =>
                  openVisualizer({
                    title: `${question.id} · Python Snippet`,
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
