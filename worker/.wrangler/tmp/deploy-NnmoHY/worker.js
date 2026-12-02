var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// lib/strava.js
var STRAVA_API_BASE = "https://www.strava.com/api/v3";
var STRAVA_OAUTH_BASE = "https://www.strava.com/oauth";
var StravaError = class extends Error {
  static {
    __name(this, "StravaError");
  }
  constructor(status, message, { rateLimit = null, retryAfter = null, body = null } = {}) {
    super(message);
    this.name = "StravaError";
    this.status = status;
    this.rateLimit = rateLimit;
    this.retryAfter = retryAfter;
    this.body = body;
  }
};
function parseRateLimit(headers) {
  const pair = /* @__PURE__ */ __name((name) => {
    const v = headers.get(name);
    if (!v) return null;
    const [a, b] = v.split(",").map((n) => parseInt(n.trim(), 10));
    return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
  }, "pair");
  const limit = pair("x-ratelimit-limit");
  const usage = pair("x-ratelimit-usage");
  const readLimit = pair("x-readratelimit-limit");
  const readUsage = pair("x-readratelimit-usage");
  if (!usage && !readUsage) return null;
  const remaining = /* @__PURE__ */ __name((i) => {
    const candidates = [];
    if (limit && usage) candidates.push(limit[i] - usage[i]);
    if (readLimit && readUsage) candidates.push(readLimit[i] - readUsage[i]);
    return candidates.length ? Math.min(...candidates) : null;
  }, "remaining");
  return {
    shortRemaining: remaining(0),
    dailyRemaining: remaining(1),
    usage,
    limit,
    readUsage,
    readLimit
  };
}
__name(parseRateLimit, "parseRateLimit");
function secondsToNextQuarter(now2 = /* @__PURE__ */ new Date()) {
  const ms = now2.getTime();
  const quarter = 15 * 60 * 1e3;
  return Math.ceil((quarter - ms % quarter) / 1e3);
}
__name(secondsToNextQuarter, "secondsToNextQuarter");
function secondsToMidnightUTC(now2 = /* @__PURE__ */ new Date()) {
  const next = Date.UTC(
    now2.getUTCFullYear(),
    now2.getUTCMonth(),
    now2.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  return Math.ceil((next - now2.getTime()) / 1e3);
}
__name(secondsToMidnightUTC, "secondsToMidnightUTC");
function createBudget({ maxCalls = 30, reserve = 10 } = {}) {
  return {
    maxCalls,
    reserve,
    calls: 0,
    shortRemaining: null,
    dailyRemaining: null,
    limited: false,
    // set when Strava actually returned a 429
    retryAfter: null,
    // seconds
    reason: null
    // 'calls' | 'short' | 'daily' | '429'
  };
}
__name(createBudget, "createBudget");
function budgetSpent(budget) {
  if (budget.limited) return true;
  if (budget.calls >= budget.maxCalls) {
    budget.reason ??= "calls";
    return true;
  }
  if (budget.dailyRemaining != null && budget.dailyRemaining <= budget.reserve) {
    budget.reason ??= "daily";
    budget.retryAfter ??= secondsToMidnightUTC();
    return true;
  }
  if (budget.shortRemaining != null && budget.shortRemaining <= budget.reserve) {
    budget.reason ??= "short";
    budget.retryAfter ??= secondsToNextQuarter();
    return true;
  }
  return false;
}
__name(budgetSpent, "budgetSpent");
function recordLimit(budget, rateLimit) {
  if (!budget || !rateLimit) return;
  if (rateLimit.shortRemaining != null) budget.shortRemaining = rateLimit.shortRemaining;
  if (rateLimit.dailyRemaining != null) budget.dailyRemaining = rateLimit.dailyRemaining;
}
__name(recordLimit, "recordLimit");
async function stravaFetch(path, token, { budget = null, allow404 = false } = {}) {
  if (budget) budget.calls++;
  const res = await fetch(`${STRAVA_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const rateLimit = parseRateLimit(res.headers);
  recordLimit(budget, rateLimit);
  if (res.status === 404 && allow404) return null;
  if (!res.ok) {
    let body = null;
    try {
      body = await res.json();
    } catch {
    }
    if (res.status === 429) {
      const retryAfter = rateLimit?.dailyRemaining != null && rateLimit.dailyRemaining <= 0 ? secondsToMidnightUTC() : secondsToNextQuarter();
      if (budget) {
        budget.limited = true;
        budget.reason = "429";
        budget.retryAfter = retryAfter;
      }
      throw new StravaError(429, "Strava rate limit reached", { rateLimit, retryAfter, body });
    }
    throw new StravaError(res.status, body?.message || `Strava API error ${res.status}`, {
      rateLimit,
      body
    });
  }
  return res.json();
}
__name(stravaFetch, "stravaFetch");
function isScopeError(err) {
  if (!(err instanceof StravaError) || err.status !== 401) return false;
  return (err.body?.errors || []).some(
    (e) => e.code === "missing" && String(e.field || "").includes("permission")
  );
}
__name(isScopeError, "isScopeError");

// ../src/lib/polyline.js
function decodePolyline(encoded) {
  const coords = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let b;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lat / 1e5, lng / 1e5]);
  }
  return coords;
}
__name(decodePolyline, "decodePolyline");

// ../src/lib/geoBounds.js
var MAX_LAT_SPAN = 1.5;
var MAX_LNG_SPAN = 3;
var EXPLORE_DEFAULT_LIMIT = 100;
var EXPLORE_MAX_LIMIT = 200;
var round = /* @__PURE__ */ __name((v) => Math.round(v * 1e5) / 1e5, "round");
function boxOf(points) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lat, lng] of points) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  if (minLat === Infinity) return null;
  return {
    min_lat: round(minLat),
    max_lat: round(maxLat),
    min_lng: round(minLng),
    max_lng: round(maxLng),
    center_lat: round((minLat + maxLat) / 2),
    center_lng: round((minLng + maxLng) / 2)
  };
}
__name(boxOf, "boxOf");
function segmentBounds(segment) {
  if (segment?.points) {
    try {
      const box = boxOf(decodePolyline(segment.points));
      if (box) return box;
    } catch {
    }
  }
  return boxOf([
    [segment?.start_lat, segment?.start_lng],
    [segment?.end_lat, segment?.end_lng]
  ]);
}
__name(segmentBounds, "segmentBounds");
function parseBounds(input) {
  const parts = typeof input === "string" ? input.split(",").map(Number) : input;
  if (!Array.isArray(parts) || parts.length !== 4 || !parts.every(Number.isFinite)) {
    return { ok: false, code: "invalid_bounds", message: "bounds must be south,west,north,east" };
  }
  const [south, west, north, east] = parts;
  if (south < -90 || north > 90 || west < -180 || east > 180 || south >= north || west >= east) {
    return { ok: false, code: "invalid_bounds", message: "bounds are not a valid rectangle" };
  }
  if (north - south > MAX_LAT_SPAN || east - west > MAX_LNG_SPAN) {
    return { ok: false, code: "area_too_large", message: "Search area too large \u2014 zoom in" };
  }
  return { ok: true, bounds: { south, west, north, east } };
}
__name(parseBounds, "parseBounds");

// lib/db.js
var now = /* @__PURE__ */ __name(() => Math.floor(Date.now() / 1e3), "now");
var BATCH_SIZE = 100;
async function runBatched(db, statements) {
  for (let i = 0; i < statements.length; i += BATCH_SIZE) {
    await db.batch(statements.slice(i, i + BATCH_SIZE));
  }
}
__name(runBatched, "runBatched");
async function hashToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(hashToken, "hashToken");
async function getCachedAthleteId(db, token) {
  const row = await db.prepare("SELECT athlete_id FROM token_athletes WHERE token_hash = ?").bind(await hashToken(token)).first();
  return row?.athlete_id ?? null;
}
__name(getCachedAthleteId, "getCachedAthleteId");
async function cacheAthleteId(db, token, athleteId) {
  await db.prepare(`INSERT INTO token_athletes (token_hash, athlete_id, seen_at) VALUES (?, ?, ?)
              ON CONFLICT(token_hash) DO UPDATE SET athlete_id = excluded.athlete_id,
                                                    seen_at    = excluded.seen_at`).bind(await hashToken(token), athleteId, now()).run();
}
__name(cacheAthleteId, "cacheAthleteId");
async function pruneTokenCache(db) {
  await db.prepare("DELETE FROM token_athletes WHERE seen_at < ?").bind(now() - 86400).run();
}
__name(pruneTokenCache, "pruneTokenCache");
async function getAthlete(db, athleteId) {
  return db.prepare("SELECT * FROM athletes WHERE id = ?").bind(athleteId).first();
}
__name(getAthlete, "getAthlete");
async function upsertAthlete(db, athlete) {
  await db.prepare(`INSERT INTO athletes (id, sex, weight, ftp) VALUES (?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET sex    = excluded.sex,
                                            weight = COALESCE(excluded.weight, athletes.weight),
                                            ftp    = COALESCE(excluded.ftp, athletes.ftp)`).bind(athlete.id, athlete.sex ?? null, athlete.weight ?? null, athlete.ftp ?? null).run();
}
__name(upsertAthlete, "upsertAthlete");
async function setLastActivitySync(db, athleteId, ts) {
  await db.prepare("UPDATE athletes SET last_activity_sync = MAX(COALESCE(last_activity_sync, 0), ?) WHERE id = ?").bind(ts, athleteId).run();
}
__name(setLastActivitySync, "setLastActivitySync");
async function upsertActivities(db, athleteId, activities) {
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
    a.gear_id ?? null
  )));
  return activities.length;
}
__name(upsertActivities, "upsertActivities");
async function pendingEffortActivities(db, athleteId, limit) {
  const { results } = await db.prepare(`SELECT id FROM activities
              WHERE athlete_id = ? AND efforts_fetched = 0
              ORDER BY start_date DESC
              LIMIT ?`).bind(athleteId, limit).all();
  return results.map((r) => r.id);
}
__name(pendingEffortActivities, "pendingEffortActivities");
async function maxActivityStartDate(db, athleteId) {
  const row = await db.prepare("SELECT MAX(start_date) AS newest FROM activities WHERE athlete_id = ?").bind(athleteId).first();
  return row?.newest ?? null;
}
__name(maxActivityStartDate, "maxActivityStartDate");
async function markEffortsFetched(db, activityIds) {
  if (!activityIds.length) return;
  const stmt = db.prepare("UPDATE activities SET efforts_fetched = 1 WHERE id = ?");
  await runBatched(db, activityIds.map((id) => stmt.bind(id)));
}
__name(markEffortsFetched, "markEffortsFetched");
async function upsertSegmentEfforts(db, athleteId, efforts) {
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
    e.pr_rank ?? null
  )));
  return efforts.length;
}
__name(upsertSegmentEfforts, "upsertSegmentEfforts");
async function seedSegments(db, summaries) {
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
    s.id,
    s.name ?? "",
    s.distance,
    s.avg_grade,
    s.elev_difference,
    s.start_lat,
    s.start_lng,
    s.end_lat,
    s.end_lng,
    s.surface,
    s.activity_type
  )));
  return summaries.length;
}
__name(seedSegments, "seedSegments");
async function upsertSegmentDetail(db, segment) {
  await db.prepare(`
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
        detail_fetched       = 1`).bind(
    segment.id,
    segment.name,
    segment.distance,
    segment.avg_grade,
    segment.elev_difference,
    segment.start_lat,
    segment.start_lng,
    segment.end_lat,
    segment.end_lng,
    segment.points,
    segment.surface,
    segment.total_elevation_gain,
    segment.kom_time,
    segment.qom_time,
    segment.star_count,
    segment.strava_href,
    segment.extracted_at,
    segment.activity_type ?? null,
    segment.min_lat ?? null,
    segment.max_lat ?? null,
    segment.min_lng ?? null,
    segment.max_lng ?? null,
    segment.center_lat ?? null,
    segment.center_lng ?? null
  ).run();
}
__name(upsertSegmentDetail, "upsertSegmentDetail");
async function getSegment(db, segmentId) {
  return db.prepare("SELECT * FROM segments WHERE id = ?").bind(segmentId).first();
}
__name(getSegment, "getSegment");
async function markSegmentUnavailable(db, segmentId) {
  await db.prepare("UPDATE segments SET detail_fetched = -1 WHERE id = ?").bind(segmentId).run();
}
__name(markSegmentUnavailable, "markSegmentUnavailable");
async function pendingDetailSegments(db, athleteId, limit) {
  const { results } = await db.prepare(`SELECT s.id
              FROM segments s
              WHERE s.detail_fetched = 0
                AND ${IS_MINE}
              LIMIT ?2`).bind(athleteId, limit).all();
  return results.map((r) => r.id);
}
__name(pendingDetailSegments, "pendingDetailSegments");
async function pendingProfileSegments(db, athleteId, limit) {
  const { results } = await db.prepare(`SELECT s.id, s.total_elevation_gain
              FROM segments s
              WHERE s.detail_fetched = 1
                AND s.profile_fetched_at IS NULL
                AND ${IS_MINE}
              LIMIT ?2`).bind(athleteId, limit).all();
  return results;
}
__name(pendingProfileSegments, "pendingProfileSegments");
async function upsertSegmentProfile(db, segmentId, { profileJson, status }) {
  await db.prepare(`UPDATE segments
              SET profile_json = ?, profile_status = ?, profile_fetched_at = ?
              WHERE id = ?`).bind(profileJson ?? null, status, now(), segmentId).run();
}
__name(upsertSegmentProfile, "upsertSegmentProfile");
async function upsertAthleteSegment(db, athleteId, segmentId, stats) {
  await db.prepare(`INSERT INTO athlete_segments (athlete_id, segment_id, pr_elapsed_time, effort_count, starred, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(athlete_id, segment_id) DO UPDATE SET
                pr_elapsed_time = COALESCE(excluded.pr_elapsed_time, athlete_segments.pr_elapsed_time),
                effort_count    = COALESCE(excluded.effort_count, athlete_segments.effort_count),
                starred         = COALESCE(excluded.starred, athlete_segments.starred),
                updated_at      = excluded.updated_at`).bind(
    athleteId,
    segmentId,
    stats.pr_elapsed_time ?? null,
    stats.effort_count ?? null,
    stats.starred == null ? null : stats.starred ? 1 : 0,
    now()
  ).run();
}
__name(upsertAthleteSegment, "upsertAthleteSegment");
async function pendingStreamActivities(db, athleteId, { since, limit }) {
  const { results } = await db.prepare(`SELECT id, start_date FROM activities
              WHERE athlete_id = ? AND device_watts = 1 AND streams_fetched = 0
                AND start_date >= ?
              ORDER BY start_date DESC
              LIMIT ?`).bind(athleteId, since, limit).all();
  return results;
}
__name(pendingStreamActivities, "pendingStreamActivities");
async function markStreamsFetched(db, activityIds) {
  if (!activityIds.length) return;
  const stmt = db.prepare("UPDATE activities SET streams_fetched = 1 WHERE id = ?");
  await runBatched(db, activityIds.map((id) => stmt.bind(id)));
}
__name(markStreamsFetched, "markStreamsFetched");
async function upsertActivityMmp(db, athleteId, activityId, startDate, mmp) {
  await db.prepare(`INSERT INTO activity_mmp (activity_id, athlete_id, start_date, mmp_json, computed_at)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(activity_id) DO UPDATE SET
                mmp_json    = excluded.mmp_json,
                start_date  = excluded.start_date,
                computed_at = excluded.computed_at`).bind(activityId, athleteId, startDate ?? null, JSON.stringify(mmp), now()).run();
}
__name(upsertActivityMmp, "upsertActivityMmp");
async function listActivityMmp(db, athleteId, since) {
  const { results } = await db.prepare(`SELECT activity_id, start_date, mmp_json
              FROM activity_mmp
              WHERE athlete_id = ? AND start_date >= ?`).bind(athleteId, since).all();
  return results.map((r) => ({
    activityId: r.activity_id,
    startDate: r.start_date,
    mmp: safeParse(r.mmp_json)
  }));
}
__name(listActivityMmp, "listActivityMmp");
function safeParse(json2) {
  try {
    return json2 ? JSON.parse(json2) : {};
  } catch {
    return {};
  }
}
__name(safeParse, "safeParse");
async function listEstimationEfforts(db, athleteId, { since, minGrade = 3, limit = 500 }) {
  const { results } = await db.prepare(`SELECT e.segment_id, e.elapsed_time, e.start_date, e.activity_id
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
              LIMIT ?`).bind(athleteId, since, minGrade, limit).all();
  return results;
}
__name(listEstimationEfforts, "listEstimationEfforts");
async function saveAthleteModel(db, athleteId, { cp, wPrime, pMax, source, confidence }) {
  await db.prepare(`UPDATE athletes
              SET cp = ?, w_prime = ?, p_max = ?,
                  model_source = ?, model_confidence = ?, model_fitted_at = ?
              WHERE id = ?`).bind(cp, wPrime, pMax, source, JSON.stringify(confidence ?? {}), now(), athleteId).run();
}
__name(saveAthleteModel, "saveAthleteModel");
var NO_TIME = 2147483647;
var IS_MINE = `(
  EXISTS (SELECT 1 FROM segment_efforts e WHERE e.segment_id = s.id AND e.athlete_id = ?1)
  OR EXISTS (SELECT 1 FROM athlete_segments f
              WHERE f.segment_id = s.id AND f.athlete_id = ?1 AND f.starred = 1))`;
var ROAD_EFFORT = `
  CASE WHEN act.sport_type = 'Ride'
        AND COALESCE(g.is_road, g.frame_type IN (3, 4), 1) = 1
       THEN 1 ELSE 0 END`;
var EFFORT_AGGREGATE = `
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
async function listAthleteSegments(db, athleteId) {
  const { results } = await db.prepare(`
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
        AND (e.segment_id IS NOT NULL OR a.starred = 1)`).bind(NO_TIME, NO_TIME, athleteId, athleteId).all();
  return results.map((r) => ({
    ...r,
    pb_elapsed_time: r.pb_elapsed_time === NO_TIME ? null : r.pb_elapsed_time
  }));
}
__name(listAthleteSegments, "listAthleteSegments");
async function backfillSegmentBounds(db, limit = 500) {
  const { results } = await db.prepare(`SELECT id, points, start_lat, start_lng, end_lat, end_lng
              FROM segments
              WHERE min_lat IS NULL AND detail_fetched = 1
                AND (points IS NOT NULL OR start_lat IS NOT NULL)
              LIMIT ?`).bind(limit).all();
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
      box.min_lat,
      box.max_lat,
      box.min_lng,
      box.max_lng,
      box.center_lat,
      box.center_lng,
      row.id
    ));
  }
  await runBatched(db, updates);
  return updates.length;
}
__name(backfillSegmentBounds, "backfillSegmentBounds");
async function exploreSegments(db, athleteId, bounds, limit) {
  const { results } = await db.prepare(`
      SELECT s.*
      FROM segments s
      WHERE s.detail_fetched = 1
        AND s.min_lat <= ?1 AND s.max_lat >= ?2
        AND s.min_lng <= ?3 AND s.max_lng >= ?4
        AND NOT EXISTS (SELECT 1 FROM segment_efforts e
                        WHERE e.segment_id = s.id AND e.athlete_id = ?5)
      ORDER BY s.star_count DESC, s.id
      LIMIT ?6`).bind(bounds.north, bounds.south, bounds.east, bounds.west, athleteId, limit + 1).all();
  return { segments: results.slice(0, limit), truncated: results.length > limit };
}
__name(exploreSegments, "exploreSegments");
async function takeExploreSlot(db, athleteId, { max, windowSeconds }) {
  const ts = now();
  const row = await db.prepare(`
      UPDATE athletes SET
        explore_count = CASE WHEN COALESCE(explore_window_start, 0) <= ?1 - ?2
                             THEN 1 ELSE COALESCE(explore_count, 0) + 1 END,
        explore_window_start = CASE WHEN COALESCE(explore_window_start, 0) <= ?1 - ?2
                                    THEN ?1 ELSE explore_window_start END
      WHERE id = ?3
      RETURNING explore_count, explore_window_start`).bind(ts, windowSeconds, athleteId).first();
  if (!row || row.explore_count <= max) return { allowed: true, retryAfter: null };
  return {
    allowed: false,
    retryAfter: Math.max(1, row.explore_window_start + windowSeconds - ts)
  };
}
__name(takeExploreSlot, "takeExploreSlot");
async function syncCounts(db, athleteId, streamsSince = 0) {
  return db.prepare(`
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
             AND start_date >= ?2)                                                      AS streams_pending`).bind(athleteId, streamsSince).first();
}
__name(syncCounts, "syncCounts");
async function listRiddenSegments(db, athleteId) {
  const { results } = await db.prepare(`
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
      WHERE e.segment_id IS NOT NULL OR a.starred = 1`).bind(NO_TIME, NO_TIME, athleteId, athleteId, athleteId).all();
  return results.map((r) => ({
    ...r,
    pb_elapsed_time: r.pb_elapsed_time === NO_TIME ? null : r.pb_elapsed_time
  }));
}
__name(listRiddenSegments, "listRiddenSegments");
async function listAthleteActivities(db, athleteId, limit = 2e3) {
  const { results } = await db.prepare(`
      SELECT a.id, a.name, a.start_date, a.sport_type, a.distance, a.moving_time,
             a.efforts_fetched,
             COALESCE(e.effort_count, 0)  AS effort_count,
             COALESCE(e.segment_count, 0) AS segment_count
      FROM activities a
      LEFT JOIN (
        SELECT activity_id,
               COUNT(*)                   AS effort_count,
               COUNT(DISTINCT segment_id) AS segment_count
        FROM segment_efforts
        WHERE athlete_id = ?1
        GROUP BY activity_id
      ) e ON e.activity_id = a.id
      WHERE a.athlete_id = ?1
      ORDER BY a.start_date DESC, a.id DESC
      LIMIT ?2`).bind(athleteId, limit).all();
  return results;
}
__name(listAthleteActivities, "listAthleteActivities");
async function listActivityEfforts(db, athleteId, activityId) {
  const { results } = await db.prepare(`
      SELECT e.segment_id, e.start_date, e.elapsed_time, e.moving_time,
             e.average_watts, e.device_watts, e.kom_rank, e.pr_rank,
             s.name AS segment_name, s.distance, s.avg_grade,
             s.kom_time, s.qom_time, s.detail_fetched
      FROM segment_efforts e
      LEFT JOIN segments s ON s.id = e.segment_id
      WHERE e.athlete_id = ? AND e.activity_id = ?
      ORDER BY e.start_date, e.segment_id`).bind(athleteId, activityId).all();
  return results;
}
__name(listActivityEfforts, "listActivityEfforts");
async function upsertGearList(db, athleteId, bikes = []) {
  if (!bikes?.length) return 0;
  const stmt = db.prepare(`
    INSERT INTO athlete_gear (id, athlete_id, name) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = COALESCE(excluded.name, athlete_gear.name)`);
  await runBatched(db, bikes.filter((b) => b?.id).map((b) => stmt.bind(String(b.id), athleteId, b.name ?? null)));
  return bikes.length;
}
__name(upsertGearList, "upsertGearList");
async function pendingGear(db, athleteId, limit) {
  const { results } = await db.prepare(`
      SELECT DISTINCT a.gear_id AS id
      FROM activities a
      LEFT JOIN athlete_gear g ON g.id = a.gear_id
      WHERE a.athlete_id = ?1 AND a.gear_id IS NOT NULL AND g.fetched_at IS NULL
      UNION
      SELECT id FROM athlete_gear WHERE athlete_id = ?1 AND fetched_at IS NULL
      LIMIT ?2`).bind(athleteId, limit).all();
  return results.map((r) => r.id);
}
__name(pendingGear, "pendingGear");
async function saveGearDetail(db, athleteId, gearId, gear) {
  await db.prepare(`
      INSERT INTO athlete_gear (id, athlete_id, name, frame_type, fetched_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name       = COALESCE(excluded.name, athlete_gear.name),
        frame_type = excluded.frame_type,
        fetched_at = excluded.fetched_at`).bind(gearId, athleteId, gear?.name ?? null, gear?.frame_type ?? null, now()).run();
}
__name(saveGearDetail, "saveGearDetail");
async function listGear(db, athleteId) {
  const { results } = await db.prepare(`
      SELECT g.id, g.name, g.frame_type, g.is_road,
             COALESCE(g.is_road, g.frame_type IN (3, 4), 1) AS counts_as_road,
             (SELECT COUNT(*) FROM activities a
               WHERE a.athlete_id = ?1 AND a.gear_id = g.id) AS rides
      FROM athlete_gear g
      WHERE g.athlete_id = ?1
      ORDER BY rides DESC, g.name`).bind(athleteId).all();
  return results;
}
__name(listGear, "listGear");
async function setGearRoad(db, athleteId, gearId, isRoad) {
  const result = await db.prepare("UPDATE athlete_gear SET is_road = ? WHERE id = ? AND athlete_id = ?").bind(isRoad == null ? null : isRoad ? 1 : 0, gearId, athleteId).run();
  return (result.meta?.changes ?? 0) > 0;
}
__name(setGearRoad, "setGearRoad");
async function setStarredSegments(db, athleteId, segmentIds) {
  const ids = JSON.stringify(segmentIds.map(Number));
  const at = now();
  await db.batch([
    db.prepare(`UPDATE athlete_segments SET starred = 0, updated_at = ?
                WHERE athlete_id = ? AND starred = 1
                  AND segment_id NOT IN (SELECT value FROM json_each(?))`).bind(at, athleteId, ids),
    db.prepare(`INSERT INTO athlete_segments (athlete_id, segment_id, starred, updated_at)
                SELECT ?, value, 1, ? FROM json_each(?) WHERE true  -- SQLite needs a WHERE before ON CONFLICT here
                ON CONFLICT(athlete_id, segment_id) DO UPDATE SET starred = 1, updated_at = excluded.updated_at`).bind(athleteId, at, ids),
    db.prepare("UPDATE athletes SET starred_synced_at = ? WHERE id = ?").bind(at, athleteId)
  ]);
}
__name(setStarredSegments, "setStarredSegments");

// ../src/lib/segmentProfile.js
var DEFAULT_STEP = 10;
var DEFAULT_SMOOTHING = 40;
var DEFAULT_GAIN_TOLERANCE = 0.15;
function smoothAltitude(distance, altitude, windowMeters = DEFAULT_SMOOTHING) {
  const n = altitude.length;
  const half = windowMeters / 2;
  const sx = new Array(n + 1).fill(0);
  const sxx = new Array(n + 1).fill(0);
  const sy = new Array(n + 1).fill(0);
  const sxy = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    const d = distance[i];
    const a = altitude[i];
    sx[i + 1] = sx[i] + d;
    sxx[i + 1] = sxx[i] + d * d;
    sy[i + 1] = sy[i] + a;
    sxy[i + 1] = sxy[i] + d * a;
  }
  const out = new Array(n);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    while (distance[lo] < distance[i] - half) lo++;
    while (hi < n && distance[hi] <= distance[i] + half) hi++;
    const count = hi - lo;
    const sumX = sx[hi] - sx[lo];
    const sumXX = sxx[hi] - sxx[lo];
    const sumY = sy[hi] - sy[lo];
    const sumXY = sxy[hi] - sxy[lo];
    const denom = count * sumXX - sumX * sumX;
    if (count < 2 || Math.abs(denom) < 1e-9) {
      out[i] = count > 0 ? sumY / count : altitude[i];
      continue;
    }
    const slope = (count * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / count;
    out[i] = intercept + slope * distance[i];
  }
  return out;
}
__name(smoothAltitude, "smoothAltitude");
function interpolate(distance, values, target, fromIndex) {
  let i = fromIndex;
  while (i < distance.length - 2 && distance[i + 1] < target) i++;
  const d0 = distance[i];
  const d1 = distance[i + 1];
  const span = d1 - d0;
  const frac = span > 0 ? (target - d0) / span : 0;
  return { value: values[i] + frac * (values[i + 1] - values[i]), index: i };
}
__name(interpolate, "interpolate");
function resample(distance, altitude, step = DEFAULT_STEP) {
  const total = distance[distance.length - 1] - distance[0];
  if (!(total > 0)) return [];
  const start = distance[0];
  const steps = Math.max(1, Math.round(total / step));
  const profile = [];
  let cursor = 0;
  let prev = interpolate(distance, altitude, start, 0);
  for (let k = 1; k <= steps; k++) {
    const target = k === steps ? distance[distance.length - 1] : start + k * step;
    const here = interpolate(distance, altitude, target, cursor);
    cursor = here.index;
    const ds = target - (k === 1 ? start : start + (k - 1) * step);
    if (ds > 0) profile.push({ ds, grade: (here.value - prev.value) / ds });
    prev = here;
  }
  return profile;
}
__name(resample, "resample");
function profileGain(profile) {
  return profile.reduce((sum, { ds, grade }) => sum + Math.max(0, ds * grade), 0);
}
__name(profileGain, "profileGain");
function profileLength(profile) {
  return profile.reduce((sum, { ds }) => sum + ds, 0);
}
__name(profileLength, "profileLength");
function buildProfile(distance, altitude, options = {}) {
  const {
    step = DEFAULT_STEP,
    smoothing = DEFAULT_SMOOTHING,
    totalElevationGain = null,
    gainTolerance = DEFAULT_GAIN_TOLERANCE
  } = options;
  const invalid = /* @__PURE__ */ __name((reason) => ({ profile: null, gain: 0, length: 0, valid: false, reason }), "invalid");
  if (!Array.isArray(distance) || !Array.isArray(altitude)) return invalid("missing streams");
  if (distance.length !== altitude.length) return invalid("stream length mismatch");
  if (distance.length < 3) return invalid("too few samples");
  if (!(distance[distance.length - 1] - distance[0] > 0)) return invalid("zero length");
  const smoothed = smoothAltitude(distance, altitude, smoothing);
  const profile = resample(distance, smoothed, step);
  if (!profile.length) return invalid("resampling produced no steps");
  const gain = profileGain(profile);
  const length = profileLength(profile);
  if (totalElevationGain != null && totalElevationGain > 10) {
    const deviation = Math.abs(gain - totalElevationGain) / totalElevationGain;
    if (deviation > gainTolerance) {
      return {
        profile: null,
        gain,
        length,
        valid: false,
        reason: `elevation gain off by ${Math.round(deviation * 100)}% (profile ${Math.round(gain)} m vs segment ${Math.round(totalElevationGain)} m)`
      };
    }
  }
  return { profile, gain, length, valid: true, reason: null };
}
__name(buildProfile, "buildProfile");
function encodeProfile(profile) {
  if (!profile?.length) return null;
  return JSON.stringify({
    v: 1,
    ds: profile[0].ds,
    lastDs: profile[profile.length - 1].ds,
    grades: profile.map((p) => Number(p.grade.toFixed(5)))
  });
}
__name(encodeProfile, "encodeProfile");

// ../src/lib/mmp.js
var MMP_DURATIONS = [5, 15, 30, 60, 120, 180, 300, 480, 720, 1200, 1800, 3600];
var DEFAULT_MAX_FILL_SECONDS = 5;
function resampleWatts(time, watts, { maxFillSeconds = DEFAULT_MAX_FILL_SECONDS } = {}) {
  const n = Math.min(time?.length ?? 0, watts?.length ?? 0);
  if (n < 2) return new Float64Array(0);
  const start = time[0];
  const total = time[n - 1] - start;
  if (!(total > 0) || !Number.isFinite(total)) return new Float64Array(0);
  const series = new Float64Array(total + 1);
  for (let i = 0; i < n; i++) {
    const at = time[i] - start;
    if (at < 0 || at >= series.length) continue;
    const value = Number.isFinite(watts[i]) ? watts[i] : 0;
    series[at] = value;
    const next = i + 1 < n ? time[i + 1] - start : at + 1;
    const gap = next - at;
    if (gap > 1 && gap <= maxFillSeconds) {
      for (let s = at + 1; s < next && s < series.length; s++) series[s] = value;
    }
  }
  return series;
}
__name(resampleWatts, "resampleWatts");
function meanMaximalPower(series, durations = MMP_DURATIONS) {
  const n = series.length;
  const result = {};
  if (n < 1) return result;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + series[i];
  for (const d of durations) {
    if (d > n) continue;
    let best = -Infinity;
    for (let i = 0; i + d <= n; i++) {
      const mean = (prefix[i + d] - prefix[i]) / d;
      if (mean > best) best = mean;
    }
    if (best > 0) result[d] = best;
  }
  return result;
}
__name(meanMaximalPower, "meanMaximalPower");
function mmpFromStreams(time, watts, options = {}) {
  return meanMaximalPower(resampleWatts(time, watts, options), options.durations);
}
__name(mmpFromStreams, "mmpFromStreams");
function mergeMmpCurves(curves) {
  const best = /* @__PURE__ */ new Map();
  for (const { activityId, startDate = null, mmp } of curves) {
    for (const [key, watts] of Object.entries(mmp || {})) {
      const duration = Number(key);
      if (!Number.isFinite(duration) || !(watts > 0)) continue;
      const current = best.get(duration);
      if (!current || watts > current.watts) {
        best.set(duration, { duration, watts, activityId, startDate });
      }
    }
  }
  return [...best.values()].sort((a, b) => a.duration - b.duration);
}
__name(mergeMmpCurves, "mergeMmpCurves");

// lib/sync.js
var RIDE_SPORT_TYPES = /* @__PURE__ */ new Set([
  "Ride",
  "GravelRide",
  "MountainBikeRide",
  "VirtualRide"
]);
var ACTIVITIES_PER_PAGE = 200;
async function listActivities({ db, token, athleteId, after = 0, page = 1, maxPages = 5, budget }) {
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
      per_page: String(ACTIVITIES_PER_PAGE)
    });
    if (after > 0) query.set("after", String(after));
    let batch;
    try {
      batch = await stravaFetch(`/athlete/activities?${query}`, token, { budget });
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      throw err;
    }
    listed += batch.length;
    const rides = batch.filter((a) => RIDE_SPORT_TYPES.has(a.sport_type ?? a.type)).map((a) => ({ ...a, start_date: toEpoch(a.start_date) }));
    stored += await upsertActivities(db, athleteId, rides);
    currentPage++;
    if (batch.length < ACTIVITIES_PER_PAGE) {
      done = true;
      break;
    }
  }
  if (done) {
    const newest = await maxActivityStartDate(db, athleteId);
    if (newest) await setLastActivitySync(db, athleteId, newest);
  }
  return { done, nextPage: currentPage, listed, stored, rateLimited, retryAfter };
}
__name(listActivities, "listActivities");
var STARRED_PER_PAGE = 200;
var STARRED_MAX_PAGES = 3;
async function importStarredSegments({ db, token, athleteId, budget }) {
  const summaries = [];
  for (let page = 1; page <= STARRED_MAX_PAGES; page++) {
    if (budgetSpent(budget)) return false;
    let batch;
    try {
      batch = await stravaFetch(
        `/segments/starred?page=${page}&per_page=${STARRED_PER_PAGE}`,
        token,
        { budget }
      );
    } catch (err) {
      if (err instanceof StravaError) return false;
      throw err;
    }
    summaries.push(...(batch || []).filter((seg) => seg?.id));
    if (!batch || batch.length < STARRED_PER_PAGE) {
      await seedSegments(db, summaries.map(summaryFromEffortSegment));
      await setStarredSegments(db, athleteId, summaries.map((seg) => seg.id));
      return true;
    }
  }
  return false;
}
__name(importStarredSegments, "importStarredSegments");
async function fetchEffortsBatch({ db, token, athleteId, limit = 20, budget }) {
  const activityIds = await pendingEffortActivities(db, athleteId, limit);
  const efforts = [];
  const segments = /* @__PURE__ */ new Map();
  const completed = [];
  let rateLimited = false;
  let retryAfter = null;
  for (const activityId of activityIds) {
    if (budgetSpent(budget)) break;
    let activity;
    try {
      activity = await stravaFetch(
        `/activities/${activityId}?include_all_efforts=true`,
        token,
        { budget, allow404: true }
      );
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      throw err;
    }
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
        pr_rank: effort.pr_rank
      });
      if (!segments.has(effort.segment.id)) {
        segments.set(effort.segment.id, summaryFromEffortSegment(effort.segment));
      }
    }
    completed.push(activityId);
  }
  await seedSegments(db, [...segments.values()]);
  await upsertSegmentEfforts(db, athleteId, efforts);
  await markEffortsFetched(db, completed);
  return {
    processed: completed.length,
    efforts: efforts.length,
    segments: segments.size,
    rateLimited,
    retryAfter
  };
}
__name(fetchEffortsBatch, "fetchEffortsBatch");
async function fetchSegmentDetailsBatch({ db, token, athleteId, limit = 20, budget }) {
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
    if (!raw) {
      await markSegmentUnavailable(db, segmentId);
      unavailable++;
      continue;
    }
    await upsertSegmentDetail(db, normalizeSegmentDetail(raw));
    await upsertAthleteSegment(db, athleteId, segmentId, {
      pr_elapsed_time: raw.athlete_segment_stats?.pr_elapsed_time,
      effort_count: raw.athlete_segment_stats?.effort_count,
      starred: raw.starred
    });
    processed++;
  }
  return { processed, unavailable, rateLimited, retryAfter };
}
__name(fetchSegmentDetailsBatch, "fetchSegmentDetailsBatch");
async function fetchSegmentProfilesBatch({ db, token, athleteId, limit = 20, budget }) {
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
        `/segments/${id}/streams?keys=distance,altitude&key_by_type=true`,
        token,
        { budget, allow404: true }
      );
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
      if (err instanceof StravaError && err.status >= 400 && err.status < 500) {
        await upsertSegmentProfile(db, id, { profileJson: null, status: "unavailable" });
        unavailable++;
        continue;
      }
      throw err;
    }
    if (!streams) {
      await upsertSegmentProfile(db, id, { profileJson: null, status: "unavailable" });
      unavailable++;
      continue;
    }
    const built = buildProfile(streams.distance?.data, streams.altitude?.data, {
      totalElevationGain: gain
    });
    if (built.valid) {
      await upsertSegmentProfile(db, id, {
        profileJson: encodeProfile(built.profile),
        status: "ok"
      });
      processed++;
    } else {
      await upsertSegmentProfile(db, id, { profileJson: null, status: built.reason });
      rejected++;
    }
  }
  return { processed, unavailable, rejected, rateLimited, retryAfter };
}
__name(fetchSegmentProfilesBatch, "fetchSegmentProfilesBatch");
async function fetchActivityStreamsBatch({ db, token, athleteId, since, limit = 15, budget }) {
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
        `/activities/${activityId}/streams?keys=time,watts&key_by_type=true`,
        token,
        { budget, allow404: true }
      );
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) {
        rateLimited = true;
        retryAfter = err.retryAfter;
        break;
      }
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
__name(fetchActivityStreamsBatch, "fetchActivityStreamsBatch");
function toEpoch(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1e3) : null;
}
__name(toEpoch, "toEpoch");
function summaryFromEffortSegment(s) {
  return {
    id: s.id,
    name: s.name ?? null,
    distance: s.distance ?? null,
    avg_grade: s.average_grade ?? null,
    elev_difference: s.elevation_high != null && s.elevation_low != null ? s.elevation_high - s.elevation_low : null,
    start_lat: s.start_latlng?.[0] ?? null,
    start_lng: s.start_latlng?.[1] ?? null,
    end_lat: s.end_latlng?.[0] ?? null,
    end_lng: s.end_latlng?.[1] ?? null,
    surface: normalizeSurface(s),
    activity_type: s.activity_type ?? null
  };
}
__name(summaryFromEffortSegment, "summaryFromEffortSegment");
function normalizeSegmentDetail(s) {
  const points = s.map?.polyline ?? null;
  const start = s.start_latlng ?? [];
  const end = s.end_latlng ?? [];
  return {
    // Bounding box for the area search; absent if there is no geometry at all.
    ...segmentBounds({
      points,
      start_lat: start[0],
      start_lng: start[1],
      end_lat: end[0],
      end_lng: end[1]
    }) ?? {},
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
    extracted_at: Math.floor(Date.now() / 1e3)
  };
}
__name(normalizeSegmentDetail, "normalizeSegmentDetail");
function normalizeSurface(segment) {
  const type = (segment.segment_type || segment.activity_type || "").toLowerCase();
  return ["mtb", "trail", "dirt", "gravel"].some((t) => type.includes(t)) ? "unpaved" : "paved";
}
__name(normalizeSurface, "normalizeSurface");

// worker.js
var CACHE_TTL_DAYS = 90;
var REFRESH_MIN_AGE_DAYS = 7;
var LIST_PAGES_PER_CALL = 5;
var EFFORTS_PER_STEP = 20;
var SEGMENTS_PER_STEP = 20;
var PROFILES_PER_STEP = 20;
var STREAMS_PER_STEP = 12;
var GEAR_PER_CALL = 5;
var STARRED_PAGES = 3;
var STARRED_REFRESH_HOURS = 6;
var MODEL_WINDOW_DAYS = 90;
var RATE_LIMIT_RESERVE = 10;
var EXPLORE_MAX_PER_WINDOW = 30;
var EXPLORE_WINDOW_SECONDS = 300;
var worker_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (parts[0] === "exchange" && request.method === "POST") {
        return await handleExchange(request, env);
      }
      if (parts[0] === "refresh-token" && request.method === "POST") {
        return await handleRefreshToken(request, env);
      }
      if (parts[0] !== "api") return json({ error: "Not found" }, 404);
      if (parts[1] === "athlete" && request.method === "GET") {
        return await handleAthlete(request, env);
      }
      if (parts[1] === "sync" && request.method === "POST") {
        if (parts[2] === "start") return await handleSyncStart(request, env);
        if (parts[2] === "step") return await handleSyncStep(request, env);
      }
      if (parts[1] === "model" && !parts[2]) {
        if (request.method === "GET") return await handleGetModel(request, env);
        if (request.method === "PUT") return await handlePutModel(request, env);
      }
      if (parts[1] === "efforts" && !parts[2] && request.method === "GET") {
        return await handleEfforts(request, env, url);
      }
      if (parts[1] === "explore" && !parts[2] && request.method === "GET") {
        return await handleExplore(request, env, url);
      }
      if (parts[1] === "ridden-segments" && !parts[2] && request.method === "GET") {
        return await handleRiddenSegments(request, env);
      }
      if (parts[1] === "activities" && request.method === "GET") {
        if (!parts[2]) return await handleActivities(request, env);
        const activityId = Number(parts[2]);
        if (!Number.isSafeInteger(activityId) || activityId <= 0) {
          return json({ error: "Invalid activity ID" }, 400);
        }
        if (parts[3] === "efforts" && !parts[4]) {
          return await handleActivityEfforts(request, env, activityId);
        }
      }
      if (parts[1] === "gear") {
        if (!parts[2] && request.method === "GET") return await handleGear(request, env);
        if (parts[2] && !parts[3] && request.method === "PUT") {
          if (!/^[a-z]?\d{1,20}$/i.test(parts[2])) return json({ error: "Invalid gear ID" }, 400);
          return await handleSetGear(request, env, parts[2]);
        }
      }
      if (parts[1] === "segments") {
        if (!parts[2] && request.method === "GET") {
          return await handleSegmentList(request, env);
        }
        const segmentId = parseInt(parts[2], 10);
        if (isNaN(segmentId)) return json({ error: "Invalid segment ID" }, 400);
        if (parts[3] === "refresh" && request.method === "POST") {
          return await handleRefresh(request, env, segmentId);
        }
        if (request.method === "GET") {
          return await handleSegment(request, env, segmentId);
        }
      }
      return json({ error: "Not found" }, 404);
    } catch (err) {
      return errorResponse(err);
    }
  }
};
async function requireAthlete(request, env, { budget = null } = {}) {
  const token = getBearerToken(request);
  if (!token) throw new ApiError(401, "Authorization required");
  const cached = await getCachedAthleteId(env.DB, token);
  if (cached) return { token, athleteId: cached };
  const athlete = await stravaFetch("/athlete", token, { budget });
  await upsertAthlete(env.DB, athlete);
  await cacheAthleteId(env.DB, token, athlete.id);
  await pruneTokenCache(env.DB);
  return { token, athleteId: athlete.id, athlete };
}
__name(requireAthlete, "requireAthlete");
async function handleAthlete(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const [athlete, counts] = await Promise.all([
    getAthlete(env.DB, athleteId),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS))
  ]);
  return json({
    athlete: athlete || { id: athleteId },
    counts,
    neverSynced: !athlete?.last_activity_sync
  });
}
__name(handleAthlete, "handleAthlete");
async function handleSyncStart(request, env) {
  const body = await readJson(request);
  const budget = createBudget({
    maxCalls: LIST_PAGES_PER_CALL + 2 + GEAR_PER_CALL + STARRED_PAGES,
    reserve: RATE_LIMIT_RESERVE
  });
  const { token, athleteId, athlete } = await requireAthlete(request, env, { budget });
  const page = Math.max(1, parseInt(body.page, 10) || 1);
  let profile = athlete;
  if (page === 1 && !athlete) {
    profile = await stravaFetch("/athlete", token, { budget });
    await upsertAthlete(env.DB, profile);
  }
  if (profile?.bikes) await upsertGearList(env.DB, athleteId, profile.bikes);
  const stored = await getAthlete(env.DB, athleteId);
  const after = page === 1 ? stored?.last_activity_sync ?? 0 : parseInt(body.after, 10) || 0;
  const result = await listActivities({
    db: env.DB,
    token,
    athleteId,
    after,
    page,
    maxPages: LIST_PAGES_PER_CALL,
    budget
  });
  if (result.done && !result.rateLimited) {
    await fetchGearTypes(env.DB, token, athleteId, budget);
    const lastStarred = stored?.starred_synced_at ?? 0;
    if (Date.now() / 1e3 - lastStarred > STARRED_REFRESH_HOURS * 3600) {
      await importStarredSegments({ db: env.DB, token, athleteId, budget });
    }
  }
  return json({
    phase: "list",
    ...result,
    after,
    athlete: await getAthlete(env.DB, athleteId),
    counts: await syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS)),
    ...mergeRateLimit(result, budget)
  });
}
__name(handleSyncStart, "handleSyncStart");
async function handleSyncStep(request, env) {
  const body = await readJson(request);
  const limit = clamp(parseInt(body.limit, 10) || EFFORTS_PER_STEP, 1, 40);
  const budget = createBudget({ maxCalls: limit + 1, reserve: RATE_LIMIT_RESERVE });
  const { token, athleteId } = await requireAthlete(request, env, { budget });
  let phase = "efforts";
  let result = await fetchEffortsBatch({ db: env.DB, token, athleteId, limit, budget });
  const exhausted = /* @__PURE__ */ __name((r) => r.processed === 0 && !r.rateLimited, "exhausted");
  if (exhausted(result)) {
    phase = "segments";
    result = await fetchSegmentDetailsBatch({
      db: env.DB,
      token,
      athleteId,
      limit: Math.min(limit, SEGMENTS_PER_STEP),
      budget
    });
    if (exhausted(result) && !result.unavailable) {
      phase = "profiles";
      result = await fetchSegmentProfilesBatch({
        db: env.DB,
        token,
        athleteId,
        limit: Math.min(limit, PROFILES_PER_STEP),
        budget
      });
      if (exhausted(result) && !result.unavailable && !result.rejected) {
        phase = "streams";
        result = await fetchActivityStreamsBatch({
          db: env.DB,
          token,
          athleteId,
          since: windowStart(MODEL_WINDOW_DAYS),
          limit: Math.min(limit, STREAMS_PER_STEP),
          budget
        });
      }
    }
  }
  const counts = await syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS));
  const remaining = counts.efforts_pending + counts.segments_pending + counts.profiles_pending + counts.streams_pending;
  return json({
    phase,
    ...result,
    remaining,
    done: remaining === 0,
    counts,
    ...mergeRateLimit(result, budget)
  });
}
__name(handleSyncStep, "handleSyncStep");
async function handleGetModel(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const since = windowStart(MODEL_WINDOW_DAYS);
  const [athlete, curves, counts] = await Promise.all([
    getAthlete(env.DB, athleteId),
    listActivityMmp(env.DB, athleteId, since),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS))
  ]);
  return json({
    athlete,
    mmp: mergeMmpCurves(curves),
    activities: curves.length,
    windowDays: MODEL_WINDOW_DAYS,
    streamsPending: counts.streams_pending,
    stored: athlete?.cp ? {
      cp: athlete.cp,
      wPrime: athlete.w_prime,
      pMax: athlete.p_max,
      source: athlete.model_source,
      fittedAt: athlete.model_fitted_at,
      confidence: parseJson(athlete.model_confidence)
    } : null
  });
}
__name(handleGetModel, "handleGetModel");
async function handlePutModel(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const body = await readJson(request);
  const cp = Number(body.cp);
  const wPrime = Number(body.wPrime);
  const pMax = Number(body.pMax);
  if (![cp, wPrime, pMax].every((v) => Number.isFinite(v) && v > 0) || pMax <= cp) {
    return json({ error: "Invalid model parameters" }, 400);
  }
  await saveAthleteModel(env.DB, athleteId, {
    cp,
    wPrime,
    pMax,
    source: String(body.source || "measured").slice(0, 32),
    confidence: body.confidence
  });
  return json({ ok: true, athlete: await getAthlete(env.DB, athleteId) });
}
__name(handlePutModel, "handlePutModel");
async function handleEfforts(request, env, url) {
  const { athleteId } = await requireAthlete(request, env);
  const days = clamp(parseInt(url.searchParams.get("window"), 10) || MODEL_WINDOW_DAYS, 7, 730);
  const efforts = await listEstimationEfforts(env.DB, athleteId, { since: windowStart(days) });
  return json({ efforts, windowDays: days });
}
__name(handleEfforts, "handleEfforts");
async function handleSegmentList(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const [segments, counts] = await Promise.all([
    listAthleteSegments(env.DB, athleteId),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS))
  ]);
  return json({ segments, counts });
}
__name(handleSegmentList, "handleSegmentList");
async function fetchGearTypes(db, token, athleteId, budget) {
  const ids = await pendingGear(db, athleteId, GEAR_PER_CALL);
  for (const id of ids) {
    if (budget.calls >= budget.maxCalls) break;
    try {
      const gear = await stravaFetch(`/gear/${encodeURIComponent(id)}`, token, { budget, allow404: true });
      await saveGearDetail(db, athleteId, id, gear);
    } catch (err) {
      if (err instanceof StravaError && err.status === 429) break;
      console.warn(`Gear ${id} not fetched:`, err?.message || err);
      await saveGearDetail(db, athleteId, id, null);
    }
  }
}
__name(fetchGearTypes, "fetchGearTypes");
async function handleGear(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  return json({ gear: await listGear(env.DB, athleteId) });
}
__name(handleGear, "handleGear");
async function handleSetGear(request, env, gearId) {
  const { athleteId } = await requireAthlete(request, env);
  const body = await readJson(request);
  const road = body.road == null ? null : !!body.road;
  if (!await setGearRoad(env.DB, athleteId, gearId, road)) {
    return json({ error: "Unknown gear" }, 404);
  }
  return json({ gear: await listGear(env.DB, athleteId) });
}
__name(handleSetGear, "handleSetGear");
async function handleRiddenSegments(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  return json({ segments: await listRiddenSegments(env.DB, athleteId) });
}
__name(handleRiddenSegments, "handleRiddenSegments");
async function handleActivities(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const [activities, counts] = await Promise.all([
    listAthleteActivities(env.DB, athleteId),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS))
  ]);
  return json({ activities, counts });
}
__name(handleActivities, "handleActivities");
async function handleActivityEfforts(request, env, activityId) {
  const { athleteId } = await requireAthlete(request, env);
  return json({ efforts: await listActivityEfforts(env.DB, athleteId, activityId) });
}
__name(handleActivityEfforts, "handleActivityEfforts");
async function handleExplore(request, env, url) {
  const parsed = parseBounds(url.searchParams.get("bounds") || "");
  if (!parsed.ok) throw new ApiError(400, parsed.message, parsed.code);
  const limit = clamp(
    parseInt(url.searchParams.get("limit"), 10) || EXPLORE_DEFAULT_LIMIT,
    1,
    EXPLORE_MAX_LIMIT
  );
  const { athleteId } = await requireAthlete(request, env);
  const slot = await takeExploreSlot(env.DB, athleteId, {
    max: EXPLORE_MAX_PER_WINDOW,
    windowSeconds: EXPLORE_WINDOW_SECONDS
  });
  if (!slot.allowed) {
    return json({
      error: "Too many searches \u2014 try again shortly",
      code: "explore_throttled",
      retryAfter: slot.retryAfter
    }, 429);
  }
  await backfillSegmentBounds(env.DB);
  const { segments, truncated } = await exploreSegments(env.DB, athleteId, parsed.bounds, limit);
  return json({ segments, truncated, limit });
}
__name(handleExplore, "handleExplore");
async function handleSegment(request, env, segmentId) {
  const cached = await getSegment(env.DB, segmentId);
  if (cached?.detail_fetched === 1 && isFresh(cached.extracted_at)) {
    return json({ ...cached, _source: "cache" });
  }
  const token = getBearerToken(request);
  if (!token) return json({ error: "Authorization required" }, 401);
  const raw = await stravaFetch(`/segments/${segmentId}`, token, { allow404: true });
  if (!raw) return json({ error: "Segment not found on Strava" }, 404);
  const segment = normalizeSegmentDetail(raw);
  await upsertSegmentDetail(env.DB, segment);
  await recordAthleteStats(request, env, segmentId, raw);
  return json({ ...segment, _source: cached ? "stale" : "miss" });
}
__name(handleSegment, "handleSegment");
async function handleRefresh(request, env, segmentId) {
  const token = getBearerToken(request);
  if (!token) return json({ error: "Authorization required" }, 401);
  const cached = await getSegment(env.DB, segmentId);
  if (cached?.extracted_at && !isRefreshable(cached.extracted_at)) {
    return json({
      refreshAllowed: false,
      message: `Segment was updated less than ${REFRESH_MIN_AGE_DAYS} days ago`,
      extractedAt: cached.extracted_at
    });
  }
  const raw = await stravaFetch(`/segments/${segmentId}`, token, { allow404: true });
  if (!raw) return json({ error: "Segment not found on Strava" }, 404);
  const segment = normalizeSegmentDetail(raw);
  await upsertSegmentDetail(env.DB, segment);
  await recordAthleteStats(request, env, segmentId, raw);
  return json({ ...segment, refreshAllowed: true, _source: "refresh" });
}
__name(handleRefresh, "handleRefresh");
async function recordAthleteStats(request, env, segmentId, raw) {
  if (!raw.athlete_segment_stats) return;
  try {
    const { athleteId } = await requireAthlete(request, env);
    await upsertAthleteSegment(env.DB, athleteId, segmentId, {
      pr_elapsed_time: raw.athlete_segment_stats.pr_elapsed_time,
      effort_count: raw.athlete_segment_stats.effort_count,
      starred: raw.starred
    });
  } catch {
  }
}
__name(recordAthleteStats, "recordAthleteStats");
async function handleExchange(request, env) {
  const { code } = await readJson(request);
  if (!code) return json({ error: "Missing code" }, 400);
  return oauthToken(env, { code, grant_type: "authorization_code" });
}
__name(handleExchange, "handleExchange");
async function handleRefreshToken(request, env) {
  const { refresh_token } = await readJson(request);
  if (!refresh_token) return json({ error: "Missing refresh_token" }, 400);
  return oauthToken(env, { refresh_token, grant_type: "refresh_token" });
}
__name(handleRefreshToken, "handleRefreshToken");
async function oauthToken(env, params) {
  const res = await fetch(`${STRAVA_OAUTH_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      ...params
    })
  });
  const data = await res.json();
  if (!res.ok) return json({ error: data.message || "OAuth request failed" }, res.status);
  return json({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at,
    // Present on an authorization_code exchange; lets the client show who is
    // connected without spending a /athlete request.
    athlete: data.athlete ? { id: data.athlete.id, sex: data.athlete.sex } : void 0
  });
}
__name(oauthToken, "oauthToken");
function isFresh(extractedAt) {
  if (!extractedAt) return false;
  return Math.floor(Date.now() / 1e3) - extractedAt < CACHE_TTL_DAYS * 86400;
}
__name(isFresh, "isFresh");
function isRefreshable(extractedAt) {
  return Math.floor(Date.now() / 1e3) - extractedAt >= REFRESH_MIN_AGE_DAYS * 86400;
}
__name(isRefreshable, "isRefreshable");
var ApiError = class extends Error {
  static {
    __name(this, "ApiError");
  }
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
};
function getBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : null;
}
__name(getBearerToken, "getBearerToken");
async function readJson(request) {
  try {
    return await request.json() || {};
  } catch {
    return {};
  }
}
__name(readJson, "readJson");
function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}
__name(clamp, "clamp");
function windowStart(days) {
  return Math.floor(Date.now() / 1e3) - days * 86400;
}
__name(windowStart, "windowStart");
function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
__name(parseJson, "parseJson");
function mergeRateLimit(result, budget) {
  const budgetStopped = budget.limited || budget.reason === "short" || budget.reason === "daily";
  const rateLimited = !!result.rateLimited || budgetStopped;
  return {
    rateLimited,
    retryAfter: rateLimited ? result.retryAfter ?? budget.retryAfter : null,
    budgetStopped: budget.reason,
    requestsLeft: budget.shortRemaining
  };
}
__name(mergeRateLimit, "mergeRateLimit");
function errorResponse(err) {
  if (err instanceof ApiError) {
    return json({ error: err.message, code: err.code }, err.status);
  }
  if (err instanceof StravaError) {
    if (err.status === 429) {
      return json({ error: "Strava rate limit reached", code: "rate_limited", retryAfter: err.retryAfter }, 429);
    }
    if (isScopeError(err)) {
      return json({
        error: "Strava denied access. Reconnect to grant activity permissions.",
        code: "scope_required"
      }, 403);
    }
    return json({ error: err.message, code: "strava_error" }, err.status);
  }
  console.error("Worker error:", err?.stack || err);
  return json({
    error: `Internal error: ${String(err?.message || err).slice(0, 300)}`,
    code: "internal_error"
  }, 500);
}
__name(errorResponse, "errorResponse");
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}
__name(json, "json");
export {
  worker_default as default
};
//# sourceMappingURL=worker.js.map
