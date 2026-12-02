import { useState, useCallback } from 'react';
import { getSegments, refreshSegment, exploreArea } from '../lib/api.js';

/**
 * Manages segment state: loading from the Worker, storing, selecting.
 *
 * Segments used to be discovered per map view via /segments/explore. That
 * endpoint is Extended-Access-only since 2026-09-01, so the set of segments is
 * now "everything this athlete has ridden", loaded once from the Worker's D1
 * cache. It is a few hundred rows at most, so filtering to the visible map area
 * happens client-side (see SegmentPanel) instead of by re-querying.
 */

/**
 * Build a user-facing message for a rate limit. The Worker tells us how many
 * seconds to wait; the 15-minute window resets on the quarter hour and the
 * daily one at midnight UTC, so anything over an hour is the daily limit.
 */
function rateLimitMessage(retryAfter) {
  if (!retryAfter) return 'Rate Limit erreicht. Bitte ein paar Minuten warten. Danke Strava';

  if (retryAfter > 3600) {
    return 'Tägliches API-Limit erreicht. Zurückgesetzt um Mitternacht UTC. Danke Strava';
  }

  const reset = new Date(Date.now() + retryAfter * 1000);
  const hhmm = reset.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `15-Minuten API-Limit erreicht. Zurückgesetzt um ${hhmm}. Danke Strava`;
}

/**
 * A D1 segment row → the shape the map and cards already expect.
 * `details` is the row itself: it carries kom_time, qom_time, star_count and
 * the athlete's pb_elapsed_time.
 */
function toSegmentEntry(row, { explored = false } = {}) {
  return {
    // true = not ridden by this athlete: found by an area search, or a
    // favourite never ridden. Such a segment has a difficulty score but no
    // time of the athlete's own.
    explored: explored || !(row.effort_count > 0),
    data: {
      id: row.id,
      name: row.name,
      distance: row.distance,
      avg_grade: row.avg_grade,
      elev_difference: row.elev_difference,
      points: row.points,
      start_latlng: [row.start_lat, row.start_lng],
      end_latlng: [row.end_lat, row.end_lng],
    },
    details: row,
    surface: row.surface,
  };
}

/** A segment we cannot draw is a segment we cannot show. */
function isDrawable(row) {
  return !!row.points && row.start_lat != null && row.start_lng != null;
}

export function useSegments(getValidToken) {
  const [segments, setSegments] = useState({});
  const [activeId, setActiveId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [exploreState, setExploreState] = useState({ status: 'idle', message: null });

  /** Load every segment the athlete has ridden. */
  const load = useCallback(async () => {
    const token = await getValidToken();
    if (!token) return;

    setLoading(true);
    setError(null);

    try {
      const { segments: rows } = await getSegments(token);

      const next = {};
      for (const row of rows) {
        if (isDrawable(row)) next[row.id] = toSegmentEntry(row);
      }
      // Keep what an area search found — a reload during a sync must not wipe
      // it. A ridden segment always wins over its explored twin.
      setSegments((prev) => {
        for (const [id, entry] of Object.entries(prev)) {
          if (entry.explored && !next[id]) next[id] = entry;
        }
        return next;
      });
    } catch (err) {
      if (err.status === 401) {
        setError('Token abgelaufen. Bitte neu verbinden.');
      } else if (err.status === 403 && err.code === 'scope_required') {
        setError('Neue Berechtigungen nötig. Bitte abmelden und neu verbinden.');
      } else if (err.status === 429) {
        setError(rateLimitMessage(err.retryAfter));
      } else {
        setError('Fehler beim Laden der Segmente.');
      }
      console.error('Segment load error:', err);
    } finally {
      setLoading(false);
    }
  }, [getValidToken]);

  const refreshDetail = useCallback(async (segmentId) => {
    const token = await getValidToken();
    if (!token) return;
    try {
      const details = await refreshSegment(token, segmentId);
      if (details.refreshAllowed === false) return;
      setSegments((prev) => {
        if (!prev[segmentId]) return prev;
        // Keep the athlete-specific fields (pb_elapsed_time, effort_count) —
        // the refresh endpoint returns segment data only.
        return {
          ...prev,
          [segmentId]: {
            ...prev[segmentId],
            details: { ...prev[segmentId].details, ...details },
          },
        };
      });
    } catch (err) {
      console.warn(`Failed to refresh segment ${segmentId}:`, err);
    }
  }, [getValidToken]);

  /**
   * Search the shared segment table inside the given map view and add what it
   * finds. Only runs when asked (a button), never on map movement — that is one
   * of the limits that keep the database from being hammered.
   *
   * @param {number[]} bounds  [south, west, north, east]
   */
  const explore = useCallback(async (bounds) => {
    const token = await getValidToken();
    if (!token || !bounds) return;

    setExploreState({ status: 'loading', message: null });

    try {
      const { segments: rows, truncated, limit } = await exploreArea(token, bounds);
      const found = rows.filter(isDrawable);

      setSegments((prev) => {
        const next = { ...prev };
        for (const row of found) {
          if (!next[row.id] || next[row.id].explored) {
            next[row.id] = toSegmentEntry(row, { explored: true });
          }
        }
        return next;
      });

      setExploreState({
        status: 'done',
        message: found.length === 0
          ? 'Keine weiteren Segmente in diesem Bereich'
          : truncated
            ? `Die ${limit} beliebtesten neuen Segmente — für mehr näher heranzoomen`
            : `${found.length} neue${found.length === 1 ? 's' : ''} Segment${found.length === 1 ? '' : 'e'} gefunden`,
      });
    } catch (err) {
      let message = 'Suche fehlgeschlagen.';
      if (err.code === 'area_too_large') message = 'Bereich zu groß — bitte näher heranzoomen.';
      else if (err.status === 429) {
        message = `Zu viele Suchen — in ${Math.ceil((err.retryAfter || 60) / 60)} min wieder möglich.`;
      } else if (err.status === 401) message = 'Token abgelaufen. Bitte neu verbinden.';

      setExploreState({ status: 'error', message });
      console.error('Explore error:', err);
    }
  }, [getValidToken]);

  const clearAll = useCallback(() => {
    setSegments({});
    setActiveId(null);
  }, []);

  return {
    segments,
    activeId,
    setActiveId,
    loading,
    error,
    load,
    explore,
    exploreState,
    refreshDetail,
    clearAll,
  };
}
