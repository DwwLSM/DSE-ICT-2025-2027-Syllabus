import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Lightbulb, Send, Workflow, XCircle } from 'lucide-react';
import { formatBlankBadge, splitBlankPlaceholders } from '../../../shared/fillBlankHelpers.js';
import { reconstructFillBlankPython } from '../../../shared/pythonSnippet.js';
import { formatDifficultyLabel } from '../../../shared/smartPractice.js';
import type { FillBlankGradeResponse, LearnerQuestionDetail } from '../../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';
import { useVisualizer } from './visualizer/VisualizerContext';

type FillBlankDetail = Extract<LearnerQuestionDetail, { type: 'fill_in_the_blank' }>;

export interface FillInBlankWorkspaceProps {
  question: FillBlankDetail;
  onProgressUpdated: () => void;
}

export const FillInBlankWorkspace: React.FC<FillInBlankWorkspaceProps> = ({
  question,
  onProgressUpdated,
}) => {
  const { openVisualizer } = useVisualizer();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [revealedHints, setRevealedHints] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<FillBlankGradeResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    const initial: Record<string, string> = {};
    for (const b of question.blanks) {
      initial[b.id] = '';
    }
    setAnswers(initial);
    setRevealedHints(new Set());
    setResult(null);
    setErrorMsg(null);
  }, [question.id, question.blanks]);

  const resultById = useMemo(() => {
    const map = new Map<string, FillBlankGradeResponse['blankResults'][number]>();
    if (result) {
      for (const item of result.blankResults) {
        map.set(item.id, item);
      }
    }
    return map;
  }, [result]);

  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    question.blanks.forEach((b, idx) => map.set(b.id, idx));
    return map;
  }, [question.blanks]);

  const focusBlank = useCallback(
    (blankId: string): void => {
      const idx = indexById.get(blankId);
      if (idx !== undefined) {
        inputRefs.current[idx]?.focus();
      }
    },
    [indexById],
  );

  const handleAnswerChange = (blankId: string, val: string): void => {
    setAnswers((prev) => ({ ...prev, [blankId]: val }));
    if (result) setResult(null);
  };

  const handleSubmit = async (): Promise<void> => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await api.gradeFillBlank(question.id, answers);
      setResult(res);
      onProgressUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to grade blanks.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, idx: number): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (idx < question.blanks.length - 1) {
        inputRefs.current[idx + 1]?.focus();
      } else {
        void handleSubmit();
      }
    }
  };

  const toggleHint = (blankId: string): void => {
    setRevealedHints((prev) => {
      const next = new Set(prev);
      if (next.has(blankId)) next.delete(blankId);
      else next.add(blankId);
      return next;
    });
  };

  const renderSegmentedText = useCallback(
    (text: string): React.ReactNode => {
      const segments = splitBlankPlaceholders(text, question.blanks);
      return segments.map((seg, idx) => {
        if (seg.kind === 'text') {
          return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
        }
        const val = (answers[seg.blankId] ?? '').trim();
        const graded = resultById.get(seg.blankId);
        let pillClass = 'fitb-code-pill';
        if (graded) {
          pillClass += graded.matched ? ' pass' : ' fail';
        } else if (val) {
          pillClass += ' filled';
        }

        return (
          <button
            key={idx}
            type="button"
            className={pillClass}
            title={`Jump to Blank ${seg.badge}`}
            onClick={() => focusBlank(seg.blankId)}
          >
            {val ? `${seg.badge} ${val}` : `___${seg.badge}___`}
          </button>
        );
      });
    },
    [question.blanks, answers, resultById, focusBlank],
  );

  const runnablePython = useMemo(
    () =>
      result
        ? reconstructFillBlankPython(question.code, question.prompt, result.blankResults)
        : null,
    [question.code, question.prompt, result],
  );

  const isExtension = question.difficulty === 'extension_5star';

  return (
    <div className="card card-pad stack-md">
      <div className="row-between">
        <div className="chip-row">
          <span className="chip chip-accent">{question.syllabus}</span>
          <span className="chip">{question.paper}</span>
          <span className={`chip ${isExtension ? 'chip-extension' : ''}`}>
            {formatDifficultyLabel(question.difficulty)}
          </span>
          <span className="chip">Fill-in-the-Blank ({question.blanks.length})</span>
          {question.status === 'draft' && <span className="chip chip-warn">Draft Preview</span>}
        </div>
        <span className="q-id">{question.id}</span>
      </div>

      <MarkdownView content={question.prompt} renderTextSegment={renderSegmentedText} />

      {question.code && (
        <div className="stack-xs">
          <strong style={{ fontSize: 13 }}>Code / Template</strong>
          <pre className="trace-code-box fitb-code-box">
            <code>{renderSegmentedText(question.code.trimEnd())}</code>
          </pre>
        </div>
      )}

      <div className="stack-sm">
        <strong style={{ fontSize: 13.5 }}>Fill in Each Blank</strong>
        <div className="fitb-inputs-grid">
          {question.blanks.map((blank, idx) => {
            const badge = formatBlankBadge(blank.id);
            const graded = resultById.get(blank.id);
            const showHint = revealedHints.has(blank.id);
            let inputClass = 'input fitb-input';
            if (graded) {
              inputClass += graded.matched ? ' trace-cell-pass' : ' trace-cell-fail';
            }

            return (
              <div key={blank.id} className="fitb-row">
                <div className="row-between">
                  <label
                    className="field-label"
                    htmlFor={`fitb-${question.id}-${idx}`}
                    style={{ marginBottom: 0 }}
                  >
                    <span className="fitb-num-badge">{badge}</span>{' '}
                    {blank.label ?? 'Answer'}
                    {blank.case_sensitive && (
                      <span
                        className="muted"
                        style={{ fontWeight: 500, fontSize: 11.5, marginLeft: 6 }}
                      >
                        (case-sensitive)
                      </span>
                    )}
                  </label>

                  {blank.hint && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => toggleHint(blank.id)}
                    >
                      <Lightbulb size={13} /> {showHint ? 'Hide hint' : 'Hint'}
                    </button>
                  )}
                </div>

                <div className="fitb-input-wrap">
                  <input
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    id={`fitb-${question.id}-${idx}`}
                    type="text"
                    className={inputClass}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    placeholder={`Enter answer for ${badge}…`}
                    value={answers[blank.id] ?? ''}
                    onChange={(e) => handleAnswerChange(blank.id, e.target.value)}
                    onKeyDown={(e) => handleKeyDown(e, idx)}
                  />
                  {graded && (
                    <span
                      className="fitb-status-icon"
                      aria-label={graded.matched ? 'Correct' : 'Incorrect'}
                    >
                      {graded.matched ? (
                        <CheckCircle2 size={18} style={{ color: 'var(--pass)' }} />
                      ) : (
                        <XCircle size={18} style={{ color: 'var(--fail)' }} />
                      )}
                    </span>
                  )}
                </div>

                {showHint && blank.hint && (
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    Hint: {blank.hint}
                  </div>
                )}

                {graded && !graded.matched && (
                  <div className="fitb-accepted-line">
                    Accepted:{' '}
                    {graded.acceptedAnswers.map((ans, aIdx) => (
                      <React.Fragment key={aIdx}>
                        {aIdx > 0 && ' / '}
                        <code>{ans}</code>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="row-between">
        <span className="muted" style={{ fontSize: 12.5 }}>
          Press <code>Tab</code> or <code>Enter</code> to move through blanks and submit.
        </span>
        <button
          type="button"
          className="btn btn-primary"
          disabled={submitting}
          onClick={() => void handleSubmit()}
        >
          <Send size={14} /> {submitting ? 'Checking…' : 'Check Answers'}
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
                ? `All ${result.maxScore} blank(s) matched accurately`
                : `${result.score} / ${result.maxScore} blank(s) matched — review highlighted fields above`}
            </div>
            {runnablePython && (
              <button
                type="button"
                className="btn btn-sm viz-launch-btn"
                onClick={() =>
                  openVisualizer({
                    title: `${question.id} · Completed Python Code`,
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
