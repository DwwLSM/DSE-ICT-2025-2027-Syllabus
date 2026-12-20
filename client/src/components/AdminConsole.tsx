import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  Plus,
  RefreshCw,
  Shield,
} from 'lucide-react';
import type {
  AuthUser,
  ClassRecord,
  ContentStatusResponse,
  PlanTier,
  UserRole,
} from '../../../shared/types';
import { api, ApiError } from '../api/client';

export interface AdminConsoleProps {
  onContentSynced: () => void;
}

export const AdminConsole: React.FC<AdminConsoleProps> = ({ onContentSynced }) => {
  const [status, setStatus] = useState<ContentStatusResponse | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{ ok: boolean; text: string; details: string[] } | null>(
    null,
  );

  const [users, setUsers] = useState<Array<AuthUser & { createdAt: string }>>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [newClassCode, setNewClassCode] = useState('');
  const [newClassName, setNewClassName] = useState('');
  const [adminError, setAdminError] = useState<string | null>(null);

  const refreshAll = async (): Promise<void> => {
    try {
      const [contentSt, userData] = await Promise.all([
        api.getContentStatus(),
        api.listAdminUsers(),
      ]);
      setStatus(contentSt);
      setUsers(userData.users);
      setClasses(userData.classes);
      setAdminError(null);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Failed to load admin console.');
    }
  };

  useEffect(() => {
    void refreshAll();
  }, []);

  const handleSync = async (): Promise<void> => {
    setSyncing(true);
    setSyncMessage(null);
    try {
      const res = await api.triggerContentSync();
      setStatus(res.status);
      setSyncMessage({
        ok: true,
        text: 'Content synchronized and validated atomically.',
        details: res.diagnostics,
      });
      onContentSynced();
    } catch (err) {
      if (err instanceof ApiError && err.payload && typeof err.payload === 'object') {
        const p = err.payload as {
          error?: string;
          diagnostics?: string[];
          status?: ContentStatusResponse;
        };
        if (p.status) setStatus(p.status);
        setSyncMessage({
          ok: false,
          text: p.error ?? err.message,
          details: p.diagnostics ?? [],
        });
      } else {
        setSyncMessage({
          ok: false,
          text: err instanceof Error ? err.message : 'Content sync failed.',
          details: [],
        });
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateClass = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setAdminError(null);
    try {
      await api.createClass({
        code: newClassCode,
        name: newClassName,
        academicYear: '2026-2027',
      });
      setNewClassCode('');
      setNewClassName('');
      await refreshAll();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Could not create class.');
    }
  };

  const handleUserChange = async (
    userId: number,
    role: UserRole,
    classId: number | null,
    planTier: PlanTier,
    isAdFree: boolean,
  ): Promise<void> => {
    setAdminError(null);
    try {
      await api.updateUserRoleAndClass(userId, { role, classId, planTier, isAdFree });
      await refreshAll();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Could not update user.');
    }
  };

  return (
    <div className="stack-md">
      {adminError && (
        <div className="banner banner-fail">
          <div className="banner-title">
            <AlertCircle size={16} /> {adminError}
          </div>
        </div>
      )}

      {/* Content Sync Card */}
      <section className="card card-pad stack-md">
        <div className="row-between">
          <div>
            <h2 className="section-heading" style={{ marginBottom: 4 }}>
              Question Bank Content Sync
            </h2>
            <p className="muted" style={{ margin: 0 }}>
              Atomically download, schema-validate, and SQLite-verify the private question bank before swapping live content.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={syncing}
            onClick={() => void handleSync()}
          >
            <RefreshCw size={15} />
            {syncing
              ? 'Validating & Syncing…'
              : status?.sourceType === 'github'
                ? 'Sync Content from GitHub'
                : 'Reload Local Content'}
          </button>
        </div>

        {status && (
          <div className="kpi-grid" style={{ marginBottom: 0 }}>
            <div className="card kpi-card">
              <div className="kpi-label">Active Source</div>
              <div className="kpi-value" style={{ fontSize: 18 }}>
                {status.sourceType.toUpperCase()}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {status.repo ? `${status.repo}@${status.ref ?? 'main'}` : 'Local content directory'}
              </div>
            </div>
            <div className="card kpi-card">
              <div className="kpi-label">Active Commit / Tag</div>
              <div className="kpi-value" style={{ fontSize: 18, fontFamily: 'var(--font-mono)' }}>
                <GitBranch size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                {status.activeCommitSha ? status.activeCommitSha.slice(0, 10) : 'local'}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                Loaded {status.loadedAt.replace('T', ' ').slice(0, 19)} UTC
              </div>
            </div>
            <div className="card kpi-card">
              <div className="kpi-label">Questions Loaded</div>
              <div className="kpi-value" style={{ fontSize: 22 }}>
                {status.verifiedQuestions}{' '}
                <span className="muted" style={{ fontSize: 13 }}>
                  verified · {status.draftQuestions} draft
                </span>
              </div>
            </div>
            <div className="card kpi-card">
              <div className="kpi-label">SQL Datasets</div>
              <div className="kpi-value" style={{ fontSize: 18 }}>
                {status.datasets.length}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {status.datasets.join(', ') || 'None'}
              </div>
            </div>
          </div>
        )}

        {syncMessage && (
          <div className={`banner ${syncMessage.ok ? 'banner-pass' : 'banner-fail'}`}>
            <div className="banner-title">
              {syncMessage.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              {syncMessage.text}
            </div>
            {syncMessage.details.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: 13 }}>
                {syncMessage.details.map((d, i) => (
                  <li key={i} style={{ color: 'var(--ink-secondary)' }}>
                    {d}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {status?.lastError && !syncMessage && (
          <div className="banner banner-warn">
            <div className="banner-title">
              <AlertCircle size={16} /> Last Sync Warning: {status.lastError}
            </div>
            {status.lastDiagnostics.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: 20, fontSize: 13 }}>
                {status.lastDiagnostics.map((d, i) => (
                  <li key={i} style={{ color: 'var(--ink-secondary)' }}>
                    {d}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {status && status.history.length > 0 && (
          <div className="stack-sm">
            <strong style={{ fontSize: 13.5 }}>Sync Audit History</strong>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Time (UTC)</th>
                    <th>Source</th>
                    <th>Commit / Ref</th>
                    <th>Status</th>
                    <th>Questions</th>
                    <th>Triggered By</th>
                  </tr>
                </thead>
                <tbody>
                  {status.history.map((h) => (
                    <tr key={h.id}>
                      <td className="muted">{h.createdAt.replace('T', ' ').slice(0, 19)}</td>
                      <td>{h.repo ? `${h.sourceType}:${h.repo}` : h.sourceType}</td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                        {h.commitSha ? h.commitSha.slice(0, 10) : h.ref ?? 'local'}
                      </td>
                      <td>
                        <span className={`chip ${h.status === 'ok' ? 'chip-pass' : 'chip-fail'}`}>
                          {h.status}
                        </span>
                      </td>
                      <td>{h.questionCount}</td>
                      <td className="muted">{h.triggeredByUsername ?? 'boot'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Class Management */}
      <section className="card card-pad stack-md">
        <h2 className="section-heading" style={{ marginBottom: 0 }}>
          Classes &amp; Cohorts
        </h2>
        <form onSubmit={(e) => void handleCreateClass(e)} className="row-gap">
          <input
            className="input"
            style={{ width: 140 }}
            placeholder="Code (e.g. 5A)"
            value={newClassCode}
            onChange={(e) => setNewClassCode(e.target.value)}
            required
          />
          <input
            className="input"
            style={{ width: 260 }}
            placeholder="Class Name (e.g. Form 5A ICT)"
            value={newClassName}
            onChange={(e) => setNewClassName(e.target.value)}
            required
          />
          <button type="submit" className="btn btn-primary btn-sm">
            <Plus size={14} /> Add Class
          </button>
        </form>
        {classes.length > 0 && (
          <div className="chip-row">
            {classes.map((c) => (
              <span key={c.id} className="chip">
                <strong>{c.code}</strong> · {c.name} ({c.studentCount} students)
              </span>
            ))}
          </div>
        )}
      </section>

      {/* User & Role Management */}
      <section className="card card-pad stack-md">
        <div className="row-gap">
          <Shield size={16} />
          <h2 className="section-heading" style={{ marginBottom: 0 }}>
            Users &amp; Roles
          </h2>
        </div>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Username</th>
                <th>Display Name</th>
                <th>Provider</th>
                <th>Role</th>
                <th>Class</th>
                <th>Plan / Ads</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{u.username}</td>
                  <td>
                    {u.displayName}
                    {u.email && (
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {u.email}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="chip">{u.authProvider}</span>
                  </td>
                  <td>
                    <select
                      className="select"
                      style={{ width: 120, padding: '5px 8px' }}
                      aria-label={`Role for ${u.username}`}
                      value={u.role}
                      onChange={(e) =>
                        void handleUserChange(
                          u.id,
                          e.target.value as UserRole,
                          u.classId,
                          u.planTier,
                          u.isAdFree,
                        )
                      }
                    >
                      <option value="student">student</option>
                      <option value="teacher">teacher</option>
                      <option value="admin">admin</option>
                    </select>
                  </td>
                  <td>
                    <select
                      className="select"
                      style={{ width: 140, padding: '5px 8px' }}
                      aria-label={`Class for ${u.username}`}
                      value={u.classId ?? ''}
                      onChange={(e) =>
                        void handleUserChange(
                          u.id,
                          u.role,
                          e.target.value ? Number(e.target.value) : null,
                          u.planTier,
                          u.isAdFree,
                        )
                      }
                    >
                      <option value="">Unassigned</option>
                      {classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      className="select"
                      style={{ width: 165, padding: '5px 8px' }}
                      aria-label={`Plan for ${u.username}`}
                      value={u.planTier}
                      onChange={(e) => {
                        const nextPlan = e.target.value as PlanTier;
                        void handleUserChange(
                          u.id,
                          u.role,
                          u.classId,
                          nextPlan,
                          nextPlan !== 'free',
                        );
                      }}
                    >
                      <option value="free">Free (Side-rail ads)</option>
                      <option value="supporter">Supporter (Ad-Free)</option>
                      <option value="school_licensed">School (Ad-Free)</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
