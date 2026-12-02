import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb, encodePolyline } from './testDb.js';
import {
  upsertAthlete, upsertActivities, upsertSegmentDetail, upsertSegmentEfforts,
  seedSegments, markEffortsFetched, cacheAthleteId,
  listRiddenSegments, listAthleteActivities, listActivityEfforts,
  upsertGearList, saveGearDetail, setGearRoad, listGear, pendingGear,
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
    // Segment 11 is only a seed: its detail is still pending, so the ride is not done yet.
    expect(rides[1]).toMatchObject({
      efforts_fetched: 1, effort_count: 3, segment_count: 2, details_pending: 1, profiles_pending: 1,
    });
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

describe('Road filter: which segments were ridden on a road bike', () => {
  async function rides() {
    await upsertActivities(db, ALICE, [
      { id: 301, name: 'Rennvelo', start_date: 1_760_000_000, sport_type: 'Ride', gear_id: 'b1' },
      { id: 302, name: 'Biken', start_date: 1_760_100_000, sport_type: 'Ride', gear_id: 'b2' },
    ]);
    await upsertSegmentEfforts(db, ALICE, [
      effort(10, 301, 590),    // Albispass on the road bike
      effort(11, 302, 50),     // Sprint on the MTB only
    ]);
  }

  const roadCounts = async () => Object.fromEntries(
    (await listRiddenSegments(db, ALICE)).map((r) => [r.id, r.road_effort_count]),
  );

  it('counts everything as road while the bikes are unknown', async () => {
    await rides();
    // RIDE_A1 (no bike) + 301 + 302 — no bike type known yet, so nothing is hidden.
    expect(await roadCounts()).toEqual({ 10: 3, 11: 2 });
  });

  it('counts only road-bike rides once the frame types are known', async () => {
    await rides();
    await saveGearDetail(db, ALICE, 'b1', { name: 'Canyon', frame_type: 3 });
    await saveGearDetail(db, ALICE, 'b2', { name: 'Scott Spark', frame_type: 1 });

    // Segment 11: its efforts were on RIDE_A1 (no bike, still counts) and the MTB.
    expect(await roadCounts()).toEqual({ 10: 3, 11: 1 });
  });

  it('lets the athlete overrule the frame type', async () => {
    await rides();
    await saveGearDetail(db, ALICE, 'b1', { name: 'Canyon', frame_type: 3 });
    await saveGearDetail(db, ALICE, 'b2', { name: 'Scott Spark', frame_type: 1 });

    expect(await setGearRoad(db, ALICE, 'b2', true)).toBe(true);
    expect((await roadCounts())[11]).toBe(2);

    expect(await setGearRoad(db, ALICE, 'b1', false)).toBe(true);
    expect((await roadCounts())[10]).toBe(2);   // the two efforts on RIDE_A1 remain
  });

  it('never lets one athlete change another\'s bike', async () => {
    await saveGearDetail(db, ALICE, 'b1', { name: 'Canyon', frame_type: 3 });
    expect(await setGearRoad(db, BOB, 'b1', false)).toBe(false);
  });

  it('does not count virtual rides as road', async () => {
    await upsertActivities(db, ALICE, [{ id: 303, name: 'Zwift', start_date: 1_760_200_000, sport_type: 'VirtualRide' }]);
    await upsertSegmentEfforts(db, ALICE, [effort(11, 303, 40)]);
    expect((await roadCounts())[11]).toBe(1);   // only the RIDE_A1 effort
  });

  it('knows which bikes still need their type, and lists them with ride counts', async () => {
    await upsertGearList(db, ALICE, [{ id: 'b9', name: 'Altes Velo' }]);
    await rides();

    expect((await pendingGear(db, ALICE, 10)).sort()).toEqual(['b1', 'b2', 'b9']);

    await saveGearDetail(db, ALICE, 'b1', { name: 'Canyon', frame_type: 3 });
    expect((await pendingGear(db, ALICE, 10)).sort()).toEqual(['b2', 'b9']);

    const gear = await listGear(db, ALICE);
    expect(gear.find((g) => g.id === 'b1')).toMatchObject({ rides: 1, counts_as_road: 1 });
  });
});

describe('segment table extras', () => {
  it('names the ride of the best time and the favourite flag', async () => {
    const { upsertAthleteSegment } = await import('./db.js');
    await upsertAthleteSegment(db, ALICE, 10, { starred: true });

    const byId = Object.fromEntries((await listRiddenSegments(db, ALICE)).map((r) => [r.id, r]));

    expect(byId[10]).toMatchObject({ starred: 1, best_effort_time: 600, best_effort_activity_id: RIDE_A1 });
    expect(byId[11].starred).toBe(0);
  });

  it('never names another athlete\'s ride as the best time', async () => {
    const [row] = await listRiddenSegments(db, BOB);
    expect(row.best_effort_activity_id).toBe(RIDE_B1);   // Bob's own, not Alice's
  });
});

describe('favourites from GET /segments/starred', () => {
  const starredSummary = (id, name) => ({
    id, name, distance: 1500, average_grade: 7, elevation_high: 500, elevation_low: 400,
    start_latlng: [47.3, 8.5], end_latlng: [47.31, 8.51], activity_type: 'Ride', starred: true,
  });

  function stubStrava(list) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(list), { status: 200 })));
  }

  afterEach(() => vi.unstubAllGlobals());

  it('imports favourites never ridden and queues their details', async () => {
    const { importStarredSegments } = await import('./sync.js');
    const { pendingDetailSegments, syncCounts } = await import('./db.js');
    stubStrava([starredSummary(50, 'Nie gefahren'), starredSummary(10, 'Albispass')]);

    expect(await importStarredSegments({ db, token: 't', athleteId: ALICE, budget: { calls: 0, maxCalls: 5 } })).toBe(true);

    // 50 has only a summary yet: it is queued for detail like a ridden segment.
    expect(await pendingDetailSegments(db, ALICE, 10)).toContain(50);
    expect((await syncCounts(db, ALICE)).segments_pending).toBeGreaterThanOrEqual(1);

    const rows = Object.fromEntries((await listRiddenSegments(db, ALICE)).map((r) => [r.id, r]));
    expect(rows[50]).toMatchObject({ starred: 1, effort_count: null, pb_elapsed_time: null });
    expect(rows[10].starred).toBe(1);
    expect(rows[10].effort_count).toBe(2);   // still Alice's own efforts

    // Bob starred nothing: Alice's favourites are hers alone.
    expect((await listRiddenSegments(db, BOB)).map((r) => r.id)).toEqual([10]);
  });

  it('unstars what is no longer in the list', async () => {
    const { importStarredSegments } = await import('./sync.js');
    stubStrava([starredSummary(50, 'Nie gefahren')]);
    await importStarredSegments({ db, token: 't', athleteId: ALICE, budget: { calls: 0, maxCalls: 5 } });

    stubStrava([]);
    await importStarredSegments({ db, token: 't', athleteId: ALICE, budget: { calls: 0, maxCalls: 5 } });

    // Never ridden and no longer a favourite: gone from the list.
    expect((await listRiddenSegments(db, ALICE)).map((r) => r.id).sort()).toEqual([10, 11]);
  });

  it('keeps the old favourites when Strava refuses the list', async () => {
    const { importStarredSegments } = await import('./sync.js');
    stubStrava([starredSummary(50, 'Nie gefahren')]);
    await importStarredSegments({ db, token: 't', athleteId: ALICE, budget: { calls: 0, maxCalls: 5 } });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    expect(await importStarredSegments({ db, token: 't', athleteId: ALICE, budget: { calls: 0, maxCalls: 5 } })).toBe(false);

    expect((await listRiddenSegments(db, ALICE)).some((r) => r.id === 50)).toBe(true);
  });
});

describe('work order for segment details and profiles', () => {
  it('fetches favourites first, then the most ridden, then the most recent', async () => {
    const { pendingDetailSegments, pendingProfileSegments, upsertAthleteSegment } = await import('./db.js');

    // Four seeded segments, none with detail yet.
    await seedSegments(db, [60, 61, 62, 63].map((id) => summaryFromEffortSegment({ id, name: `S${id}` })));
    await upsertSegmentEfforts(db, ALICE, [
      effort(60, RIDE_A1, 100),                                   // once, old
      effort(61, RIDE_A1, 100), effort(61, RIDE_A1, 101), effort(61, RIDE_A1, 102), // three times
      effort(62, RIDE_A1, 100, { start_date: 1_790_000_000 }),    // once, most recent
    ]);
    await upsertAthleteSegment(db, ALICE, 63, { starred: true }); // favourite, never ridden

    const order = (await pendingDetailSegments(db, ALICE, 10)).filter((id) => id >= 60);
    expect(order).toEqual([63, 61, 62, 60]);

    // Same order for the profiles once the details are in.
    db.sqlite.exec('UPDATE segments SET detail_fetched = 1 WHERE id BETWEEN 60 AND 63');
    const profiles = (await pendingProfileSegments(db, ALICE, 10)).map((r) => r.id).filter((id) => id >= 60);
    expect(profiles).toEqual([63, 61, 62, 60]);
  });
});
