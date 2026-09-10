import React from 'react';

/**
 * Full-screen login view — the first thing any visitor sees.
 *
 * Uses the official Strava "Connect with Strava" button asset.
 */

/**
 * Rebuild notice.
 *
 * Strava restricted /segments/explore to the Extended Access Tier, which broke
 * the way this app used to find segments. Rather than let visitors work that
 * out from a map that stays empty, the landing page says so plainly.
 *
 * Remove this block once the rebuild is live.
 */
function RebuildNotice() {
  return (
    <div className="auth-notice" role="status">
      <div className="auth-notice-title">
        <span className="auth-notice-dot" />
        Umbau läuft
      </div>

      <p>
        Strava hat die Segment-Suche (<code>/segments/explore</code>) im September 2026
        auf den Extended Access Tier beschränkt — Segmente auf der Karte zu suchen
        funktioniert damit nicht mehr.
      </p>

      <p>
        KOM QOM wird gerade umgebaut: Segmente kommen künftig aus{' '}
        <strong>deinen eigenen Aktivitäten</strong>, die Schwierigkeit wird entlang des{' '}
        <strong>Höhenprofils</strong> simuliert, dazu ein{' '}
        <strong>persönliches Leistungsmodell</strong> und Sortierung nach{' '}
        <strong>KOM-Nähe</strong>.
      </p>

      <p className="auth-notice-soon">Bald wieder online.</p>
    </div>
  );
}

export default function AuthScreen({ onLogin, loading, error }) {
  return (
    <div className="auth-screen">
      <div className="auth-box">
        <div className="auth-logo">KOM QOM</div>
        <div className="auth-sub">Deine gefahrenen Strava-Segmente, nach Schwierigkeit sortiert</div>

        <RebuildNotice />

        {error && <div className="auth-error">{error}</div>}

        {loading ? (
          <div className="auth-loading">
            <span className="loading-spinner" /> Connecting…
          </div>
        ) : (
          <button
            className="strava-connect-btn"
            onClick={onLogin}
            aria-label="Connect with Strava"
          >
            <img
              src="/btn_strava_connect_with_orange.svg"
              alt="Connect with Strava"
              height="48"
            />
          </button>
        )}

        <p className="auth-hint">
          Wir fragen Lesezugriff auf dein Profil und deine Aktivitäten an
          (<code>read</code>, <code>profile:read_all</code>, <code>activity:read_all</code>) —
          daraus ergeben sich deine gefahrenen Segmente. Keine Schreibrechte.
        </p>
      </div>
    </div>
  );
}