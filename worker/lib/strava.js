/**
 * Strava API client for the Worker.
 *
 * Everything that talks to Strava goes through here so that rate limiting is
 * accounted for in one place. Strava reports usage on every response; we read
 * it and stop a batch *before* hitting the wall rather than after (a 429 costs
 * a request and tells us nothing new).
 *
 * https://developers.strava.com/docs/rate-limits/
 */

// Single config value — Strava moves to https://api-v3.strava.com on 2027-01-04.
export const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
export const STRAVA_OAUTH_BASE = 'https://www.strava.com/oauth';

export class StravaError extends Error {
  constructor(status, message, { rateLimit = null, retryAfter = null, body = null } = {}) {
    super(message);
    this.name = 'StravaError';
    this.status = status;
    this.rateLimit = rateLimit;
    this.retryAfter = retryAfter;
    this.body = body;
  }
}

// ─── Rate-limit headers ─────────────────────────────────────────────────────

/**
 * Each Strava rate-limit header carries two comma-separated numbers:
 * the 15-minute window first, then the day. There are two independent sets —
 * an overall limit and a read-only limit — and either can be the binding one.
 *
 * @returns {{ shortRemaining: number|null, dailyRemaining: number|null,
 *             usage: number[]|null, limit: number[]|null,
 *             readUsage: number[]|null, readLimit: number[]|null } | null}
 */
export function parseRateLimit(headers) {
  const pair = (name) => {
    const v = headers.get(name);
    if (!v) return null;
    const [a, b] = v.split(',').map((n) => parseInt(n.trim(), 10));
    return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
  };

  const limit = pair('x-ratelimit-limit');
  const usage = pair('x-ratelimit-usage');
  const readLimit = pair('x-readratelimit-limit');
  const readUsage = pair('x-readratelimit-usage');

  if (!usage && !readUsage) return null;

  // Remaining in window i = the tighter of the overall and the read budget.
  const remaining = (i) => {
    const candidates = [];
    if (limit && usage) candidates.push(limit[i] - usage[i]);
    if (readLimit && readUsage) candidates.push(readLimit[i] - readUsage[i]);
    return candidates.length ? Math.min(...candidates) : null;
  };

  return {
    shortRemaining: remaining(0),
    dailyRemaining: remaining(1),
    usage,
    limit,
    readUsage,
    readLimit,
  };
}

/** Seconds until the next :00/:15/:30/:45 boundary, when the short window resets. */
export function secondsToNextQuarter(now = new Date()) {
  const ms = now.getTime();
  const quarter = 15 * 60 * 1000;
  return Math.ceil((quarter - (ms % quarter)) / 1000);
}

/** Seconds until midnight UTC, when the daily window resets. */
export function secondsToMidnightUTC(now = new Date()) {
  const next = Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0,
  );
  return Math.ceil((next - now.getTime()) / 1000);
}

// ─── Budget ─────────────────────────────────────────────────────────────────

/**
 * A per-request spending budget for Strava calls.
 *
 * `maxCalls` bounds the batch so a single Worker invocation stays inside
 * Cloudflare's subrequest limit; `reserve` leaves headroom in Strava's window
 * so interactive requests (opening a segment) still work while a sync runs.
 */
export function createBudget({ maxCalls = 30, reserve = 10 } = {}) {
  return {
    maxCalls,
    reserve,
    calls: 0,
    shortRemaining: null,
    dailyRemaining: null,
    limited: false,      // set when Strava actually returned a 429
    retryAfter: null,    // seconds
    reason: null,        // 'calls' | 'short' | 'daily' | '429'
  };
}

/** True when the batch must stop. Check before every call, not after. */
export function budgetSpent(budget) {
  if (budget.limited) return true;
  if (budget.calls >= budget.maxCalls) {
    budget.reason ??= 'calls';
    return true;
  }
  if (budget.dailyRemaining != null && budget.dailyRemaining <= budget.reserve) {
    budget.reason ??= 'daily';
    budget.retryAfter ??= secondsToMidnightUTC();
    return true;
  }
  if (budget.shortRemaining != null && budget.shortRemaining <= budget.reserve) {
    budget.reason ??= 'short';
    budget.retryAfter ??= secondsToNextQuarter();
    return true;
  }
  return false;
}

function recordLimit(budget, rateLimit) {
  if (!budget || !rateLimit) return;
  if (rateLimit.shortRemaining != null) budget.shortRemaining = rateLimit.shortRemaining;
  if (rateLimit.dailyRemaining != null) budget.dailyRemaining = rateLimit.dailyRemaining;
}

// ─── Fetch ──────────────────────────────────────────────────────────────────

/**
 * GET a Strava endpoint with the caller's token.
 *
 * @param {string} path    e.g. '/athlete/activities?per_page=200'
 * @param {string} token   the athlete's access token — forwarded, never stored
 * @param {object} [opts]
 * @param {object} [opts.budget]     budget to charge and update
 * @param {boolean} [opts.allow404]  return null instead of throwing on 404
 */
export async function stravaFetch(path, token, { budget = null, allow404 = false } = {}) {
  if (budget) budget.calls++;

  const res = await fetch(`${STRAVA_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const rateLimit = parseRateLimit(res.headers);
  recordLimit(budget, rateLimit);

  if (res.status === 404 && allow404) return null;

  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON error body */ }

    if (res.status === 429) {
      const retryAfter = rateLimit?.dailyRemaining != null && rateLimit.dailyRemaining <= 0
        ? secondsToMidnightUTC()
        : secondsToNextQuarter();
      if (budget) {
        budget.limited = true;
        budget.reason = '429';
        budget.retryAfter = retryAfter;
      }
      throw new StravaError(429, 'Strava rate limit reached', { rateLimit, retryAfter, body });
    }

    throw new StravaError(res.status, body?.message || `Strava API error ${res.status}`, {
      rateLimit, body,
    });
  }

  return res.json();
}

/**
 * Strava answers a missing scope with 401 and an "Authorization Error" body —
 * the same status an expired token gets. The difference is in the body: a scope
 * problem names a permission field
 *   { resource: 'AccessToken', field: 'activity:read_permission', code: 'missing' }
 * whereas a dead token names the token itself
 *   { resource: 'Athlete', field: 'access_token', code: 'invalid' }.
 *
 * Getting this right is the difference between telling the athlete to reconnect
 * for new permissions and telling them to log in again.
 */
export function isScopeError(err) {
  if (!(err instanceof StravaError) || err.status !== 401) return false;
  return (err.body?.errors || []).some(
    (e) => e.code === 'missing' && String(e.field || '').includes('permission'),
  );
}
