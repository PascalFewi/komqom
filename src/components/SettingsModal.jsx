import React, { useCallback, useEffect, useState } from 'react';
import { getGear, setGearRoad } from '../lib/api.js';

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
  onOpenSync,
  getValidToken,
  onGearChanged,
}) {
  const [input, setInput] = useState(String(riderMass ?? stravaWeight ?? 75));

  // Escape closes the dialog wherever the focus is, not only in the input.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function handleSave() {
    const val = parseFloat(input);
    if (val > 20 && val < 300) onSave(val);
  }

  function handleKey(e) {
    if (e.key === 'Enter') handleSave();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-box modal-box-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Einstellungen"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">Einstellungen</div>
          <button className="modal-logout-btn" onClick={onLogout} title="Abmelden" aria-label="Abmelden">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>

        {/* One column on a phone, two on a wide screen: what you set on the
            left, what the app does with it on the right. */}
        <div className="modal-cols">
          <div className="modal-col">
            <div className="modal-field">
              <label className="modal-label" htmlFor="settings-weight">Körpergewicht (kg)</label>
              <input
                id="settings-weight"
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
              <span className="modal-hint">
                Bestimmt, wie viel Watt ein Segment von dir verlangt. Der hier eingegebene Wert
                bleibt auf diesem Gerät.
              </span>
            </div>

            <div className="modal-field">
              <span className="modal-label">Rad</span>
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
              <span className="modal-hint">
                Road zeigt nur Segmente, die du mit dem Rennvelo gefahren bist. MTB zeigt alle.
              </span>
              {getValidToken && <BikeList getValidToken={getValidToken} onChanged={onGearChanged} />}
            </div>

            <div className="modal-field">
              <span className="modal-label">Bestenliste</span>
              <div className="topbar-type-toggle">
                <button
                  className={`topbar-type-btn ${genderType === 'king' ? 'active' : ''}`}
                  onClick={() => onTypeChange('king')}
                >
                  KOM
                </button>
                <button
                  className={`topbar-type-btn ${genderType === 'queen' ? 'active' : ''}`}
                  onClick={() => onTypeChange('queen')}
                >
                  QOM
                </button>
              </div>
              <span className="modal-hint">Mit welcher Bestzeit deine Zeiten verglichen werden.</span>
            </div>

            {athleteModel && (
              <ModelSection
                athleteModel={athleteModel}
                mode={modelMode}
                onModeChange={onModelModeChange}
                onRefit={onRefitModel}
              />
            )}
          </div>

          <div className="modal-col">
            {sync && <SyncSection sync={sync} onOpenSync={onOpenSync} />}

            <div className="modal-info">
              <div className="modal-info-title">So ist die App aufgebaut</div>
              <p className="modal-info-text">
                <em>Karte</em> — deine gefahrenen Segmente. „In diesem Bereich suchen“ ergänzt
                Segmente, die du noch nicht gefahren bist (gestrichelt, „Neu“).
              </p>
              <p className="modal-info-text">
                <em>Segmente</em> — alle je gefahrenen Segmente als Tabelle: wie oft, deine Bestzeit,
                Abstand zum KOM/QOM.
              </p>
              <p className="modal-info-text">
                <em>Sync</em> — welche Fahrten verarbeitet sind und welche Efforts daraus stammen.
              </p>
              <p className="modal-info-text">
                Sortierungen auf der Karte: <em>Machbarkeit</em> (leichtester KOM zuerst),{' '}
                <em>KOM-Nähe</em> (wo du am nächsten dran bist), <em>Meine KOMs</em>.
              </p>
            </div>

            <div className="modal-info">
              <div className="modal-info-title">Wie wird die Leistung berechnet?</div>
              <p className="modal-info-text">
                Die KOM-Zeit wird entlang des <em>Höhenprofils</em> des Segments nachgefahren:
                Schwerkraft, Roll- und Luftwiderstand ergeben die nötige Leistung. Fehlt das Profil,
                rechnet die App mit der Durchschnittssteigung — die Karte sagt dann, warum.
              </p>
              <p className="modal-info-text">
                Der Score setzt diese Leistung ins Verhältnis zu dem, was ein Athlet über diese Dauer
                halten kann: der <em>Referenz-Athlet</em> (CP 4.77 W/kg) oder, mit „Ich“, deine
                eigene Leistungskurve. 100 heißt: genau an der Grenze.
              </p>
              <p className="modal-info-text">
                Road: CdA 0.32, Rad 8 kg. MTB: CdA 0.40, Rad 12 kg. Der Rollwiderstand hängt vom
                Untergrund ab.
              </p>
            </div>

            <div className="modal-info">
              <div className="modal-info-title">Was wird gespeichert?</div>
              <p className="modal-info-text">
                Auf dem Server: deine Fahrten, deine Segment-Zeiten und dein Strava-Profil
                (Gewicht, Geschlecht, FTP), soweit Strava sie liefert. <em>Deine Zeiten siehst nur
                du.</em> Geteilt werden nur Segment-Daten, die bei Strava ohnehin öffentlich sind:
                Route und KOM/QOM-Zeit.
              </p>
              <p className="modal-info-text">
                Strava begrenzt die Abfragen. Der erste Sync einer langen Historie läuft deshalb
                über mehrere 15-Minuten-Fenster und setzt dort fort, wo er aufgehört hat.
              </p>
            </div>
          </div>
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
function SyncSection({ sync, onOpenSync }) {
  const { status, progress, message, start, cancel, isSyncing } = sync;

  return (
    <>
      <div className="modal-field">
        <span className="modal-label">Aktivitäten-Sync</span>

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

        {onOpenSync && (
          <span className="modal-hint">
            <button className="modal-hint-btn" onClick={onOpenSync}>
              Fahrt für Fahrt ansehen →
            </button>
          </span>
        )}
      </div>
    </>
  );
}

const FRAME_LABEL = { 1: 'MTB', 2: 'Cross', 3: 'Rennvelo', 4: 'Zeitfahrrad', 5: 'Gravel' };

/**
 * The athlete's bikes, as Strava classifies them, with a switch per bike.
 * Strava's frame type decides by default; the switch is for bikes it gets
 * wrong or does not know.
 */
function BikeList({ getValidToken, onChanged }) {
  const [gear, setGear] = useState(null);
  const [saving, setSaving] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await getValidToken();
        if (!token) return;
        const { gear: list } = await getGear(token);
        if (!cancelled) setGear(list);
      } catch (err) {
        console.warn('Bikes not loaded:', err);
        if (!cancelled) setGear([]);
      }
    })();
    return () => { cancelled = true; };
  }, [getValidToken]);

  const toggle = useCallback(async (bike) => {
    setSaving(bike.id);
    try {
      const token = await getValidToken();
      const { gear: list } = await setGearRoad(token, bike.id, !bike.counts_as_road);
      setGear(list);
      onChanged?.();
    } catch (err) {
      console.warn('Bike not saved:', err);
    } finally {
      setSaving(null);
    }
  }, [getValidToken, onChanged]);

  if (gear == null) return null;

  if (gear.length === 0) {
    return (
      <span className="modal-hint">
        Noch keine Velos bekannt. Sie erscheinen nach dem nächsten Sync, sofern deine Fahrten in
        Strava einem Velo zugeordnet sind.
      </span>
    );
  }

  return (
    <ul className="bike-list">
      {gear.map((bike) => (
        <li key={bike.id} className="bike-row">
          <span className="bike-name">
            {bike.name || bike.id}
            <span className="bike-meta">
              {FRAME_LABEL[bike.frame_type] || 'Typ unbekannt'} · {bike.rides} Fahrten
            </span>
          </span>
          <button
            className={`bike-toggle ${bike.counts_as_road ? 'on' : ''}`}
            aria-pressed={!!bike.counts_as_road}
            disabled={saving === bike.id}
            title="Zählt dieses Velo als Rennvelo für den Road-Filter?"
            onClick={() => toggle(bike)}
          >
            {bike.counts_as_road ? 'Rennvelo' : 'Gelände'}
          </button>
        </li>
      ))}
    </ul>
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
        <span className="modal-label">Vergleichsmaßstab</span>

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
