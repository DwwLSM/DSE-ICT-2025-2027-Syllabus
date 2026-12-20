import React from 'react';
import { ArrowLeft, Cookie, Database, ShieldCheck } from 'lucide-react';
import type { PublicClientConfig } from '../../../shared/types';

export interface PrivacyPageProps {
  publicConfig: PublicClientConfig | null;
  staticMode?: boolean;
  onBack: () => void;
}

export const PrivacyPage: React.FC<PrivacyPageProps> = ({
  publicConfig,
  staticMode = false,
  onBack,
}) => {
  const adsEnabled = Boolean(publicConfig?.ads.enabled && publicConfig?.ads.provider !== 'none');
  const googleEnabled = Boolean(publicConfig?.auth.googleEnabled && publicConfig?.auth.googleConfigured);

  return (
    <main className="studio-page" style={{ maxWidth: 820 }}>
      <div className="stack-md">
        <div>
          <button type="button" className="btn btn-sm" onClick={onBack}>
            <ArrowLeft size={14} /> Back to Studio
          </button>
        </div>

        <article className="card card-pad stack-md">
          <div>
            <span className="chip chip-accent">About &amp; Data Stewardship</span>
            <h1 style={{ margin: '10px 0 4px', fontSize: 24, letterSpacing: '-0.02em' }}>
              About, Privacy Policy &amp; Cookie Notice
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              HKDSE ICT (2025–2027) Interactive Learning &amp; SQL Practice Platform
            </p>
          </div>

          <section className="stack-sm">
            <h2 className="section-heading" style={{ marginBottom: 0 }}>
              About This Educational Platform
            </h2>
            <p className="muted" style={{ color: 'var(--ink-secondary)', margin: 0 }}>
              This platform is an interactive study studio aligned with the{' '}
              <strong>CDC–HKEAA HKDSE ICT (2025–2027) Curriculum</strong>. It supports Compulsory
              modules (<code>C-A</code> Information Processing, <code>C-B</code> Computer Systems,{' '}
              <code>C-C</code> Internet &amp; Security, <code>C-D</code> Computational Thinking &amp;
              Programming, <code>C-E</code> Social Implications) and Elective modules (
              <code>E-2A</code> Databases with live SQLite SQL Lab practice, <code>E-2B</code> Web
              Application Development, and <code>E-2C</code> Algorithm &amp; Programming) through
              verified multiple-choice items, hands-on SQL grading, trace-table dry runs, and
              marking-scheme self-assessments.
            </p>
          </section>

          <section className="stack-sm">
            <div className="row-gap">
              <Database size={16} />
              <h2 className="section-heading" style={{ marginBottom: 0 }}>
                1. Learning Data &amp; Local Storage
              </h2>
            </div>
            <p className="muted" style={{ color: 'var(--ink-secondary)', margin: 0 }}>
              {staticMode ? (
                <>
                  This static edition runs entirely inside your browser with no backend server. Your
                  practice attempts, solved status, and syllabus mastery progress are saved only in
                  your browser&apos;s <code>localStorage</code>. All SQL Lab queries execute inside
                  an ephemeral in-browser WebAssembly SQLite sandbox and never leave your device.
                </>
              ) : (
                <>
                  This platform stores your account profile, class membership, quiz attempts, SQL
                  sandbox submissions, trace-table scores, and self-assessment checklists in the
                  deployment&apos;s local SQLite database (<code>/data/app.db</code>) solely to
                  track HKDSE syllabus mastery and teacher progress reports. Student SQL queries
                  execute in an ephemeral in-memory WebAssembly sandbox and never alter your account
                  records.
                </>
              )}
            </p>
          </section>

          <section className="stack-sm">
            <div className="row-gap">
              <ShieldCheck size={16} />
              <h2 className="section-heading" style={{ marginBottom: 0 }}>
                2. Authentication &amp; Optional Google Sign-In
              </h2>
            </div>
            <p className="muted" style={{ color: 'var(--ink-secondary)', margin: 0 }}>
              Authentication uses signed, <code>HttpOnly</code>, <code>SameSite=Lax</code> session
              cookies required for security and CSRF protection.{' '}
              {googleEnabled
                ? 'Google Sign-In (OAuth 2.0 / OpenID Connect) is enabled on this instance.'
                : 'When Google Sign-In (OAuth 2.0 / OpenID Connect) is enabled by an administrator,'}{' '}
              signing in with Google stores only minimal identity fields returned by Google (your
              unique Google subject ID <code>google_sub</code>, email address, display name, and
              profile picture URL). We never request access to Google Drive, Gmail, or contacts.
            </p>
          </section>

          <section className="stack-sm">
            <div className="row-gap">
              <Cookie size={16} />
              <h2 className="section-heading" style={{ marginBottom: 0 }}>
                3. Advertising Slots, Cookies &amp; Ad-Free Accounts
              </h2>
            </div>
            <p className="muted" style={{ color: 'var(--ink-secondary)', margin: 0 }}>
              {adsEnabled
                ? `This instance reserves unobtrusive desktop side-rail ad slots (active provider: ${publicConfig?.ads.provider}). `
                : 'Advertising slots are currently disabled on this instance. '}
              When Google AdSense is enabled by a site operator, Google and its partners may use
              cookies to serve relevant or non-personalized ads in accordance with{' '}
              <a
                href="https://policies.google.com/technologies/ads"
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: 'var(--accent)' }}
              >
                Google&apos;s Advertising Policies
              </a>
              . Users with a <strong>Supporter</strong> or <strong>School-Licensed</strong> ad-free
              entitlement see zero ad slots and load zero third-party ad scripts.
            </p>
          </section>

          <section className="stack-sm">
            <h2 className="section-heading" style={{ marginBottom: 0 }}>
              4. Data Removal &amp; School Administrators
            </h2>
            <p className="muted" style={{ color: 'var(--ink-secondary)', margin: 0 }}>
              School deployments are self-hosted by your institution. Contact your ICT teacher or
              school system administrator for account updates, class transfers, or data deletion
              requests.
            </p>
          </section>
        </article>
      </div>
    </main>
  );
};
