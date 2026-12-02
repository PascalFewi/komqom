/**
 * D1 access layer.
 *
 * Every SQL statement in the Worker lives here. Two rules the schema encodes:
 *   - `segments` is shared between athletes (geometry + KOM/QOM belong to the
 *     segment), so anything personal goes in `athlete_segments`.
 *   - `activities.efforts_fetched` / `streams_fetched` are work queues. The
 *     stepped sync is just "drain the queue, N rows per call".
 */

import { segmentBounds } from '../../src/lib/geoBounds.js';

const now = () => Math.floor(Date.now() / 1000);

/**
 * D1 rejects very large batches, and one activity can carry dozens of efforts,
 * so bulk writes are flushed in chunks instead of as one giant statement list.
 */
const BATCH_SIZE = 100;

async function runBatched(db, statements) {
  for (let i = 0; i < statements.length; i += BATCH_SIZE) {
    await db.batch(statements.slice(i, i + BATCH_SIZE));
  }
}

// ─── token → athlete ────────────────────────────────────────────────────────

/**
 * SHA-256 of the access token. We store the hash, never the token itself, so
 * the Worker keeps its "your token is forwarded, never stored" promise while
 * still avoiding a /athlete call on every sync step.
 */
export async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function getCachedAthleteId(db, token) {
  const row = await db
    .prepare('SELECT athlete_id FROM token_athletes WHERE token_hash = ?')
    .bind(await hashToken(token))
    .first();
  return row?.athlete_id ?? null;
}

export async function cacheAthleteId(db, token, athleteId) {
  await db
    .prepare(`INSERT INTO token_athletes (token_hash, athlete_id, seen_at) VALUES (?, ?, ?)
              ON CONFLICT(token_hash) DO UPDATE SET athlete_id = excluded.athlete_id,
                                                    seen_at    = excluded.seen_at`)
    .bind(await hashToken(token), athleteId, now())
    .run();
}

/** Access tokens live 6 h; anything older than a day is dead weight. */
export async function pruneTokenCache(db) {
  await db.prepare('DELETE FROM token_athletes WHERE seen_at < ?').bind(now() - 86400).run();
}

// ─── athletes ───────────────────────────────────────────────────────────────

export async function getAthlete(db, athleteId) {
  return db.prepare('SELECT * FROM athletes WHERE id = ?').bind(athleteId).first();
}

/**
 * Upsert the profile fields from GET /athlete without clobbering the fitted
 * power model (Workstream C) or the sync cursor.
 */
export async function upsertAthlete(db, athlete) {
  await db
    .prepare(`INSERT INTO athletes (id, sex, weight, ftp) VALUES (?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET sex    = excluded.sex,
                                            weight = COALESCE(excluded.weight, athletes.weight),
                                            ftp    = COALESCE(excluded.ftp, athletes.ftp)`)
    .bind(athlete.id, athlete.sex ?? null, athlete.weight ?? null, athlete.ftp ?? null)
    .run();
}

export async function setLastActivitySync(db, athleteId, ts) {
  await db
    .prepare('UPDATE athletes SET last_activity_sync = MAX(COALESCE(last_activity_sync, 0), ?) WHERE id = ?')
    .bind(ts, athleteId)
    .run();
}

// ─── activities ─────────────────────────────────────────────────────────────

/**
 * Insert activity summaries. Existing rows keep their queue flags so a re-listing
 * never re-queues work that is already done.
 */
export async function upsertActivities(db, athleteId, activities) {
  if (!activities.length) return 0;

  const stmt = db.prepare(`
    INSERT INTO activities (
      id, athlete_id, name, start_date, sport_type, distance,
      elapsed_time, moving_time, athlete_count, trainer, commute,
      device_watts, average_watts, gear_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name          = excluded.name,
      start_date    = excluded.start_date,
      sport_type    = excluded.sport_type,
      distance      = excluded.distance,
      elapsed_time  = excluded.elapsed_time,
      moving_time   = excluded.moving_time,
      athlete_count = excluded.athlete_count,
      trainer       = excluded.trainer,
      commute       = excluded.commute,
      device_watts  = excluded.device_watts,
      average_watts = excluded.average_watts,
      gear_id       = COALESCE(excluded.gear_id, activities.gear_id)`);

  await runBatched(db, activities.map((a) => stmt.bind(
    a.id,
    athleteId,
    a.name ?? null,
    a.start_date ?? null,
    a.sport_type ?? null,
    a.distance ?? null,
    a.elapsed_time ?? null,
    a.moving_time ?? null,
    a.athlete_count ?? null,
    a.trainer ? 1 : 0,
    a.commute ? 1 : 0,
    a.device_watts ? 1 : 0,
    a.average_watts ?? null,
    a.gear_id ?? null,
  )));

  return activities.length;
}

export async function pendingEffortActivities(db, athleteId, limit) {
  const { results } = await db
    .prepare(`SELECT id FROM activities
              WHERE athlete_id = ? AND efforts_fetched = 0
              ORDER BY start_date DESC
              LIMIT ?`)
    .bind(athleteId, limit)
    .all();
  return results.map((r) => r.id);
}

/** Newest ride we have stored — the cursor for the next incremental listing. */
export async function maxActivityStartDate(db, athleteId) {
  const row = await db
    .prepare('SELECT MAX(start_date) AS newest FROM activities WHERE athlete_id = ?')
    .bind(athleteId)
    .first();
  return row?.newest ?? null;
}

export async function markEffortsFetched(db, activityIds) {
  if (!activityIds.length) return;
  const stmt = db.prepare('UPDATE activities SET efforts_fetched = 1 WHERE id = ?');
  await runBatched(db, activityIds.map((id) => stmt.bind(id)));
}

// ─── segment efforts ────────────────────────────────────────────────────────

export async function upsertSegmentEfforts(db, athleteId, efforts) {
  if (!efforts.length) return 0;

  const stmt = db.prepare(`
    INSERT INTO segment_efforts (
      athlete_id, segment_id, activity_id, start_date,
      elapsed_time, moving_time, average_watts, device_watts, kom_rank, pr_rank
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(athlete_id, activity_id, segment_id, start_date) DO UPDATE SET
      elapsed_time  = excluded.elapsed_time,
      moving_time   = excluded.moving_time,
      average_watts = excluded.average_watts,
      device_watts  = excluded.device_watts,
      kom_rank      = excluded.kom_rank,
      pr_rank       = excluded.pr_rank`);

  // Keyed by ride + segment + start time, not by Strava's effort id: those
  // ids exceed 2^53 and arrive rounded, so distinct efforts shared an id.
  await runBatched(db, efforts.map((e) => stmt.bind(
    athleteId,
    e.segment_id,
    e.activity_id,
    e.start_date ?? 0,
    e.elapsed_time ?? null,
    e.moving_time ?? null,
    e.average_watts ?? null,
    e.device_watts ? 1 : 0,
    e.kom_rank ?? null,
    e.pr_rank ?? null,
  )));

  return efforts.length;
}

// ─── segments ───────────────────────────────────────────────────────────────

/**
 * Seed segment rows from the summaries embedded in segment efforts.
 * Deliberately does not touch polyline, KOM/QOM, extracted_at or detail_fetched:
 * those only come from GET /segments/{id}, and an already-detailed row must not
 * be downgraded by a later effort summary.
 */
export async function seedSegments(db, summaries) {
  if (!summaries.length) return 0;

  const stmt = db.prepare(`
    INSERT INTO segments (
      id, name, distance, avg_grade, elev_difference,
      start_lat, start_lng, end_lat, end_lng, surface, activity_type,
      extracted_at, detail_fetched
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
    ON CONFLICT(id) DO UPDATE SET
      name            = COALESCE(NULLIF(excluded.name, ''), segments.name),
      distance        = COALESCE(excluded.distance, segments.distance),
      avg_grade       = COALESCE(excluded.avg_grade, segments.avg_grade),
      elev_difference = COALESCE(excluded.elev_difference, segments.elev_difference),
      start_lat       = COALESCE(excluded.start_lat, segments.start_lat),
      start_lng       = COALESCE(excluded.start_lng, segments.start_lng),
      end_lat         = COALESCE(excluded.end_lat, segments.end_lat),
      end_lng         = COALESCE(excluded.end_lng, segments.end_lng),
      activity_type   = COALESCE(excluded.activity_type, segments.activity_type)`);

  await runBatched(db, summaries.map((s) => stmt.bind(
    // name and extracted_at are NOT NULL in the table. A seed has no detail
    // fetch yet, so extracted_at is 0 ("never") until GET /segments/{id} runs.
    s.id, s.name ?? '', s.distance, s.avg_grade, s.elev_difference,
    s.start_lat, s.start_lng, s.end_lat, s.end_lng, s.surface, s.activity_type,
  )));

  return summaries.length;
}

/** Full detail from GET /segments/{id}. Sets detail_fetched = 1. */
export async function upsertSegmentDetail(db, segment) {
  await db
    .prepare(`
      INSERT INTO segments (
        id, name, distance, avg_grade, elev_difference,
        start_lat, start_lng, end_lat, end_lng,
        points, surface, total_elevation_gain,
        kom_time, qom_time, star_count, strava_href, extracted_at,
        activity_type,
        min_lat, max_lat, min_lng, max_lng, center_lat, center_lng,
        detail_fetched
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(id) DO UPDATE SET
        name                 = excluded.name,
        distance             = excluded.distance,
        avg_grade            = excluded.avg_grade,
        elev_difference      = excluded.elev_difference,
        start_lat            = excluded.start_lat,
        start_lng            = excluded.start_lng,
        end_lat              = excluded.end_lat,
        end_lng              = excluded.end_lng,
        points               = excluded.points,
        surface              = excluded.surface,
        total_elevation_gain = excluded.total_elevation_gain,
        kom_time             = excluded.kom_time,
        qom_time             = excluded.qom_time,
        star_count           = excluded.star_count,
        strava_href          = excluded.strava_href,
        extracted_at         = excluded.extracted_at,
        activity_type        = COALESCE(excluded.activity_type, segments.activity_type),
        min_lat              = COALESCE(excluded.min_lat, segments.min_lat),
        max_lat              = COALESCE(excluded.max_lat, segments.max_lat),
        min_lng              = COALESCE(excluded.min_lng, segments.min_lng),
        max_lng              = COALESCE(excluded.max_lng, segments.max_lng),
        center_lat           = COALESCE(excluded.center_lat, segments.center_lat),
        center_lng           = COALESCE(excluded.center_lng, segments.center_lng),
        detail_fetched       = 1`)
    .bind(
      segment.id, segment.name, segment.distance, segment.avg_grade, segment.elev_difference,
      segment.start_lat, segment.start_lng, segment.end_lat, segment.end_lng,
      segment.points, segment.surface, segment.total_elevation_gain,
      segment.kom_time, segment.qom_time, segment.star_count, segment.strava_href,
      segment.extracted_at, segment.activity_type ?? null,
      segment.min_lat ?? null, segment.max_lat ?? null,
      segment.min_lng ?? null, segment.max_lng ?? null,
      segment.center_lat ?? null, segment.center_lng ?? null,
    )
    .run();
}

export async function getSegment(db, segmentId) {
  return db.prepare('SELECT * FROM segments WHERE id = ?').bind(segmentId).first();
}

/**
 * detail_fetched = -1 means "Strava will not give us this one" (deleted, or
 * private to another athlete). It leaves the pending queue without ever being
 * mistaken for a complete row.
 */
export async function markSegmentUnavailable(db, segmentId) {
  await db.prepare('UPDATE segments SET detail_fetched = -1 WHERE id = ?').bind(segmentId).run();
}

/** Segments this athlete has ridden that still lack polyline / KOM data. */
/**
 * The athlete's segments still missing a step, most important first.
 *
 * A first sync of a long history runs for days against Strava's daily limit,
 * so the order matters: favourites, then the segments ridden most often, then
 * the most recently ridden. The efforts are aggregated once in a join — a
 * correlated COUNT per segment made SQLite walk all of the athlete's efforts
 * for every candidate (39 million rows read in production, against ~34 000
 * this way). `where` is a condition on `s`; binds ?1 athlete, ?2 limit.
 */
function importantFirst(columns, where) {
  return `
    SELECT ${columns}
    FROM segments s
    LEFT JOIN (
      SELECT segment_id, COUNT(*) AS n, MAX(start_date) AS last
      FROM segment_efforts
      WHERE athlete_id = ?1
      GROUP BY segment_id
    ) e ON e.segment_id = s.id
    LEFT JOIN athlete_segments f ON f.athlete_id = ?1 AND f.segment_id = s.id
    WHERE ${where}
      AND (e.segment_id IS NOT NULL OR f.starred = 1)
    ORDER BY COALESCE(f.starred, 0) DESC, COALESCE(e.n, 0) DESC, e.last DESC, s.id
    LIMIT ?2`;
}

export async function pendingDetailSegments(db, athleteId, limit) {
  const { results } = await db
    .prepare(importantFirst('s.id', 's.detail_fetched = 0'))
    .bind(athleteId, limit)
    .all();
  return results.map((r) => r.id);
}

/**
 * Segments that have full detail but no elevation profile yet.
 *
 * `profile_fetched_at` is set even when the fetch fails, so a segment whose
 * streams Strava will not serve is asked about once, not on every sync.
 */
export async function pendingProfileSegments(db, athleteId, limit) {
  const { results } = await db
    .prepare(importantFirst('s.id, s.total_elevation_gain', 's.detail_fetched = 1 AND s.profile_fetched_at IS NULL'))
    .bind(athleteId, limit)
    .all();
  return results;
}

export async function upsertSegmentProfile(db, segmentId, { profileJson, status }) {
  await db
    .prepare(`UPDATE segments
              SET profile_json = ?, profile_status = ?, profile_fetched_at = ?
              WHERE id = ?`)
    .bind(profileJson ?? null, status, now(), segmentId)
    .run();
}

// ─── athlete_segments ───────────────────────────────────────────────────────

export async function upsertAthleteSegment(db, athleteId, segmentId, stats) {
  await db
    .prepare(`INSERT INTO athlete_segments (athlete_id, segment_id, pr_elapsed_time, effort_count, starred, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(athlete_id, segment_id) DO UPDATE SET
                pr_elapsed_time = COALESCE(excluded.pr_elapsed_time, athlete_segments.pr_elapsed_time),
                effort_count    = COALESCE(excluded.effort_count, athlete_segments.effort_count),
                starred         = COALESCE(excluded.starred, athlete_segments.starred),
                updated_at      = excluded.updated_at`)
    .bind(
      athleteId, segmentId,
      stats.pr_elapsed_time ?? null,
      stats.effort_count ?? null,
      stats.starred == null ? null : (stats.starred ? 1 : 0),
      now(),
    )
    .run();
}

// ─── power model (Workstream C) ─────────────────────────────────────────────

/**
 * Rides whose watts stream we still need.
 *
 * Only rides with a real power meter: device_watts = 0 means Strava estimated
 * the power from speed and elevation, which is exactly the calculation we are
 * trying to calibrate — feeding it back in would be circular.
 */
export async function pendingStreamActivities(db, athleteId, { since, limit }) {
  const { results } = await db
    .prepare(`SELECT id, start_date FROM activities
              WHERE athlete_id = ? AND device_watts = 1 AND streams_fetched = 0
                AND start_date >= ?
              ORDER BY start_date DESC
              LIMIT ?`)
    .bind(athleteId, since, limit)
    .all();
  return results;
}

export async function markStreamsFetched(db, activityIds) {
  if (!activityIds.length) return;
  const stmt = db.prepare('UPDATE activities SET streams_fetched = 1 WHERE id = ?');
  await runBatched(db, activityIds.map((id) => stmt.bind(id)));
}

export async function upsertActivityMmp(db, athleteId, activityId, startDate, mmp) {
  await db
    .prepare(`INSERT INTO activity_mmp (activity_id, athlete_id, start_date, mmp_json, computed_at)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(activity_id) DO UPDATE SET
                mmp_json    = excluded.mmp_json,
                start_date  = excluded.start_date,
                computed_at = excluded.computed_at`)
    .bind(activityId, athleteId, startDate ?? null, JSON.stringify(mmp), now())
    .run();
}

/** Per-activity MMP curves inside the model window. */
export async function listActivityMmp(db, athleteId, since) {
  const { results } = await db
    .prepare(`SELECT activity_id, start_date, mmp_json
              FROM activity_mmp
              WHERE athlete_id = ? AND start_date >= ?`)
    .bind(athleteId, since)
    .all();

  return results.map((r) => ({
    activityId: r.activity_id,
    startDate: r.start_date,
    mmp: safeParse(r.mmp_json),
  }));
}

function safeParse(json) {
  try { return json ? JSON.parse(json) : {}; } catch { return {}; }
}

/**
 * Efforts usable as power estimates for an athlete without a power meter.
 *
 * The rules exist to isolate efforts where gravity dominates and nothing else
 * explains the time: a solo rider (no draft), on a real climb (grade ≥ 3 %),
 * who did not stop (elapsed ≈ moving), outdoors (a trainer has no gravity).
 */
export async function listEstimationEfforts(db, athleteId, { since, minGrade = 3, limit = 500 }) {
  const { results } = await db
    .prepare(`SELECT e.segment_id, e.elapsed_time, e.start_date, e.activity_id
              FROM segment_efforts e
              JOIN activities a ON a.id = e.activity_id
              JOIN segments  s ON s.id = e.segment_id
              WHERE e.athlete_id = ?
                AND e.start_date >= ?
                AND e.elapsed_time > 0
                AND (e.elapsed_time - COALESCE(e.moving_time, e.elapsed_time)) <= 3
                AND COALESCE(a.athlete_count, 1) = 1
                AND COALESCE(a.trainer, 0) = 0
                AND s.avg_grade >= ?
                AND s.detail_fetched = 1
              ORDER BY e.start_date DESC
              LIMIT ?`)
    .bind(athleteId, since, minGrade, limit)
    .all();
  return results;
}

/** Persist a fitted model. Values are stored per kilogram, like the reference. */
export async function saveAthleteModel(db, athleteId, { cp, wPrime, pMax, source, confidence }) {
  await db
    .prepare(`UPDATE athletes
              SET cp = ?, w_prime = ?, p_max = ?,
                  model_source = ?, model_confidence = ?, model_fitted_at = ?
              WHERE id = ?`)
    .bind(cp, wPrime, pMax, source, JSON.stringify(confidence ?? {}), now(), athleteId)
    .run();
}

// ─── read models ────────────────────────────────────────────────────────────

// Sentinel for "no time" inside the MIN() below — SQLite MIN(a, b) returns NULL
// if either argument is NULL, so the two sources are coalesced first.
const NO_TIME = 2147483647;

/**
 * "The athlete's segments": ridden at least once, or starred in Strava. The
 * starred ones are imported even when never ridden, so they get a KOM time,
 * a route and a difficulty score — just no time of the athlete's own.
 * Uses ?1 for the athlete id.
 */
const IS_MINE = `(
  EXISTS (SELECT 1 FROM segment_efforts e WHERE e.segment_id = s.id AND e.athlete_id = ?1)
  OR EXISTS (SELECT 1 FROM athlete_segments f
              WHERE f.segment_id = s.id AND f.athlete_id = ?1 AND f.starred = 1))`;

/**
 * Whether one effort was ridden on a road bike — the Road filter.
 *
 * Strava has no surface for segments, so "Road" means "ridden on the road
 * bike". A ride counts when it is an outdoor 'Ride' and its bike is a road or
 * time-trial frame (Strava frame_type 3 or 4) — or the athlete has marked the
 * bike as a road bike. A ride without a bike, or on a bike whose type is not
 * known, counts too: with no information the filter must not hide anything.
 */
const ROAD_EFFORT = `
  CASE WHEN act.sport_type = 'Ride'
        AND COALESCE(g.is_road, g.frame_type IN (3, 4), 1) = 1
       THEN 1 ELSE 0 END`;

/** Per-segment summary of the athlete's own efforts. Binds the athlete id once. */
const EFFORT_AGGREGATE = `
        SELECT e.segment_id,
               MIN(e.elapsed_time)  AS best_effort_time,
               COUNT(*)             AS effort_count,
               MAX(e.start_date)    AS last_effort_date,
               MIN(e.kom_rank)      AS best_kom_rank,
               SUM(${ROAD_EFFORT}) AS road_effort_count
        FROM segment_efforts e
        LEFT JOIN activities act ON act.id = e.activity_id
        LEFT JOIN athlete_gear g ON g.id = act.gear_id AND g.athlete_id = e.athlete_id
        WHERE e.athlete_id = ?
        GROUP BY e.segment_id`;

/**
 * Every segment the athlete has ridden, with their best time.
 *
 * pb_elapsed_time is the better of two sources: the fastest synced effort, and
 * athlete_segment_stats.pr_elapsed_time from the segment detail — the latter
 * also covers efforts from before the synced activity window.
 */
export async function listAthleteSegments(db, athleteId) {
  const { results } = await db
    .prepare(`
      SELECT s.*,
             e.effort_count,
             e.last_effort_date,
             e.best_kom_rank,
             e.road_effort_count,
             COALESCE(a.starred, 0) AS starred,
             MIN(COALESCE(e.best_effort_time, ?),
                 COALESCE(a.pr_elapsed_time, ?)) AS pb_elapsed_time
      FROM segments s
      LEFT JOIN (${EFFORT_AGGREGATE}) e ON e.segment_id = s.id
      LEFT JOIN athlete_segments a
        ON a.segment_id = s.id AND a.athlete_id = ?
      WHERE s.detail_fetched = 1
        AND (e.segment_id IS NOT NULL OR a.starred = 1)`)
    .bind(NO_TIME, NO_TIME, athleteId, athleteId)
    .all();

  return results.map((r) => ({
    ...r,
    pb_elapsed_time: r.pb_elapsed_time === NO_TIME ? null : r.pb_elapsed_time,
  }));
}

// ─── explore: search the shared table by area ───────────────────────────────

/**
 * Give bounding boxes to detailed segments that predate migration 004.
 *
 * SQL cannot decode a polyline, so the backfill happens here, a bounded batch
 * at a time, before a search runs. Once every row has a box the SELECT finds
 * nothing and this costs one indexed lookup.
 *
 * @returns {number} rows updated
 */
export async function backfillSegmentBounds(db, limit = 500) {
  const { results } = await db
    .prepare(`SELECT id, points, start_lat, start_lng, end_lat, end_lng
              FROM segments
              WHERE min_lat IS NULL AND detail_fetched = 1
                AND (points IS NOT NULL OR start_lat IS NOT NULL)
              LIMIT ?`)
    .bind(limit)
    .all();

  if (!results.length) return 0;

  const stmt = db.prepare(`UPDATE segments
                           SET min_lat = ?, max_lat = ?, min_lng = ?, max_lng = ?,
                               center_lat = ?, center_lng = ?
                           WHERE id = ?`);

  const updates = [];
  for (const row of results) {
    const box = segmentBounds(row);
    if (!box) continue;
    updates.push(stmt.bind(
      box.min_lat, box.max_lat, box.min_lng, box.max_lng, box.center_lat, box.center_lng, row.id,
    ));
  }

  await runBatched(db, updates);
  return updates.length;
}

/**
 * Segments inside a map area that the caller has NOT ridden.
 *
 * The caller's own segments are deliberately left out: the client already holds
 * all of them (GET /api/segments), with their times. That keeps this query to
 * the shared `segments` table alone — it selects no row from segment_efforts or
 * athlete_segments, so there is no path by which one athlete's times could end
 * up in another athlete's response. The only use of segment_efforts is the
 * NOT EXISTS, and it is pinned to the caller's own id.
 *
 * Most-starred first, so a truncated result is the well-known climbs rather
 * than an arbitrary slice.
 *
 * @param {{south:number, west:number, north:number, east:number}} bounds
 * @returns {{segments: object[], truncated: boolean}}
 */
export async function exploreSegments(db, athleteId, bounds, limit) {
  const { results } = await db
    .prepare(`
      SELECT s.*
      FROM segments s
      WHERE s.detail_fetched = 1
        AND s.min_lat <= ?1 AND s.max_lat >= ?2
        AND s.min_lng <= ?3 AND s.max_lng >= ?4
        AND NOT EXISTS (SELECT 1 FROM segment_efforts e
                        WHERE e.segment_id = s.id AND e.athlete_id = ?5)
      ORDER BY s.star_count DESC, s.id
      LIMIT ?6`)
    .bind(bounds.north, bounds.south, bounds.east, bounds.west, athleteId, limit + 1)
    .all();

  return { segments: results.slice(0, limit), truncated: results.length > limit };
}

/**
 * Count one area search against the athlete's allowance.
 *
 * A fixed window per athlete, stored on their own row: one UPDATE both counts
 * the search and reports the total, so there is no read-then-write race and no
 * extra table. An athlete without a row yet is let through.
 *
 * @returns {{allowed: boolean, retryAfter: number|null}}
 */
export async function takeExploreSlot(db, athleteId, { max, windowSeconds }) {
  const ts = now();
  const row = await db
    .prepare(`
      UPDATE athletes SET
        explore_count = CASE WHEN COALESCE(explore_window_start, 0) <= ?1 - ?2
                             THEN 1 ELSE COALESCE(explore_count, 0) + 1 END,
        explore_window_start = CASE WHEN COALESCE(explore_window_start, 0) <= ?1 - ?2
                                    THEN ?1 ELSE explore_window_start END
      WHERE id = ?3
      RETURNING explore_count, explore_window_start`)
    .bind(ts, windowSeconds, athleteId)
    .first();

  if (!row || row.explore_count <= max) return { allowed: true, retryAfter: null };

  return {
    allowed: false,
    retryAfter: Math.max(1, row.explore_window_start + windowSeconds - ts),
  };
}

/**
 * Progress numbers for the sync UI.
 *
 * `streamsSince` bounds the power-model queue: streams are only fetched inside
 * the model window, so counting older rides would show work that never happens.
 */
export async function syncCounts(db, athleteId, streamsSince = 0) {
  return db
    .prepare(`
      SELECT
        (SELECT COUNT(*) FROM activities WHERE athlete_id = ?1)                         AS activities,
        (SELECT COUNT(*) FROM activities WHERE athlete_id = ?1 AND efforts_fetched = 0) AS efforts_pending,
        (SELECT COUNT(DISTINCT segment_id) FROM segment_efforts WHERE athlete_id = ?1)  AS segments,
        (SELECT COUNT(*) FROM segments s
           WHERE s.detail_fetched = 0 AND ${IS_MINE})                            AS segments_pending,
        (SELECT COUNT(*) FROM segments s
           WHERE s.detail_fetched = 1 AND s.profile_fetched_at IS NULL
             AND ${IS_MINE})                                                        AS profiles_pending,
        (SELECT COUNT(*) FROM activities
           WHERE athlete_id = ?1 AND device_watts = 1 AND streams_fetched = 0
             AND start_date >= ?2)                                                      AS streams_pending`)
    .bind(athleteId, streamsSince)
    .first();
}

// ─── overview: what the sync has stored, for the data pages ─────────────────
//
// Everything here is pinned to the caller's athlete id. The pages exist to
// show an athlete their own data; no query reads another athlete's efforts.

/**
 * Every segment the athlete has ridden — including those whose detail has not
 * been fetched yet, which the map list leaves out because it cannot draw them.
 * Lean rows: no polyline, no elevation profile.
 */
export async function listRiddenSegments(db, athleteId) {
  const { results } = await db
    .prepare(`
      SELECT s.id, s.name, s.distance, s.avg_grade, s.kom_time, s.qom_time,
             s.detail_fetched, s.extracted_at,
             e.effort_count, e.last_effort_date, e.best_kom_rank, e.road_effort_count,
             e.best_effort_time, COALESCE(a.starred, 0) AS starred,
             MIN(COALESCE(e.best_effort_time, ?),
                 COALESCE(a.pr_elapsed_time, ?)) AS pb_elapsed_time,
             -- The ride of the fastest synced effort, for the link behind the
             -- best time. Only meaningful when that effort *is* the best time.
             (SELECT e2.activity_id FROM segment_efforts e2
               WHERE e2.athlete_id = ? AND e2.segment_id = s.id
               ORDER BY e2.elapsed_time, e2.start_date LIMIT 1) AS best_effort_activity_id
      FROM segments s
      LEFT JOIN (${EFFORT_AGGREGATE}) e ON e.segment_id = s.id
      LEFT JOIN athlete_segments a
        ON a.segment_id = s.id AND a.athlete_id = ?
      WHERE e.segment_id IS NOT NULL OR a.starred = 1`)
    .bind(NO_TIME, NO_TIME, athleteId, athleteId, athleteId)
    .all();

  return results.map((r) => ({
    ...r,
    pb_elapsed_time: r.pb_elapsed_time === NO_TIME ? null : r.pb_elapsed_time,
  }));
}

/** The athlete's rides, newest first, with what the sync got out of each. */
export async function listAthleteActivities(db, athleteId, limit = 2000) {
  const { results } = await db
    .prepare(`
      SELECT a.id, a.name, a.start_date, a.sport_type, a.distance, a.moving_time,
             a.efforts_fetched,
             COALESCE(e.effort_count, 0)    AS effort_count,
             COALESCE(e.segment_count, 0)   AS segment_count,
             COALESCE(e.details_pending, 0) AS details_pending,
             COALESCE(e.profiles_pending, 0) AS profiles_pending
      FROM activities a
      LEFT JOIN (
        -- A ride is only done once its segments are: detail (route, KOM) and
        -- elevation profile. Segments Strava refused (detail_fetched = -1)
        -- count as done — they will never get more.
        SELECT se.activity_id,
               COUNT(*)                      AS effort_count,
               COUNT(DISTINCT se.segment_id) AS segment_count,
               COUNT(DISTINCT CASE WHEN s.detail_fetched = 0 THEN se.segment_id END) AS details_pending,
               COUNT(DISTINCT CASE WHEN s.detail_fetched = 1 AND s.profile_fetched_at IS NULL
                                   THEN se.segment_id END)                          AS profiles_pending
        FROM segment_efforts se
        LEFT JOIN segments s ON s.id = se.segment_id
        WHERE se.athlete_id = ?1
        GROUP BY se.activity_id
      ) e ON e.activity_id = a.id
      WHERE a.athlete_id = ?1
      ORDER BY a.start_date DESC, a.id DESC
      LIMIT ?2`)
    .bind(athleteId, limit)
    .all();

  return results;
}

/**
 * The efforts one ride produced, in riding order. Empty for a ride that is not
 * the caller's — the athlete id is part of the WHERE, not a later check.
 */
export async function listActivityEfforts(db, athleteId, activityId) {
  const { results } = await db
    .prepare(`
      SELECT e.segment_id, e.start_date, e.elapsed_time, e.moving_time,
             e.average_watts, e.device_watts, e.kom_rank, e.pr_rank,
             s.name AS segment_name, s.distance, s.avg_grade,
             s.kom_time, s.qom_time, s.detail_fetched
      FROM segment_efforts e
      LEFT JOIN segments s ON s.id = e.segment_id
      WHERE e.athlete_id = ? AND e.activity_id = ?
      ORDER BY e.start_date, e.segment_id`)
    .bind(athleteId, activityId)
    .all();

  return results;
}

// ─── gear: which bike a ride was on ─────────────────────────────────────────

/** Bikes from the athlete profile. Their type comes later, from GET /gear/{id}. */
export async function upsertGearList(db, athleteId, bikes = []) {
  if (!bikes?.length) return 0;
  const stmt = db.prepare(`
    INSERT INTO athlete_gear (id, athlete_id, name) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = COALESCE(excluded.name, athlete_gear.name)`);
  await runBatched(db, bikes.filter((b) => b?.id).map((b) => stmt.bind(String(b.id), athleteId, b.name ?? null)));
  return bikes.length;
}

/** Bikes whose type is not known yet — from the profile or seen on a ride. */
export async function pendingGear(db, athleteId, limit) {
  const { results } = await db
    .prepare(`
      SELECT DISTINCT a.gear_id AS id
      FROM activities a
      LEFT JOIN athlete_gear g ON g.id = a.gear_id
      WHERE a.athlete_id = ?1 AND a.gear_id IS NOT NULL AND g.fetched_at IS NULL
      UNION
      SELECT id FROM athlete_gear WHERE athlete_id = ?1 AND fetched_at IS NULL
      LIMIT ?2`)
    .bind(athleteId, limit)
    .all();
  return results.map((r) => r.id);
}

/** Store GET /gear/{id}. `gear` null = Strava did not serve it; do not ask again. */
export async function saveGearDetail(db, athleteId, gearId, gear) {
  await db
    .prepare(`
      INSERT INTO athlete_gear (id, athlete_id, name, frame_type, fetched_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name       = COALESCE(excluded.name, athlete_gear.name),
        frame_type = excluded.frame_type,
        fetched_at = excluded.fetched_at`)
    .bind(gearId, athleteId, gear?.name ?? null, gear?.frame_type ?? null, now())
    .run();
}

/** The athlete's bikes, with how many rides each and whether it counts as road. */
export async function listGear(db, athleteId) {
  const { results } = await db
    .prepare(`
      SELECT g.id, g.name, g.frame_type, g.is_road,
             COALESCE(g.is_road, g.frame_type IN (3, 4), 1) AS counts_as_road,
             (SELECT COUNT(*) FROM activities a
               WHERE a.athlete_id = ?1 AND a.gear_id = g.id) AS rides
      FROM athlete_gear g
      WHERE g.athlete_id = ?1
      ORDER BY rides DESC, g.name`)
    .bind(athleteId)
    .all();
  return results;
}

/** Override a bike's type. `isRoad` null goes back to Strava's frame type. */
export async function setGearRoad(db, athleteId, gearId, isRoad) {
  const result = await db
    .prepare('UPDATE athlete_gear SET is_road = ? WHERE id = ? AND athlete_id = ?')
    .bind(isRoad == null ? null : (isRoad ? 1 : 0), gearId, athleteId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

// ─── favourites: GET /segments/starred ──────────────────────────────────────

/**
 * Replace the athlete's favourites with the list Strava returned. Segments
 * unstarred since the last import lose the flag; the list must be complete.
 */
export async function setStarredSegments(db, athleteId, segmentIds) {
  const ids = JSON.stringify(segmentIds.map(Number));
  const at = now();
  await db.batch([
    db.prepare(`UPDATE athlete_segments SET starred = 0, updated_at = ?
                WHERE athlete_id = ? AND starred = 1
                  AND segment_id NOT IN (SELECT value FROM json_each(?))`)
      .bind(at, athleteId, ids),
    db.prepare(`INSERT INTO athlete_segments (athlete_id, segment_id, starred, updated_at)
                SELECT ?, value, 1, ? FROM json_each(?) WHERE true  -- SQLite needs a WHERE before ON CONFLICT here
                ON CONFLICT(athlete_id, segment_id) DO UPDATE SET starred = 1, updated_at = excluded.updated_at`)
      .bind(athleteId, at, ids),
    db.prepare('UPDATE athletes SET starred_synced_at = ? WHERE id = ?').bind(at, athleteId),
  ]);
}
