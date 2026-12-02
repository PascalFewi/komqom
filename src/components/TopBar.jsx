import React from 'react';

/**
 * The sync badge is deliberately visible rather than a hidden background task:
 * a first sync of a long ride history takes several Strava rate-limit windows,
 * and an app that looks idle for that long looks broken.
 */
function SyncBadge({ sync }) {
  const { status, progress, message } = sync;

  if (status === 'idle' || status === 'done') return null;

  if (status === 'waiting' || status === 'paused') {
    return (
      <span className="topbar-sync topbar-sync-waiting" title={message || ''}>
        ⏸ Warte auf Strava
      </span>
    );
  }

  if (status === 'error') {
    return (
      <span className="topbar-sync topbar-sync-error" title={message || ''}>
        Sync fehlgeschlagen
      </span>
    );
  }

  const { total, done, segmentsPending, profilesPending, streamsPending, label } = progress;

  // The efforts phase has a real denominator — activities fetched out of
  // activities known. The later phases only know how much is left, so they
  // count down instead of up.
  const remainder =
    segmentsPending > 0 ? `noch ${segmentsPending} Segmente`
    : profilesPending > 0 ? `noch ${profilesPending} Profile`
    : streamsPending > 0 ? `noch ${streamsPending} Fahrten`
    : null;

  const detail = done >= total && remainder
    ? remainder
    : total > 0
      ? `${done}/${total} Aktivitäten`
      : '…';

  return (
    <span className="topbar-sync" title={label || 'Sync läuft'}>
      <span className="loading-spinner" />
      {detail}
    </span>
  );
}

/**
 * Road vs MTB. In the bar rather than in settings because it changes with
 * the ride: it hides unpaved segments on Road and changes drag and rolling
 * resistance. Reference-vs-own-curve is set once and lives in settings.
 */
function BikeToggle({ profile, onChange }) {
  return (
    <div className="topbar-type-toggle" role="group" aria-label="Rad">
      <button
        className={`topbar-type-btn ${profile === 'road' ? 'active' : ''}`}
        aria-pressed={profile === 'road'}
        title="Rennvelo: unbefestigte Segmente ausgeblendet"
        onClick={() => onChange('road')}
      >
        Road
      </button>
      <button
        className={`topbar-type-btn ${profile === 'mtb' ? 'active' : ''}`}
        aria-pressed={profile === 'mtb'}
        title="MTB: alle Segmente, mehr Roll- und Luftwiderstand"
        onClick={() => onChange('mtb')}
      >
        MTB
      </button>
    </div>
  );
}

const VIEWS = [
  { key: 'map', label: 'Karte' },
  { key: 'segments', label: 'Segmente' },
  { key: 'sync', label: 'Sync' },
];

function ViewNav({ view, onChange }) {
  return (
    <nav className="topbar-type-toggle topbar-nav" aria-label="Ansicht">
      {VIEWS.map(({ key, label }) => (
        <button
          key={key}
          className={`topbar-type-btn ${view === key ? 'active' : ''}`}
          aria-current={view === key ? 'page' : undefined}
          onClick={() => onChange(key)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

export default function TopBar({
  view,
  onViewChange,
  segmentCount,
  onSettingsOpen,
  sync,
  bikeProfile,
  onBikeProfileChange,
}) {
  return (
    <div className="topbar">
      {/* Three columns: what you look at and with which bike on the left, the
          name dead centre, status and settings on the right. */}
      <div className="topbar-left">
        {onViewChange && <ViewNav view={view} onChange={onViewChange} />}
        {onBikeProfileChange && (
          <BikeToggle profile={bikeProfile} onChange={onBikeProfileChange} />
        )}
      </div>

      <div className="topbar-title">
        <span className="logo">
          <img src="/komqom_berge.svg" alt="" className="logo-mark" />
          <span className="logo-text">KOM QOM</span>
        </span>
      </div>

      <div className="topbar-right">
        {sync && <SyncBadge sync={sync} />}

        <span className="topbar-badge">
          {segmentCount} Segment{segmentCount !== 1 ? 'e' : ''}
        </span>

        <img
          src="/api_logo_pwrdBy_strava_horiz_white.svg"
          alt="Powered by Strava"
          className="topbar-strava-logo"
        />

        <button className="topbar-settings-btn" onClick={onSettingsOpen} title="Einstellungen">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
