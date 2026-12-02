import { API_BASE } from './constants.js';

/**
 * Client for our Cloudflare Worker.
 *
 * Since /segments/explore became Extended-Access-only, the browser no longer
 * talks to Strava directly at all: every Strava call goes through the Worker,
 * which owns the rate-limit budget and the D1 cache.
 */

/** Error carrying the Worker's status and machine-readable `code`. */
export class ApiError extends Error {
  constructor(status, message, { code = null, retryAfter = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

async function workerRequest(path, token, { method = 'GET', body = null } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON response (e.g. an HTML error page from the edge).
  }

  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `Worker error: ${res.status}`, {
      code: data?.code,
      retryAfter: data?.retryAfter,
    });
  }

  return data;
}

// ─── Athlete ────────────────────────────────────────────────────────────────

/**
 * Stored profile + sync progress.
 * @returns {Promise<{ athlete: object, counts: object, neverSynced: boolean }>}
 */
export function getAthleteProfile(token) {
  return workerRequest('/api/athlete', token);
}

// ─── Sync ───────────────────────────────────────────────────────────────────

/**
 * Phase 1 — list activities. Repeat with the returned `nextPage`/`after`
 * until `done`.
 */
export function syncStart(token, { page = 1, after = 0 } = {}) {
  return workerRequest('/api/sync/start', token, { method: 'POST', body: { page, after } });
}

/**
 * Phases 2 and 3 — fetch segment efforts, then segment details.
 * Repeat until `done`; back off for `retryAfter` seconds when `rateLimited`.
 */
export function syncStep(token, { limit = 20 } = {}) {
  return workerRequest('/api/sync/step', token, { method: 'POST', body: { limit } });
}

// ─── Segments ───────────────────────────────────────────────────────────────

/** Every segment the athlete has ridden, with KOM/QOM and their PB. */
export function getSegments(token) {
  return workerRequest('/api/segments', token);
}

/**
 * Area search over the shared segment table: segments inside the map view that
 * this athlete has NOT ridden. Segment facts only — never anyone's efforts.
 *
 * @param {number[]} bounds  [south, west, north, east]
 * @returns {Promise<{segments: object[], truncated: boolean, limit: number}>}
 */
export function exploreArea(token, bounds, { limit } = {}) {
  const query = new URLSearchParams({ bounds: bounds.map((v) => v.toFixed(5)).join(',') });
  if (limit) query.set('limit', String(limit));
  return workerRequest(`/api/explore?${query}`, token);
}

// ─── Overview pages ─────────────────────────────────────────────────────────

/** Every ridden segment as a lean table row — also those without detail yet. */
export function getRiddenSegments(token) {
  return workerRequest('/api/ridden-segments', token);
}

/** The athlete's rides with effort and segment counts, plus the queue sizes. */
export function getActivities(token) {
  return workerRequest('/api/activities', token);
}

/** The athlete's own efforts on one ride. */
export function getActivityEfforts(token, activityId) {
  return workerRequest(`/api/activities/${activityId}/efforts`, token);
}

// ─── Bikes ──────────────────────────────────────────────────────────────────

/** The athlete's bikes and whether each counts as a road bike. */
export function getGear(token) {
  return workerRequest('/api/gear', token);
}

/** `road`: true / false, or null to go back to Strava's frame type. */
export function setGearRoad(token, gearId, road) {
  return workerRequest(`/api/gear/${encodeURIComponent(gearId)}`, token, { method: 'PUT', body: { road } });
}

export function getSegmentDetail(token, id) {
  return workerRequest(`/api/segments/${id}`, token);
}

export function refreshSegment(token, id) {
  return workerRequest(`/api/segments/${id}/refresh`, token, { method: 'POST' });
}

// ─── Power model (Workstream C) ─────────────────────────────────────────────

/**
 * The athlete's measured mean-maximal power curve plus any stored model.
 * @returns {Promise<{athlete, mmp: Array, stored: object|null, windowDays: number}>}
 */
export function getModel(token) {
  return workerRequest('/api/model', token);
}

/** Persist a model fitted on the client. Values per kilogram. */
export function saveModel(token, { cp, wPrime, pMax, source, confidence }) {
  return workerRequest('/api/model', token, {
    method: 'PUT',
    body: { cp, wPrime, pMax, source, confidence },
  });
}

/**
 * Efforts usable as power estimates when there is no power meter.
 * Segments are not included — the client already has them.
 */
export function getEstimationEfforts(token, { window } = {}) {
  const query = window ? `?window=${window}` : '';
  return workerRequest(`/api/efforts${query}`, token);
}
