import { describe, it, expect, beforeEach } from 'vitest';
import {
  komProximity, timeGapPercent, formatSeconds, getSegmentMetrics,
  metricValue, compareByMode, holdsKom, SORT_MODES,
} from './segmentMetrics.js';
import { clearPowerCache } from './segmentDifficulty.js';
import { encodeProfile } from './segmentProfile.js';

const uniform = (length, grade, ds = 10) =>
  Array.from({ length: Math.round(length / ds) }, () => ({ ds, grade }));

const segment = (id, details = {}) => ({
  data: { id, name: `Segment ${id}`, distance: 2000, elev_difference: 100, start_latlng: [47, 8] },
  details: {
    id,
    distance: 2000,
    total_elevation_gain: 100,
    kom_time: '5:00',
    qom_time: '6:00',
    ...details,
  },
  surface: 'paved',
});

const OPTIONS = { riderMass: 75, genderType: 'king', bikeProfile: 'road' };

beforeEach(clearPowerCache);

describe('komProximity', () => {
  it('is 100 when you hold the KOM', () => {
    expect(komProximity(300, 300)).toBe(100);
  });

  it('is the KOM time as a percentage of yours', () => {
    // KOM 300 s, your PB 375 s → you ride at 80 % of KOM pace.
    expect(komProximity(300, 375)).toBeCloseTo(80, 6);
  });

  it('can exceed 100 if your PB beats the listed KOM', () => {
    expect(komProximity(300, 280)).toBeGreaterThan(100);
  });

  it('is null without both times', () => {
    expect(komProximity(300, null)).toBe(null);
    expect(komProximity(null, 300)).toBe(null);
    expect(komProximity(300, 0)).toBe(null);
  });
});

describe('timeGapPercent', () => {
  it('is the mirror image of proximity', () => {
    // 25 % more time is the same fact as 80 % proximity.
    expect(timeGapPercent(300, 375)).toBeCloseTo(25, 6);
    expect(timeGapPercent(300, 300)).toBe(0);
  });
});

describe('formatSeconds', () => {
  it.each([
    [45, '45 s'],
    [90, '1:30'],
    [300, '5:00'],
    [3725, '1:02:05'],
    [null, '—'],
  ])('formats %s', (input, expected) => {
    expect(formatSeconds(input)).toBe(expected);
  });
});

describe('getSegmentMetrics', () => {
  it('reports both rankings for a segment with a PB', () => {
    const metrics = getSegmentMetrics(segment(1, { pb_elapsed_time: 375 }), OPTIONS);

    expect(metrics.hasPb).toBe(true);
    expect(metrics.pbSeconds).toBe(375);
    expect(metrics.komSeconds).toBe(300);
    expect(metrics.proximity).toBeCloseTo(80, 6);
    expect(metrics.difficulty.isValid).toBe(true);
  });

  it('marks a segment with no PB rather than inventing one', () => {
    const metrics = getSegmentMetrics(segment(2), OPTIONS);

    expect(metrics.hasPb).toBe(false);
    expect(metrics.proximity).toBe(null);
    expect(metrics.timeGap).toBe(null);
    expect(metrics.wattGap).toBe(null);
  });

  it('computes the watt gap between your time and the KOM', () => {
    const withProfile = segment(3, {
      pb_elapsed_time: 375,
      profile_json: encodeProfile(uniform(2000, 0.05)),
    });

    const metrics = getSegmentMetrics(withProfile, OPTIONS);

    // Slower time → less power, so closing the gap costs positive watts.
    expect(metrics.wattGap).toBeGreaterThan(0);
    expect(metrics.difficulty.method).toBe('profile');
  });

  it('reports no watt gap when you already hold the KOM', () => {
    const metrics = getSegmentMetrics(segment(4, { pb_elapsed_time: 300 }), OPTIONS);
    expect(metrics.wattGap).toBeCloseTo(0, 1);
  });

  it('uses the QOM time for queens', () => {
    const metrics = getSegmentMetrics(
      segment(5, { pb_elapsed_time: 400 }),
      { ...OPTIONS, genderType: 'queen' },
    );

    expect(metrics.komSeconds).toBe(360);            // 6:00, not 5:00
    expect(metrics.proximity).toBeCloseTo(90, 6);
  });
});

describe('ranking', () => {
  const easy = getSegmentMetrics(segment(1, { kom_time: '9:00', pb_elapsed_time: 700 }), OPTIONS);
  const hard = getSegmentMetrics(segment(2, { kom_time: '4:00', pb_elapsed_time: 900 }), OPTIONS);
  const noPb = getSegmentMetrics(segment(3, { kom_time: '5:00' }), OPTIONS);

  it('puts the most beatable segment first', () => {
    const order = [hard, easy].sort((a, b) => compareByMode(a, b, 'beatability'));
    expect(order[0]).toBe(easy);
  });

  it('puts the closest KOM first', () => {
    // easy: 540/700 = 77 %. hard: 240/900 = 27 %.
    const order = [hard, easy].sort((a, b) => compareByMode(a, b, 'proximity'));
    expect(order[0]).toBe(easy);
  });

  it('proximity mode only admits segments with a time of your own', () => {
    expect(SORT_MODES.proximity.requires(noPb)).toBe(false);
    expect(SORT_MODES.proximity.requires(hard)).toBe(true);
  });

  it('sorts segments without a PB to the end in proximity mode', () => {
    const order = [noPb, hard, easy].sort((a, b) => compareByMode(a, b, 'proximity'));
    expect(order[order.length - 1]).toBe(noPb);
  });

  it('still ranks a segment without a PB by beatability', () => {
    expect(metricValue(noPb, 'beatability')).not.toBe(null);
    expect(metricValue(noPb, 'proximity')).toBe(null);
  });
});

describe('Meine KOMs', () => {
  const held = getSegmentMetrics(segment(1, { pb_elapsed_time: 300 }), OPTIONS);        // equals the KOM
  const faster = getSegmentMetrics(segment(2, { pb_elapsed_time: 290 }), OPTIONS);      // stale KOM time
  const close = getSegmentMetrics(segment(3, { pb_elapsed_time: 301 }), OPTIONS);       // one second off
  const unridden = getSegmentMetrics(segment(4), OPTIONS);
  const easy = getSegmentMetrics(segment(5, { kom_time: '8:00', pb_elapsed_time: 480 }), OPTIONS);

  it('counts a best time that equals or beats the KOM', () => {
    expect(holdsKom(held)).toBe(true);
    expect(holdsKom(faster)).toBe(true);
  });

  it('does not count a near miss or an unridden segment', () => {
    expect(holdsKom(close)).toBe(false);
    expect(holdsKom(unridden)).toBe(false);
  });

  it('filters to held segments and puts the hardest crown first', () => {
    const { filter } = SORT_MODES.koms;
    const shelf = [easy, close, held, unridden].filter(filter)
      .sort((a, b) => compareByMode(a, b, 'koms'));

    expect(shelf).toEqual([held, easy]);
  });
});
