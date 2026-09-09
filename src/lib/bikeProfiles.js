/**
 * Bike physics constants.
 *
 * Deliberately separate from constants.js: that module reads `window` for the
 * OAuth redirect, which makes it unimportable from anything that has to run
 * outside a browser — the power model, its tests, and the Worker all need these
 * numbers.
 *
 * Crr keys match Strava's surface field ('paved' | 'unpaved').
 */
export const BIKE_PROFILES = {
  road: { label: 'Road', CdA: 0.32, bikeMass: 8,  Crr: { paved: 0.004, unpaved: 0.004 } },
  mtb:  { label: 'MTB',  CdA: 0.40, bikeMass: 12, Crr: { paved: 0.008, unpaved: 0.012 } },
};

/** Resolve a profile name + surface into the flat shape the models take. */
export function bikePhysics(bikeProfile = 'road', surface = 'paved') {
  const profile = BIKE_PROFILES[bikeProfile] || BIKE_PROFILES.road;
  return {
    CdA: profile.CdA,
    bikeMass: profile.bikeMass,
    Crr: surface === 'unpaved' ? profile.Crr.unpaved : profile.Crr.paved,
  };
}
