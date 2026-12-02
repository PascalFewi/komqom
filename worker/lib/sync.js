/**
 * Activity sync — the replacement for /segments/explore.
 *
 * Segment discovery is now "the segments this athlete has ridden", which means
 * walking their activities. That is far too much work for one request, so the
 * sync is split into phases that each process a bounded batch and report
 * progress; the client keeps calling until `done`.
 *
 *   1. list     GET /athlete/activities        (cheap, ~1 request per 200 rides)
 *   2. efforts  GET /activities/{id}           (1 request per activity — the bulk)
 *   3. segments GET /segments/{id}             (1 request per newly seen segment)
 *   4. profiles GET /segments/{id}/streams     (1 request per segment; optional)
 *   5. streams  GET /activities/{id}/streams    (power meter rides only)
 *
 * Each phase is a plain async function over (db, token, budget) with no
 * request/response objects, so a Cron trigger or a webhook can call the same
 * code later without going through HTTP.
 */

import { stravaFetch, budgetSpent, StravaError } from './strava.js';
import {
  setStarredSegments,
  upsertActivities, pendingEffortActivities, markEffortsFetched,
  upsertSegmentEfforts, seedSegments, pendingDetailSegments,
  upsertSegmentDetail, upsertAthleteSegment, setLastActivitySync,
  maxActivityStartDate, markSegmentUnavailable,
  pendingProfileSegments, upsertSegmentProfile,
  pendingStreamActivities, markStreamsFetched, upsertActivityMmp,
} from './db.js';

// Shared with the frontend — profile and MMP formats have one definition each.
import { buildProfile, encodeProfile } from '../../src/lib/segmentProfile.js';
import { mmpFromStreams } from '../../src/lib/mmp.js';
import { segmentBounds } from '../../src/lib/geoBounds.js';

/**
 * Sport types that count as cycling for our purposes.
 * EBikeRide is deliberately absent: a motor makes the power model meaningless.
 */
export const RIDE_SPORT_TYPES = new Set([
  'Ride', 'GravelRide', 'MountainBikeRide', 'VirtualRide',
]);

const ACTIVITIES_PER_PAGE = 200;

// ─── Phase 1: list activities ───────────────────────────────────────────────

/**
 * Page through /athlete/activities and store the ride summaries.
 *
 * `after` makes this incremental: the second sync only sees activities newer
 * than the stored cursor. The cursor is advanced only when the whole pass
 * finishes, so an interrupted pass is simply repeated rather than leaving a
 * hole in the history.
 *
 * @returns {{ done: boolean, nextPage: number, listed: number, stored: number,
 *              rateLimited: boolean, retryAfter: number|null }}
 */
export async function listActivities({ db, token, athleteId, after = 0, page = 1, maxPages = 5, budget }) {
  let listed = 0;
  let stored = 0;
  let currentPage = page;
  let done = false;
  let rateLimited = false;
  let retryAfter = null;

  for (let i = 0; i < maxPages; i++) {
    if (budgetSpent(budget)) break;

    const query = new URLSearchParams({
      page: String(currentPage),
      per_page: String(ACTIVITIES_PER_PAGE),
    });
    if (after > 0) query.set('after', String(after));

    let batch;
    try {
      batch = await stravaFetch(`/athlete/activities?${query}`, token, { budget });
    } catch (err) {
      // Stop at the page we failed on, keeping the pages already stored. The
      // caller resumes here rather than re-listing from the top.
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      throw err;
    }

    listed += batch.length;

    const rides = batch
      .filter((a) => RIDE_SPORT_TYPES.has(a.sport_type ?? a.type))
      .map((a) => ({ ...a, start_date: toEpoch(a.start_date) }));

    stored += await upsertActivities(db, athleteId, rides);

    currentPage++;

    // A short page is the last page.
    if (batch.length < ACTIVITIES_PER_PAGE) {
      done = true;
      break;
    }
  }

  if (done) {
    // Cursor = newest ride we know about. Non-ride activities are not stored, so
    // a later sync may re-list a few runs; that costs one request and can never
    // lose a ride, which is the trade we want.
    const newest = await maxActivityStartDate(db, athleteId);
    if (newest) await setLastActivitySync(db, athleteId, newest);
  }

  return { done, nextPage: currentPage, listed, stored, rateLimited, retryAfter };
}

// ─── Favourites ─────────────────────────────────────────────────────────────

const STARRED_PER_PAGE = 200;
const STARRED_MAX_PAGES = 3;

/**
 * Import the athlete's starred segments, ridden or not.
 *
 * The list only carries summaries; the segment details (route, KOM/QOM) and
 * elevation profiles then come through the ordinary queues, which treat a
 * starred segment like a ridden one. Returns false when the list could not be
 * read completely — then nothing is unstarred.
 */
export async function importStarredSegments({ db, token, athleteId, budget }) {
  const summaries = [];

  for (let page = 1; page <= STARRED_MAX_PAGES; page++) {
    if (budgetSpent(budget)) return false;

    let batch;
    try {
      batch = await stravaFetch(
        `/segments/starred?page=${page}&per_page=${STARRED_PER_PAGE}`, token, { budget },
      );
    } catch (err) {
      if (err instanceof StravaError) return false;   // favourites are optional
      throw err;
    }

    summaries.push(...(batch || []).filter((seg) => seg?.id));
    if (!batch || batch.length < STARRED_PER_PAGE) {
      await seedSegments(db, summaries.map(summaryFromEffortSegment));
      await setStarredSegments(db, athleteId, summaries.map((seg) => seg.id));
      return true;
    }
  }
  return false;   // more favourites than we page through; keep the old flags
}

// ─── Phase 2: segment efforts ───────────────────────────────────────────────

/**
 * Fetch full activities (with efforts) for the next batch of queued rides.
 *
 * Writes are accumulated and flushed once at the end: if the budget runs out
 * mid-batch we still persist what we fetched, and only the activities we
 * actually completed are marked done — so resuming continues exactly where it
 * stopped rather than re-spending requests.
 */
export async function fetchEffortsBatch({ db, token, athleteId, limit = 20, budget }) {
  const activityIds = await pendingEffortActivities(db, athleteId, limit);

  const efforts = [];
  const segments = new Map();
  const completed = [];
  let rateLimited = false;
  let retryAfter = null;

  for (const activityId of activityIds) {
    if (budgetSpent(budget)) break;

    let activity;
    try {
      activity = await stravaFetch(
        `/activities/${activityId}?include_all_efforts=true`, token,
        { budget, allow404: true },
      );
    } catch (err) {
      // Break rather than throw, so the efforts fetched so far still get
      // written below. Throwing here would discard up to 19 paid-for requests.
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      throw err;
    }

    // 404 = deleted or made private since the listing. Mark it done so it
    // leaves the queue instead of being retried on every step forever.
    if (!activity) {
      completed.push(activityId);
      continue;
    }

    for (const effort of activity.segment_efforts || []) {
      if (!effort.segment?.id) continue;

      efforts.push({
        segment_id: effort.segment.id,
        activity_id: activityId,
        start_date: toEpoch(effort.start_date),
        elapsed_time: effort.elapsed_time,
        moving_time: effort.moving_time,
        average_watts: effort.average_watts,
        device_watts: effort.device_watts,
        kom_rank: effort.kom_rank,
        pr_rank: effort.pr_rank,
      });

      if (!segments.has(effort.segment.id)) {
        segments.set(effort.segment.id, summaryFromEffortSegment(effort.segment));
      }
    }

    completed.push(activityId);
  }

  // Segments first: an effort is meaningless without the segment it belongs to.
  await seedSegments(db, [...segments.values()]);
  await upsertSegmentEfforts(db, athleteId, efforts);
  await markEffortsFetched(db, completed);

  return {
    processed: completed.length,
    efforts: efforts.length,
    segments: segments.size,
    rateLimited,
    retryAfter,
  };
}

// ─── Phase 3: segment details ───────────────────────────────────────────────

/**
 * Fill in polyline, KOM/QOM and the athlete's PR for segments that so far only
 * exist as effort summaries.
 */
export async function fetchSegmentDetailsBatch({ db, token, athleteId, limit = 20, budget }) {
  const segmentIds = await pendingDetailSegments(db, athleteId, limit);

  let processed = 0;
  let unavailable = 0;
  let rateLimited = false;
  let retryAfter = null;

  for (const segmentId of segmentIds) {
    if (budgetSpent(budget)) break;

    let raw;
    try {
      raw = await stravaFetch(`/segments/${segmentId}`, token, { budget, allow404: true });
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      throw err;
    }

    // A segment can disappear or be private to someone else. Park it so it
    // stops consuming budget on every sync.
    if (!raw) {
      await markSegmentUnavailable(db, segmentId);
      unavailable++;
      continue;
    }

    await upsertSegmentDetail(db, normalizeSegmentDetail(raw));
    await upsertAthleteSegment(db, athleteId, segmentId, {
      pr_elapsed_time: raw.athlete_segment_stats?.pr_elapsed_time,
      effort_count: raw.athlete_segment_stats?.effort_count,
      starred: raw.starred,
    });
    processed++;
  }

  return { processed, unavailable, rateLimited, retryAfter };
}

// ─── Phase 4: elevation profiles ────────────────────────────────────────────

/**
 * Fetch distance/altitude streams and store the resampled profile.
 *
 * Streams may not be available to every app tier. That is treated as a normal
 * outcome, not an error: the segment is marked as having no profile and the
 * client falls back to the average-grade formula for it, saying so on the card.
 * The same applies when the profile's climbing contradicts the segment's own
 * total_elevation_gain — bad data is worse than no data here, because the whole
 * point of the simulation is to be more accurate than the formula it replaces.
 */
export async function fetchSegmentProfilesBatch({ db, token, athleteId, limit = 20, budget }) {
  const segments = await pendingProfileSegments(db, athleteId, limit);

  let processed = 0;
  let unavailable = 0;
  let rejected = 0;
  let rateLimited = false;
  let retryAfter = null;

  for (const { id, total_elevation_gain: gain } of segments) {
    if (budgetSpent(budget)) break;

    let streams;
    try {
      streams = await stravaFetch(
        `/segments/${id}/streams?keys=distance,altitude&key_by_type=true`, token,
        { budget, allow404: true },
      );
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      // 403 in particular means "not available to this app tier". Record it
      // and move on rather than failing the whole sync over it.
      if (err instanceof StravaError && err.status >= 400 && err.status < 500) {
        await upsertSegmentProfile(db, id, { profileJson: null, status: 'unavailable' });
        unavailable++;
        continue;
      }
      throw err;
    }

    // allow404 turns "no such segment stream" into null.
    if (!streams) {
      await upsertSegmentProfile(db, id, { profileJson: null, status: 'unavailable' });
      unavailable++;
      continue;
    }

    const built = buildProfile(streams.distance?.data, streams.altitude?.data, {
      totalElevationGain: gain,
    });

    if (built.valid) {
      await upsertSegmentProfile(db, id, {
        profileJson: encodeProfile(built.profile),
        status: 'ok',
      });
      processed++;
    } else {
      await upsertSegmentProfile(db, id, { profileJson: null, status: built.reason });
      rejected++;
    }
  }

  return { processed, unavailable, rejected, rateLimited, retryAfter };
}

// ─── Phase 5: activity streams → mean-maximal power ─────────────────────────

/**
 * Fetch watts streams and reduce them to a mean-maximal power curve.
 *
 * The reduction happens here rather than in the browser because the streams are
 * the big thing: a three-hour ride is ~10k samples per channel, while its MMP
 * curve is twelve numbers. Only the twelve are stored, and only they are ever
 * sent to the client.
 *
 * Restricted to rides with device_watts = 1 inside the model window, so an
 * athlete without a power meter has an empty queue and this phase costs nothing.
 */
export async function fetchActivityStreamsBatch({ db, token, athleteId, since, limit = 15, budget }) {
  const queued = await pendingStreamActivities(db, athleteId, { since, limit });

  const completed = [];
  let processed = 0;
  let empty = 0;
  let rateLimited = false;
  let retryAfter = null;

  for (const { id: activityId, start_date: startDate } of queued) {
    if (budgetSpent(budget)) break;

    let streams;
    try {
      streams = await stravaFetch(
        `/activities/${activityId}/streams?keys=time,watts&key_by_type=true`, token,
        { budget, allow404: true },
      );
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      // Streams unavailable for this activity or this app tier — retiring the
      // activity keeps the queue moving instead of retrying it forever.
      if (err instanceof StravaError && err.status >= 400 && err.status < 500) {
        completed.push(activityId);
        empty++;
        continue;
      }
      throw err;
    }

    const time = streams?.time?.data;
    const watts = streams?.watts?.data;

    if (!time || !watts) {
      completed.push(activityId);
      empty++;
      continue;
    }

    const mmp = mmpFromStreams(time, watts);
    if (Object.keys(mmp).length) {
      await upsertActivityMmp(db, athleteId, activityId, startDate, mmp);
      processed++;
    } else {
      empty++;
    }

    completed.push(activityId);
  }

  await markStreamsFetched(db, completed);

  return { processed, empty, rateLimited, retryAfter };
}

// ─── Normalisation ──────────────────────────────────────────────────────────

/** ISO 8601 → epoch seconds. */
export function toEpoch(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** The SummarySegment embedded in a segment effort → our `segments` row shape. */
export function summaryFromEffortSegment(s) {
  return {
    id: s.id,
    name: s.name ?? null,
    distance: s.distance ?? null,
    avg_grade: s.average_grade ?? null,
    elev_difference: s.elevation_high != null && s.elevation_low != null
      ? s.elevation_high - s.elevation_low
      : null,
    start_lat: s.start_latlng?.[0] ?? null,
    start_lng: s.start_latlng?.[1] ?? null,
    end_lat: s.end_latlng?.[0] ?? null,
    end_lng: s.end_latlng?.[1] ?? null,
    surface: normalizeSurface(s),
    activity_type: s.activity_type ?? null,
  };
}

/** The DetailedSegment from GET /segments/{id} → our `segments` row shape. */
export function normalizeSegmentDetail(s) {
  const points = s.map?.polyline ?? null;
  const start = s.start_latlng ?? [];
  const end = s.end_latlng ?? [];

  return {
    // Bounding box for the area search; absent if there is no geometry at all.
    ...(segmentBounds({
      points, start_lat: start[0], start_lng: start[1], end_lat: end[0], end_lng: end[1],
    }) ?? {}),
    id: s.id,
    name: s.name,
    distance: s.distance,
    avg_grade: s.average_grade,
    elev_difference: s.elevation_high - s.elevation_low,
    start_lat: s.start_latlng?.[0] ?? null,
    start_lng: s.start_latlng?.[1] ?? null,
    end_lat: s.end_latlng?.[0] ?? null,
    end_lng: s.end_latlng?.[1] ?? null,
    points,
    surface: normalizeSurface(s),
    total_elevation_gain: s.total_elevation_gain,
    kom_time: s.xoms?.kom ?? null,
    qom_time: s.xoms?.qom ?? null,
    star_count: s.star_count ?? 0,
    strava_href: s.xoms?.destination?.href ?? null,
    activity_type: s.activity_type ?? null,
    extracted_at: Math.floor(Date.now() / 1000),
  };
}

/**
 * Strava doesn't reliably expose surface on the segment endpoint.
 * Best approximation: segment_type or activity_type.
 */
export function normalizeSurface(segment) {
  const type = (segment.segment_type || segment.activity_type || '').toLowerCase();
  return ['mtb', 'trail', 'dirt', 'gravel'].some((t) => type.includes(t)) ? 'unpaved' : 'paved';
}
