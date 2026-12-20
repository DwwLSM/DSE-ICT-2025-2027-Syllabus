/**
 * Decoupled, Provider-Agnostic Ad Slot Component
 *
 * State Invariants:
 * - Always enforces `shouldRenderAdSlots(config, user)` before rendering any provider.
 * - Switching between `placeholder`, `adsense`, `sponsor`, or future adapters requires zero layout changes in `StudioShell`.
 * - AdSense adapter loads `adsbygoogle.js` lazily at most once per document and falls back gracefully if credentials/slot IDs are missing.
 *
 * Ownership & Boundaries:
 * - Sole module that knows about external ad providers (`placeholder`, `adsense`, `sponsor`).
 *
 * Concurrency & Performance:
 * - Zero third-party scripts loaded when provider is `placeholder`, `sponsor`, `none`, or when user is ad-free.
 *
 * Non-Goals / Anti-Patterns:
 * - Never inject ad scripts into `index.html` globally (would fire for ad-free users and offline classrooms).
 */

import React, { useEffect, useRef } from 'react';
import type { AuthUser, PublicAdConfig } from '../../../shared/types';
import { shouldRenderAdSlots } from './visibility';

export type AdPlacement = 'left-rail' | 'right-rail';

export interface AdSlotProps {
  placement: AdPlacement;
  config: PublicAdConfig;
  user: AuthUser | null;
  onOpenPrivacy: () => void;
}

declare global {
  interface Window {
    adsbygoogle?: Array<Record<string, unknown>>;
  }
}

let adsenseScriptInjected = false;

function ensureAdsenseScript(clientId: string): void {
  if (adsenseScriptInjected || typeof document === 'undefined') return;
  adsenseScriptInjected = true;
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`;
  script.crossOrigin = 'anonymous';
  document.head.appendChild(script);
}

const PlaceholderAdapter: React.FC<{ placement: AdPlacement; onOpenPrivacy: () => void }> = ({
  placement,
  onOpenPrivacy,
}) => (
  <div className="ad-rail-card ad-placeholder" data-ad-provider="placeholder" data-placement={placement}>
    <span className="ad-eyebrow">Sponsored Slot</span>
    <div className="ad-placeholder-body">
      <div className="ad-placeholder-title">Reserved Space</div>
      <div className="ad-placeholder-meta">160 × 600 · Desktop Rail</div>
      <p className="ad-placeholder-note">
        Quiet margin placement keeping study &amp; SQL workspaces distraction-free.
      </p>
    </div>
    <button type="button" className="ad-subtle-link" onClick={onOpenPrivacy}>
      Privacy &amp; Ad-Free Info
    </button>
  </div>
);

const SponsorAdapter: React.FC<{
  placement: AdPlacement;
  config: PublicAdConfig;
  onOpenPrivacy: () => void;
}> = ({ placement, config, onOpenPrivacy }) => {
  const sponsor = config.sponsor ?? {
    label: 'Education Partner',
    headline: 'Supporting HKDSE ICT learners across Hong Kong.',
    url: null,
  };
  return (
    <div className="ad-rail-card ad-sponsor" data-ad-provider="sponsor" data-placement={placement}>
      <span className="ad-eyebrow">{sponsor.label}</span>
      <div className="ad-placeholder-body">
        <p className="ad-sponsor-headline">{sponsor.headline}</p>
        {sponsor.url && (
          <a
            href={sponsor.url}
            target="_blank"
            rel="noopener noreferrer sponsored"
            className="btn btn-sm"
            style={{ width: '100%' }}
          >
            Learn More
          </a>
        )}
      </div>
      <button type="button" className="ad-subtle-link" onClick={onOpenPrivacy}>
        About Sponsors
      </button>
    </div>
  );
};

const AdSenseAdapter: React.FC<{
  placement: AdPlacement;
  config: PublicAdConfig;
  onOpenPrivacy: () => void;
}> = ({ placement, config, onOpenPrivacy }) => {
  const pushedRef = useRef(false);
  const slotId = placement === 'left-rail' ? config.slots.left : config.slots.right;
  const clientId = config.adsenseClientId;

  useEffect(() => {
    if (!clientId || !slotId || pushedRef.current) return;
    ensureAdsenseScript(clientId);
    pushedRef.current = true;
    try {
      window.adsbygoogle = window.adsbygoogle || [];
      window.adsbygoogle.push({});
    } catch {
      // Ignore AdSense initialization errors in offline/ad-blocked browsers
    }
  }, [clientId, slotId]);

  if (!clientId || !slotId) {
    return <PlaceholderAdapter placement={placement} onOpenPrivacy={onOpenPrivacy} />;
  }

  return (
    <div className="ad-rail-card ad-adsense" data-ad-provider="adsense" data-placement={placement}>
      <span className="ad-eyebrow">Advertisement</span>
      <ins
        className="adsbygoogle"
        style={{ display: 'inline-block', width: 160, height: 600 }}
        data-ad-client={clientId}
        data-ad-slot={slotId}
      />
      <button type="button" className="ad-subtle-link" onClick={onOpenPrivacy}>
        Ad Choices &amp; Privacy
      </button>
    </div>
  );
};

export const AdSlot: React.FC<AdSlotProps> = ({ placement, config, user, onOpenPrivacy }) => {
  if (!shouldRenderAdSlots(config, user)) {
    return null;
  }

  return (
    <aside className="ad-rail" aria-label={`Side margin ${placement}`}>
      <div className="ad-rail-sticky">
        {config.provider === 'adsense' ? (
          <AdSenseAdapter placement={placement} config={config} onOpenPrivacy={onOpenPrivacy} />
        ) : config.provider === 'sponsor' ? (
          <SponsorAdapter placement={placement} config={config} onOpenPrivacy={onOpenPrivacy} />
        ) : (
          <PlaceholderAdapter placement={placement} onOpenPrivacy={onOpenPrivacy} />
        )}
      </div>
    </aside>
  );
};
