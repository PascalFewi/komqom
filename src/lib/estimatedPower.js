/**
 * Power estimates for an athlete without a power meter.
 *
 * The trick is that we already have a physics model that turns a time on a
 * segment into the power it required — that is exactly what the difficulty
 * score does for KOM times. Pointed at the athlete's *own* efforts it produces
 * mean-maximal power samples instead.
 *
 * These numbers are much noisier than a power meter's. Wind, drafting, tyres,
 * position and the segment's own GPS quality all land in the estimate, so the
 * Worker only offers efforts where gravity dominates everything else (solo, on
 * a real climb, no stops — see listEstimationEfforts) and the model is applied
 * only to those.
 */

import { bikePhysics } from './bikeProfiles.js';
import { decodeProfile } from './segmentProfile.js';
import { requiredPower, paramsFor } from './powerModel.js';
import { MMP_DURATIONS } from './mmp.js';

/**
 * How far an effort's duration may sit from a standard MMP duration before it
 * stops being evidence about it.
 */
const BUCKET_RATIO = 1.3;

/**
 * The power an effort required, in watts.
 *
 * @param {{elapsed_time:number}} effort
 * @param {object} segment  the client's segment entry ({ data, details, surface })
 * @returns {number|null}
 */
export function estimateEffortPower(effort, segment, { riderMass, bikeProfile = 'road' }) {
  if (!segment || !(effort?.elapsed_time > 0) || !(riderMass > 0)) return null;

  const { details, data, surface } = segment;
  const physics = bikePhysics(bikeProfile, surface);
  const params = paramsFor({
    riderMass,
    bikeMass: physics.bikeMass,
    cda: physics.CdA,
    crr: physics.Crr,
  });

  const profile = decodeProfile(details?.profile_json);

  // No profile, no estimate. The average-grade formula would work here, but on
  // an effort-by-effort basis its rolling-terrain bias goes straight into the
  // fitted model, and a wrong CP is worse than no personalisation at all.
  if (!profile) return null;

  return requiredPower(effort.elapsed_time, profile, params);
}

/**
 * Assign a duration to the standard MMP duration it is evidence for.
 *
 * Only downward: a 400 s effort at 300 W proves the athlete held at least
 * 300 W for *some* 300 s window inside it, so it is a valid lower bound on
 * MMP(300). The reverse is not true — a 300 s effort says nothing about 480 s —
 * so an effort is never credited to a longer duration than it lasted.
 */
export function bucketDuration(seconds, durations = MMP_DURATIONS) {
  let best = null;

  for (const d of durations) {
    if (d > seconds) continue;
    if (seconds / d > BUCKET_RATIO) continue;
    if (best === null || d > best) best = d;
  }

  return best;
}

/**
 * Turn the athlete's efforts into an MMP curve.
 *
 * @param {Array} efforts        rows from GET /api/efforts
 * @param {Object} segmentsById  the client's segment map
 * @returns {Array<{duration:number, watts:number, segmentId:number, activityId:number, startDate:number}>}
 */
export function estimatedMmpCurve(efforts, segmentsById, { riderMass, bikeProfile = 'road' }) {
  const best = new Map();

  for (const effort of efforts || []) {
    const duration = bucketDuration(effort.elapsed_time);
    if (duration === null) continue;

    const watts = estimateEffortPower(effort, segmentsById[effort.segment_id], {
      riderMass, bikeProfile,
    });
    if (!(watts > 0)) continue;

    const current = best.get(duration);
    if (!current || watts > current.watts) {
      best.set(duration, {
        duration,
        watts,
        segmentId: effort.segment_id,
        activityId: effort.activity_id,
        startDate: effort.start_date,
      });
    }
  }

  return [...best.values()].sort((a, b) => a.duration - b.duration);
}
