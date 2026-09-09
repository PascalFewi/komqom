import { describe, it, expect } from 'vitest';
import {
  cpPower, fitCpModel, assessConfidence, applyConfidence, buildAthleteModel,
  modelFromFtp, REFERENCE_MODEL, REGIONS,
} from './cpFit.js';
import { MMP_DURATIONS } from './mmp.js';

const MASS = 72;

/** A synthetic athlete: the exact curve a given model would produce. */
function curveFrom(model, durations = MMP_DURATIONS) {
  return durations.map((duration) => ({ duration, watts: cpPower(duration, model) }));
}

const TRUE_MODEL = { cp: 290, wPrime: 21000, pMax: 1250 };

describe('cpPower', () => {
  it('approaches CP as duration grows and Pmax as it shrinks', () => {
    expect(cpPower(0.001, TRUE_MODEL)).toBeGreaterThan(1200);

    // CP is an asymptote, approached from above and never reached: even at ten
    // hours the curve is still a fraction of a watt clear of it.
    expect(cpPower(36000, TRUE_MODEL)).toBeGreaterThan(TRUE_MODEL.cp);
    expect(cpPower(36000, TRUE_MODEL) - TRUE_MODEL.cp).toBeLessThan(1);
  });

  it('decreases with duration', () => {
    let previous = Infinity;
    for (const d of MMP_DURATIONS) {
      const p = cpPower(d, TRUE_MODEL);
      expect(p).toBeLessThan(previous);
      previous = p;
    }
  });
});

describe('fitCpModel', () => {
  it('recovers the parameters of a noise-free curve', () => {
    const fit = fitCpModel(curveFrom(TRUE_MODEL), { mass: MASS });

    expect(fit.cp).toBeCloseTo(TRUE_MODEL.cp, 0);
    expect(fit.pMax / TRUE_MODEL.pMax).toBeCloseTo(1, 1);
    expect(fit.wPrime / TRUE_MODEL.wPrime).toBeCloseTo(1, 1);
    expect(fit.rmse).toBeLessThan(0.01);
  });

  it('stays close under realistic noise', () => {
    // ±3 %, deterministic so the test cannot flake.
    const noisy = curveFrom(TRUE_MODEL).map((p, i) => ({
      ...p,
      watts: p.watts * (1 + 0.03 * Math.sin(i * 2.7)),
    }));

    const fit = fitCpModel(noisy, { mass: MASS });
    expect(Math.abs(fit.cp - TRUE_MODEL.cp) / TRUE_MODEL.cp).toBeLessThan(0.05);
  });

  it('weights short and long efforts equally', () => {
    // Relative error, not absolute: a 5 s point near 1200 W must not dominate.
    // Distorting only the sprint point should barely move CP.
    const distorted = curveFrom(TRUE_MODEL).map((p) =>
      p.duration === 5 ? { ...p, watts: p.watts * 1.4 } : p);

    const fit = fitCpModel(distorted, { mass: MASS });
    expect(Math.abs(fit.cp - TRUE_MODEL.cp) / TRUE_MODEL.cp).toBeLessThan(0.08);
  });

  it('refuses to fit too few points', () => {
    expect(fitCpModel([{ duration: 60, watts: 400 }], { mass: MASS })).toBe(null);
    expect(fitCpModel([], { mass: MASS })).toBe(null);
    expect(fitCpModel(null, { mass: MASS })).toBe(null);
  });

  it('respects the bounds', () => {
    // An absurd curve must still produce a physiologically possible model.
    const fit = fitCpModel(
      [{ duration: 5, watts: 9000 }, { duration: 60, watts: 8000 }, { duration: 3600, watts: 7000 }],
      { mass: MASS },
    );

    expect(fit.cp).toBeLessThanOrEqual(600);
    expect(fit.pMax).toBeLessThanOrEqual(2500);
    expect(fit.pMax).toBeGreaterThan(fit.cp);
  });
});

describe('assessConfidence', () => {
  it('trusts every region of a complete curve', () => {
    const confidence = assessConfidence(curveFrom(TRUE_MODEL), { mass: MASS });

    expect(confidence.cp).toBe('high');
    expect(confidence.wPrime).toBe('high');
    expect(confidence.pMax).toBe('high');
  });

  it('reports a region the athlete never went hard in', () => {
    // A rider who does long climbs but never sprints: the short points sit far
    // below what the rest of their curve implies.
    const curve = curveFrom(TRUE_MODEL).map((p) =>
      p.duration <= REGIONS.pMax.max ? { ...p, watts: p.watts * 0.6 } : p);

    const confidence = assessConfidence(curve, { mass: MASS });

    expect(confidence.pMax).toBe('low');
    expect(confidence.cp).toBe('high');
  });

  it('says "none" for a region with no data at all', () => {
    const noSprint = curveFrom(TRUE_MODEL).filter((p) => p.duration > REGIONS.pMax.max);
    expect(assessConfidence(noSprint, { mass: MASS }).pMax).toBe('none');
  });
});

describe('applyConfidence', () => {
  it('substitutes an unsupported parameter with a CP-scaled reference value', () => {
    const fit = { cp: 4.77 * MASS, wPrime: 99999, pMax: 300 };
    const adjusted = applyConfidence(fit, { cp: 'high', wPrime: 'low', pMax: 'low' }, MASS);

    // CP is exactly the reference here, so the substituted values are too.
    expect(adjusted.pMax / MASS).toBeCloseTo(REFERENCE_MODEL.pMax, 4);
    expect(adjusted.wPrime / MASS).toBeCloseTo(REFERENCE_MODEL.wPrime, 4);
    expect(adjusted.cp).toBe(fit.cp);      // CP itself is never substituted
  });

  it('leaves a fully trusted model alone', () => {
    const fit = { cp: 290, wPrime: 21000, pMax: 1250 };
    const adjusted = applyConfidence(fit, { cp: 'high', wPrime: 'high', pMax: 'high' }, MASS);

    expect(adjusted).toEqual(fit);
  });

  it('never returns a Pmax at or below CP', () => {
    const adjusted = applyConfidence(
      { cp: 400, wPrime: 20000, pMax: 380 },
      { cp: 'high', wPrime: 'high', pMax: 'high' },
      MASS,
    );

    expect(adjusted.pMax).toBeGreaterThan(adjusted.cp);
  });
});

describe('buildAthleteModel', () => {
  it('returns the model, its per-kg form and its confidence', () => {
    const result = buildAthleteModel(curveFrom(TRUE_MODEL), { mass: MASS });

    expect(result.perKg.cp).toBeCloseTo(TRUE_MODEL.cp / MASS, 2);
    expect(result.confidence.cp).toBe('high');
    expect(result.source).toBe('measured');
    expect(result.points).toBe(MMP_DURATIONS.length);
  });

  it('returns null when there is nothing to fit', () => {
    expect(buildAthleteModel([], { mass: MASS })).toBe(null);
  });
});

describe('modelFromFtp', () => {
  it('builds a low-confidence model from FTP alone', () => {
    const result = modelFromFtp(280, MASS);

    expect(result.model.cp).toBeCloseTo(266, 0);       // 0.95 × FTP
    expect(result.source).toBe('ftp');
    expect(result.confidence.pMax).toBe('none');
  });

  it('scales the reference parameters by the athlete/reference CP ratio', () => {
    // Twice the reference CP should imply twice the reference W' and Pmax.
    const ftp = (REFERENCE_MODEL.cp * 2 * MASS) / 0.95;
    const result = modelFromFtp(ftp, MASS);

    expect(result.perKg.wPrime).toBeCloseTo(REFERENCE_MODEL.wPrime * 2, 1);
    expect(result.perKg.pMax).toBeCloseTo(REFERENCE_MODEL.pMax * 2, 1);
  });

  it('returns null without usable input', () => {
    expect(modelFromFtp(0, MASS)).toBe(null);
    expect(modelFromFtp(280, 0)).toBe(null);
    expect(modelFromFtp(null, MASS)).toBe(null);
  });
});
