import { useMemo } from 'react';
import { getSegmentMetrics, compareByMode, SORT_MODES } from '../lib/segmentMetrics.js';

/**
 * Ranks and filters the segment list once, for both the panel and the map.
 *
 * Both need the same answer — the panel lists the segments, the map draws
 * exactly those — and the metrics behind it involve a physics simulation per
 * segment, so this computes them in one memoised pass and hands out the result.
 */

function inBounds(segment, mapBounds) {
  if (!mapBounds) return true;

  const [swLat, swLng, neLat, neLng] = mapBounds;
  const [lat, lng] = segment.data.start_latlng;

  return lat >= swLat && lat <= neLat && lng >= swLng && lng <= neLng;
}

/**
 * Road shows the segments ridden on a road bike (see ROAD_EFFORT in the
 * Worker's db.js). Segments found by an area search have no ride of the
 * athlete's own to judge by, so they stay visible in both modes.
 */
export function ridesOnRoad(seg) {
  if (seg.explored) return true;
  const count = seg.details?.road_effort_count;
  // An older Worker does not send the count: show everything rather than nothing.
  return count == null || count > 0;
}

export function useRankedSegments(segments, {
  riderMass,
  genderType,
  bikeProfile,
  model,
  sortMode = 'beatability',
  mapBounds = null,
}) {
  // Metrics depend only on the segment and the rider — not on the map view — so
  // panning does not re-simulate anything.
  const measured = useMemo(() => Object.entries(segments).map(([id, seg]) => ({
    id: Number(id),
    seg,
    metrics: getSegmentMetrics(seg, { riderMass, genderType, bikeProfile, model }),
  })), [segments, riderMass, genderType, bikeProfile, model]);

  const ranked = useMemo(() => {
    const modeFilter = SORT_MODES[sortMode]?.filter;
    const modeRequires = SORT_MODES[sortMode]?.requires;

    const visible = measured.filter(({ seg, metrics }) => {
      if (modeRequires && !modeRequires(metrics)) return false;

      // "Meine KOMs" is a ranking of everything held, wherever it is — the map
      // view must not hide a crown just because it is in another valley.
      if (modeFilter) {
        if (!modeFilter(metrics)) return false;
      } else if (!inBounds(seg, mapBounds)) {
        return false;
      }

      if (bikeProfile === 'road' && !ridesOnRoad(seg)) return false;

      return true;
    });

    return visible.sort((a, b) => compareByMode(a.metrics, b.metrics, sortMode));
  }, [measured, mapBounds, bikeProfile, sortMode]);

  const visibleIds = useMemo(() => new Set(ranked.map((entry) => entry.id)), [ranked]);

  // For the segment table: the same numbers as the cards, looked up by id.
  const metricsById = useMemo(
    () => new Map(measured.map((entry) => [entry.id, entry.metrics])),
    [measured],
  );

  return { ranked, visibleIds, metricsById, total: measured.length };
}
