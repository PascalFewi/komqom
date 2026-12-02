/**
 * The ways to rank a segment, and the numbers behind them.
 *
 *   Beatability     how hard the KOM is in absolute terms — the difficulty
 *                   score. Ascending: easiest first.
 *   KOM proximity   how close *you* already are — your PB against the KOM.
 *                   Descending: closest first.
 *   My KOMs         only the segments you hold, hardest first — the trophy
 *                   shelf, ordered by how much each one is worth.
 *
 * They answer different questions. A flat sprint segment can be trivially
 * beatable and still be one you are nowhere near, if you have only ever ridden
 * it on the way home.
 */

import { getSegmentDifficulty, calculateSegmentDifficulty, parseKomTime } from './segmentDifficulty.js';
import { bikePhysics } from './bikeProfiles.js';

export const SORT_MODES = {
  beatability: {
    key: 'beatability',
    label: 'Machbarkeit',
    unit: '',
    /** Lower difficulty first. */
    direction: 'asc',
  },
  proximity: {
    key: 'proximity',
    label: 'KOM-Nähe',
    unit: '%',
    /** Higher proximity first. */
    direction: 'desc',
    /**
     * Only segments with a time of your own and a KOM to compare it to. A
     * segment you have never ridden has no place on a "how close am I" list.
     * Unlike `filter`, this narrows the map view rather than replacing it.
     */
    requires: (metrics) => metrics.proximity != null,
  },
  koms: {
    key: 'koms',
    label: 'Meine KOMs',
    unit: '',
    /** Hardest crown first. */
    direction: 'desc',
    /** This mode is a filter as well as an order. */
    filter: (metrics) => holdsKom(metrics),
  },
};

/**
 * Whether the athlete's best time equals or beats the stored KOM/QOM time.
 *
 * KOM times are stored to the second and refreshed only occasionally, so this
 * is "held as of the last refresh" — the card shows that date.
 */
export function holdsKom(metrics) {
  return metrics.komSeconds > 0 && metrics.pbSeconds > 0 && metrics.pbSeconds <= metrics.komSeconds;
}

/**
 * How close a personal best is to the KOM, as a percentage.
 * 100 means you hold it; 80 means your PB is at 80 % of KOM pace.
 */
export function komProximity(komSeconds, pbSeconds) {
  if (!(komSeconds > 0) || !(pbSeconds > 0)) return null;
  return (komSeconds / pbSeconds) * 100;
}

/**
 * The same information the other way round: how much longer you take.
 * Easier to read for some ("+18 % Zeit"), so it is shown but never sorted on.
 */
export function timeGapPercent(komSeconds, pbSeconds) {
  if (!(komSeconds > 0) || !(pbSeconds > 0)) return null;
  return (pbSeconds / komSeconds - 1) * 100;
}

/** "2:31" or "58 s". */
export function formatSeconds(seconds) {
  if (!(seconds > 0)) return '—';
  if (seconds < 60) return `${Math.round(seconds)} s`;

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.round(seconds % 60);

  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

/**
 * Everything the cards and the ranking need for one segment.
 *
 * The watt gap falls out for free: both the KOM time and the PB time go through
 * the same simulation, so subtracting gives "you need +0.4 W/kg for this KOM" at
 * no extra cost. It is only meaningful when both sides used the same model, so
 * it is dropped whenever either falls back to the average-grade formula.
 */
export function getSegmentMetrics(segment, { riderMass, genderType = 'king', bikeProfile = 'road', model = null }) {
  const { details, data, surface } = segment;

  const difficulty = getSegmentDifficulty(segment, riderMass, genderType, bikeProfile, model);

  const komTime = genderType === 'queen' ? details?.qom_time : details?.kom_time;
  const komSeconds = parseKomTime(komTime);
  const pbSeconds = details?.pb_elapsed_time ?? null;

  let wattGap = null;
  if (difficulty.isValid && pbSeconds > 0 && komSeconds > 0) {
    const pb = calculateSegmentDifficulty({
      distance: details?.distance ?? data?.distance,
      elevation: data?.elev_difference ?? details?.total_elevation_gain ?? 0,
      komTime: String(pbSeconds),
      riderMass,
      profilePhysics: bikePhysics(bikeProfile, surface),
      profileJson: details?.profile_json,
      cacheKey: `${details?.id ?? data?.id}|${bikeProfile}|${surface}`,
      model,
    });

    if (pb.isValid && pb.method === difficulty.method) {
      wattGap = difficulty.komPowerWKg - pb.komPowerWKg;
    }
  }

  return {
    difficulty,
    komSeconds,
    pbSeconds,
    hasPb: pbSeconds > 0,
    proximity: komProximity(komSeconds, pbSeconds),
    timeGap: timeGapPercent(komSeconds, pbSeconds),
    wattGap,
    effortCount: details?.effort_count ?? null,
  };
}

/** The value a given sort mode ranks on. `null` sorts to the end either way. */
export function metricValue(metrics, sortMode) {
  return sortMode === 'proximity'
    ? metrics.proximity
    : (metrics.difficulty.isValid ? metrics.difficulty.difficultyScore : null);
}

/**
 * Order by the active metric, with unrankable segments last.
 *
 * A segment with no PB cannot be placed on the proximity scale at all, and one
 * whose KOM time no plausible power explains has no difficulty score — neither
 * belongs in the middle of the list pretending to be comparable.
 */
export function compareByMode(a, b, sortMode) {
  const va = metricValue(a, sortMode);
  const vb = metricValue(b, sortMode);

  if (va == null && vb == null) return 0;
  if (va == null) return 1;
  if (vb == null) return -1;

  return SORT_MODES[sortMode]?.direction === 'desc' ? vb - va : va - vb;
}
