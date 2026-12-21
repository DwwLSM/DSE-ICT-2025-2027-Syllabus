import React, { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, ClipboardCheck, Eye } from 'lucide-react';
import { formatDifficultyLabel } from '../../../shared/smartPractice.js';
import type {
  LearnerQuestionDetail,
  StructuredRevealResponse,
  StructuredSelfCheckResponse,
} from '../../../shared/types';
import { api } from '../api/client';
import { MarkdownView } from './MarkdownView';

type StructuredDetail = Extract<LearnerQuestionDetail, { type: 'short_structured' }>;

export interface StructuredSelfCheckProps {
  question: StructuredDetail;
  onProgressUpdated: () => void;
}

export const StructuredSelfCheck: React.FC<StructuredSelfCheckProps> = ({
  question,
  onProgressUpdated,
}) => {
  const [answerText, setAnswerText] = useState('');
  const [previewMode, setPreviewMode] = useState(false);
  const [revealed, setRevealed] = useState<StructuredRevealResponse | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [reflection, setReflection] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedOutcome, setSavedOutcome] = useState<StructuredSelfCheckResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setAnswerText('');
    setPreviewMode(false);
    setRevealed(null);
    setChecked(new Set());
    setReflection('');
    setSavedOutcome(null);
    setErrorMsg(null);
  }, [question.id]);

  const handleReveal = async (): Promise<void> => {
    setErrorMsg(null);
    try {
      const data = await api.revealStructured(question.id);
      setRevealed(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load marking scheme.');
    }
  };

  const toggleIndex = (idx: number): void => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const liveMarks = revealed
    ? revealed.marking_scheme.reduce((sum, item, idx) => (checked.has(idx) ? sum + item.marks : sum), 0)
    : 0;

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await api.saveStructuredSelfCheck({
        questionId: question.id,
        answerText,
        checkedIndices: Array.from(checked).sort((a, b) => a - b),
        reflection,
      });
      setSavedOutcome(res);
      onProgressUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save self-assessment.');
    } finally {
      setSaving(false);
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
          <span className="chip">Structured ({question.marks} marks)</span>
          {question.status === 'draft' && <span className="chip chip-warn">Draft Preview</span>}
        </div>
        <span className="q-id">{question.id}</span>
      </div>

      <MarkdownView content={question.prompt} />

      <div className="stack-sm">
        <div className="row-between">
          <label className="field-label" htmlFor="structured-composer" style={{ marginBottom: 0 }}>
            Your Written Response (Markdown supported)
          </label>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setPreviewMode((p) => !p)}
          >
            {previewMode ? 'Edit Markdown' : 'Preview Formatted'}
          </button>
        </div>

        {previewMode ? (
          <div className="banner" style={{ minHeight: 140 }}>
            {answerText.trim() ? (
              <MarkdownView content={answerText} />
            ) : (
              <span className="muted">Nothing drafted yet.</span>
            )}
          </div>
        ) : (
          <textarea
            id="structured-composer"
            className="textarea"
            rows={6}
            placeholder="Draft your concise HKDSE exam response here before revealing the marking scheme…"
            value={answerText}
            onChange={(e) => setAnswerText(e.target.value)}
          />
        )}
      </div>

      {!revealed && (
        <div className="row-between">
          <span className="muted">Draft your response first, then self-mark point by point.</span>
          <button type="button" className="btn btn-primary" onClick={() => void handleReveal()}>
            <Eye size={15} /> Reveal Marking Scheme &amp; Sample Answer
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="banner banner-fail">
          <div className="banner-title">
            <AlertCircle size={16} /> {errorMsg}
          </div>
        </div>
      )}

      {revealed && (
        <div className="stack-md" style={{ borderTop: '1px solid var(--border)', paddingTop: 18 }}>
          <div>
            <div className="row-between">
              <h3 className="section-heading" style={{ marginBottom: 4 }}>
                Official Marking Scheme Checklist
              </h3>
              <span className="chip chip-accent">
                Self-Awarded: {Math.min(revealed.marks, liveMarks)} / {revealed.marks} marks
              </span>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Tick each marking point that your response clearly covered.
            </p>

            <div className="scheme-list">
              {revealed.marking_scheme.map((item, idx) => {
                const isChecked = checked.has(idx);
                return (
                  <label key={idx} className={`scheme-item ${isChecked ? 'checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleIndex(idx)}
                      style={{ marginTop: 4 }}
                    />
                    <div style={{ flex: 1 }}>
                      <MarkdownView content={item.point} />
                    </div>
                    <span className="chip">
                      +{item.marks} {item.marks === 1 ? 'mark' : 'marks'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="banner">
            <strong style={{ display: 'block', marginBottom: 6 }}>Sample High-Scoring Answer</strong>
            <MarkdownView content={revealed.sample_answer} />
          </div>

          {revealed.common_pitfalls && revealed.common_pitfalls.length > 0 && (
            <div className="banner banner-warn">
              <div className="banner-title" style={{ marginBottom: 6 }}>
                <AlertTriangle size={16} /> Common Exam Pitfalls
              </div>
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {revealed.common_pitfalls.map((pitfall, idx) => (
                  <li key={idx} style={{ color: 'var(--ink-secondary)', marginBottom: 4 }}>
                    <MarkdownView content={pitfall} />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <label className="field-label" htmlFor="structured-reflection">
              Quick Study Note / Takeaway (optional)
            </label>
            <input
              id="structured-reflection"
              className="input"
              placeholder="e.g., Remember to name exact cookie attributes instead of saying 'encrypt cookie'."
              value={reflection}
              onChange={(e) => setReflection(e.target.value)}
            />
          </div>

          <div className="row-between">
            <span className="muted">
              Saved self-assessments count toward your syllabus mastery tracker.
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              <ClipboardCheck size={15} /> {saving ? 'Saving…' : 'Save Self-Assessment'}
            </button>
          </div>

          {savedOutcome && (
            <div className="banner banner-pass">
              <div className="banner-title">
                <CheckCircle2 size={16} />
                Recorded {savedOutcome.awardedMarks} / {savedOutcome.maxMarks} marks to your study log.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
