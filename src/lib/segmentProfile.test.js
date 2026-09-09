import { describe, it, expect } from 'vitest';
import {
  buildProfile, smoothAltitude, resample, profileGain, profileLength,
  encodeProfile, decodeProfile,
} from './segmentProfile.js';

/**
 * Synthetic streams with irregular sample spacing, the way Strava delivers
 * them (samples are per second, so spacing follows speed).
 */
function streams(shape, { spacing = 7, noise = 0 } = {}) {
  const distance = [];
  const altitude = [];
  let d = 0;
  let i = 0;

  while (d <= shape.length) {
    distance.push(d);
    // A deterministic wobble stands in for barometric jitter.
    altitude.push(shape.altitudeAt(d) + (noise ? Math.sin(i * 2.4) * noise : 0));
    d += spacing;
    i++;
  }

  if (distance[distance.length - 1] !== shape.length) {
    distance.push(shape.length);
    altitude.push(shape.altitudeAt(shape.length));
  }

  return { distance, altitude };
}

const climb = (length, grade) => ({ length, altitudeAt: (d) => 100 + d * grade });

describe('smoothAltitude', () => {
  it('leaves a straight ramp alone', () => {
    const { distance, altitude } = streams(climb(1000, 0.05));
    const smoothed = smoothAltitude(distance, altitude, 40);

    // A moving average over a linear signal reproduces it, except at the ends
    // where the window is one-sided.
    const middle = Math.floor(smoothed.length / 2);
    expect(smoothed[middle]).toBeCloseTo(altitude[middle], 6);
  });

  it('removes jitter that would otherwise read as grade spikes', () => {
    const { distance, altitude } = streams(climb(1000, 0.05), { spacing: 3, noise: 1.5 });

    const rawGrades = altitude.slice(1).map((a, i) => (a - altitude[i]) / (distance[i + 1] - distance[i]));
    const smoothed = smoothAltitude(distance, altitude, 40);
    const smoothGrades = smoothed.slice(1).map((a, i) => (a - smoothed[i]) / (distance[i + 1] - distance[i]));

    const spread = (xs) => Math.max(...xs) - Math.min(...xs);

    // ±1.5 m of noise over 3 m samples produces grades of ±100 % in the raw
    // stream; the whole point of smoothing is that those are not real.
    expect(spread(rawGrades)).toBeGreaterThan(0.5);
    expect(spread(smoothGrades)).toBeLessThan(spread(rawGrades) / 5);
  });
});

describe('resample', () => {
  it('produces uniform steps that add up to the segment length', () => {
    const { distance, altitude } = streams(climb(1000, 0.05));
    const profile = resample(distance, altitude, 10);

    expect(profileLength(profile)).toBeCloseTo(1000, 6);
    expect(profile[0].ds).toBe(10);
  });

  it('keeps the grade it was given', () => {
    const { distance, altitude } = streams(climb(2000, 0.08));
    const profile = resample(distance, altitude, 10);

    for (const { grade } of profile) expect(grade).toBeCloseTo(0.08, 4);
  });

  it('handles a length that is not a multiple of the step', () => {
    const { distance, altitude } = streams(climb(1005, 0.05));
    const profile = resample(distance, altitude, 10);

    expect(profileLength(profile)).toBeCloseTo(1005, 6);
  });
});

describe('buildProfile', () => {
  it('reproduces the elevation gain of a plain climb', () => {
    const { distance, altitude } = streams(climb(2000, 0.06));
    const result = buildProfile(distance, altitude, { totalElevationGain: 120 });

    expect(result.valid).toBe(true);
    expect(result.gain).toBeCloseTo(120, 0);
    expect(result.length).toBeCloseTo(2000, 0);
  });

  it('counts only the climbing on a rolling profile', () => {
    // Up 100 m, then down 100 m: gain is 100, not 0 and not 200.
    const shape = {
      length: 4000,
      altitudeAt: (d) => (d <= 2000 ? 100 + d * 0.05 : 200 - (d - 2000) * 0.05),
    };
    const { distance, altitude } = streams(shape);
    const result = buildProfile(distance, altitude, { totalElevationGain: 100 });

    expect(result.valid).toBe(true);
    expect(result.gain).toBeCloseTo(100, 0);
  });

  it('rejects a profile whose climbing contradicts the segment', () => {
    const { distance, altitude } = streams(climb(2000, 0.06));   // 120 m of gain
    const result = buildProfile(distance, altitude, { totalElevationGain: 400 });

    expect(result.valid).toBe(false);
    expect(result.profile).toBe(null);
    expect(result.reason).toMatch(/elevation gain off by/);
  });

  it('does not apply the gain check to a flat segment', () => {
    // On the flat the reported gain is mostly noise, so a relative comparison
    // against it would reject good data.
    const { distance, altitude } = streams(climb(3000, 0), { noise: 0.8 });
    const result = buildProfile(distance, altitude, { totalElevationGain: 4 });

    expect(result.valid).toBe(true);
  });

  it.each([
    ['missing streams', undefined, undefined],
    ['stream length mismatch', [0, 10, 20], [1, 2]],
    ['too few samples', [0, 10], [1, 2]],
    ['zero length', [0, 0, 0], [1, 1, 1]],
  ])('refuses unusable input: %s', (reason, distance, altitude) => {
    const result = buildProfile(distance, altitude);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe(reason);
  });
});

describe('storage form', () => {
  it('survives a round trip', () => {
    const { distance, altitude } = streams(climb(1005, 0.07));
    const { profile } = buildProfile(distance, altitude);

    const decoded = decodeProfile(encodeProfile(profile));

    expect(decoded).toHaveLength(profile.length);
    expect(profileLength(decoded)).toBeCloseTo(profileLength(profile), 6);
    expect(profileGain(decoded)).toBeCloseTo(profileGain(profile), 1);
  });

  it('stays small enough to live in a table row', () => {
    const { distance, altitude } = streams(climb(5000, 0.07));
    const { profile } = buildProfile(distance, altitude);

    expect(profile.length).toBe(500);
    expect(encodeProfile(profile).length).toBeLessThan(8000);
  });

  it('returns null rather than throwing on junk', () => {
    expect(decodeProfile(null)).toBe(null);
    expect(decodeProfile('not json')).toBe(null);
    expect(decodeProfile('{"grades":[]}')).toBe(null);
    expect(encodeProfile([])).toBe(null);
  });
});
