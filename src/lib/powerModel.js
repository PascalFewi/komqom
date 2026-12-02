/**
 * Forward simulation of a rider at constant power over an elevation profile,
 * and the inverse: the power needed to ride the profile in a given time.
 *
 * Why not the closed-form average-grade formula
 * ---------------------------------------------
 * `P = (P_gravity + P_rolling + P_aero) / η` evaluated at average speed and
 * average grade is exact only for a constant-grade climb. It has two systematic
 * errors on anything rolling:
 *
 *   1. Descents give energy back. In the formula a −5 % kilometre cancels a
 *      +5 % kilometre. In reality the rider cannot recover that energy — they
 *      coast, and real power is clipped at zero.
 *   2. Aero drag is cubic in speed, and mean(v³) > mean(v)³ whenever speed
 *      varies. Averaging first therefore always understates drag.
 *
 * Both errors point the same way: the closed form *underestimates* required
 * power on rolling terrain. Simulating instead removes both, because the model
 * follows the actual speed at every point.
 *
 * Everything here is pure and dependency-free — it runs unchanged in the
 * browser and in the Worker.
 */

/**
 * Physics defaults.
 *
 * rho and eta deliberately match the values the closed-form model in
 * segmentDifficulty.js has always used. The two models must agree on a
 * constant-grade climb, and they can only do that if they share constants.
 */
export const DEFAULT_PARAMS = {
  g: 9.81,            // m/s²
  rho: 1.2,           // kg/m³ air density
  eta: 0.98,          // drivetrain efficiency
  mass: 83,           // kg, rider + bike
  cda: 0.32,          // m²
  crr: 0.004,
  vCoast: 55 / 3.6,   // above this nobody keeps pedalling
  vMax: 60 / 3.6,     // speed cap on descents — a stand-in for braking, so a
                      // steep downhill never "free-falls" into absurd speeds
  vMin: 0.5,          // never stall completely — v appears in a denominator
  maxSubStep: 2,      // m, integration step
};

const MAX_POWER = 2500;   // W — beyond this a "KOM" is a car or a GPS glitch

/** Resistive force at speed v on a slope of angle theta, in newtons. */
function resistiveForce(v, theta, p) {
  return (
    p.mass * p.g * (Math.sin(theta) + p.crr * Math.cos(theta)) +
    0.5 * p.rho * p.cda * v * v
  );
}

/**
 * Speed at which constant power P exactly balances the resistances on a fixed
 * grade — the speed a rider settles at on a long, uniform slope.
 *
 * Used as the entry speed: segments are entered at speed, not from standstill,
 * and for a segment under ~30 s the assumed entry speed dominates the result.
 *
 * f(v) = P·η/v − F_res(v) decreases monotonically in v, so bisection is safe.
 */
export function steadyStateSpeed(P, grade, params = {}) {
  const p = { ...DEFAULT_PARAMS, ...params };
  const theta = Math.atan(grade);
  const f = (v) => (P * p.eta) / v - resistiveForce(v, theta, p);

  if (f(p.vMin) <= 0) return p.vMin;   // too steep to move at this power
  if (f(p.vMax) >= 0) return p.vMax;   // free-falling — capped by braking

  let lo = p.vMin;
  let hi = p.vMax;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Time to ride `profile` at constant power P.
 *
 * The equation of motion is written in distance rather than time so we can step
 * along the profile directly:
 *
 *   m · v · dv/ds = P·η/v − m·g·sin θ − m·g·Crr·cos θ − ½·ρ·CdA·v²
 *
 * @param {number} P                     rider power in watts (at the pedals)
 * @param {Array<{ds:number, grade:number}>} profile
 * @param {object} [params]
 * @param {number} [v0]                  entry speed; defaults to steady state
 * @returns {number} seconds
 */
export function simulateTime(P, profile, params = {}, v0) {
  const p = { ...DEFAULT_PARAMS, ...params };
  if (!profile?.length) return 0;

  let v = v0 ?? steadyStateSpeed(P, profile[0].grade, p);
  let t = 0;

  for (const { ds, grade } of profile) {
    const theta = Math.atan(grade);
    const n = Math.max(1, Math.ceil(ds / p.maxSubStep));
    const h = ds / n;

    for (let i = 0; i < n; i++) {
      // Nobody pedals at 60 km/h downhill; the model would otherwise credit
      // the rider with power they are not putting out.
      const pWheel = v > p.vCoast ? 0 : P * p.eta;
      const dvds = (pWheel / v - resistiveForce(v, theta, p)) / (p.mass * v);

      let vNext = v + dvds * h;
      vNext = Math.min(p.vMax, Math.max(p.vMin, vNext));

      t += h / ((v + vNext) / 2);
      v = vNext;
    }
  }

  return t;
}

/**
 * A closed-form first guess: the average-grade formula, evaluated on this
 * profile's own climbing and length.
 *
 * It is cheap and it is biased low in a known direction (it lets descents give
 * energy back and it averages away the cubic drag term), which makes it a good
 * lower anchor for the search below.
 */
function analyticGuess(tTarget, profile, p) {
  let length = 0;
  let gain = 0;
  for (const { ds, grade } of profile) {
    length += ds;
    gain += Math.max(0, ds * grade);
  }

  const v = length / tTarget;
  const climbing = (p.mass * p.g * gain) / tTarget;
  const rolling = p.mass * p.g * p.crr * v;
  const drag = 0.5 * p.rho * p.cda * v * v * v;

  return Math.max(0, (climbing + rolling + drag) / p.eta);
}

/**
 * The constant power that reproduces `tTarget` over `profile` — by construction
 * the required average power for that time.
 *
 * simulateTime decreases monotonically in P, so any bracketing method works.
 * Plain bisection over [0, 2500] W needs ~40 simulations, and a simulation is
 * the expensive thing here (an 8 km segment is ~4000 integration steps). So:
 * start from the analytic guess, expand until the time is bracketed, then use
 * the Illinois variant of false position, which converges on a smooth function
 * in a handful of steps instead of forty. The bracket is maintained throughout,
 * so it cannot run away the way a bare secant method can.
 *
 * @param {number} tTarget            seconds
 * @param {Array<{ds:number, grade:number}>} profile
 * @param {object} [params]
 * @param {{tolerance?: number}} [options]  watts; how precisely to solve
 * @returns {number|null} watts, 0 if coasting is already fast enough,
 *                        null if the time is not physically reachable
 */
export function requiredPower(tTarget, profile, params = {}, options = {}) {
  if (!profile?.length || !(tTarget > 0)) return null;

  const p = { ...DEFAULT_PARAMS, ...params };
  const { tolerance = 0.1 } = options;

  // f(P) > 0 means "this power is more than enough".
  const f = (P) => tTarget - simulateTime(P, profile, p);

  // Pure descent: gravity alone beats the target, so no power is required.
  let fLo = f(0);
  if (fLo >= 0) return 0;

  // Expand upward from the analytic guess until the target is bracketed.
  let lo = 0;
  let hi = Math.max(50, analyticGuess(tTarget, profile, p) * 1.3);
  let fHi = f(hi);

  while (fHi < 0) {
    if (hi >= MAX_POWER) return null;   // a car, a GPS glitch, or a bad profile
    lo = hi;
    fLo = fHi;
    hi = Math.min(hi * 2, MAX_POWER);
    fHi = f(hi);
  }

  // Illinois false position: halve the retained endpoint's weight whenever the
  // same side is kept twice, which stops the slow one-sided crawl that plain
  // regula falsi suffers from on convex functions.
  for (let i = 0; i < 30 && hi - lo > tolerance; i++) {
    const mid = lo + ((hi - lo) * -fLo) / (fHi - fLo);
    const fMid = f(mid);

    if (fMid === 0) return mid;

    if (fMid < 0) {
      lo = mid;
      fLo = fMid;
      fHi /= 2;
    } else {
      hi = mid;
      fHi = fMid;
      fLo /= 2;
    }
  }

  return (lo + hi) / 2;
}

/**
 * Build the params object for a bike profile and rider.
 * Mirrors how segmentDifficulty.js picks CdA / mass / Crr.
 */
export function paramsFor({ riderMass, bikeMass, cda, crr }) {
  return {
    ...DEFAULT_PARAMS,
    mass: riderMass + bikeMass,
    cda,
    crr,
  };
}
