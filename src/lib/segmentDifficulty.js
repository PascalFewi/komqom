import { bikePhysics } from './bikeProfiles.js';
import { decodeProfile } from './segmentProfile.js';
import { requiredPower, paramsFor } from './powerModel.js';

// ============================================================================
// KONSTANTEN
// ============================================================================

const PHYSICS = {
  g: 9.81,   // Gravitation [m/s²]
  rho: 1.2,  // Luftdichte [kg/m³]
  eta: 0.98, // Antriebseffizienz [-]
};  

// 3-P CP Model für "Good" Level (Coggan) — der Referenz-Athlet.
// Workstream C ersetzt diese Werte optional durch die eigenen des Athleten;
// die Formel bleibt dieselbe.
const CP_MODEL = {
  Pmax: 21.80,       // Peak Power [W/kg]
  CP: 4.77,          // Critical Power [W/kg]
  Wprime: 280,       // Anaerobe Kapazität [J/kg]
};

// ============================================================================
// DIFFICULTY CLASSES
// ============================================================================

const DIFFICULTY_CLASSES = [
  { min: 150, class: 'suspicious', label: 'hmmmm',      color: '#6b7280' },
  { min: 130, class: 'extreme',    label: 'Extrem',          color: '#7c3aed' },
  { min: 110,  class: 'very-hard',  label: 'Sehr schwer',     color: '#dc2626' },
  { min: 90,  class: 'hard',       label: 'Schwer',          color: '#ea580c' },
  { min: 70,  class: 'moderate',   label: 'Moderat',         color: '#ca8a04' },
  { min: 50,  class: 'accessible', label: 'Machbar',         color: '#16a34a' },
  { min: 0,   class: 'easy',       label: 'Einfach',         color: '#22c55e' },
];

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Parst KOM-Zeit String zu Sekunden
 * Unterstützt: "1:23", "5:30", "1:23:45", "45" (nur Sekunden)
 * @param {string} timeStr - Zeit als String
 * @returns {number|null} - Sekunden oder null wenn ungültig
 */
function parseKomTime(timeStr) {
  if (!timeStr || timeStr === '—') return null;
  
  // Entferne Whitespace
  const clean = timeStr.trim();
  
    // Nur Zahl (optional mit 's') = Sekunden
    if (/^\d+s?$/.test(clean)) {
    return parseInt(clean, 10);
    }
  
  // Split by ':'
  const parts = clean.split(':').map(p => parseInt(p, 10));
  
  if (parts.some(isNaN)) return null;
  
  if (parts.length === 2) {
    // MM:SS
    return parts[0] * 60 + parts[1];
  } else if (parts.length === 3) {
    // HH:MM:SS
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  
  return null;
}

/**
 * Vergleichs-Power für eine gegebene Dauer (3-P CP Model).
 *
 * Ohne `model` ist das der "Good"-Referenzathlet — der Score sagt dann "wie
 * schwer ist dieser KOM für einen guten Fahrer". Mit dem eigenen Modell des
 * Athleten sagt derselbe Score "wie schwer ist er für mich": 100 heißt genau
 * an der eigenen Grenze.
 *
 * @param {number} t - Dauer in Sekunden
 * @param {{cp:number, wPrime:number, pMax:number}} [model] - W/kg bzw. J/kg
 * @returns {number} - W/kg
 */
function referencePower(t, model = null) {
  const cp = model?.cp ?? CP_MODEL.CP;
  const wPrime = model?.wPrime ?? CP_MODEL.Wprime;
  const pMax = model?.pMax ?? CP_MODEL.Pmax;

  const apr = pMax - cp;
  if (t <= 0 || apr <= 0) return pMax;

  return cp + (wPrime * apr) / (wPrime + apr * t);
}

/**
 * Berechnet benötigte W/kg für ein Segment
 * @param {number} distance - Länge in Metern
 * @param {number} elevation - Höhenmeter
 * @param {number} timeSeconds - Zeit in Sekunden
 * @param {number} riderMass - Fahrergewicht in kg
 * @param {{ CdA: number, bikeMass: number, Crr: number }} profilePhysics
 * @returns {{ P_total: number, P_totalWkg: number }}
 */
function calculateRequiredW(distance, elevation, timeSeconds, riderMass, profilePhysics) {
  const { g, rho, eta } = PHYSICS;
  const { CdA, bikeMass, Crr } = profilePhysics;

  const v = distance / timeSeconds;
  const grade = Math.min(elevation / distance, 0.99);
  const totalMass = riderMass + bikeMass;

  const P_gravity = totalMass * g * v * grade;
  const P_aero = 0.5 * rho * CdA * v * v * v;
  const cosTheta = Math.sqrt(1 - grade * grade);
  const P_rolling = totalMass * g * v * Crr * cosTheta;

  const P_total = Math.max(0, (P_gravity + P_rolling + P_aero) / eta);
  const P_totalWkg = P_total / riderMass;
  return { P_total, P_totalWkg };
}

// ============================================================================
// PROFIL-SIMULATION (Workstream B)
// ============================================================================

/**
 * Simulierte Leistung wird zwischengespeichert.
 *
 * getSegmentDifficulty läuft beim Rendern für jedes sichtbare Segment. Eine
 * Simulation kostet je nach Segmentlänge 0.3–2 ms, also pro Panning-Vorgang
 * schnell 50 ms — einmal rechnen und merken.
 *
 * Der Key enthält alles, was das Ergebnis verändert: Segment, Rad-Profil,
 * Untergrund, Fahrergewicht und die Zielzeit (die sich beim KOM-Refresh ändert).
 */
const powerCache = new Map();
const POWER_CACHE_MAX = 4000;

function cachedRequiredPower(key, komSeconds, profile, params) {
  // Ohne Identität kein Cache — sonst würden zwei verschiedene Segmente mit
  // gleichem Gewicht und gleicher Zeit denselben Eintrag teilen.
  if (!key) return requiredPower(komSeconds, profile, params);

  if (powerCache.has(key)) return powerCache.get(key);

  const value = requiredPower(komSeconds, profile, params);

  // Simple Kapazitätsgrenze: Map behält Einfügereihenfolge, also fliegt der
  // älteste Eintrag zuerst raus.
  if (powerCache.size >= POWER_CACHE_MAX) {
    powerCache.delete(powerCache.keys().next().value);
  }
  powerCache.set(key, value);

  return value;
}

/** Nur für Tests und für den Fall, dass sich das Modell ändert. */
export function clearPowerCache() {
  powerCache.clear();
}

/**
 * Ermittelt Difficulty Class basierend auf Score
 * @param {number} score - Difficulty Score
 * @returns {Object} - { class, label, color }
 */
function getDifficultyClass(score) {
  for (const level of DIFFICULTY_CLASSES) {
    if (score >= level.min) {
      return {
        class: level.class,
        label: level.label,
        color: level.color,
      };
    }
  }
  return DIFFICULTY_CLASSES[DIFFICULTY_CLASSES.length - 1];
}

// ============================================================================
// MAIN EXPORT
// ============================================================================

const DEFAULT_PROFILE_PHYSICS = { CdA: 0.32, bikeMass: 8, Crr: 0.004 };

/**
 * Why a segment has no usable elevation profile and therefore fell back to the
 * average-grade formula. The Worker records the outcome of the profile fetch in
 * `profile_status` ('ok' | 'unavailable' | the rejection reason from
 * buildProfile); this turns it into a code the UI can explain.
 *
 * @param {string|null} status      segments.profile_status
 * @param {boolean} hasProfileJson  whether a profile_json was stored at all
 * @returns {{ code: 'pending'|'unavailable'|'gain-mismatch'|'bad-streams'|'unreadable',
 *             deviation?: number, profileGain?: number, segmentGain?: number }}
 */
export function fallbackReason(status, hasProfileJson = false) {
  // A profile was stored but could not be decoded.
  if (hasProfileJson || status === 'ok') return { code: 'unreadable' };

  // Not fetched yet — the sync's profile phase has not reached this segment.
  if (!status) return { code: 'pending' };

  if (status === 'unavailable') return { code: 'unavailable' };

  // "elevation gain off by 23% (profile 80 m vs segment 104 m)"
  const m = /off by (\d+)% \(profile (\d+) m vs segment (\d+) m\)/.exec(status);
  if (m) {
    return {
      code: 'gain-mismatch',
      deviation: Number(m[1]),
      profileGain: Number(m[2]),
      segmentGain: Number(m[3]),
    };
  }

  // missing streams, length mismatch, too few samples, zero length, …
  return { code: 'bad-streams' };
}

const UNKNOWN_CLASS = { class: 'unknown', label: '—', color: '#9ca3af' };
// No score: the model cannot turn this time into a power (see note 'implausible').
const IMPLAUSIBLE_CLASS = { class: 'unknown', label: '—', color: '#9ca3af' };

/**
 * @param {object} args
 * @param {string} [args.profileJson]  resampled elevation profile, if we have one.
 *   When present the required power is simulated along the profile instead of
 *   derived from the average grade — see powerModel.js for why that matters.
 * @param {string} [args.profileStatus] the Worker's verdict on the profile fetch;
 *   only used to explain a fallback
 * @param {string} [args.cacheKey]     identity of the segment + bike setup, for memoisation
 * @param {object} [args.model]        athlete's own CP model (W/kg, J/kg);
 *   omitted means compare against the fixed "Good" reference athlete
 * @returns {{ komPower, komPowerWKg, difficultyScore, difficultyClass, isValid,
 *             method: 'profile'|'average-grade', note: string|null,
 *             fallback: object|null }}  fallback = why 'average-grade' was used
 */
export function calculateSegmentDifficulty({
  distance,
  elevation,
  komTime,
  riderMass,
  profilePhysics = DEFAULT_PROFILE_PHYSICS,
  profileJson = null,
  profileStatus = null,
  avgGrade = null,
  cacheKey = null,
  model = null,
}) {
  const defaultResult = {
    komPower: null,
    komPowerWKg: null,
    difficultyScore: null,
    difficultyClass: UNKNOWN_CLASS,
    isValid: false,
    method: 'average-grade',
    note: null,
    fallback: null,
  };

  if (!distance || distance <= 0 || elevation == null || !riderMass || riderMass <= 0 || !komTime) {
    return defaultResult;
  }

  const komSeconds = parseKomTime(komTime);
  if (!komSeconds || komSeconds <= 0) return defaultResult;

  const refPower = referencePower(komSeconds, model);
  const score = (wkg) => {
    const difficultyScore = (wkg / refPower) * 100;
    return {
      komPower: wkg * riderMass,
      komPowerWKg: wkg,
      difficultyScore,
      difficultyClass: getDifficultyClass(difficultyScore),
      isValid: true,
    };
  };

  // ── Preferred: simulate along the elevation profile ────────────────
  const profile = profileJson ? decodeProfile(profileJson) : null;

  if (profile) {
    const params = paramsFor({
      riderMass,
      bikeMass: profilePhysics.bikeMass,
      cda: profilePhysics.CdA,
      crr: profilePhysics.Crr,
    });

    const key = cacheKey ? `${cacheKey}|${riderMass}|${komSeconds}` : null;
    const watts = cachedRequiredPower(key, komSeconds, profile, params);

    // null = no plausible constant power reproduces this time. Usually a car,
    // a GPS glitch, or a KOM set on a differently-shaped version of the
    // segment. Flag it rather than publishing a fabricated score.
    if (watts === null) {
      return {
        ...defaultResult,
        difficultyClass: IMPLAUSIBLE_CLASS,
        method: 'profile',
        note: 'implausible',
      };
    }

    return { ...score(watts / riderMass), method: 'profile', note: null, fallback: null };
  }

  // ── Fallback: the closed form at average grade ─────────────────────
  // Only trusted on a steady climb, where it agrees with the simulation to
  // within a few percent. On flat, rolling or descending segments it is
  // systematically wrong — descents "give energy back", drag is averaged away
  // — so those get no score at all until their profile arrives. A wrong
  // number ranked confidently is worse than an honest gap.
  //
  // The grade is Strava's signed average grade: `elevation` is high minus low
  // point and always positive, which once scored a downhill as a climb.
  const grade = avgGrade ?? (elevation / distance) * 100;
  if (!(grade >= MIN_FALLBACK_GRADE)) {
    return {
      ...defaultResult,
      note: 'needs-profile',
      fallback: fallbackReason(profileStatus, Boolean(profileJson)),
    };
  }

  const { P_totalWkg } = calculateRequiredW(distance, elevation, komSeconds, riderMass, profilePhysics);

  return {
    ...score(P_totalWkg),
    method: 'average-grade',
    note: null,
    fallback: fallbackReason(profileStatus, Boolean(profileJson)),
  };
}

/** Percent. Below this the average-grade formula is not trusted. */
export const MIN_FALLBACK_GRADE = 3;

export function getSegmentDifficulty(segment, riderMass, genderType = 'king', bikeProfile = 'road', model = null) {
  const { data, details, surface } = segment;

  const distance = details?.distance || data?.distance;
  const elevation = data?.elev_difference ?? details?.total_elevation_gain ?? 0;
  const komTime = genderType === 'queen' ? details?.qom_time : details?.kom_time;

  const profilePhysics = bikePhysics(bikeProfile, surface);

  return calculateSegmentDifficulty({
    distance,
    elevation,
    komTime,
    riderMass,
    profilePhysics,
    profileJson: details?.profile_json,
    profileStatus: details?.profile_status,
    avgGrade: details?.avg_grade ?? data?.avg_grade ?? null,
    cacheKey: `${details?.id ?? data?.id}|${bikeProfile}|${surface}`,
    model,
  });
}

// ============================================================================
// ADDITIONAL EXPORTS
// ============================================================================

// calculateRequiredW is the raw average-grade formula, exported for the tests
// that compare it with the simulation — including on terrain where the app
// itself no longer trusts it.
export {
  parseKomTime, referencePower, getDifficultyClass, DIFFICULTY_CLASSES, CP_MODEL,
  calculateRequiredW,
};