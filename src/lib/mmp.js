/**
 * Mean-maximal power: the best average power an athlete held for each of a set
 * of durations. It is the input the critical-power model is fitted to.
 *
 * Pure and dependency-free — the Worker computes this from activity streams so
 * the streams themselves (10k+ samples per ride) never reach the browser; only
 * twelve numbers per activity do.
 */

/**
 * Durations to sample, in seconds. Chosen to cover the three regions the CP
 * model's parameters are actually determined by:
 *   Pmax  — 5 to 15 s
 *   W'    — 1 to 5 min
 *   CP    — 12 to 60 min
 */
export const MMP_DURATIONS = [5, 15, 30, 60, 120, 180, 300, 480, 720, 1200, 1800, 3600];

/** Gaps longer than this are a stop, not a recording interval. */
const DEFAULT_MAX_FILL_SECONDS = 5;

/**
 * Put a watts stream on a 1 Hz grid.
 *
 * Strava's `time` stream is seconds since the start of the activity and skips
 * paused time, so gaps mean two different things. A short gap is just the
 * recording interval ("smart recording" samples every few seconds) and the
 * reading applies across it. A long gap is the rider standing still, which is
 * 0 W and must count against any window that spans it — otherwise a coffee stop
 * would inflate every long-duration number.
 *
 * @param {number[]} time    seconds since activity start
 * @param {number[]} watts
 * @returns {Float64Array}   power per second
 */
export function resampleWatts(time, watts, { maxFillSeconds = DEFAULT_MAX_FILL_SECONDS } = {}) {
  const n = Math.min(time?.length ?? 0, watts?.length ?? 0);
  if (n < 2) return new Float64Array(0);

  const start = time[0];
  const total = time[n - 1] - start;
  if (!(total > 0) || !Number.isFinite(total)) return new Float64Array(0);

  const series = new Float64Array(total + 1);

  for (let i = 0; i < n; i++) {
    const at = time[i] - start;
    if (at < 0 || at >= series.length) continue;

    const value = Number.isFinite(watts[i]) ? watts[i] : 0;
    series[at] = value;

    // Carry the reading forward over its own recording interval, but no further.
    const next = i + 1 < n ? time[i + 1] - start : at + 1;
    const gap = next - at;
    if (gap > 1 && gap <= maxFillSeconds) {
      for (let s = at + 1; s < next && s < series.length; s++) series[s] = value;
    }
  }

  return series;
}

/**
 * Best average power over every window of each duration.
 *
 * Prefix sums make this O(n) per duration rather than O(n·d).
 *
 * @param {Float64Array|number[]} series  1 Hz power
 * @param {number[]} [durations]
 * @returns {Object<number, number>} duration → watts (only durations that fit)
 */
export function meanMaximalPower(series, durations = MMP_DURATIONS) {
  const n = series.length;
  const result = {};
  if (n < 1) return result;

  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + series[i];

  for (const d of durations) {
    if (d > n) continue;

    let best = -Infinity;
    for (let i = 0; i + d <= n; i++) {
      const mean = (prefix[i + d] - prefix[i]) / d;
      if (mean > best) best = mean;
    }

    if (best > 0) result[d] = best;
  }

  return result;
}

/** Streams → MMP in one step. */
export function mmpFromStreams(time, watts, options = {}) {
  return meanMaximalPower(resampleWatts(time, watts, options), options.durations);
}

/**
 * Combine per-activity curves into the athlete's curve: the best each duration
 * has ever seen, remembering which ride produced it.
 *
 * Submaximal rides need no filtering — taking the maximum discards them
 * automatically. The real risk is the opposite one, a duration the athlete
 * simply never went hard at, which is what the confidence check in cpFit.js is
 * there to catch.
 *
 * @param {Array<{activityId: number, startDate?: number, mmp: Object}>} curves
 * @returns {Array<{duration: number, watts: number, activityId: number, startDate: number|null}>}
 */
export function mergeMmpCurves(curves) {
  const best = new Map();

  for (const { activityId, startDate = null, mmp } of curves) {
    for (const [key, watts] of Object.entries(mmp || {})) {
      const duration = Number(key);
      if (!Number.isFinite(duration) || !(watts > 0)) continue;

      const current = best.get(duration);
      if (!current || watts > current.watts) {
        best.set(duration, { duration, watts, activityId, startDate });
      }
    }
  }

  return [...best.values()].sort((a, b) => a.duration - b.duration);
}
