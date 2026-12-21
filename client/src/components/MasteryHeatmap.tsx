import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Award, CheckCircle2, Compass, Download, RotateCcw, Star, Upload } from 'lucide-react';
import type { MasteryOverviewResponse } from '../../../shared/types';
import { api } from '../api/client';

export interface MasteryHeatmapProps {
  onSelectTopic: (topicCode: string) => void;
  onProgressMutated?: () => void;
}

export const MasteryHeatmap: React.FC<MasteryHeatmapProps> = ({
  onSelectTopic,
  onProgressMutated,
}) => {
  const [data, setData] = useState<MasteryOverviewResponse | null>(null);
  const [includeExtension, setIncludeExtension] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadMastery = useCallback(async () => {
    try {
      const res = await api.getMasteryOverview(includeExtension);
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load mastery data.');
    }
  }, [includeExtension]);

  useEffect(() => {
    void loadMastery();
  }, [loadMastery]);

  const handleExport = (): void => {
    if (!api.exportLocalProgress) return;
    const json = api.exportLocalProgress();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hkdse-ict-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice('Exported local study progress backup.');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !api.importLocalProgress) return;
    try {
      const text = await file.text();
      const res = api.importLocalProgress(text);
      setNotice(`Imported ${res.importedAttempts} attempt record(s) from backup.`);
      await loadMastery();
      onProgressMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import progress file.');
    }
  };

  const handleReset = async (): Promise<void> => {
    if (!api.resetLocalProgress) return;
    if (!window.confirm('Clear all locally saved attempts and mastery progress in this browser?')) {
      return;
    }
    api.resetLocalProgress();
    setNotice('Local study progress has been reset.');
    await loadMastery();
    onProgressMutated?.();
  };

  if (error) {
    return <div className="banner banner-fail">{error}</div>;
  }

  if (!data) {
    return <div className="card card-pad muted">Loading syllabus mastery overview…</div>;
  }

  const topicMap = new Map(data.topics.map((t) => [t.topicCode, t]));

  return (
    <div className="stack-md">
      {api.capabilities.supportsLocalProgressTools && (
        <div className="card card-pad row-between">
          <div>
            <strong style={{ fontSize: 14 }}>Browser-Local Study Log</strong>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 13 }}>
              Your progress is saved privately in this browser&apos;s <code>localStorage</code>.
              Export a JSON backup anytime to transfer devices.
            </p>
          </div>
          <div className="row-gap">
            <button type="button" className="btn btn-sm" onClick={handleExport}>
              <Download size={14} /> Export JSON
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} /> Import JSON
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => void handleImportFile(e)}
            />
            <button type="button" className="btn btn-sm" onClick={() => void handleReset()}>
              <RotateCcw size={14} /> Reset
            </button>
          </div>
        </div>
      )}

      {notice && <div className="banner banner-pass">{notice}</div>}

      {(data.summary.extensionQuestionCount ?? 0) > 0 && (
        <div className="card card-pad row-between">
          <div>
            <strong style={{ fontSize: 14 }}>
              {includeExtension ? 'Core + 5** Extension Mastery' : 'Core HKDSE Syllabus Mastery'}
            </strong>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 13 }}>
              {includeExtension
                ? `Tracking all ${data.summary.totalQuestions} verified questions including ${data.summary.extensionQuestionCount} optional 5** Extension stretch items.`
                : `Tracking the ${data.summary.totalQuestions} core syllabus questions. Enable 5** Extension to include ${data.summary.extensionQuestionCount} optional stretch items.`}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={includeExtension}
            className={`ext-toggle-btn ${includeExtension ? 'active' : ''}`}
            onClick={() => setIncludeExtension((v) => !v)}
          >
            <Star size={12} />
            <span>5** Extension (+{data.summary.extensionQuestionCount})</span>
            <span className="ext-toggle-state">{includeExtension ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      )}

      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">Verified Bank Coverage</div>
          <div className="kpi-value">{data.summary.totalQuestions}</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Questions Attempted</div>
          <div className="kpi-value">{data.summary.attemptedQuestions}</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Questions Mastered</div>
          <div className="kpi-value" style={{ color: 'var(--pass)' }}>
            {data.summary.masteredQuestions}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Overall Syllabus Mastery</div>
          <div className="kpi-value">{data.summary.overallMasteryPercent}%</div>
        </div>
      </div>

      {data.syllabus.parts.map((part) => (
        <section key={part.code} className="card card-pad stack-md">
          <div className="row-between">
            <div>
              <h2 className="section-heading" style={{ marginBottom: 2 }}>
                {part.code}: {part.name}
              </h2>
              <p className="muted" style={{ margin: 0 }}>
                {part.description}
              </p>
            </div>
            <span className="chip chip-accent">{part.modules.length} modules</span>
          </div>

          {part.modules.map((mod) => (
            <div key={mod.code} className="stack-sm">
              <div className="row-gap">
                <Compass size={15} />
                <strong style={{ fontSize: 14.5 }}>
                  {mod.code} — {mod.name}
                </strong>
              </div>
              <div className="heatmap-grid">
                {mod.topics.map((topic) => {
                  const metric = topicMap.get(topic.code);
                  const total = metric?.totalQuestions ?? 0;
                  const mastered = metric?.masteredQuestions ?? 0;
                  const pct = total > 0 ? Math.round((mastered / total) * 100) : 0;

                  return (
                    <button
                      key={topic.code}
                      type="button"
                      className="heat-tile"
                      onClick={() => onSelectTopic(topic.code)}
                      title={`Practice ${topic.code}: ${topic.name}`}
                    >
                      <div className="row-between" style={{ marginBottom: 4 }}>
                        <span className="q-id">{topic.code}</span>
                        {total > 0 && pct === 100 ? (
                          <span className="chip chip-pass">
                            <CheckCircle2 size={11} /> 100%
                          </span>
                        ) : total > 0 ? (
                          <span className="chip">
                            <Award size={11} /> {mastered}/{total}
                          </span>
                        ) : (
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            No items yet
                          </span>
                        )}
                      </div>
                      <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 4 }}>
                        {topic.name}
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {topic.summary}
                      </div>
                      <div className="heat-bar-track">
                        <div
                          className={`heat-bar-fill ${pct === 100 && total > 0 ? 'full' : ''}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
};
