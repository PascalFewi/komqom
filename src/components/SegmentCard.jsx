import React, { useState } from 'react';
import { formatSeconds } from '../lib/segmentMetrics.js';

const REFRESH_MIN_AGE_DAYS = 7;

/**
 * Which power model produced the number. The distinction matters: on rolling
 * terrain the average-grade formula understates the effort, so a segment marked
 * Ø is not directly comparable with a simulated one.
 */
const POWER_METHOD_HINT = {
  profile: 'Simuliert entlang des Höhenprofils',
  'average-grade':
    'Geschätzt aus der Durchschnittssteigung — auf welligem Gelände eher zu niedrig ' +
    'und nicht direkt mit simulierten Segmenten vergleichbar',
};

/** Why there was no usable elevation profile — shown on the card, not hidden. */
function fallbackText(fallback) {
  switch (fallback?.code) {
    case 'pending':
      return 'Höhenprofil noch nicht geladen';
    case 'unavailable':
      return 'Strava liefert kein Höhenprofil';
    case 'gain-mismatch':
      return (
        `Höhenprofil verworfen: ${fallback.profileGain} m statt ` +
        `${fallback.segmentGain} m Anstieg (${fallback.deviation} % Abweichung)`
      );
    case 'bad-streams':
      return 'Höhenprofil verworfen: Daten lückenhaft';
    case 'unreadable':
      return 'Höhenprofil nicht lesbar';
    default:
      return 'Kein Höhenprofil';
  }
}

const NEEDS_PROFILE_HINT =
  'Auf flachen, welligen oder abfallenden Segmenten ist die Rechnung mit der ' +
  'Durchschnittssteigung zu ungenau. Der Score erscheint, sobald das Höhenprofil geladen ist.';

// Not "the time is wrong": the model simply cannot say how hard it was —
// a descent faster than the 60 km/h cap, a group in the slipstream, a gust.
const NO_MODEL_HINT =
  'Diese Zeit lässt sich mit dem Modell nicht sinnvoll in eine Leistung umrechnen — ' +
  'zum Beispiel über 60 km/h im Schnitt, im Windschatten oder mit Rückenwind. ' +
  'Lieber kein Score als ein falscher.';

export default function SegmentCard({ segment, metrics, isActive, onClick, genderType, sortMode, onRefresh }) {
  const [refreshing, setRefreshing] = useState(false);
  const { data, details, explored } = segment;
  const { difficulty, komSeconds, pbSeconds, hasPb, proximity, timeGap, wattGap } = metrics;
  const { komPower, difficultyClass, isValid, method, note, fallback } = difficulty;

  const dist = details?.distance || data.distance;
  const distStr = formatDistance(dist);
  const grade = data.avg_grade != null ? `${data.avg_grade.toFixed(1)}%` : '—';
  const elev =
    data.elev_difference != null
      ? `${Math.round(data.elev_difference)} m`
      : details?.total_elevation_gain != null
        ? `${Math.round(details.total_elevation_gain)} m`
        : '—';

  const isQueen = genderType === 'queen';
  const komQomTime = (isQueen ? details?.qom_time : details?.kom_time) || '—';

  const avgSpeed =
    komSeconds && dist ? `${((dist / komSeconds) * 3.6).toFixed(1)} km/h` : '—';

  const starCount = details?.star_count ?? '';
  const stravaHref = details?.strava_href?.replace('strava://', 'https://www.strava.com/').replace(/\/leaderboard$/, '');

  const extractedAt = details?.extracted_at;
  const extractedStr = extractedAt ? formatDate(extractedAt) : null;
  const canRefresh = extractedAt && isOlderThan(extractedAt, REFRESH_MIN_AGE_DAYS);

  async function handleRefresh(e) {
    e.stopPropagation();
    setRefreshing(true);
    try {
      await onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div
      className={`seg-card ${isActive ? 'active' : ''}`}
      onClick={onClick}
    >
      <div className="seg-card-header">
        <div className="seg-name" title={data.name}>
          {explored && (details?.starred ? (
            <span className="seg-new-tag" title="Favorit aus Strava — von dir noch nicht gefahren">
              ★ Favorit
            </span>
          ) : (
            <span className="seg-new-tag" title="Aus der Bereichssuche — von dir noch nicht gefahren">
              Neu
            </span>
          ))}
          {data.name}
        </div>
        <div className="seg-star" onClick={(e) => e.stopPropagation()}>
          <svg className="seg-star-icon" viewBox="0 0 24 24" width="16" height="16">
            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
          </svg>
          <span className="seg-star-count">{starCount}</span>
        </div>
      </div>

      <div className="seg-stats">
        <Stat label="Länge" value={distStr} />
        <Stat label="Steigung" value={grade} />
        <Stat label="Höhe" value={elev} />
        <Stat label="Ø Speed" value={avgSpeed} />
      </div>

      {/* Both ranking numbers, whichever mode is active — the one being sorted
          on is highlighted so the order is never a mystery. */}
      <div className="seg-metrics">
        <Metric
          label="Machbarkeit"
          value={isValid ? `${Math.round(difficulty.difficultyScore)}` : '—'}
          sub={isValid ? difficultyClass.label : null}
          color={isValid ? difficultyClass.color : null}
          active={sortMode !== 'proximity'}
        />
        <Metric
          label="KOM-Nähe"
          value={proximity != null ? `${proximity.toFixed(0)}%` : '—'}
          sub={
            hasPb
              ? `PB ${formatSeconds(pbSeconds)}${timeGap != null ? ` · ${timeGap >= 0 ? '+' : '−'}${Math.abs(timeGap).toFixed(0)}%` : ''}`
              : explored ? 'noch nicht gefahren' : 'keine Zeit'
          }
          active={sortMode === 'proximity'}
        />
      </div>

      {/* Always there, so every card has the same rows: the time is known even
          when the power is not. */}
      {isValid ? (
        <div
          className="seg-difficulty-bar"
          style={{ backgroundColor: difficultyClass.color + '4D' }}
          title={POWER_METHOD_HINT[method]}
        >
          ~ {komPower.toFixed(0)} W  für {komQomTime}
          {method === 'average-grade' && <span className="seg-method-mark">Ø</span>}
        </div>
      ) : (
        <div
          className="seg-difficulty-bar seg-difficulty-unknown"
          title={note === 'implausible' ? NO_MODEL_HINT : NEEDS_PROFILE_HINT}
        >
          ? W  für {komQomTime}
        </div>
      )}

      {isValid && method === 'average-grade' && (
        <div className="seg-method-note" title={POWER_METHOD_HINT[method]}>
          Ø Durchschnittssteigung · {fallbackText(fallback)}
        </div>
      )}

      {note === 'needs-profile' && (
        <div className="seg-method-note" title={NEEDS_PROFILE_HINT}>
          Kein Score ohne Höhenprofil · {fallbackText(fallback)}
        </div>
      )}

      {note === 'implausible' && (
        <div className="seg-method-note" title={NO_MODEL_HINT}>
          Kein Score · mit dem Modell nicht berechenbar
        </div>
      )}

      {wattGap != null && wattGap > 0 && (
        <div className="seg-wattgap" title="Mehrleistung gegenüber deiner Bestzeit">
          +{wattGap.toFixed(2)} W/kg für den {isQueen ? 'QOM' : 'KOM'}
        </div>
      )}

      {/* Footer pinned to the bottom: cards share one height (the tallest in
          the row), so the extra space goes above the footer, not below it. */}
      <div className="seg-card-footer">
      {extractedStr && (
        <div className="seg-extracted">
          <span className="seg-extracted-date">Aktualisiert: {extractedStr}</span>
          {canRefresh && onRefresh && (
            <button
              className="seg-refresh-btn"
              onClick={handleRefresh}
              disabled={refreshing}
              title="Von Strava aktualisieren"
            >
              {refreshing ? <span className="loading-spinner" /> : <RefreshIcon />}
            </button>
          )}
        </div>
      )}

      {stravaHref && (
        <a
          className="seg-strava-link"
          href={stravaHref}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          View on Strava
        </a>
      )}
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="seg-stat">
      <span className="seg-stat-label">{label}</span>
      <span className="seg-stat-value">{value}</span>
    </div>
  );
}

function Metric({ label, value, sub, color, active }) {
  return (
    <div className={`seg-metric ${active ? 'seg-metric-active' : ''}`}>
      <span className="seg-stat-label">{label}</span>
      <span className="seg-metric-value" style={color ? { color } : undefined}>{value}</span>
      {sub && <span className="seg-metric-sub">{sub}</span>}
    </div>
  );
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M23 4v6h-6" />
      <path d="M1 20v-6h6" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </svg>
  );
}

function formatDistance(meters) {
  if (meters == null) return '—';
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

function formatDate(unixSecs) {
  const d = new Date(unixSecs * 1000);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}.${mm}.${yy}`;
}

function isOlderThan(unixSecs, days) {
  return (Math.floor(Date.now() / 1000) - unixSecs) > days * 86400;
}
