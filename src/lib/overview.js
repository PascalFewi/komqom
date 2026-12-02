/**
 * The numbers behind the data pages (segment table, sync overview).
 *
 * Deliberately free of the power model: these pages show what was stored, so
 * everything here is plain arithmetic on times — a row can be explained by
 * looking at it.
 */

import { parseKomTime } from './segmentDifficulty.js';
import { komProximity } from './segmentMetrics.js';

/**
 * A row of the ridden-segments table.
 *
 *   proximity   KOM time / own best × 100 — 100 means the crown is yours
 *   gapSeconds  own best − KOM time; 0 or less means you hold it
 *
 * Both stay null while the segment's detail (and with it the KOM time) has not
 * been fetched yet, or when there is no time of the athlete's own.
 */
export function toSegmentRow(row, genderType = 'king') {
  const komSeconds = parseKomTime(genderType === 'queen' ? row.qom_time : row.kom_time);
  const pbSeconds = row.pb_elapsed_time > 0 ? row.pb_elapsed_time : null;
  const comparable = komSeconds > 0 && pbSeconds != null;

  return {
    id: row.id,
    name: row.name || `Segment ${row.id}`,
    distance: row.distance ?? null,
    avgGrade: row.avg_grade ?? null,
    effortCount: row.effort_count ?? 0,
    lastEffort: row.last_effort_date ?? null,
    pbSeconds,
    komSeconds: komSeconds > 0 ? komSeconds : null,
    proximity: comparable ? komProximity(komSeconds, pbSeconds) : null,
    gapSeconds: comparable ? pbSeconds - komSeconds : null,
    holdsKom: comparable && pbSeconds <= komSeconds,
    detailPending: !row.detail_fetched,
  };
}

/**
 * Sort rows by one column. Rows without a value for it go last in both
 * directions — "unknown" is not the smallest number.
 */
export function sortRows(rows, key, direction = 'desc') {
  const sign = direction === 'asc' ? 1 : -1;

  return [...rows].sort((a, b) => {
    const va = a[key];
    const vb = b[key];

    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;

    if (typeof va === 'string') return sign * va.localeCompare(vb, 'de');
    return sign * (va - vb);
  });
}

/** Case-insensitive name filter; an empty query keeps everything. */
export function filterByName(rows, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => row.name.toLowerCase().includes(needle));
}

// ─── formatting ─────────────────────────────────────────────────────────────

export function formatKm(meters) {
  if (meters == null) return '—';
  return meters >= 10000
    ? `${(meters / 1000).toFixed(0)} km`
    : `${(meters / 1000).toFixed(meters >= 1000 ? 1 : 2)} km`;
}

export function formatDay(epochSeconds) {
  if (!epochSeconds) return '—';
  return new Date(epochSeconds * 1000).toLocaleDateString('de-CH', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

/** "+0:42" behind the KOM, "−0:05" ahead of the stored time, "±0" level. */
export function formatGap(gapSeconds) {
  if (gapSeconds == null) return '—';
  if (gapSeconds === 0) return '±0';

  const abs = Math.abs(gapSeconds);
  const text = abs < 60
    ? `${abs} s`
    : `${Math.floor(abs / 60)}:${String(Math.round(abs % 60)).padStart(2, '0')}`;

  return `${gapSeconds > 0 ? '+' : '−'}${text}`;
}
