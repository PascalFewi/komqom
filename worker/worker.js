/**
 * KOM QOM — Cloudflare Worker
 *
 * OAuth exchange + the athlete's segment data. Since 2026-09-01 Strava limits
 * GET /segments/explore to Extended Access apps, so segments are no longer
 * discovered by map area — they are discovered by walking the athlete's own
 * activities. That bulk work lives here rather than in the browser, because it
 * needs a rate-limit budget and a cache that survives a page reload.
 *
 * Endpoints:
 *   POST /exchange                   OAuth code → tokens
 *   POST /refresh-token              refresh token → tokens
 *   GET  /api/athlete                stored profile + sync progress
 *   POST /api/sync/start             list activities (one page batch per call)
 *   POST /api/sync/step              drain the efforts / detail / profile queues
 *   GET  /api/model                  fitted model + the athlete's MMP curve
 *   PUT  /api/model                  store a model fitted on the client
 *   GET  /api/efforts                efforts usable as power estimates
 *   GET  /api/segments               every segment this athlete has ridden
 *   GET  /api/explore?bounds=s,w,n,e segments in a map area the athlete has not ridden
 *   GET  /api/ridden-segments        lean table of every ridden segment, drawable or not
 *   GET  /api/activities             the athlete's rides and what the sync got from each
 *   GET  /api/activities/:id/efforts the athlete's own efforts on one ride
 *   GET  /api/gear                   the athlete's bikes and whether each counts as road
 *   PUT  /api/gear/:id               mark a bike as road bike or not ({ road: true|false|null })
 *   GET  /api/segments/:id           cache-first detail lookup
 *   POST /api/segments/:id/refresh   force re-fetch (KOMs change; geometry doesn't)
 *
 * Auth:
 *   The athlete's Strava token is passed as Authorization: Bearer <token> and
 *   forwarded to Strava. Only a SHA-256 hash of it is stored, as the key of the
 *   token → athlete_id lookup that saves a /athlete call on every sync step.
 *
 * Environment (wrangler.toml + secrets):
 *   DB, STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET
 */

import { StravaError, stravaFetch, createBudget, isScopeError, STRAVA_OAUTH_BASE } from './lib/strava.js';
import {
  getCachedAthleteId, cacheAthleteId, pruneTokenCache,
  getAthlete, upsertAthlete, getSegment, upsertSegmentDetail, upsertAthleteSegment,
  listAthleteSegments, syncCounts,
  backfillSegmentBounds, exploreSegments, takeExploreSlot,
  listRiddenSegments, listAthleteActivities, listActivityEfforts,
  upsertGearList, pendingGear, saveGearDetail, listGear, setGearRoad,
  listActivityMmp, listEstimationEfforts, saveAthleteModel,
} from './lib/db.js';
import {
  listActivities, fetchEffortsBatch, fetchSegmentDetailsBatch, importStarredSegments,
  fetchSegmentProfilesBatch, fetchActivityStreamsBatch, normalizeSegmentDetail,
} from './lib/sync.js';
import { mergeMmpCurves } from '../src/lib/mmp.js';
import { parseBounds, EXPLORE_DEFAULT_LIMIT, EXPLORE_MAX_LIMIT } from '../src/lib/geoBounds.js';

// ─── Config ────────────────────────────────────────────────────────────────

const CACHE_TTL_DAYS       = 90;   // re-fetch a segment detail older than this
const REFRESH_MIN_AGE_DAYS = 7;    // minimum age before a manual refresh is allowed

// Per-request work limits. Both are bounded by Cloudflare's subrequest budget
// and by how long a user is willing to wait for one step to answer.
const LIST_PAGES_PER_CALL   = 5;   // × 200 activities
const EFFORTS_PER_STEP      = 20;  // 1 Strava request each
const SEGMENTS_PER_STEP     = 20;  // 1 Strava request each
const PROFILES_PER_STEP     = 20;  // 1 Strava request each (elevation streams)
const STREAMS_PER_STEP      = 12;  // 1 Strava request each; responses are large
const GEAR_PER_CALL         = 5;   // 1 Strava request per bike, once per bike ever
const STARRED_PAGES         = 3;   // × 200 favourites
const STARRED_REFRESH_HOURS = 6;   // re-import favourites at most this often

// How far back the power model looks. Critical power moves with fitness, so a
// personal best from three years ago says nothing about today's form.
const MODEL_WINDOW_DAYS     = 90;
const RATE_LIMIT_RESERVE    = 10;  // requests left untouched for interactive use

// Area search. It costs no Strava requests, only database reads, so the limits
// exist to keep one client from scanning the table in a loop: the search runs
// on a button press, covers a bounded area, returns a bounded number of rows,
// and each athlete gets a fixed number of searches per window.
const EXPLORE_MAX_PER_WINDOW = 30;
const EXPLORE_WINDOW_SECONDS = 300;

// ─── Router ────────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    try {
      // ── OAuth ──────────────────────────────────────────────────────────
      if (parts[0] === 'exchange' && request.method === 'POST') {
        return await handleExchange(request, env);
      }
      if (parts[0] === 'refresh-token' && request.method === 'POST') {
        return await handleRefreshToken(request, env);
      }

      if (parts[0] !== 'api') return json({ error: 'Not found' }, 404);

      // ── Athlete ────────────────────────────────────────────────────────
      if (parts[1] === 'athlete' && request.method === 'GET') {
        return await handleAthlete(request, env);
      }

      // ── Sync ───────────────────────────────────────────────────────────
      if (parts[1] === 'sync' && request.method === 'POST') {
        if (parts[2] === 'start') return await handleSyncStart(request, env);
        if (parts[2] === 'step')  return await handleSyncStep(request, env);
      }

      // ── Power model ────────────────────────────────────────────────────
      if (parts[1] === 'model' && !parts[2]) {
        if (request.method === 'GET') return await handleGetModel(request, env);
        if (request.method === 'PUT') return await handlePutModel(request, env);
      }

      if (parts[1] === 'efforts' && !parts[2] && request.method === 'GET') {
        return await handleEfforts(request, env, url);
      }

      // ── Explore ────────────────────────────────────────────────────────
      if (parts[1] === 'explore' && !parts[2] && request.method === 'GET') {
        return await handleExplore(request, env, url);
      }

      // ── Overview pages ─────────────────────────────────────────────────
      if (parts[1] === 'ridden-segments' && !parts[2] && request.method === 'GET') {
        return await handleRiddenSegments(request, env);
      }
      if (parts[1] === 'activities' && request.method === 'GET') {
        if (!parts[2]) return await handleActivities(request, env);

        const activityId = Number(parts[2]);
        if (!Number.isSafeInteger(activityId) || activityId <= 0) {
          return json({ error: 'Invalid activity ID' }, 400);
        }
        if (parts[3] === 'efforts' && !parts[4]) {
          return await handleActivityEfforts(request, env, activityId);
        }
      }

      // ── Bikes ──────────────────────────────────────────────────────────
      if (parts[1] === 'gear') {
        if (!parts[2] && request.method === 'GET') return await handleGear(request, env);
        if (parts[2] && !parts[3] && request.method === 'PUT') {
          if (!/^[a-z]?\d{1,20}$/i.test(parts[2])) return json({ error: 'Invalid gear ID' }, 400);
          return await handleSetGear(request, env, parts[2]);
        }
      }

      // ── Segments ───────────────────────────────────────────────────────
      if (parts[1] === 'segments') {
        // GET /api/segments — the athlete's ridden segments
        if (!parts[2] && request.method === 'GET') {
          return await handleSegmentList(request, env);
        }

        const segmentId = parseInt(parts[2], 10);
        if (isNaN(segmentId)) return json({ error: 'Invalid segment ID' }, 400);

        if (parts[3] === 'refresh' && request.method === 'POST') {
          return await handleRefresh(request, env, segmentId);
        }
        if (request.method === 'GET') {
          return await handleSegment(request, env, segmentId);
        }
      }

      return json({ error: 'Not found' }, 404);
    } catch (err) {
      return errorResponse(err);
    }
  },
};

// ─── Caller identity ───────────────────────────────────────────────────────

/**
 * Resolve the caller's athlete id from their bearer token.
 *
 * The token → athlete mapping is cached by hash so a 20-activity sync step
 * spends 20 Strava requests, not 21. A cache miss costs one /athlete call,
 * which also refreshes the stored weight/FTP/sex.
 */
async function requireAthlete(request, env, { budget = null } = {}) {
  const token = getBearerToken(request);
  if (!token) throw new ApiError(401, 'Authorization required');

  const cached = await getCachedAthleteId(env.DB, token);
  if (cached) return { token, athleteId: cached };

  const athlete = await stravaFetch('/athlete', token, { budget });
  await upsertAthlete(env.DB, athlete);
  await cacheAthleteId(env.DB, token, athlete.id);
  await pruneTokenCache(env.DB);

  return { token, athleteId: athlete.id, athlete };
}

// ─── GET /api/athlete ──────────────────────────────────────────────────────

async function handleAthlete(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const [athlete, counts] = await Promise.all([
    getAthlete(env.DB, athleteId),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS)),
  ]);

  return json({
    athlete: athlete || { id: athleteId },
    counts,
    neverSynced: !athlete?.last_activity_sync,
  });
}

// ─── POST /api/sync/start ──────────────────────────────────────────────────

/**
 * Phase 1: list the athlete's activities.
 *
 * Paged rather than exhaustive so one call can't blow the subrequest limit on a
 * ten-year history: the client repeats with the returned `nextPage` until `done`.
 */
async function handleSyncStart(request, env) {
  const body = await readJson(request);
  // +2: identifying the athlete and refreshing the profile are not pages.
  const budget = createBudget({
    maxCalls: LIST_PAGES_PER_CALL + 2 + GEAR_PER_CALL + STARRED_PAGES,
    reserve: RATE_LIMIT_RESERVE,
  });
  const { token, athleteId, athlete } = await requireAthlete(request, env, { budget });
  const page = Math.max(1, parseInt(body.page, 10) || 1);

  // Refresh the profile once per sync — weight and FTP feed the power model, and
  // sex decides KOM vs QOM. requireAthlete already fetched it if the token was
  // new, so only pay for it again on a warm cache, and only on the first page.
  let profile = athlete;
  if (page === 1 && !athlete) {
    profile = await stravaFetch('/athlete', token, { budget });
    await upsertAthlete(env.DB, profile);
  }
  // The profile lists the athlete's bikes; what kind each one is comes below.
  if (profile?.bikes) await upsertGearList(env.DB, athleteId, profile.bikes);

  const stored = await getAthlete(env.DB, athleteId);
  // A resumed pass must not move the cursor forward mid-flight.
  const after = page === 1 ? (stored?.last_activity_sync ?? 0) : (parseInt(body.after, 10) || 0);

  const result = await listActivities({
    db: env.DB, token, athleteId, after, page,
    maxPages: LIST_PAGES_PER_CALL, budget,
  });

  // Once the listing is through, learn the type of any bike not seen before.
  // One request per bike, ever — the answer decides the Road filter.
  if (result.done && !result.rateLimited) {
    await fetchGearTypes(env.DB, token, athleteId, budget);

    // Favourites, ridden or not. Unstarring in Strava shows up here within a
    // few hours; between refreshes this costs nothing.
    const lastStarred = stored?.starred_synced_at ?? 0;
    if (Date.now() / 1000 - lastStarred > STARRED_REFRESH_HOURS * 3600) {
      await importStarredSegments({ db: env.DB, token, athleteId, budget });
    }
  }

  return json({
    phase: 'list',
    ...result,
    after,
    athlete: await getAthlete(env.DB, athleteId),
    counts: await syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS)),
    ...mergeRateLimit(result, budget),
  });
}

// ─── POST /api/sync/step ───────────────────────────────────────────────────

/**
 * Phases 2 to 4: efforts for queued activities, then details for the segments
 * those efforts revealed, then their elevation profiles. One endpoint for all
 * of them so the client stays a single "call until done" loop.
 *
 * Order per step: efforts first (they reveal the segments), then *profiles*
 * for segments that already have their detail, then the next batch of
 * details. So details and profiles alternate and each segment is finished —
 * route, KOM time and the integrated power model — soon after it appears,
 * instead of every segment waiting on the average-grade formula until the
 * last of thousands of details has been fetched. Same number of requests.
 */
async function handleSyncStep(request, env) {
  const body = await readJson(request);
  const limit = clamp(parseInt(body.limit, 10) || EFFORTS_PER_STEP, 1, 40);
  const budget = createBudget({ maxCalls: limit + 1, reserve: RATE_LIMIT_RESERVE });
  const { token, athleteId } = await requireAthlete(request, env, { budget });

  let phase = 'efforts';
  let result = await fetchEffortsBatch({ db: env.DB, token, athleteId, limit, budget });

  // An empty queue moves us to the next phase — but not if a rate limit is what
  // stopped us, since the next phase would just burn the request we don't have.
  const exhausted = (r) => r.processed === 0 && !r.rateLimited;

  if (exhausted(result)) {
    phase = 'profiles';
    result = await fetchSegmentProfilesBatch({
      db: env.DB, token, athleteId,
      limit: Math.min(limit, PROFILES_PER_STEP), budget,
    });

    // A rejected or unavailable profile is progress, not an empty queue.
    if (exhausted(result) && !result.unavailable && !result.rejected) {
      phase = 'segments';
      result = await fetchSegmentDetailsBatch({
        db: env.DB, token, athleteId,
        limit: Math.min(limit, SEGMENTS_PER_STEP), budget,
      });

      // Details also "do work" by parking segments Strava won't serve.
      if (exhausted(result) && !result.unavailable) {
        phase = 'streams';
        result = await fetchActivityStreamsBatch({
          db: env.DB, token, athleteId,
          since: windowStart(MODEL_WINDOW_DAYS),
          limit: Math.min(limit, STREAMS_PER_STEP), budget,
        });
      }
    }
  }

  const counts = await syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS));
  const remaining = counts.efforts_pending + counts.segments_pending
    + counts.profiles_pending + counts.streams_pending;

  return json({
    phase,
    ...result,
    remaining,
    done: remaining === 0,
    counts,
    ...mergeRateLimit(result, budget),
  });
}

// ─── GET /api/model ────────────────────────────────────────────────────────

/**
 * The athlete's mean-maximal power curve plus whatever model is stored.
 *
 * The curve is merged here (twelve rows out of however many activities), but
 * the *fit* happens on the client. Nelder–Mead with the confidence check is
 * three or four fits back to back, which is nothing in a browser and awkward
 * inside a Worker's CPU limit — and the client needs the curve anyway, to show
 * which ride produced each point.
 */
async function handleGetModel(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const since = windowStart(MODEL_WINDOW_DAYS);

  const [athlete, curves, counts] = await Promise.all([
    getAthlete(env.DB, athleteId),
    listActivityMmp(env.DB, athleteId, since),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS)),
  ]);

  return json({
    athlete,
    mmp: mergeMmpCurves(curves),
    activities: curves.length,
    windowDays: MODEL_WINDOW_DAYS,
    streamsPending: counts.streams_pending,
    stored: athlete?.cp
      ? {
          cp: athlete.cp,
          wPrime: athlete.w_prime,
          pMax: athlete.p_max,
          source: athlete.model_source,
          fittedAt: athlete.model_fitted_at,
          confidence: parseJson(athlete.model_confidence),
        }
      : null,
  });
}

// ─── PUT /api/model ────────────────────────────────────────────────────────

/** Persist a model the client fitted. Stored per kilogram, like the reference. */
async function handlePutModel(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const body = await readJson(request);

  const cp = Number(body.cp);
  const wPrime = Number(body.wPrime);
  const pMax = Number(body.pMax);

  if (![cp, wPrime, pMax].every((v) => Number.isFinite(v) && v > 0) || pMax <= cp) {
    return json({ error: 'Invalid model parameters' }, 400);
  }

  await saveAthleteModel(env.DB, athleteId, {
    cp, wPrime, pMax,
    source: String(body.source || 'measured').slice(0, 32),
    confidence: body.confidence,
  });

  return json({ ok: true, athlete: await getAthlete(env.DB, athleteId) });
}

// ─── GET /api/efforts ──────────────────────────────────────────────────────

/**
 * Efforts an athlete without a power meter can be measured by.
 *
 * Only the effort rows are returned, not the segments: the client already holds
 * every segment, profile included, so it joins them locally and runs the same
 * simulation it uses for KOM times.
 */
async function handleEfforts(request, env, url) {
  const { athleteId } = await requireAthlete(request, env);
  const days = clamp(parseInt(url.searchParams.get('window'), 10) || MODEL_WINDOW_DAYS, 7, 730);

  const efforts = await listEstimationEfforts(env.DB, athleteId, { since: windowStart(days) });

  return json({ efforts, windowDays: days });
}

// ─── GET /api/segments ─────────────────────────────────────────────────────

async function handleSegmentList(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const [segments, counts] = await Promise.all([
    listAthleteSegments(env.DB, athleteId),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS)),
  ]);
  return json({ segments, counts });
}

// ─── Bikes ─────────────────────────────────────────────────────────────────

async function fetchGearTypes(db, token, athleteId, budget) {
  const ids = await pendingGear(db, athleteId, GEAR_PER_CALL);
  for (const id of ids) {
    if (budget.calls >= budget.maxCalls) break;
    try {
      const gear = await stravaFetch(`/gear/${encodeURIComponent(id)}`, token, { budget, allow404: true });
      await saveGearDetail(db, athleteId, id, gear);
    } catch (err) {
      // A bike is a nice-to-have for the filter; never fail the sync over it.
      if (err instanceof StravaError && err.status === 429) break;
      console.warn(`Gear ${id} not fetched:`, err?.message || err);
      await saveGearDetail(db, athleteId, id, null);
    }
  }
}

async function handleGear(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  return json({ gear: await listGear(env.DB, athleteId) });
}

async function handleSetGear(request, env, gearId) {
  const { athleteId } = await requireAthlete(request, env);
  const body = await readJson(request);
  const road = body.road == null ? null : !!body.road;

  if (!(await setGearRoad(env.DB, athleteId, gearId, road))) {
    return json({ error: 'Unknown gear' }, 404);
  }
  return json({ gear: await listGear(env.DB, athleteId) });
}

// ─── Overview pages ────────────────────────────────────────────────────────
// Read-only views of what the sync has stored for the caller. No Strava
// requests, and every query is pinned to the caller's athlete id.

async function handleRiddenSegments(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  return json({ segments: await listRiddenSegments(env.DB, athleteId) });
}

async function handleActivities(request, env) {
  const { athleteId } = await requireAthlete(request, env);
  const [activities, counts] = await Promise.all([
    listAthleteActivities(env.DB, athleteId),
    syncCounts(env.DB, athleteId, windowStart(MODEL_WINDOW_DAYS)),
  ]);
  return json({ activities, counts });
}

async function handleActivityEfforts(request, env, activityId) {
  const { athleteId } = await requireAthlete(request, env);
  return json({ efforts: await listActivityEfforts(env.DB, athleteId, activityId) });
}

// ─── GET /api/explore ──────────────────────────────────────────────────────

/**
 * Our own replacement for Strava's /segments/explore: segments inside a map
 * area, served from the shared D1 table instead of from Strava.
 *
 * Returns only segments the caller has not ridden, and only segment-level
 * columns — see exploreSegments for why that makes leaking another athlete's
 * efforts structurally impossible rather than merely avoided.
 *
 * Checks are ordered cheapest first: a malformed or oversized area is rejected
 * before the caller is identified, and the throttle before the search itself.
 */
async function handleExplore(request, env, url) {
  const parsed = parseBounds(url.searchParams.get('bounds') || '');
  if (!parsed.ok) throw new ApiError(400, parsed.message, parsed.code);

  const limit = clamp(
    parseInt(url.searchParams.get('limit'), 10) || EXPLORE_DEFAULT_LIMIT, 1, EXPLORE_MAX_LIMIT,
  );

  const { athleteId } = await requireAthlete(request, env);

  const slot = await takeExploreSlot(env.DB, athleteId, {
    max: EXPLORE_MAX_PER_WINDOW, windowSeconds: EXPLORE_WINDOW_SECONDS,
  });
  if (!slot.allowed) {
    return json({
      error: 'Too many searches — try again shortly',
      code: 'explore_throttled',
      retryAfter: slot.retryAfter,
    }, 429);
  }

  await backfillSegmentBounds(env.DB);
  const { segments, truncated } = await exploreSegments(env.DB, athleteId, parsed.bounds, limit);

  return json({ segments, truncated, limit });
}

// ─── GET /api/segments/:id ─────────────────────────────────────────────────

/**
 * Cache-first segment detail lookup.
 *   found + fresh → cache
 *   missing, stale, or only seeded from an effort summary → fetch and upsert
 */
async function handleSegment(request, env, segmentId) {
  const cached = await getSegment(env.DB, segmentId);

  if (cached?.detail_fetched === 1 && isFresh(cached.extracted_at)) {
    return json({ ...cached, _source: 'cache' });
  }

  const token = getBearerToken(request);
  if (!token) return json({ error: 'Authorization required' }, 401);

  const raw = await stravaFetch(`/segments/${segmentId}`, token, { allow404: true });
  if (!raw) return json({ error: 'Segment not found on Strava' }, 404);

  const segment = normalizeSegmentDetail(raw);
  await upsertSegmentDetail(env.DB, segment);
  await recordAthleteStats(request, env, segmentId, raw);

  return json({ ...segment, _source: cached ? 'stale' : 'miss' });
}

// ─── POST /api/segments/:id/refresh ────────────────────────────────────────

async function handleRefresh(request, env, segmentId) {
  const token = getBearerToken(request);
  if (!token) return json({ error: 'Authorization required' }, 401);

  const cached = await getSegment(env.DB, segmentId);
  if (cached?.extracted_at && !isRefreshable(cached.extracted_at)) {
    return json({
      refreshAllowed: false,
      message: `Segment was updated less than ${REFRESH_MIN_AGE_DAYS} days ago`,
      extractedAt: cached.extracted_at,
    });
  }

  const raw = await stravaFetch(`/segments/${segmentId}`, token, { allow404: true });
  if (!raw) return json({ error: 'Segment not found on Strava' }, 404);

  const segment = normalizeSegmentDetail(raw);
  await upsertSegmentDetail(env.DB, segment);
  await recordAthleteStats(request, env, segmentId, raw);

  return json({ ...segment, refreshAllowed: true, _source: 'refresh' });
}

/**
 * The PR time in a segment detail belongs to the caller, not to the segment,
 * so it is stored per athlete. Best-effort: a failure here must not fail the
 * segment lookup itself.
 */
async function recordAthleteStats(request, env, segmentId, raw) {
  if (!raw.athlete_segment_stats) return;
  try {
    const { athleteId } = await requireAthlete(request, env);
    await upsertAthleteSegment(env.DB, athleteId, segmentId, {
      pr_elapsed_time: raw.athlete_segment_stats.pr_elapsed_time,
      effort_count: raw.athlete_segment_stats.effort_count,
      starred: raw.starred,
    });
  } catch {
    // Unidentifiable caller — the segment data is still valid.
  }
}

// ─── OAuth ─────────────────────────────────────────────────────────────────

async function handleExchange(request, env) {
  const { code } = await readJson(request);
  if (!code) return json({ error: 'Missing code' }, 400);
  return oauthToken(env, { code, grant_type: 'authorization_code' });
}

async function handleRefreshToken(request, env) {
  const { refresh_token } = await readJson(request);
  if (!refresh_token) return json({ error: 'Missing refresh_token' }, 400);
  return oauthToken(env, { refresh_token, grant_type: 'refresh_token' });
}

async function oauthToken(env, params) {
  const res = await fetch(`${STRAVA_OAUTH_BASE}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      ...params,
    }),
  });

  const data = await res.json();
  if (!res.ok) return json({ error: data.message || 'OAuth request failed' }, res.status);

  return json({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at,
    // Present on an authorization_code exchange; lets the client show who is
    // connected without spending a /athlete request.
    athlete: data.athlete ? { id: data.athlete.id, sex: data.athlete.sex } : undefined,
  });
}

// ─── Staleness ─────────────────────────────────────────────────────────────

function isFresh(extractedAt) {
  if (!extractedAt) return false;
  return Math.floor(Date.now() / 1000) - extractedAt < CACHE_TTL_DAYS * 86400;
}

function isRefreshable(extractedAt) {
  return Math.floor(Date.now() / 1000) - extractedAt >= REFRESH_MIN_AGE_DAYS * 86400;
}

// ─── Utils ─────────────────────────────────────────────────────────────────

class ApiError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getBearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
}

async function readJson(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return {};
  }
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

/** Epoch seconds `days` ago — the left edge of a rolling window. */
function windowStart(days) {
  return Math.floor(Date.now() / 1000) - days * 86400;
}

function parseJson(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/**
 * What the client needs to decide whether to keep looping or back off.
 *
 * Two things can stop a batch early and both mean "no more Strava requests
 * until the window resets": an actual 429 (reported by the phase in
 * `result.rateLimited`) and our own reserve running out (`budget.reason`).
 * Stopping because the per-call work limit was reached ('calls') is normal —
 * the client should come straight back.
 */
function mergeRateLimit(result, budget) {
  const budgetStopped = budget.limited || budget.reason === 'short' || budget.reason === 'daily';
  const rateLimited = !!result.rateLimited || budgetStopped;

  return {
    rateLimited,
    retryAfter: rateLimited ? (result.retryAfter ?? budget.retryAfter) : null,
    budgetStopped: budget.reason,
    requestsLeft: budget.shortRemaining,
  };
}

function errorResponse(err) {
  if (err instanceof ApiError) {
    return json({ error: err.message, code: err.code }, err.status);
  }

  if (err instanceof StravaError) {
    if (err.status === 429) {
      return json({ error: 'Strava rate limit reached', code: 'rate_limited', retryAfter: err.retryAfter }, 429);
    }
    // A missing scope and an expired token both come back as 401. Separating
    // them is the difference between "log in again" and "grant more access".
    if (isScopeError(err)) {
      return json({
        error: 'Strava denied access. Reconnect to grant activity permissions.',
        code: 'scope_required',
      }, 403);
    }
    return json({ error: err.message, code: 'strava_error' }, err.status);
  }

  // The message goes back to the client: it is what turns "sync failed" into
  // something that can be fixed. It is the error's own text (a D1 or runtime
  // message), never a token or row data.
  console.error('Worker error:', err?.stack || err);
  return json({
    error: `Internal error: ${String(err?.message || err).slice(0, 300)}`,
    code: 'internal_error',
  }, 500);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
