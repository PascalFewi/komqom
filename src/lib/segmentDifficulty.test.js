import { describe, it, expect, beforeEach } from 'vitest';
import {
  calculateSegmentDifficulty, getSegmentDifficulty, clearPowerCache, parseKomTime, calculateRequiredW,
} from './segmentDifficulty.js';
import { encodeProfile, buildProfile } from './segmentProfile.js';

const uniform = (length, grade, ds = 10) =>
  Array.from({ length: Math.round(length / ds) }, () => ({ ds, grade }));

beforeEach(clearPowerCache);

describe('parseKomTime', () => {
  it.each([
    ['5:32', 332],
    ['1:23:45', 5025],
    ['45', 45],
    ['45s', 45],
  ])('parses %s', (input, seconds) => {
    expect(parseKomTime(input)).toBe(seconds);
  });

  it.each([['—'], [''], [null], ['abc']])('rejects %s', (input) => {
    expect(parseKomTime(input)).toBe(null);
  });
});

describe('choice of power model', () => {
  const base = {
    distance: 2000,
    elevation: 100,
    komTime: '5:00',
    riderMass: 75,
    profilePhysics: { CdA: 0.32, bikeMass: 8, Crr: 0.004 },
  };

  it('falls back to the average-grade formula with no profile', () => {
    const result = calculateSegmentDifficulty(base);

    expect(result.isValid).toBe(true);
    expect(result.method).toBe('average-grade');
  });

  it('simulates along the profile when one is stored', () => {
    const result = calculateSegmentDifficulty({
      ...base,
      profileJson: encodeProfile(uniform(2000, 0.05)),
      cacheKey: 'seg-1|road|paved',
    });

    expect(result.isValid).toBe(true);
    expect(result.method).toBe('profile');
    expect(result.komPower).toBeGreaterThan(0);
  });

  it('agrees with the formula on a constant-grade climb', () => {
    // Same segment, both models. On uniform grade they must not disagree —
    // if they do, one of them has a units or sign problem.
    const formula = calculateSegmentDifficulty(base);
    const simulated = calculateSegmentDifficulty({
      ...base,
      profileJson: encodeProfile(uniform(2000, 0.05)),
      cacheKey: 'seg-2|road|paved',
    });

    const diff = Math.abs(simulated.komPower - formula.komPower) / formula.komPower;
    expect(diff).toBeLessThan(0.02);
  });

  it('scores a rolling segment harder than the formula does', () => {
    // Up 2 km at 5 %, down 2 km at 5 %: average grade 0, so the formula sees a
    // flat 4 km and misses both the unrecoverable climbing and the cubic drag.
    const rolling = [...uniform(2000, 0.05), ...uniform(2000, -0.05)];

    const shared = { ...base, distance: 4000, elevation: 0, komTime: '8:00' };
    const formulaWkg = calculateRequiredW(4000, 0, 480, base.riderMass, base.profilePhysics ?? { CdA: 0.32, bikeMass: 8, Crr: 0.004 }).P_totalWkg;
    const simulated = calculateSegmentDifficulty({
      ...shared,
      profileJson: encodeProfile(rolling),
      cacheKey: 'seg-3|road|paved',
    });

    expect(simulated.komPowerWKg).toBeGreaterThan(formulaWkg);

    // Which is why, without the profile, such a segment gets no score at all.
    const withoutProfile = calculateSegmentDifficulty(shared);
    expect(withoutProfile.isValid).toBe(false);
    expect(withoutProfile.note).toBe('needs-profile');
  });

  it('flags a time no plausible power explains', () => {
    const result = calculateSegmentDifficulty({
      ...base,
      komTime: '0:30',                                   // 2 km, 100 m up, in 30 s
      profileJson: encodeProfile(uniform(2000, 0.05)),
      cacheKey: 'seg-4|road|paved',
    });

    expect(result.isValid).toBe(false);
    expect(result.note).toBe('implausible');
    expect(result.method).toBe('profile');
  });

  it('ignores a corrupt profile rather than failing', () => {
    const result = calculateSegmentDifficulty({ ...base, profileJson: 'not json' });

    expect(result.isValid).toBe(true);
    expect(result.method).toBe('average-grade');
    expect(result.fallback).toEqual({ code: 'unreadable' });
  });
});

describe('why the fallback was used', () => {
  const base = {
    distance: 2000,
    elevation: 100,
    komTime: '5:00',
    riderMass: 75,
  };
  const reason = (profileStatus) =>
    calculateSegmentDifficulty({ ...base, profileStatus }).fallback;

  it('is null when the profile was simulated', () => {
    const result = calculateSegmentDifficulty({
      ...base,
      profileJson: encodeProfile(uniform(2000, 0.05)),
      profileStatus: 'ok',
    });

    expect(result.fallback).toBe(null);
  });

  it('says the profile has not been fetched yet', () => {
    expect(reason(null)).toEqual({ code: 'pending' });
  });

  it('says Strava does not serve the profile', () => {
    expect(reason('unavailable')).toEqual({ code: 'unavailable' });
  });

  it('carries the numbers of a rejected profile', () => {
    // The exact string buildProfile produces.
    const { reason: status } = buildProfile(
      [0, 500, 1000, 1500, 2000], [0, 20, 40, 60, 80], { totalElevationGain: 104 },
    );

    expect(reason(status)).toEqual({
      code: 'gain-mismatch', deviation: 23, profileGain: 80, segmentGain: 104,
    });
  });

  it('groups every other stream problem', () => {
    expect(reason('too few samples')).toEqual({ code: 'bad-streams' });
  });
});

describe('getSegmentDifficulty', () => {
  const segment = (details) => ({
    data: { id: 42, distance: 2000, elev_difference: 100 },
    details: { id: 42, distance: 2000, total_elevation_gain: 100, kom_time: '5:00', qom_time: '6:00', ...details },
    surface: 'paved',
  });

  it('uses the QOM time for queens', () => {
    const king = getSegmentDifficulty(segment(), 75, 'king');
    const queen = getSegmentDifficulty(segment(), 75, 'queen');

    // Same segment, more time → less power → an easier score.
    expect(queen.difficultyScore).toBeLessThan(king.difficultyScore);
  });

  it('picks up a stored profile from the segment row', () => {
    const withProfile = segment({ profile_json: encodeProfile(uniform(2000, 0.05)) });

    expect(getSegmentDifficulty(withProfile, 75).method).toBe('profile');
    expect(getSegmentDifficulty(segment(), 75).method).toBe('average-grade');
  });

  it('separates cache entries per bike profile and rider mass', () => {
    const withProfile = segment({ profile_json: encodeProfile(uniform(2000, 0.05)) });

    const road = getSegmentDifficulty(withProfile, 75, 'king', 'road');
    const mtb = getSegmentDifficulty(withProfile, 75, 'king', 'mtb');
    const heavier = getSegmentDifficulty(withProfile, 90, 'king', 'road');

    // An MTB is heavier and draggier, so the same time needs more watts.
    expect(mtb.komPower).toBeGreaterThan(road.komPower);
    // A heavier rider needs more watts for the same time, too.
    expect(heavier.komPower).toBeGreaterThan(road.komPower);
  });
});

describe('no score without a profile, unless it is a steady climb', () => {
  const downhill = {
    // "Ettingen to Therwil Downhill": 2 km, −1.1 %, 22 m between high and low point.
    distance: 1999, elevation: 22, avgGrade: -1.1, komTime: '2:14', riderMass: 75,
  };

  it('does not score a descent as if it were a climb', () => {
    const result = calculateSegmentDifficulty(downhill);

    expect(result.isValid).toBe(false);
    expect(result.difficultyScore).toBe(null);
    expect(result.note).toBe('needs-profile');
    expect(result.fallback.code).toBe('pending');
  });

  it('does not score a flat segment from its average grade either', () => {
    expect(calculateSegmentDifficulty({ ...downhill, avgGrade: 1.5, elevation: 30 }).isValid).toBe(false);
  });

  it('still scores a steady climb from its average grade', () => {
    const climb = calculateSegmentDifficulty({ distance: 3000, elevation: 180, avgGrade: 6, komTime: '9:00', riderMass: 75 });

    expect(climb.isValid).toBe(true);
    expect(climb.method).toBe('average-grade');
  });

  it('scores the descent once the profile is there', () => {
    const profile = encodeProfile(uniform(1999, -0.011));
    const result = calculateSegmentDifficulty({ ...downhill, profileJson: profile, cacheKey: 'downhill|road|paved' });

    expect(result.method).toBe('profile');
    expect(result.note).toBe(null);
  });
});
