import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { createTestDb, encodePolyline } from './testDb.js';
import {
  upsertAthlete, upsertSegmentDetail, upsertSegmentEfforts, upsertAthleteSegment,
  exploreSegments, backfillSegmentBounds, takeExploreSlot, listAthleteSegments,
} from './db.js';
import { normalizeSegmentDetail } from './sync.js';

// Real SQL against the real schema — see testDb.js for why.

const ALICE = 1;
const BOB = 2;

// A view over the area around Zürich.
const VIEW = { south: 47.0, west: 8.0, north: 47.5, east: 9.0 };

/** A segment as Strava's GET /segments/{id} would describe it. */
function stravaSegment(id, points, extra = {}) {
  return {
    id,
    name: `Segment ${id}`,
    distance: 2000,
    average_grade: 5,
    elevation_high: 600,
    elevation_low: 500,
    total_elevation_gain: 100,
    start_latlng: points[0],
    end_latlng: points[points.length - 1],
    map: { polyline: encodePolyline(points) },
    xoms: { kom: '5:00', qom: '6:00' },
    star_count: 0,
    activity_type: 'Ride',
    ...extra,
  };
}

async function addSegment(db, id, points, extra) {
  await upsertSegmentDetail(db, normalizeSegmentDetail(stravaSegment(id, points, extra)));
}

async function addEffort(db, athleteId, segmentId, elapsed) {
  await upsertSegmentEfforts(db, athleteId, [{
    id: athleteId * 1_000_000 + segmentId * 1000 + elapsed,
    segment_id: segmentId,
    activity_id: athleteId * 100 + segmentId,
    start_date: 1_750_000_000,
    elapsed_time: elapsed,
    moving_time: elapsed,
    kom_rank: 3,
    pr_rank: 1,
  }]);
}

let db;

beforeEach(async () => {
  db = createTestDb();
  await upsertAthlete(db, { id: ALICE, sex: 'F', weight: 60 });
  await upsertAthlete(db, { id: BOB, sex: 'M', weight: 75 });
});

describe('bounding box on stored segments', () => {
  it('covers the whole polyline, not just start and end', async () => {
    // A loop: starts and ends at the same point, but reaches far north-east.
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70], [47.25, 8.40], [47.20, 8.50]]);

    const row = db.sqlite.prepare('SELECT * FROM segments WHERE id = 10').get();

    expect(row.min_lat).toBeCloseTo(47.20, 5);
    expect(row.max_lat).toBeCloseTo(47.30, 5);
    expect(row.min_lng).toBeCloseTo(8.40, 5);
    expect(row.max_lng).toBeCloseTo(8.70, 5);
    expect(row.center_lat).toBeCloseTo(47.25, 5);
    expect(row.center_lng).toBeCloseTo(8.55, 5);
  });

  it('is backfilled for rows stored before the columns existed', async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    db.sqlite.exec('UPDATE segments SET min_lat = NULL, max_lat = NULL, min_lng = NULL, max_lng = NULL');

    expect((await exploreSegments(db, ALICE, VIEW, 10)).segments).toHaveLength(0);

    expect(await backfillSegmentBounds(db)).toBe(1);
    expect(await backfillSegmentBounds(db)).toBe(0);   // nothing left to do

    expect((await exploreSegments(db, ALICE, VIEW, 10)).segments.map((s) => s.id)).toEqual([10]);
  });
});

describe('upsertSegmentEfforts', () => {
  // Strava's effort ids exceed 2^53 and arrive rounded, so two efforts can
  // carry the same id. They must still be stored as two efforts — one used to
  // overwrite the other's time while keeping its own segment.
  it('keeps efforts apart even when their Strava ids collide', async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    await addSegment(db, 11, [[47.10, 8.20], [47.15, 8.25]]);

    const sameId = 2699611607079453696;
    await upsertSegmentEfforts(db, ALICE, [
      { id: sameId, segment_id: 10, activity_id: 500, start_date: 1_750_000_000, elapsed_time: 190 },
      { id: sameId, segment_id: 11, activity_id: 500, start_date: 1_750_000_400, elapsed_time: 45 },
    ]);

    const rows = db.sqlite
      .prepare('SELECT segment_id, elapsed_time FROM segment_efforts ORDER BY segment_id').all();

    expect(rows.map((r) => [r.segment_id, r.elapsed_time])).toEqual([[10, 190], [11, 45]]);
  });

  it('updates an effort that is synced a second time instead of duplicating it', async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    const effort = { segment_id: 10, activity_id: 500, start_date: 1_750_000_000, elapsed_time: 190 };

    await upsertSegmentEfforts(db, ALICE, [effort]);
    await upsertSegmentEfforts(db, ALICE, [{ ...effort, kom_rank: 4 }]);

    const rows = db.sqlite.prepare('SELECT kom_rank FROM segment_efforts').all();
    expect(rows).toEqual([{ kom_rank: 4 }]);
  });
});

describe('seedSegments', () => {
  // The production table has NOT NULL on name and extracted_at. A seed that
  // left them out failed every efforts batch, so no effort was ever stored.
  it('stores an effort summary that has no name and no detail fetch yet', async () => {
    const { seedSegments } = await import('./db.js');
    await seedSegments(db, [{ id: 77, name: null, distance: 1200 }].map((s) => ({
      avg_grade: null, elev_difference: null, start_lat: null, start_lng: null,
      end_lat: null, end_lng: null, surface: null, activity_type: 'Ride', ...s,
    })));

    const row = db.sqlite.prepare('SELECT * FROM segments WHERE id = 77').get();
    expect(row.detail_fetched).toBe(0);
    expect(row.extracted_at).toBe(0);
  });

  it('does not blank the name of a segment that already has one', async () => {
    const { seedSegments } = await import('./db.js');
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    await seedSegments(db, [{
      id: 10, name: null, distance: 2000, avg_grade: null, elev_difference: null,
      start_lat: null, start_lng: null, end_lat: null, end_lng: null,
      surface: null, activity_type: null,
    }]);

    const row = db.sqlite.prepare('SELECT * FROM segments WHERE id = 10').get();
    expect(row.name).toBe('Segment 10');
    expect(row.detail_fetched).toBe(1);
  });
});

describe('exploreSegments', () => {
  it('finds segments that overlap the view, including partly', async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);   // inside
    await addSegment(db, 11, [[46.90, 8.50], [47.10, 8.50]]);   // crosses the southern edge
    await addSegment(db, 12, [[46.50, 8.50], [46.60, 8.50]]);   // south of it
    await addSegment(db, 13, [[47.20, 9.10], [47.30, 9.20]]);   // east of it

    const { segments, truncated } = await exploreSegments(db, ALICE, VIEW, 10);

    expect(segments.map((s) => s.id).sort()).toEqual([10, 11]);
    expect(truncated).toBe(false);
  });

  it('finds a long segment whose start and end are both outside the view', async () => {
    // West to east straight through: neither endpoint is in the view.
    await addSegment(db, 10, [[47.20, 7.50], [47.20, 9.50]]);

    expect((await exploreSegments(db, ALICE, VIEW, 10)).segments.map((s) => s.id)).toEqual([10]);
  });

  it('leaves out what the caller has ridden — per caller', async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    await addSegment(db, 11, [[47.10, 8.20], [47.15, 8.25]]);
    await addEffort(db, BOB, 10, 400);

    const ids = async (athlete) =>
      (await exploreSegments(db, athlete, VIEW, 10)).segments.map((s) => s.id).sort();

    expect(await ids(ALICE)).toEqual([10, 11]);   // new to Alice
    expect(await ids(BOB)).toEqual([11]);         // Bob already has 10 in his own list
  });

  it('skips segments that were only seeded from an effort summary', async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    db.sqlite.exec('UPDATE segments SET detail_fetched = 0 WHERE id = 10');

    expect((await exploreSegments(db, ALICE, VIEW, 10)).segments).toHaveLength(0);
  });

  it('caps the result, keeps the most starred, and says it was cut', async () => {
    for (let i = 0; i < 6; i++) {
      await addSegment(db, 20 + i, [[47.20, 8.50], [47.30, 8.70]], { star_count: i });
    }

    const { segments, truncated } = await exploreSegments(db, ALICE, VIEW, 4);

    expect(segments.map((s) => s.id)).toEqual([25, 24, 23, 22]);
    expect(truncated).toBe(true);
  });
});

describe('other athletes\' efforts never leave the database', () => {
  beforeEach(async () => {
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);

    // Bob has ridden it, with distinctive numbers that are easy to search for.
    await addEffort(db, BOB, 10, 431);
    await upsertAthleteSegment(db, BOB, 10, { pr_elapsed_time: 417, effort_count: 9, starred: true });
  });

  it('explore returns segment facts only', async () => {
    const { segments } = await exploreSegments(db, ALICE, VIEW, 10);
    expect(segments).toHaveLength(1);

    const [row] = segments;
    const segmentColumns = db.sqlite
      .prepare("SELECT name FROM pragma_table_info('segments')").all().map((c) => c.name);

    // Every key is a column of the shared table — nothing joined in from
    // segment_efforts or athlete_segments.
    expect(Object.keys(row).sort()).toEqual(segmentColumns.sort());

    // Compare values, not text: a substring check also matched the current
    // timestamp in extracted_at whenever it happened to contain "431".
    expect(Object.values(row)).not.toContain(431);
    expect(Object.values(row)).not.toContain(417);
    expect(row).not.toHaveProperty('pb_elapsed_time');
    expect(row).not.toHaveProperty('effort_count');
    expect(row).not.toHaveProperty('athlete_id');
  });

  it('the athlete\'s own list does not pick up someone else\'s times either', async () => {
    expect(await listAthleteSegments(db, ALICE)).toEqual([]);

    await addEffort(db, ALICE, 10, 600);
    const [mine] = await listAthleteSegments(db, ALICE);

    expect(mine.pb_elapsed_time).toBe(600);   // not Bob's 431 or 417
    expect(mine.effort_count).toBe(1);        // not Bob's 9
  });
});

describe('takeExploreSlot', () => {
  const limits = { max: 3, windowSeconds: 300 };

  afterEach(() => vi.useRealTimers());

  it('allows up to the maximum, then refuses with a wait time', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T10:00:00Z') });

    for (let i = 0; i < 3; i++) {
      expect((await takeExploreSlot(db, ALICE, limits)).allowed).toBe(true);
    }

    vi.setSystemTime(new Date('2026-12-01T10:01:00Z'));
    const refused = await takeExploreSlot(db, ALICE, limits);

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfter).toBe(240);   // window opened at 10:00, lasts 5 min
  });

  it('starts a fresh window once the old one has passed', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T10:00:00Z') });
    for (let i = 0; i < 4; i++) await takeExploreSlot(db, ALICE, limits);

    vi.setSystemTime(new Date('2026-12-01T10:05:00Z'));

    expect((await takeExploreSlot(db, ALICE, limits)).allowed).toBe(true);
  });

  it('counts each athlete separately', async () => {
    for (let i = 0; i < 4; i++) await takeExploreSlot(db, ALICE, limits);

    expect((await takeExploreSlot(db, ALICE, limits)).allowed).toBe(false);
    expect((await takeExploreSlot(db, BOB, limits)).allowed).toBe(true);
  });

  it('lets an athlete without a stored row through', async () => {
    expect((await takeExploreSlot(db, 999, limits)).allowed).toBe(true);
  });
});

// ─── The endpoint itself ────────────────────────────────────────────────────

describe('GET /api/explore', () => {
  let worker;
  let cacheAthleteId;

  beforeEach(async () => {
    worker = (await import('../worker.js')).default;
    ({ cacheAthleteId } = await import('./db.js'));

    await cacheAthleteId(db, 'alice-token', ALICE);
    await addSegment(db, 10, [[47.20, 8.50], [47.30, 8.70]]);
    await addEffort(db, BOB, 10, 431);
  });

  const call = (query, token = 'alice-token') => worker.fetch(
    new Request(`https://komqom.app/api/explore${query}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }),
    { DB: db },
  );

  it('returns the unridden segments in the area', async () => {
    const res = await call('?bounds=47,8,47.5,9');
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.segments.map((s) => s.id)).toEqual([10]);
    expect(body.truncated).toBe(false);
    expect(body.segments.flatMap((seg) => Object.values(seg))).not.toContain(431);
  });

  it('refuses a missing or malformed area', async () => {
    expect((await call('')).status).toBe(400);
    expect((await (await call('?bounds=1,2,3')).json()).code).toBe('invalid_bounds');
  });

  it('refuses an area that is too large, before touching the database', async () => {
    const spy = vi.spyOn(db, 'prepare');
    const res = await call('?bounds=36,-10,60,30');

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('area_too_large');
    expect(spy).not.toHaveBeenCalled();
  });

  it('requires a token', async () => {
    expect((await call('?bounds=47,8,47.5,9', null)).status).toBe(401);
  });

  it('caps the limit parameter', async () => {
    const body = await (await call('?bounds=47,8,47.5,9&limit=100000')).json();
    expect(body.limit).toBe(200);
  });

  it('throttles an athlete who searches in a loop', async () => {
    let last;
    for (let i = 0; i < 31; i++) last = await call('?bounds=47,8,47.5,9');

    expect(last.status).toBe(429);
    const body = await last.json();
    expect(body.code).toBe('explore_throttled');
    expect(body.retryAfter).toBeGreaterThan(0);
  });
});
