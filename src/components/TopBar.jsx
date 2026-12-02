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
 * Reference athlete vs the athlete's own curve. Shown only once a personal
 * model exists — before that the choice would be between one option and an
 * explanation of why the other is missing, which belongs in settings.
 */
function ModelToggle({ mode, onChange }) {
  return (
    <div className="topbar-type-toggle" title="Vergleichsmaßstab für den Score">
      <button
        className={`topbar-type-btn ${mode === 'reference' ? 'active' : ''}`}
        onClick={() => onChange('reference')}
      >
        Referenz
      </button>
      <button
        className={`topbar-type-btn ${mode === 'me' ? 'active' : ''}`}
        onClick={() => onChange('me')}
      >
        Ich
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
  modelMode,
  onModelModeChange,
  modelAvailable,
}) {
  return (
    <div className="topbar">
      <div className="topbar-left">
        <div className="topbar-title">KOM QOM</div>
        {onViewChange && <ViewNav view={view} onChange={onViewChange} />}
      </div>

      <div className="topbar-right">
        {sync && <SyncBadge sync={sync} />}

        {modelAvailable && (
          <ModelToggle mode={modelMode} onChange={onModelModeChange} />
        )}

        <span className="topbar-badge">
          {segmentCount} segment{segmentCount !== 1 ? 's' : ''}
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
