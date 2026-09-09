import { describe, it, expect } from 'vitest';
import {
  resampleWatts, meanMaximalPower, mmpFromStreams, mergeMmpCurves, MMP_DURATIONS,
} from './mmp.js';

/** A 1 Hz stream of `seconds` seconds at constant power. */
function steady(seconds, watts) {
  return {
    time: Array.from({ length: seconds }, (_, i) => i),
    watts: Array.from({ length: seconds }, () => watts),
  };
}

describe('resampleWatts', () => {
  it('passes a clean 1 Hz stream through unchanged', () => {
    const { time, watts } = steady(10, 200);
    const series = resampleWatts(time, watts);

    expect(series).toHaveLength(10);
    expect([...series]).toEqual(watts.slice(0, 10));
  });

  it('carries a reading across its own recording interval', () => {
    // "Smart recording": a sample every 3 s. Those seconds were ridden, not
    // paused, so the reading applies across them.
    const time = [0, 3, 6, 9];
    const watts = [200, 200, 200, 200];

    expect([...resampleWatts(time, watts)]).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 200]);
  });

  it('treats a long gap as a stop, at 0 W', () => {
    // Auto-pause: 60 s missing between the two samples.
    const time = [0, 1, 62, 63];
    const watts = [200, 200, 200, 200];
    const series = resampleWatts(time, watts);

    expect(series[0]).toBe(200);
    expect(series[30]).toBe(0);        // the coffee stop
    expect(series[62]).toBe(200);
  });

  it('survives junk without throwing', () => {
    expect(resampleWatts([], []).length).toBe(0);
    expect(resampleWatts([5], [100]).length).toBe(0);
    expect(resampleWatts(undefined, undefined).length).toBe(0);
    expect([...resampleWatts([0, 1, 2], [100, null, 100])]).toEqual([100, 0, 100]);
  });
});

describe('meanMaximalPower', () => {
  it('finds constant power at every duration that fits', () => {
    const { time, watts } = steady(400, 250);
    const mmp = mmpFromStreams(time, watts);

    expect(mmp[60]).toBeCloseTo(250, 6);
    expect(mmp[300]).toBeCloseTo(250, 6);
    // The ride is shorter than these, so they are absent rather than wrong.
    expect(mmp[480]).toBeUndefined();
    expect(mmp[3600]).toBeUndefined();
  });

  it('finds the best window, not the first or the average', () => {
    // 100 s at 200 W, then a 60 s effort at 400 W, then 100 s at 200 W.
    const series = [
      ...Array(100).fill(200),
      ...Array(60).fill(400),
      ...Array(100).fill(200),
    ];
    const mmp = meanMaximalPower(series, [60, 120]);

    expect(mmp[60]).toBeCloseTo(400, 6);
    // The best 120 s window has to include softer riding either side.
    expect(mmp[120]).toBeGreaterThan(200);
    expect(mmp[120]).toBeLessThan(400);
  });

  it('falls with duration on a realistic ride', () => {
    // Steady riding with one hard effort in the middle — the shape every real
    // MMP curve has.
    const series = [
      ...Array(600).fill(180),
      ...Array(300).fill(330),
      ...Array(120).fill(430),
      ...Array(600).fill(180),
    ];
    const mmp = meanMaximalPower(series);

    const durations = MMP_DURATIONS.filter((d) => mmp[d] != null);
    for (let i = 1; i < durations.length; i++) {
      expect(mmp[durations[i]]).toBeLessThanOrEqual(mmp[durations[i - 1]] + 1e-9);
    }
  });

  it('never exceeds the highest single second, whatever the signal', () => {
    // Worth stating explicitly because the *stronger* property does not hold:
    // a longer window can out-average every shorter one on a periodic signal
    // ([10,0,10] averages 6.7 over three seconds but only 5 over any two), so
    // an MMP curve is not guaranteed monotone in the way it looks.
    const periodic = Array.from({ length: 1200 }, (_, i) => 150 + 200 * Math.abs(Math.sin(i / 40)));
    const mmp = meanMaximalPower(periodic);
    const peak = Math.max(...periodic);

    for (const watts of Object.values(mmp)) {
      expect(watts).toBeLessThanOrEqual(peak + 1e-9);
    }
  });
});

describe('mergeMmpCurves', () => {
  it('keeps the best of each duration and remembers where it came from', () => {
    const merged = mergeMmpCurves([
      { activityId: 1, startDate: 100, mmp: { 60: 400, 300: 300 } },
      { activityId: 2, startDate: 200, mmp: { 60: 450, 300: 280 } },
    ]);

    expect(merged).toEqual([
      { duration: 60, watts: 450, activityId: 2, startDate: 200 },
      { duration: 300, watts: 300, activityId: 1, startDate: 100 },
    ]);
  });

  it('discards a submaximal ride automatically', () => {
    // No filtering rule needed: an easy ride simply never wins a maximum.
    const merged = mergeMmpCurves([
      { activityId: 1, mmp: { 60: 450 } },
      { activityId: 2, mmp: { 60: 120 } },   // recovery spin
    ]);

    expect(merged[0].watts).toBe(450);
    expect(merged[0].activityId).toBe(1);
  });

  it('ignores empty and malformed curves', () => {
    expect(mergeMmpCurves([])).toEqual([]);
    expect(mergeMmpCurves([{ activityId: 1, mmp: null }])).toEqual([]);
    expect(mergeMmpCurves([{ activityId: 1, mmp: { 60: 0, abc: 300 } }])).toEqual([]);
  });
});
