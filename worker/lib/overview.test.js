import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb, encodePolyline } from './testDb.js';
import {
  upsertAthlete, upsertActivities, upsertSegmentDetail, upsertSegmentEfforts,
  seedSegments, markEffortsFetched, cacheAthleteId,
  listRiddenSegments, listAthleteActivities, listActivityEfforts,
} from './db.js';
import { normalizeSegmentDetail, summaryFromEffortSegment } from './sync.js';

// The data pages: what the sync stored, shown back to the athlete it belongs
// to. Real SQL against the real schema, two athletes, so "only your own" is
// tested rather than assumed.

const ALICE = 1;
const BOB = 2;

const RIDE_A1 = 101;   // Alice, synced
const RIDE_A2 = 102;   // Alice, still queued
const RIDE_B1 = 201;   // Bob

let db;
let effortId = 1;

function effort(segmentId, activityId, elapsed, extra = {}) {
  return {
    id: effortId++,
    segment_id: segmentId,
    activity_id: activityId,
    start_date: 1_750_000_000 + effortId,
    elapsed_time: elapsed,
    moving_time: elapsed,
    kom_rank: null,
    pr_rank: null,
    ...extra,
  };
}

beforeEach(async () => {
  db = createTestDb();
  effortId = 1;

  await upsertAthlete(db, { id: ALICE, sex: 'F', weight: 60 });
  await upsertAthlete(db, { id: BOB, sex: 'M', weight: 75 });

  await upsertActivities(db, ALICE, [
    { id: RIDE_A1, name: 'Morgenrunde', start_date: 1_750_000_000, sport_type: 'Ride', distance: 42000 },
    { id: RIDE_A2, name: 'Feierabend', start_date: 1_750_100_000, sport_type: 'Ride', distance: 30000 },
  ]);
  await upsertActivities(db, BOB, [
    { id: RIDE_B1, name: 'Bobs Runde', start_date: 1_750_050_000, sport_type: 'Ride', distance: 55000 },
  ]);

  // Segment 10 has full detail; segment 11 is only a seed from an effort.
  await upsertSegmentDetail(db, normalizeSegmentDetail({
    id: 10, name: 'Albispass', distance: 3000, average_grade: 6,
    elevation_high: 790, elevation_low: 610, total_elevation_gain: 180,
    start_latlng: [47.27, 8.52], end_latlng: [47.28, 8.53],
    map: { polyline: encodePolyline([[47.27, 8.52], [47.28, 8.53]]) },
    xoms: { kom: '8:00', qom: '9:30' },
  }));
  await seedSegments(db, [summaryFromEffortSegment({ id: 11, name: 'Sprint', distance: 400 })]);

  await upsertSegmentEfforts(db, ALICE, [
    effort(10, RIDE_A1, 600, { pr_rank: 1 }),
    effort(10, RIDE_A1, 640),             // second lap, same ride
    effort(11, RIDE_A1, 45),
  ]);
  await upsertSegmentEfforts(db, BOB, [effort(10, RIDE_B1, 431, { kom_rank: 2 })]);

  await markEffortsFetched(db, [RIDE_A1, RIDE_B1]);
});

describe('listRiddenSegments', () => {
  it('lists every ridden segment, including ones without detail yet', async () => {
    const rows = await listRiddenSegments(db, ALICE);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

    expect(Object.keys(byId).sort()).toEqual(['10', '11']);
    expect(byId[10]).toMatchObject({ effort_count: 2, pb_elapsed_time: 600, kom_time: '8:00', detail_fetched: 1 });
    expect(byId[11]).toMatchObject({ effort_count: 1, pb_elapsed_time: 45, kom_time: null, detail_fetched: 0 });
  });

  it('counts only the caller\'s efforts and never returns the geometry', async () => {
    const [row] = await listRiddenSegments(db, BOB);

    expect(row.id).toBe(10);
    expect(row.effort_count).toBe(1);        // not Alice's 2
    expect(row.pb_elapsed_time).toBe(431);   // not Alice's 600
    expect(row).not.toHaveProperty('points');
    expect(row).not.toHaveProperty('profile_json');
  });
});

describe('listAthleteActivities', () => {
  it('shows each ride with what the sync got out of it, newest first', async () => {
    const rides = await listAthleteActivities(db, ALICE);

    expect(rides.map((r) => r.id)).toEqual([RIDE_A2, RIDE_A1]);
    expect(rides[0]).toMatchObject({ efforts_fetched: 0, effort_count: 0, segment_count: 0 });
    expect(rides[1]).toMatchObject({ efforts_fetched: 1, effort_count: 3, segment_count: 2 });
  });

  it('does not list another athlete\'s rides', async () => {
    expect((await listAthleteActivities(db, BOB)).map((r) => r.id)).toEqual([RIDE_B1]);
  });
});

describe('listActivityEfforts', () => {
  it('returns the efforts of one ride with their segment', async () => {
    const efforts = await listActivityEfforts(db, ALICE, RIDE_A1);

    expect(efforts).toHaveLength(3);
    expect(efforts[0]).toMatchObject({ segment_id: 10, segment_name: 'Albispass', elapsed_time: 600, pr_rank: 1 });
    expect(efforts[2]).toMatchObject({ segment_id: 11, segment_name: 'Sprint', detail_fetched: 0 });
  });

  it('gives nothing for a ride that belongs to someone else', async () => {
    expect(await listActivityEfforts(db, ALICE, RIDE_B1)).toEqual([]);
    expect(await listActivityEfforts(db, BOB, RIDE_A1)).toEqual([]);
  });
});

describe('the endpoints', () => {
  let worker;

  beforeEach(async () => {
    worker = (await import('../worker.js')).default;
    await cacheAthleteId(db, 'alice-token', ALICE);
  });

  const call = (path, token = 'alice-token') => worker.fetch(
    new Request(`https://komqom.app${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }),
    { DB: db },
  );

  it('GET /api/ridden-segments', async () => {
    const body = await (await call('/api/ridden-segments')).json();
    expect(body.segments).toHaveLength(2);
  });

  it('GET /api/activities returns rides and queue counts', async () => {
    const body = await (await call('/api/activities')).json();

    expect(body.activities).toHaveLength(2);
    expect(body.counts.efforts_pending).toBe(1);
    expect(JSON.stringify(body)).not.toContain('Bobs Runde');
  });

  it('GET /api/activities/:id/efforts is empty for a foreign ride', async () => {
    const mine = await (await call(`/api/activities/${RIDE_A1}/efforts`)).json();
    const foreign = await (await call(`/api/activities/${RIDE_B1}/efforts`)).json();

    expect(mine.efforts).toHaveLength(3);
    expect(foreign.efforts).toEqual([]);
    expect(JSON.stringify(foreign)).not.toContain('431');
  });

  it('rejects a malformed id and a missing token', async () => {
    expect((await call('/api/activities/abc/efforts')).status).toBe(400);
    expect((await call('/api/activities', null)).status).toBe(401);
  });
});
