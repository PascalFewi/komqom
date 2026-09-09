import React, { useState } from 'react';

export default function SettingsModal({
  riderMass,
  stravaWeight,
  onSave,
  onClose,
  genderType,
  onTypeChange,
  bikeProfile,
  onBikeProfileChange,
  onLogout,
  sync,
  athleteModel,
  modelMode,
  onModelModeChange,
  onRefitModel,
}) {
  const [input, setInput] = useState(String(riderMass ?? stravaWeight ?? 75));

  function handleSave() {
    const val = parseFloat(input);
    if (val > 20 && val < 300) onSave(val);
  }

  function handleKey(e) {
    if (e.key === 'Enter') handleSave();
    if (e.key === 'Escape') onClose();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">Einstellungen</div>
          <button className="modal-logout-btn" onClick={onLogout} title="Logout">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>

        <div className="modal-info modal-usage">
          <p className="modal-usage-text">
            Die Karte zeigt <strong>deine gefahrenen Segmente</strong> — aus deinen Strava-Aktivitäten.
            Klicke auf ein Segment, um Details zu sehen. Sortiert wird nach Schwierigkeit: wie viel
            Leistung nötig wäre, um den KOM/QOM zu fahren.
          </p>
          <p className="modal-usage-note">
            Strava erlaubt nur begrenzte API-Aufrufe. Der erste Sync einer langen Historie kann
            deshalb über mehrere 15-Minuten-Fenster laufen — er setzt automatisch dort fort, wo er
            aufgehört hat.
          </p>
        </div>

        <div className="modal-divider" />

        {sync && <SyncSection sync={sync} />}

        {athleteModel && (
          <ModelSection
            athleteModel={athleteModel}
            mode={modelMode}
            onModeChange={onModelModeChange}
            onRefit={onRefitModel}
          />
        )}

        <div className="modal-toggles">
          <div className="topbar-type-toggle">
            <button
              className={`topbar-type-btn ${bikeProfile === 'road' ? 'active' : ''}`}
              onClick={() => onBikeProfileChange('road')}
            >
              Road
            </button>
            <button
              className={`topbar-type-btn ${bikeProfile === 'mtb' ? 'active' : ''}`}
              onClick={() => onBikeProfileChange('mtb')}
            >
              MTB
            </button>
          </div>
          <div className="topbar-type-toggle">
            <button
              className={`topbar-type-btn ${genderType === 'king' ? 'active' : ''}`}
              onClick={() => onTypeChange('king')}
            >
              King
            </button>
            <button
              className={`topbar-type-btn ${genderType === 'queen' ? 'active' : ''}`}
              onClick={() => onTypeChange('queen')}
            >
              Queen
            </button>
          </div>
        </div>

        <div className="modal-divider" />

        <div className="modal-field">
          <label className="modal-label">Körpergewicht (kg)</label>
          <input
            className="modal-input"
            type="number"
            min="20"
            max="300"
            step="0.5"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKey}
            autoFocus
          />
          {stravaWeight && stravaWeight !== riderMass && (
            <span className="modal-hint">
              Strava: {stravaWeight} kg —{' '}
              <button className="modal-hint-btn" onClick={() => setInput(String(stravaWeight))}>
                übernehmen
              </button>
            </span>
          )}
          <p className="modal-privacy">
            Dein Gewicht wird ausschließlich lokal auf diesem Gerät verwendet — es wird nie übertragen.
            Es fließt in die Berechnung der benötigten Wattzahl pro Segment ein.
          </p>
        </div>

        <div className="modal-divider" />

        <div className="modal-info">
          <div className="modal-info-title">Wie wird die Leistung berechnet?</div>
          <p className="modal-info-text">
            Das Modell summiert drei Kräfte: Schwerkraft (Steigung × Gesamtmasse), Rollwiderstand
            und Luftwiderstand. Die resultierende Wattzahl wird mit dem{' '}
            <em>Critical-Power-Modell</em> (nach Coggan, „Good"-Level) ins Verhältnis gesetzt —
            so entsteht der Schwierigkeits-Score in %.
          </p>
          <p className="modal-info-text">
            Road-Profil: CdA 0.32, Rad 8 kg. MTB-Profil: CdA 0.40, Rad 12 kg.
            Rollwiderstand variiert je nach Untergrund.
          </p>
        </div>

        <div className="modal-actions-save">
          <button className="modal-btn modal-btn-secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button className="modal-btn modal-btn-primary" onClick={handleSave}>
            Speichern
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Sync state and a manual trigger. The counts come straight from D1, so they
 * survive a reload — a sync interrupted by a closed tab resumes here.
 */
function SyncSection({ sync }) {
  const { status, progress, message, start, cancel, isSyncing } = sync;

  return (
    <>
      <div className="modal-field">
        <label className="modal-label">Aktivitäten-Sync</label>

        <div className="modal-sync-row">
          <span className="modal-sync-stat">
            {progress.total} Aktivitäten · {progress.segments} Segmente
          </span>

          {isSyncing ? (
            <button className="modal-btn modal-btn-secondary" onClick={cancel}>
              Anhalten
            </button>
          ) : (
            <button className="modal-btn modal-btn-secondary" onClick={start}>
              Jetzt synchronisieren
            </button>
          )}
        </div>

        {isSyncing && progress.total > 0 && (
          <span className="modal-hint">
            {progress.label}: {progress.done}/{progress.total}
            {progress.segmentsPending > 0 && ` · noch ${progress.segmentsPending} Segment-Details`}
          </span>
        )}

        {message && <span className="modal-hint">{message}</span>}

        {status === 'done' && !message && (
          <span className="modal-hint">Sync abgeschlossen.</span>
        )}
      </div>

      <div className="modal-divider" />
    </>
  );
}

const CONFIDENCE_LABEL = { high: 'gut belegt', low: 'wenig belegt', none: 'keine Daten' };

const SOURCE_LABEL = {
  measured: 'Gemessen (Leistungsmesser)',
  estimated: 'Geschätzt aus deinen Anstiegen',
  ftp: 'Aus deinem Strava-FTP',
};

/**
 * The athlete's own power curve.
 *
 * The confidence per parameter is the important part: a fit will always report
 * a Pmax, even for someone who never sprints. Saying which parts of the curve
 * are actually backed by data is what keeps the personalised score honest.
 */
function ModelSection({ athleteModel, mode, onModeChange, onRefit }) {
  const { status, model, confidence, source, mmp, detail, isReady } = athleteModel;

  return (
    <>
      <div className="modal-field">
        <label className="modal-label">Vergleichsmaßstab</label>

        <div className="topbar-type-toggle">
          <button
            className={`topbar-type-btn ${mode === 'reference' ? 'active' : ''}`}
            onClick={() => onModeChange('reference')}
          >
            Referenz-Athlet
          </button>
          <button
            className={`topbar-type-btn ${mode === 'me' ? 'active' : ''}`}
            onClick={() => onModeChange('me')}
            disabled={!isReady && status !== 'idle'}
          >
            Ich
          </button>
        </div>

        {status === 'loading' && (
          <span className="modal-hint"><span className="loading-spinner" /> Modell wird berechnet…</span>
        )}

        {status === 'unavailable' && (
          <span className="modal-hint">
            Noch zu wenig Daten für ein eigenes Modell. Es braucht entweder Fahrten mit
            Leistungsmesser oder ein paar harte Anstiege mit Höhenprofil
            {detail?.windowDays ? ` in den letzten ${detail.windowDays} Tagen` : ''}.
          </span>
        )}

        {status === 'error' && (
          <span className="modal-hint">Modell konnte nicht berechnet werden.</span>
        )}

        {isReady && model && (
          <>
            <div className="modal-model-grid">
              <ModelParam label="CP" value={`${model.cp.toFixed(2)} W/kg`} confidence={confidence?.cp} />
              <ModelParam label="W'" value={`${(model.wPrime / 1000).toFixed(1)} kJ/kg`} confidence={confidence?.wPrime} />
              <ModelParam label="Pmax" value={`${model.pMax.toFixed(1)} W/kg`} confidence={confidence?.pMax} />
            </div>

            <span className="modal-hint">
              {SOURCE_LABEL[source] || source}
              {detail?.activities ? ` · ${detail.activities} Fahrten` : ''}
              {detail?.windowDays ? ` · letzte ${detail.windowDays} Tage` : ''}
            </span>

            {mmp?.length > 0 && <MmpList points={mmp} />}

            <div className="modal-sync-row">
              <span className="modal-sync-stat">
                Ein Score von 100 heißt: genau an deiner Grenze.
              </span>
              <button className="modal-btn modal-btn-secondary" onClick={onRefit}>
                Neu berechnen
              </button>
            </div>
          </>
        )}
      </div>

      <div className="modal-divider" />
    </>
  );
}

function ModelParam({ label, value, confidence }) {
  return (
    <div className="modal-model-param">
      <span className="seg-stat-label">{label}</span>
      <span className="seg-stat-value">{value}</span>
      {confidence && (
        <span className={`modal-confidence modal-confidence-${confidence}`}>
          {CONFIDENCE_LABEL[confidence] || confidence}
        </span>
      )}
    </div>
  );
}

/** Which effort produced each point — useful when a number looks wrong. */
function MmpList({ points }) {
  return (
    <details className="modal-mmp">
      <summary>Bestleistungen ({points.length})</summary>
      <ul className="modal-mmp-list">
        {points.map((p) => (
          <li key={p.duration}>
            <span>{formatDuration(p.duration)}</span>
            <span>{Math.round(p.watts)} W</span>
            <a
              href={`https://www.strava.com/activities/${p.activityId}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Fahrt
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

function formatDuration(seconds) {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${seconds / 60} min`;
  return `${seconds / 3600} h`;
}
