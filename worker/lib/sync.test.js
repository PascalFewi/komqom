import { describe, it, expect, vi, beforeEach } from 'vitest';

// The D1 layer is stubbed: these tests are about the fetch/resume choreography,
// not about SQL. Each stub records what the phase decided to persist.
vi.mock('./db.js', () => ({
  upsertActivities: vi.fn(async (_db, _a, rows) => rows.length),
  pendingEffortActivities: vi.fn(),
  markEffortsFetched: vi.fn(async () => {}),
  upsertSegmentEfforts: vi.fn(async (_db, _a, rows) => rows.length),
  seedSegments: vi.fn(async (_db, rows) => rows.length),
  pendingDetailSegments: vi.fn(),
  upsertSegmentDetail: vi.fn(async () => {}),
  upsertAthleteSegment: vi.fn(async () => {}),
  setLastActivitySync: vi.fn(async () => {}),
  maxActivityStartDate: vi.fn(async () => 1_700_000_000),
  markSegmentUnavailable: vi.fn(async () => {}),
}));

import * as db from './db.js';
import { createBudget } from './strava.js';
import {
  listActivities, fetchEffortsBatch, fetchSegmentDetailsBatch,
  summaryFromEffortSegment, toEpoch, normalizeSurface, RIDE_SPORT_TYPES,
} from './sync.js';

// ─── Fake Strava ────────────────────────────────────────────────────────────

const OK_HEADERS = { 'x-ratelimit-limit': '200,2000', 'x-ratelimit-usage': '1,1' };

function jsonResponse(body, { status = 200, headers = OK_HEADERS } = {}) {
  return new Response(JSON.stringify(body), { status, headers: new Headers(headers) });
}

/** A 429 with the headers Strava sends when the 15-minute window is full. */
function rateLimitResponse() {
  return jsonResponse({ message: 'Rate Limit Exceeded' }, {
    status: 429,
    headers: { 'x-ratelimit-limit': '200,2000', 'x-ratelimit-usage': '200,600' },
  });
}

function activity(id, effortCount = 2) {
  return {
    id,
    segment_efforts: Array.from({ length: effortCount }, (_, i) => ({
      id: id * 100 + i,
      elapsed_time: 60 + i,
      moving_time: 60 + i,
      start_date: '2026-05-01T08:00:00Z',
      segment: {
        id: 900 + i,
        name: `Segment ${i}`,
        distance: 1000,
        average_grade: 5,
        elevation_high: 150,
        elevation_low: 100,
        start_latlng: [47.1, 8.1],
        end_latlng: [47.2, 8.2],
        activity_type: 'Ride',
      },
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── Phase 1 ────────────────────────────────────────────────────────────────

describe('listActivities', () => {
  it('stores only cycling activities and stops on a short page', async () => {
    const page = [
      { id: 1, sport_type: 'Ride', start_date: '2026-05-01T08:00:00Z' },
      { id: 2, sport_type: 'Run', start_date: '2026-05-02T08:00:00Z' },
      { id: 3, sport_type: 'EBikeRide', start_date: '2026-05-03T08:00:00Z' },
      { id: 4, sport_type: 'GravelRide', start_date: '2026-05-04T08:00:00Z' },
    ];
    global.fetch = vi.fn(async () => jsonResponse(page));

    const result = await listActivities({
      db: {}, token: 't', athleteId: 7, budget: createBudget(),
    });

    expect(result.done).toBe(true);
    expect(result.listed).toBe(4);

    const [, , stored] = db.upsertActivities.mock.calls[0];
    expect(stored.map((a) => a.id)).toEqual([1, 4]);   // no Run, no EBikeRide
    expect(stored[0].start_date).toBe(toEpoch('2026-05-01T08:00:00Z'));
  });

  it('advances the sync cursor only when the whole pass finished', async () => {
    // A full page means there is more to come, and maxPages cuts us off.
    global.fetch = vi.fn(async () =>
      jsonResponse(Array.from({ length: 200 }, (_, i) => ({
        id: i, sport_type: 'Ride', start_date: '2026-05-01T08:00:00Z',
      }))));

    const result = await listActivities({
      db: {}, token: 't', athleteId: 7, maxPages: 2, budget: createBudget(),
    });

    expect(result.done).toBe(false);
    expect(result.nextPage).toBe(3);
    expect(db.setLastActivitySync).not.toHaveBeenCalled();
  });

  it('keeps the pages it already stored when Strava returns 429', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(Array.from({ length: 200 }, (_, i) => ({
        id: i, sport_type: 'Ride', start_date: '2026-05-01T08:00:00Z',
      }))))
      .mockResolvedValueOnce(rateLimitResponse());

    const result = await listActivities({
      db: {}, token: 't', athleteId: 7, maxPages: 5, budget: createBudget(),
    });

    expect(result.rateLimited).toBe(true);
    expect(result.retryAfter).toBeGreaterThan(0);
    expect(result.stored).toBe(200);        // page 1 is not thrown away
    expect(result.nextPage).toBe(2);        // and we resume exactly there
    expect(db.setLastActivitySync).not.toHaveBeenCalled();
  });
});

// ─── Phase 2 ────────────────────────────────────────────────────────────────

describe('fetchEffortsBatch', () => {
  it('writes efforts and seeds their segments', async () => {
    db.pendingEffortActivities.mockResolvedValue([11, 12]);
    global.fetch = vi.fn(async (url) =>
      jsonResponse(activity(Number(url.match(/activities\/(\d+)/)[1]))));

    const result = await fetchEffortsBatch({
      db: {}, token: 't', athleteId: 7, limit: 20, budget: createBudget(),
    });

    expect(result.processed).toBe(2);
    expect(result.efforts).toBe(4);
    expect(db.seedSegments).toHaveBeenCalledOnce();
    expect(db.markEffortsFetched).toHaveBeenCalledWith({}, [11, 12]);
  });

  it('keeps what it fetched when a 429 lands mid-batch, and resumes there', async () => {
    db.pendingEffortActivities.mockResolvedValue([11, 12, 13]);
    global.fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(activity(11)))
      .mockResolvedValueOnce(rateLimitResponse());

    const result = await fetchEffortsBatch({
      db: {}, token: 't', athleteId: 7, limit: 20, budget: createBudget(),
    });

    expect(result.rateLimited).toBe(true);
    expect(result.processed).toBe(1);

    // The paid-for activity is committed…
    expect(db.upsertSegmentEfforts.mock.calls[0][2]).toHaveLength(2);
    // …and only it is marked done, so 12 and 13 stay queued for the next step.
    expect(db.markEffortsFetched).toHaveBeenCalledWith({}, [11]);
  });

  it('retires an activity Strava no longer serves instead of retrying it forever', async () => {
    db.pendingEffortActivities.mockResolvedValue([11]);
    global.fetch = vi.fn(async () => jsonResponse({ message: 'Not Found' }, { status: 404 }));

    const result = await fetchEffortsBatch({
      db: {}, token: 't', athleteId: 7, limit: 20, budget: createBudget(),
    });

    expect(result.processed).toBe(1);
    expect(result.efforts).toBe(0);
    expect(db.markEffortsFetched).toHaveBeenCalledWith({}, [11]);
  });

  it('stops once the rate-limit reserve is reached', async () => {
    db.pendingEffortActivities.mockResolvedValue([11, 12, 13]);
    // Strava reports only 10 requests left in the window — equal to the reserve.
    global.fetch = vi.fn(async () => jsonResponse(activity(11), {
      headers: { 'x-ratelimit-limit': '200,2000', 'x-ratelimit-usage': '190,600' },
    }));

    const budget = createBudget({ maxCalls: 20, reserve: 10 });
    const result = await fetchEffortsBatch({ db: {}, token: 't', athleteId: 7, budget });

    expect(result.processed).toBe(1);        // one call, then the reserve bites
    expect(budget.reason).toBe('short');
    expect(global.fetch).toHaveBeenCalledOnce();
  });
});

// ─── Phase 3 ────────────────────────────────────────────────────────────────

describe('fetchSegmentDetailsBatch', () => {
  it('stores the detail and the athlete-specific PR separately', async () => {
    db.pendingDetailSegments.mockResolvedValue([900]);
    global.fetch = vi.fn(async () => jsonResponse({
      id: 900,
      name: 'Testberg',
      distance: 2000,
      average_grade: 7.5,
      elevation_high: 500,
      elevation_low: 300,
      total_elevation_gain: 200,
      start_latlng: [47.1, 8.1],
      end_latlng: [47.2, 8.2],
      map: { polyline: 'abc' },
      xoms: { kom: '5:32', qom: '6:11' },
      athlete_segment_stats: { pr_elapsed_time: 400, effort_count: 3 },
    }));

    const result = await fetchSegmentDetailsBatch({
      db: {}, token: 't', athleteId: 7, budget: createBudget(),
    });

    expect(result.processed).toBe(1);

    const segment = db.upsertSegmentDetail.mock.calls[0][1];
    expect(segment.kom_time).toBe('5:32');
    expect(segment.points).toBe('abc');
    expect(segment.elev_difference).toBe(200);

    // The PR belongs to the athlete, not to the shared segment row.
    expect(db.upsertAthleteSegment).toHaveBeenCalledWith({}, 7, 900, {
      pr_elapsed_time: 400, effort_count: 3, starred: undefined,
    });
  });

  it('parks a segment Strava will not serve so it leaves the queue', async () => {
    db.pendingDetailSegments.mockResolvedValue([900]);
    global.fetch = vi.fn(async () => jsonResponse({ message: 'Not Found' }, { status: 404 }));

    const result = await fetchSegmentDetailsBatch({
      db: {}, token: 't', athleteId: 7, budget: createBudget(),
    });

    expect(result.unavailable).toBe(1);
    expect(db.markSegmentUnavailable).toHaveBeenCalledWith({}, 900);
    expect(db.upsertSegmentDetail).not.toHaveBeenCalled();
  });
});

// ─── Normalisation ──────────────────────────────────────────────────────────

describe('normalisation', () => {
  it('derives elevation difference from the summary segment', () => {
    const s = summaryFromEffortSegment({
      id: 1, name: 'x', distance: 500, average_grade: 4,
      elevation_high: 220, elevation_low: 200,
      start_latlng: [1, 2], end_latlng: [3, 4], activity_type: 'Ride',
    });

    expect(s.elev_difference).toBe(20);
    expect(s.start_lat).toBe(1);
    expect(s.surface).toBe('paved');
  });

  it('reads unpaved out of the segment type', () => {
    expect(normalizeSurface({ segment_type: 'MTB' })).toBe('unpaved');
    expect(normalizeSurface({ activity_type: 'Ride' })).toBe('paved');
  });

  it('excludes e-bikes from the ride types', () => {
    expect(RIDE_SPORT_TYPES.has('EBikeRide')).toBe(false);
    expect(RIDE_SPORT_TYPES.has('VirtualRide')).toBe(true);
  });
});
