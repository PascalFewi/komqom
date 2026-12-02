import { describe, it, expect } from 'vitest';
import { simulateTime, requiredPower, steadyStateSpeed, DEFAULT_PARAMS } from './powerModel.js';
import { calculateSegmentDifficulty } from './segmentDifficulty.js';

// Rider used throughout: 75 kg on an 8 kg road bike, the app's Road profile.
const RIDER_MASS = 75;
const BIKE = { CdA: 0.32, bikeMass: 8, Crr: 0.004 };
const PARAMS = { mass: RIDER_MASS + BIKE.bikeMass, cda: BIKE.CdA, crr: BIKE.Crr };

/** A profile of uniform grade: `length` metres in 10 m steps. */
function uniform(length, grade, ds = 10) {
  return Array.from({ length: Math.round(length / ds) }, () => ({ ds, grade }));
}

/**
 * The closed-form model the app has always used, for comparison.
 * Returns the required rider power in watts.
 */
function closedFormPower(distance, elevation, seconds) {
  return calculateSegmentDifficulty({
    distance,
    elevation,
    komTime: String(Math.round(seconds)),
    riderMass: RIDER_MASS,
    profilePhysics: BIKE,
  }).komPower;
}

const relativeDiff = (a, b) => Math.abs(a - b) / b;

describe('steadyStateSpeed', () => {
  it('is the speed where power exactly balances resistance', () => {
    const v = steadyStateSpeed(250, 0.08, PARAMS);
    const p = { ...DEFAULT_PARAMS, ...PARAMS };
    const theta = Math.atan(0.08);

    const supply = (250 * p.eta) / v;
    const demand =
      p.mass * p.g * (Math.sin(theta) + p.crr * Math.cos(theta)) +
      0.5 * p.rho * p.cda * v * v;

    expect(supply).toBeCloseTo(demand, 3);
  });

  it('goes faster for more power, and slower up a steeper hill', () => {
    expect(steadyStateSpeed(350, 0.08, PARAMS)).toBeGreaterThan(steadyStateSpeed(250, 0.08, PARAMS));
    expect(steadyStateSpeed(250, 0.12, PARAMS)).toBeLessThan(steadyStateSpeed(250, 0.08, PARAMS));
  });

  it('caps at the braking speed on a steep descent', () => {
    expect(steadyStateSpeed(0, -0.15, PARAMS)).toBeLessThanOrEqual(DEFAULT_PARAMS.vMax);
  });
});

describe('agreement with the closed-form model', () => {
  // On a constant-grade climb the closed form is exact, so the simulation must
  // reproduce it. This is the test that would catch a sign error or a units bug.
  it('matches on a long constant-grade climb (within 2%)', () => {
    const distance = 4000;
    const grade = 0.08;
    const profile = uniform(distance, grade);

    const seconds = simulateTime(280, profile, PARAMS);
    expect(seconds).toBeGreaterThan(300);          // ≥ 5 min, as specified

    const simulated = requiredPower(seconds, profile, PARAMS);
    const closed = closedFormPower(distance, distance * grade, seconds);

    expect(relativeDiff(simulated, closed)).toBeLessThan(0.02);
  });

  it('matches on a flat 10 km (within 2%)', () => {
    const distance = 10000;
    const profile = uniform(distance, 0);

    const seconds = simulateTime(280, profile, PARAMS);
    const simulated = requiredPower(seconds, profile, PARAMS);
    const closed = closedFormPower(distance, 0, seconds);

    expect(relativeDiff(simulated, closed)).toBeLessThan(0.02);
  });

  it('recovers the power it was given (round trip)', () => {
    const profile = uniform(3000, 0.05);
    const seconds = simulateTime(300, profile, PARAMS);

    expect(requiredPower(seconds, profile, PARAMS)).toBeCloseTo(300, 0);
  });
});

describe('rolling terrain — where the closed form breaks', () => {
  it('needs clearly more power than the average-grade formula admits', () => {
    // +100 m over 2 km, then −100 m over 2 km. Average grade is exactly 0, so
    // the closed form sees a 4 km flat and never notices that the descent
    // cannot give back what the climb cost.
    const profile = [...uniform(2000, 0.05), ...uniform(2000, -0.05)];

    const seconds = simulateTime(250, profile, PARAMS);
    const simulated = requiredPower(seconds, profile, PARAMS);
    const closed = closedFormPower(4000, 0, seconds);

    expect(simulated).toBeGreaterThan(closed);
    // Not a rounding-level difference: this is the whole point of Workstream B.
    expect(simulated / closed).toBeGreaterThan(1.2);
  });

  it('returns 0 when coasting alone beats the target time', () => {
    const descent = uniform(3000, -0.08);
    const coastingTime = simulateTime(0, descent, PARAMS);

    expect(requiredPower(coastingTime + 30, descent, PARAMS)).toBe(0);
  });

  it('refuses to score a physically impossible time', () => {
    // 2 km at 10 % in 60 s is roughly 2000 W. Better to flag it than to publish
    // a difficulty score built on a GPS glitch.
    expect(requiredPower(60, uniform(2000, 0.1), PARAMS)).toBe(null);
  });
});

describe('simulateTime', () => {
  const profiles = {
    climb: uniform(2000, 0.07),
    flat: uniform(5000, 0),
    rolling: [...uniform(1000, 0.04), ...uniform(1000, -0.03), ...uniform(1000, 0.06)],
  };

  // The bisection in requiredPower is only valid if this holds.
  for (const [name, profile] of Object.entries(profiles)) {
    it(`decreases strictly with power on a ${name} profile`, () => {
      let previous = Infinity;
      for (let P = 100; P <= 500; P += 25) {
        const t = simulateTime(P, profile, PARAMS);
        expect(t).toBeLessThan(previous);
        previous = t;
      }
    });
  }

  it('is insensitive to the integration step', () => {
    const profile = uniform(2000, 0.07);
    const coarse = simulateTime(280, profile, { ...PARAMS, maxSubStep: 5 });
    const fine = simulateTime(280, profile, { ...PARAMS, maxSubStep: 0.5 });

    expect(relativeDiff(coarse, fine)).toBeLessThan(0.001);
  });

  it('handles an empty profile without dividing by zero', () => {
    expect(simulateTime(250, [], PARAMS)).toBe(0);
    expect(requiredPower(100, [], PARAMS)).toBe(null);
  });
});

describe('descents are capped at 60 km/h', () => {
  // 2 km at −8 %: gravity alone would carry a rider well past 60 km/h.
  const steepDescent = Array.from({ length: 200 }, () => ({ ds: 10, grade: -0.08 }));

  it('never lets the simulated rider go faster than 60 km/h', () => {
    expect(steadyStateSpeed(0, -0.15, PARAMS) * 3.6).toBeLessThanOrEqual(60 + 1e-9);
    // Coasting the whole way takes at least as long as riding it at 60 km/h.
    expect(simulateTime(0, steepDescent, PARAMS)).toBeGreaterThanOrEqual(2000 / (60 / 3.6) - 1e-6);
  });

  it('treats a KOM faster than 60 km/h on average as not physically explainable', () => {
    const komAt65 = 2000 / (65 / 3.6);
    expect(requiredPower(komAt65, steepDescent, PARAMS)).toBe(null);
  });

  it('needs no power for a descent KOM a coasting rider beats', () => {
    expect(requiredPower(2000 / (40 / 3.6), steepDescent, PARAMS)).toBe(0);
  });
});
