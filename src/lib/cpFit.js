/**
 * Fitting the 3-parameter critical-power model to an athlete's mean-maximal
 * power curve.
 *
 *   P(t) = CP + (W' · (Pmax − CP)) / (W' + (Pmax − CP) · t)
 *
 * Same shape as the fixed "Good" reference the app has always used, but with
 * the athlete's own numbers instead of Coggan's table. Here CP and Pmax are in
 * watts and W' in joules; dividing by body mass happens at the end.
 *
 * Pure and dependency-free: no solver library, just Nelder–Mead over three
 * parameters, which converges on a problem this small from any sane start.
 */

/** The "Good" reference athlete, per kilogram. */
export const REFERENCE_MODEL = {
  pMax: 21.80,     // W/kg
  cp: 4.77,        // W/kg
  wPrime: 280,     // J/kg
};

export const BOUNDS = {
  cp: [80, 600],           // W
  wPrime: [3000, 40000],   // J
  pMax: [200, 2500],       // W
};

/**
 * The three regions of the curve, and which parameter each one determines.
 * A fit is only as trustworthy as its coverage of the region in question.
 */
export const REGIONS = {
  pMax:   { label: 'Sprint',  min: 1,   max: 20 },
  wPrime: { label: 'Anaerob', min: 45,  max: 360 },
  cp:     { label: 'Schwelle', min: 600, max: 5400 },
};

/** Model power at duration t. */
export function cpPower(t, { cp, wPrime, pMax }) {
  if (!(t > 0)) return pMax;
  const apr = pMax - cp;
  return cp + (wPrime * apr) / (wPrime + apr * t);
}

/** The same curve per kilogram — what the difficulty score compares against. */
export function cpPowerPerKg(t, model, mass) {
  return cpPower(t, model) / mass;
}

/**
 * Sum of squared *relative* errors.
 *
 * Relative rather than absolute so a 1200 W sprint point does not dominate a
 * 250 W hour point purely by being a bigger number: at 5 s and at 60 min the
 * model should be equally wrong in percentage terms.
 */
function cost(model, points) {
  if (model.pMax <= model.cp) return Infinity;

  let sum = 0;
  for (const { duration, watts } of points) {
    const predicted = cpPower(duration, model);
    const relative = (predicted - watts) / watts;
    sum += relative * relative;
  }
  return sum;
}

const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

function project([cp, wPrime, pMax]) {
  const boundedCp = clamp(cp, BOUNDS.cp);
  return {
    cp: boundedCp,
    wPrime: clamp(wPrime, BOUNDS.wPrime),
    // Pmax below CP is meaningless — the curve would rise with duration.
    pMax: clamp(Math.max(pMax, boundedCp * 1.2), BOUNDS.pMax),
  };
}

/**
 * Nelder–Mead simplex search. Three parameters, a smooth objective and a good
 * starting point, so the textbook coefficients are plenty.
 */
function nelderMead(objective, start, { maxIterations = 600, tolerance = 1e-10 } = {}) {
  const n = start.length;

  // Initial simplex: the start point plus one perturbation per axis.
  const simplex = [start.slice()];
  for (let i = 0; i < n; i++) {
    const point = start.slice();
    point[i] = point[i] !== 0 ? point[i] * 1.15 : 0.1;
    simplex.push(point);
  }

  let values = simplex.map(objective);

  for (let iter = 0; iter < maxIterations; iter++) {
    // Sort best → worst.
    const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
    const sorted = order.map((i) => simplex[i]);
    const sortedValues = order.map((i) => values[i]);
    for (let i = 0; i <= n; i++) { simplex[i] = sorted[i]; values[i] = sortedValues[i]; }

    if (Math.abs(values[n] - values[0]) < tolerance * (Math.abs(values[0]) + tolerance)) break;

    // Centroid of everything except the worst point.
    const centroid = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) centroid[j] += simplex[i][j] / n;
    }

    // Reflect (t=1), expand (t=2) or contract (t=-0.5) the worst point through
    // the centroid of the others.
    const along = (t) => centroid.map((c, j) => c + t * (c - simplex[n][j]));

    const reflected = along(1);
    const fReflected = objective(reflected);

    if (fReflected < values[0]) {
      const expanded = along(2);
      const fExpanded = objective(expanded);
      if (fExpanded < fReflected) { simplex[n] = expanded; values[n] = fExpanded; }
      else { simplex[n] = reflected; values[n] = fReflected; }
      continue;
    }

    if (fReflected < values[n - 1]) {
      simplex[n] = reflected;
      values[n] = fReflected;
      continue;
    }

    const contracted = along(-0.5);
    const fContracted = objective(contracted);
    if (fContracted < values[n]) {
      simplex[n] = contracted;
      values[n] = fContracted;
      continue;
    }

    // Nothing helped — shrink the whole simplex toward the best point.
    for (let i = 1; i <= n; i++) {
      simplex[i] = simplex[i].map((v, j) => simplex[0][j] + 0.5 * (v - simplex[0][j]));
      values[i] = objective(simplex[i]);
    }
  }

  const bestIndex = values.indexOf(Math.min(...values));
  return simplex[bestIndex];
}

/**
 * Fit CP, W' and Pmax to a set of (duration, watts) points.
 *
 * @param {Array<{duration:number, watts:number}>} points
 * @param {{mass:number, start?:object}} options
 * @returns {{cp:number, wPrime:number, pMax:number, rmse:number, points:number}|null}
 */
export function fitCpModel(points, { mass = 75, start = null } = {}) {
  const usable = (points || []).filter((p) => p.duration > 0 && p.watts > 0);
  if (usable.length < 3) return null;

  // Start from the reference athlete at this body mass — always in the right
  // neighbourhood, which is most of what a simplex search needs.
  const seed = start || {
    cp: REFERENCE_MODEL.cp * mass,
    wPrime: REFERENCE_MODEL.wPrime * mass,
    pMax: REFERENCE_MODEL.pMax * mass,
  };

  const objective = (vector) => cost(project(vector), usable);
  const solution = project(nelderMead(objective, [seed.cp, seed.wPrime, seed.pMax]));

  return {
    ...solution,
    rmse: Math.sqrt(cost(solution, usable) / usable.length),
    points: usable.length,
  };
}

const inRegion = (duration, region) => duration >= region.min && duration <= region.max;

/**
 * How much to trust each parameter.
 *
 * A CP model fitted to a curve with no real sprint in it will still report a
 * Pmax — it just invents one. The check: refit using only the points *outside*
 * a region, then see whether the athlete's actual best effort in that region
 * lives up to the refitted curve. Sitting far below it means they never went
 * all-out at that duration, so the parameter it determines is a guess.
 *
 * @returns {Object<string, 'high'|'low'|'none'>}
 */
export function assessConfidence(points, { mass = 75, shortfall = 0.15 } = {}) {
  const usable = (points || []).filter((p) => p.duration > 0 && p.watts > 0);
  const confidence = {};

  for (const [parameter, region] of Object.entries(REGIONS)) {
    const inside = usable.filter((p) => inRegion(p.duration, region));
    const outside = usable.filter((p) => !inRegion(p.duration, region));

    if (!inside.length) { confidence[parameter] = 'none'; continue; }
    if (outside.length < 3) { confidence[parameter] = 'low'; continue; }

    const control = fitCpModel(outside, { mass });
    if (!control) { confidence[parameter] = 'low'; continue; }

    // Best relative showing across the region's points.
    const ratio = Math.max(...inside.map((p) => p.watts / cpPower(p.duration, control)));
    confidence[parameter] = ratio < 1 - shortfall ? 'low' : 'high';
  }

  return confidence;
}

/**
 * Replace parameters the data does not support with the reference athlete's
 * value, scaled by how the athlete's CP compares to the reference CP.
 *
 * Better a defensible stand-in than a number invented by the fit: an athlete
 * who never sprints should be measured against a plausible sprint, not against
 * whatever Pmax the solver needed to make the rest of the curve work.
 */
export function applyConfidence(model, confidence, mass) {
  const cpPerKg = model.cp / mass;
  const ratio = cpPerKg / REFERENCE_MODEL.cp;
  const adjusted = { ...model };

  if (confidence.pMax !== 'high') adjusted.pMax = REFERENCE_MODEL.pMax * ratio * mass;
  if (confidence.wPrime !== 'high') adjusted.wPrime = REFERENCE_MODEL.wPrime * ratio * mass;
  // CP itself is never substituted: without it there is no model to speak of,
  // and the caller should fall back to the reference athlete entirely.

  if (adjusted.pMax <= adjusted.cp) adjusted.pMax = adjusted.cp * 1.5;

  return adjusted;
}

/**
 * The full pipeline: fit, judge, substitute.
 *
 * @returns {{model, perKg, confidence, rmse, points, source}|null}
 */
export function buildAthleteModel(points, { mass = 75, source = 'measured' } = {}) {
  const fit = fitCpModel(points, { mass });
  if (!fit) return null;

  const confidence = assessConfidence(points, { mass });
  const model = applyConfidence(fit, confidence, mass);

  return {
    model,
    perKg: { cp: model.cp / mass, wPrime: model.wPrime / mass, pMax: model.pMax / mass },
    confidence,
    rmse: fit.rmse,
    points: fit.points,
    source,
  };
}

/**
 * Last resort when there is no power data at all: Strava's FTP field.
 * CP sits a little below FTP (FTP is nominally a one-hour power, CP is an
 * asymptote), and the other two parameters come from the reference athlete.
 */
export function modelFromFtp(ftp, mass) {
  if (!(ftp > 0) || !(mass > 0)) return null;

  const cp = ftp * 0.95;
  const ratio = cp / mass / REFERENCE_MODEL.cp;
  const model = {
    cp,
    wPrime: REFERENCE_MODEL.wPrime * ratio * mass,
    pMax: REFERENCE_MODEL.pMax * ratio * mass,
  };

  return {
    model,
    perKg: { cp: model.cp / mass, wPrime: model.wPrime / mass, pMax: model.pMax / mass },
    confidence: { cp: 'low', wPrime: 'none', pMax: 'none' },
    rmse: null,
    points: 0,
    source: 'ftp',
  };
}
