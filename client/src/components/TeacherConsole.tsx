import React, { useEffect, useState } from 'react';
import { Download, Eye, Users } from 'lucide-react';
import type { ClassRecord, TeacherStudentRow } from '../../../shared/types';
import { api } from '../api/client';

export interface TeacherConsoleProps {
  includeDrafts: boolean;
  onToggleDrafts: (next: boolean) => void;
}

export const TeacherConsole: React.FC<TeacherConsoleProps> = ({
  includeDrafts,
  onToggleDrafts,
}) => {
  const [selectedClass, setSelectedClass] = useState('');
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [moduleCodes, setModuleCodes] = useState<string[]>([]);
  const [totalVerified, setTotalVerified] = useState(0);
  const [students, setStudents] = useState<TeacherStudentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getTeacherProgress(selectedClass || undefined)
      .then((res) => {
        if (!active) return;
        setClasses(res.classes);
        setModuleCodes(res.moduleCodes);
        setTotalVerified(res.totalVerifiedQuestions);
        setStudents(res.students);
        setError(null);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load class progress.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedClass]);

  const exportUrl = selectedClass
    ? `/api/analytics/teacher/export.csv?classCode=${encodeURIComponent(selectedClass)}`
    : '/api/analytics/teacher/export.csv';

  return (
    <div className="stack-md">
      <div className="card card-pad row-between">
        <div>
          <h2 className="section-heading" style={{ marginBottom: 4 }}>
            Teacher Progress Overview
          </h2>
          <p className="muted" style={{ margin: 0 }}>
            Track student coverage across compulsory (C-A–C-E) and elective (E-2A–E-2C) modules, preview draft items, or export grades to CSV.
          </p>
        </div>

        <div className="row-gap">
          <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={includeDrafts}
              onChange={(e) => onToggleDrafts(e.target.checked)}
            />
            <Eye size={14} /> Preview Draft Questions
          </label>

          <select
            className="select"
            style={{ width: 170 }}
            aria-label="Filter by class"
            value={selectedClass}
            onChange={(e) => setSelectedClass(e.target.value)}
          >
            <option value="">All Classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.code}>
                {c.code} — {c.name}
              </option>
            ))}
          </select>

          <a className="btn btn-primary btn-sm" href={exportUrl} download>
            <Download size={14} /> Export CSV
          </a>
        </div>
      </div>

      {error && <div className="banner banner-fail">{error}</div>}

      <div className="card card-pad stack-sm">
        <div className="row-between">
          <div className="row-gap">
            <Users size={16} />
            <strong>{students.length} Student(s)</strong>
            <span className="muted">· {totalVerified} verified question(s) in active bank</span>
          </div>
        </div>

        {loading ? (
          <p className="muted">Loading student analytics…</p>
        ) : students.length === 0 ? (
          <p className="muted">
            No students registered in this class filter yet. Students can self-register on the sign-in screen.
          </p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Class</th>
                  <th>Attempts</th>
                  <th>Mastered</th>
                  <th>Avg Score</th>
                  {moduleCodes.map((m) => (
                    <th key={m}>{m}</th>
                  ))}
                  <th>Last Active</th>
                </tr>
              </thead>
              <tbody>
                {students.map((s) => (
                  <tr key={s.userId}>
                    <td>
                      <strong>{s.displayName}</strong>{' '}
                      <span className="muted" style={{ fontSize: 12 }}>
                        ({s.username})
                      </span>
                    </td>
                    <td>{s.classCode ?? <span className="muted">—</span>}</td>
                    <td>{s.totalAttempts}</td>
                    <td>
                      {s.distinctMastered} / {totalVerified}
                    </td>
                    <td>{s.averageScorePercent}%</td>
                    {moduleCodes.map((m) => (
                      <td key={m}>{s.moduleMastery[m] ?? 0}%</td>
                    ))}
                    <td className="muted" style={{ fontSize: 12 }}>
                      {s.lastActiveAt ? s.lastActiveAt.replace('T', ' ').slice(0, 16) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
