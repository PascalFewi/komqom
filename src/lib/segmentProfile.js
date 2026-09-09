/**
 * Turns Strava's `distance` and `altitude` streams into the uniform
 * { ds, grade } profile the power simulation steps along.
 *
 * Three things have to happen before the raw streams are usable:
 *
 *   1. **Smoothing.** Barometric altitude is jittery at the metre level. Raw
 *      point-to-point grade on closely spaced samples is mostly noise — a 1 m
 *      altitude wobble over a 3 m sample reads as a 33 % ramp.
 *   2. **Resampling.** Stream samples are irregularly spaced; the simulation
 *      wants a fixed step so its integration error is uniform.
 *   3. **A sanity check.** If the resampled climbing does not match the
 *      segment's own `total_elevation_gain`, something is wrong with the data
 *      and the caller should fall back to the average-grade formula rather
 *      than publish a confidently wrong number.
 *
 * Pure and dependency-free: runs in the browser and in the Worker.
 */

const DEFAULT_STEP = 10;          // m, resampled step length
const DEFAULT_SMOOTHING = 40;     // m, altitude moving-average window
const DEFAULT_GAIN_TOLERANCE = 0.15;

/**
 * Smooth altitude by fitting a straight line to the samples within a window of
 * `windowMeters` around each point and taking the fitted value there.
 *
 * The window is measured in metres rather than samples because sample spacing
 * follows speed: a fixed sample count would smooth a slow climb far more
 * heavily than a fast descent.
 *
 * A local *linear* fit rather than a plain moving average, because the average
 * is biased wherever the window is one-sided — at the start of a climb it can
 * only average in the higher ground ahead, which lifts the first samples and
 * flattens the opening ramp. Every segment would then report slightly less
 * climbing than it has. A line fit reproduces a constant grade exactly no
 * matter how the window is clipped, while still averaging out the noise, so the
 * ends are both unbiased and smooth.
 *
 * O(n) via prefix sums.
 */
export function smoothAltitude(distance, altitude, windowMeters = DEFAULT_SMOOTHING) {
  const n = altitude.length;
  const half = windowMeters / 2;

  // Running sums of d, d², alt and d·alt — everything least squares needs.
  const sx = new Array(n + 1).fill(0);
  const sxx = new Array(n + 1).fill(0);
  const sy = new Array(n + 1).fill(0);
  const sxy = new Array(n + 1).fill(0);

  for (let i = 0; i < n; i++) {
    const d = distance[i];
    const a = altitude[i];
    sx[i + 1] = sx[i] + d;
    sxx[i + 1] = sxx[i] + d * d;
    sy[i + 1] = sy[i] + a;
    sxy[i + 1] = sxy[i] + d * a;
  }

  const out = new Array(n);
  let lo = 0;
  let hi = 0;

  for (let i = 0; i < n; i++) {
    // Both bounds only ever move forward, so the sweep stays linear.
    while (distance[lo] < distance[i] - half) lo++;
    while (hi < n && distance[hi] <= distance[i] + half) hi++;

    const count = hi - lo;
    const sumX = sx[hi] - sx[lo];
    const sumXX = sxx[hi] - sxx[lo];
    const sumY = sy[hi] - sy[lo];
    const sumXY = sxy[hi] - sxy[lo];

    const denom = count * sumXX - sumX * sumX;
    if (count < 2 || Math.abs(denom) < 1e-9) {
      out[i] = count > 0 ? sumY / count : altitude[i];
      continue;
    }

    const slope = (count * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / count;
    out[i] = intercept + slope * distance[i];
  }

  return out;
}

/** Linear interpolation of a monotone (distance → value) series. */
function interpolate(distance, values, target, fromIndex) {
  let i = fromIndex;
  while (i < distance.length - 2 && distance[i + 1] < target) i++;

  const d0 = distance[i];
  const d1 = distance[i + 1];
  const span = d1 - d0;
  const frac = span > 0 ? (target - d0) / span : 0;

  return { value: values[i] + frac * (values[i + 1] - values[i]), index: i };
}

/**
 * Resample smoothed altitude onto a uniform grid and express it as grades.
 *
 * @returns {Array<{ds:number, grade:number}>} one entry per step; the last step
 *          is shorter than `step` when the segment length is not a multiple.
 */
export function resample(distance, altitude, step = DEFAULT_STEP) {
  const total = distance[distance.length - 1] - distance[0];
  if (!(total > 0)) return [];

  const start = distance[0];
  const steps = Math.max(1, Math.round(total / step));
  const profile = [];

  let cursor = 0;
  let prev = interpolate(distance, altitude, start, 0);

  for (let k = 1; k <= steps; k++) {
    const target = k === steps ? distance[distance.length - 1] : start + k * step;
    const here = interpolate(distance, altitude, target, cursor);
    cursor = here.index;

    const ds = target - (k === 1 ? start : start + (k - 1) * step);
    if (ds > 0) profile.push({ ds, grade: (here.value - prev.value) / ds });

    prev = here;
  }

  return profile;
}

/** Metres climbed according to the profile (positive deltas only). */
export function profileGain(profile) {
  return profile.reduce((sum, { ds, grade }) => sum + Math.max(0, ds * grade), 0);
}

/** Total length of the profile in metres. */
export function profileLength(profile) {
  return profile.reduce((sum, { ds }) => sum + ds, 0);
}

/**
 * Build a simulation profile from raw streams.
 *
 * @param {number[]} distance   metres, monotonically increasing
 * @param {number[]} altitude   metres
 * @param {object} [options]
 * @param {number} [options.step]                resample step, metres
 * @param {number} [options.smoothing]           altitude window, metres
 * @param {number} [options.totalElevationGain]  the segment's own figure, for the check
 * @param {number} [options.gainTolerance]       allowed relative deviation
 * @returns {{ profile: Array|null, gain: number, length: number,
 *             valid: boolean, reason: string|null }}
 */
export function buildProfile(distance, altitude, options = {}) {
  const {
    step = DEFAULT_STEP,
    smoothing = DEFAULT_SMOOTHING,
    totalElevationGain = null,
    gainTolerance = DEFAULT_GAIN_TOLERANCE,
  } = options;

  const invalid = (reason) => ({ profile: null, gain: 0, length: 0, valid: false, reason });

  if (!Array.isArray(distance) || !Array.isArray(altitude)) return invalid('missing streams');
  if (distance.length !== altitude.length) return invalid('stream length mismatch');
  if (distance.length < 3) return invalid('too few samples');
  if (!(distance[distance.length - 1] - distance[0] > 0)) return invalid('zero length');

  const smoothed = smoothAltitude(distance, altitude, smoothing);
  const profile = resample(distance, smoothed, step);
  if (!profile.length) return invalid('resampling produced no steps');

  const gain = profileGain(profile);
  const length = profileLength(profile);

  // The check only fires when we have something to check against, and only for
  // segments with real climbing — on a flat segment the reported gain is mostly
  // noise and the relative comparison is meaningless.
  if (totalElevationGain != null && totalElevationGain > 10) {
    const deviation = Math.abs(gain - totalElevationGain) / totalElevationGain;
    if (deviation > gainTolerance) {
      return {
        profile: null, gain, length, valid: false,
        reason: `elevation gain off by ${Math.round(deviation * 100)}% ` +
                `(profile ${Math.round(gain)} m vs segment ${Math.round(totalElevationGain)} m)`,
      };
    }
  }

  return { profile, gain, length, valid: true, reason: null };
}

/**
 * Compact storage form. A 5 km segment is ~500 steps; storing grades rounded to
 * 5 decimals as one array plus a single `ds` keeps profile_json small enough to
 * sit in the segments row.
 */
export function encodeProfile(profile) {
  if (!profile?.length) return null;
  return JSON.stringify({
    v: 1,
    ds: profile[0].ds,
    lastDs: profile[profile.length - 1].ds,
    grades: profile.map((p) => Number(p.grade.toFixed(5))),
  });
}

export function decodeProfile(json) {
  if (!json) return null;
  try {
    const { ds, lastDs, grades } = typeof json === 'string' ? JSON.parse(json) : json;
    if (!Array.isArray(grades) || !grades.length) return null;
    return grades.map((grade, i) => ({
      ds: i === grades.length - 1 ? (lastDs ?? ds) : ds,
      grade,
    }));
  } catch {
    return null;
  }
}
