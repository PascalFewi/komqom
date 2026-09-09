import { describe, it, expect } from 'vitest';
import { bucketDuration, estimateEffortPower, estimatedMmpCurve } from './estimatedPower.js';
import { encodeProfile } from './segmentProfile.js';
import { simulateTime } from './powerModel.js';

const uniform = (length, grade, ds = 10) =>
  Array.from({ length: Math.round(length / ds) }, () => ({ ds, grade }));

const climbSegment = (id, profile) => ({
  data: { id, distance: 2000, elev_difference: 100 },
  details: { id, distance: 2000, total_elevation_gain: 100, profile_json: encodeProfile(profile) },
  surface: 'paved',
});

describe('bucketDuration', () => {
  it('credits an effort to the nearest shorter standard duration', () => {
    expect(bucketDuration(300)).toBe(300);
    expect(bucketDuration(320)).toBe(300);
    expect(bucketDuration(60)).toBe(60);
  });

  it('never credits an effort to a duration longer than it lasted', () => {
    // A 470 s effort is no evidence about 480 s power, however close it looks.
    expect(bucketDuration(470)).not.toBe(480);
    expect(bucketDuration(380)).toBe(300);
    expect(bucketDuration(900)).toBe(720);
  });

  it('drops an effort too far from any standard duration', () => {
    // 470 s is 1.57× the next bucket down (300 s) — the athlete may well have
    // ridden the first 300 s of it far harder than the average, so the effort
    // says too little to be used.
    expect(bucketDuration(470)).toBe(null);
    expect(bucketDuration(1100)).toBe(null);
    expect(bucketDuration(3)).toBe(null);       // shorter than the shortest bucket
  });
});

describe('estimateEffortPower', () => {
  it('recovers the power that produced a time', () => {
    const profile = uniform(2000, 0.05);
    const params = { mass: 83, cda: 0.32, crr: 0.004 };
    const seconds = simulateTime(300, profile, params);

    const watts = estimateEffortPower(
      { elapsed_time: Math.round(seconds) },
      climbSegment(1, profile),
      { riderMass: 75, bikeProfile: 'road' },
    );

    expect(watts).toBeCloseTo(300, -1);   // within ~5 W
  });

  it('refuses to guess without an elevation profile', () => {
    // The average-grade formula would answer, but its rolling-terrain bias
    // would then be baked into the athlete's fitted CP.
    const segment = climbSegment(1, uniform(2000, 0.05));
    segment.details.profile_json = null;

    expect(estimateEffortPower({ elapsed_time: 300 }, segment, { riderMass: 75 })).toBe(null);
  });

  it('handles missing input without throwing', () => {
    expect(estimateEffortPower({ elapsed_time: 300 }, null, { riderMass: 75 })).toBe(null);
    expect(estimateEffortPower({ elapsed_time: 0 }, climbSegment(1, uniform(2000, 0.05)), { riderMass: 75 })).toBe(null);
    expect(estimateEffortPower({ elapsed_time: 300 }, climbSegment(1, uniform(2000, 0.05)), { riderMass: 0 })).toBe(null);
  });
});

describe('estimatedMmpCurve', () => {
  const profile = uniform(2000, 0.05);
  const segments = { 1: climbSegment(1, profile) };
  const params = { mass: 83, cda: 0.32, crr: 0.004 };

  it('keeps the strongest effort per duration and says where it came from', () => {
    const slow = Math.round(simulateTime(250, profile, params));
    const fast = Math.round(simulateTime(320, profile, params));

    const curve = estimatedMmpCurve(
      [
        { segment_id: 1, elapsed_time: slow, activity_id: 10, start_date: 100 },
        { segment_id: 1, elapsed_time: fast, activity_id: 11, start_date: 200 },
      ],
      segments,
      { riderMass: 75 },
    );

    expect(curve).toHaveLength(1);
    expect(curve[0].watts).toBeCloseTo(320, -1);
    expect(curve[0].activityId).toBe(11);      // the faster ride wins
  });

  it('skips efforts on segments it knows nothing about', () => {
    const curve = estimatedMmpCurve(
      [{ segment_id: 999, elapsed_time: 300, activity_id: 10, start_date: 100 }],
      segments,
      { riderMass: 75 },
    );

    expect(curve).toEqual([]);
  });

  it('returns an empty curve rather than failing on empty input', () => {
    expect(estimatedMmpCurve([], segments, { riderMass: 75 })).toEqual([]);
    expect(estimatedMmpCurve(null, segments, { riderMass: 75 })).toEqual([]);
  });
});
