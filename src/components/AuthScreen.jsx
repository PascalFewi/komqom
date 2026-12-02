import React from 'react';

/**
 * Full-screen login view — the first thing any visitor sees.
 *
 * Uses the official Strava "Connect with Strava" button asset.
 */

export default function AuthScreen({ onLogin, loading, error }) {
  return (
    <div className="auth-screen">
      <div className="auth-box">
        <div className="auth-logo">KOM QOM</div>
        <div className="auth-sub">Deine gefahrenen Strava-Segmente, nach Schwierigkeit sortiert</div>

        {error && <div className="auth-error">{error}</div>}

        {loading ? (
          <div className="auth-loading">
            <span className="loading-spinner" /> Verbinde mit Strava…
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