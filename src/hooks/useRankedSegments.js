import { useMemo } from 'react';
import { getSegmentMetrics, metricValue, compareByMode, SORT_MODES } from '../lib/segmentMetrics.js';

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

export function useRankedSegments(segments, {
  riderMass,
  genderType,
  bikeProfile,
  model,
  sortMode = 'beatability',
  range = null,
  mapBounds = null,
}) {
  // Metrics depend only on the segment and the rider — not on the map view — so
  // panning does not re-simulate anything.
  const measured = useMemo(() => Object.entries(segments).map(([id, seg]) => ({
    id: Number(id),
    seg,
    metrics: getSegmentMetrics(seg, { riderMass, genderType, bikeProfile, model }),
  })), [segments, riderMass, genderType, bikeProfile, model]);

  // The slider's endpoints come from the whole library, not the current view,
  // so the handles do not jump around while panning.
  const metricBounds = useMemo(() => {
    const modeFilter = SORT_MODES[sortMode]?.filter;
    const values = measured
      .filter((entry) => !modeFilter || modeFilter(entry.metrics))
      .map((entry) => metricValue(entry.metrics, sortMode))
      .filter((v) => v != null && Number.isFinite(v));

    if (!values.length) return null;
    return [Math.floor(Math.min(...values)), Math.ceil(Math.max(...values))];
  }, [measured, sortMode]);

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

      if (bikeProfile === 'road' && seg.surface === 'unpaved') return false;

      if (range) {
        const value = metricValue(metrics, sortMode);
        // Segments the active metric cannot rank stay visible — they are shown
        // greyed out at the end rather than silently disappearing.
        if (value != null && (value < range[0] || value > range[1])) return false;
      }

      return true;
    });

    return visible.sort((a, b) => compareByMode(a.metrics, b.metrics, sortMode));
  }, [measured, mapBounds, bikeProfile, range, sortMode]);

  const visibleIds = useMemo(() => new Set(ranked.map((entry) => entry.id)), [ranked]);

  return { ranked, visibleIds, metricBounds, total: measured.length };
}
