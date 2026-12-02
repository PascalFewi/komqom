/**
 * Bounding boxes: for a segment (stored, so the database can search by area)
 * and for a map view (the search itself).
 *
 * This is what replaces Strava's /segments/explore. That endpoint answered
 * "which segments are in this rectangle"; we now answer it from our own
 * `segments` table, which holds every segment any athlete of this app has
 * ridden. A segment is found when its box overlaps the view's box — four
 * comparisons, no geometry.
 *
 * Pure and dependency-free: runs in the browser and in the Worker, and both
 * read the limits below so the button and the endpoint cannot disagree.
 */

import { decodePolyline } from './polyline.js';

/**
 * The largest area one search may cover, in degrees. Roughly a 150 × 200 km
 * window in central Europe — a region, not a country. Anything larger would
 * match a large part of the table and return a meaningless top-N anyway.
 */
export const MAX_LAT_SPAN = 1.5;
export const MAX_LNG_SPAN = 3;

/** Segments returned per search. */
export const EXPLORE_DEFAULT_LIMIT = 100;
export const EXPLORE_MAX_LIMIT = 200;

const round = (v) => Math.round(v * 1e5) / 1e5;

function boxOf(points) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const [lat, lng] of points) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  if (minLat === Infinity) return null;

  return {
    min_lat: round(minLat),
    max_lat: round(maxLat),
    min_lng: round(minLng),
    max_lng: round(maxLng),
    center_lat: round((minLat + maxLat) / 2),
    center_lng: round((minLng + maxLng) / 2),
  };
}

/**
 * The box around a segment: southernmost, northernmost, westernmost and
 * easternmost point, plus the middle.
 *
 * Taken from the polyline when there is one. Start and end point alone are a
 * poor substitute — a loop starts and ends in the same place — so they are only
 * the fallback for a segment whose geometry Strava did not send.
 *
 * Segments crossing the antimeridian are not handled; their box would span the
 * globe. There are none where this app's users ride.
 *
 * @param {{points?: string|null, start_lat?: number, start_lng?: number,
 *          end_lat?: number, end_lng?: number}} segment
 * @returns {{min_lat, max_lat, min_lng, max_lng, center_lat, center_lng}|null}
 */
export function segmentBounds(segment) {
  if (segment?.points) {
    try {
      const box = boxOf(decodePolyline(segment.points));
      if (box) return box;
    } catch {
      // Corrupt polyline — fall through to the endpoints.
    }
  }

  return boxOf([
    [segment?.start_lat, segment?.start_lng],
    [segment?.end_lat, segment?.end_lng],
  ]);
}

/**
 * Validate a search area.
 *
 * @param {number[]|string} input  [south, west, north, east] or "s,w,n,e" —
 *                                 the order Leaflet's map bounds come in
 * @returns {{ok: true, bounds: {south, west, north, east}} |
 *           {ok: false, code: 'invalid_bounds'|'area_too_large', message: string}}
 */
export function parseBounds(input) {
  const parts = typeof input === 'string' ? input.split(',').map(Number) : input;

  if (!Array.isArray(parts) || parts.length !== 4 || !parts.every(Number.isFinite)) {
    return { ok: false, code: 'invalid_bounds', message: 'bounds must be south,west,north,east' };
  }

  const [south, west, north, east] = parts;

  if (south < -90 || north > 90 || west < -180 || east > 180 || south >= north || west >= east) {
    return { ok: false, code: 'invalid_bounds', message: 'bounds are not a valid rectangle' };
  }

  if (north - south > MAX_LAT_SPAN || east - west > MAX_LNG_SPAN) {
    return { ok: false, code: 'area_too_large', message: 'Search area too large — zoom in' };
  }

  return { ok: true, bounds: { south, west, north, east } };
}

/** Whether a map view is small enough to search — for enabling the button. */
export function isSearchable(mapBounds) {
  return parseBounds(mapBounds).ok;
}
