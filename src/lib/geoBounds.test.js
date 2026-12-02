import { describe, it, expect } from 'vitest';
import {
  segmentBounds, parseBounds, isSearchable, MAX_LAT_SPAN, MAX_LNG_SPAN,
} from './geoBounds.js';

describe('segmentBounds', () => {
  it('falls back to start and end when there is no polyline', () => {
    expect(segmentBounds({ start_lat: 47.3, start_lng: 8.6, end_lat: 47.1, end_lng: 8.2 })).toEqual({
      min_lat: 47.1, max_lat: 47.3, min_lng: 8.2, max_lng: 8.6, center_lat: 47.2, center_lng: 8.4,
    });
  });

  it('uses one endpoint if the other is missing', () => {
    const box = segmentBounds({ start_lat: 47.3, start_lng: 8.6 });

    expect(box.min_lat).toBe(47.3);
    expect(box.max_lat).toBe(47.3);
  });

  it('returns null when there is no geometry at all', () => {
    expect(segmentBounds({})).toBe(null);
    expect(segmentBounds(null)).toBe(null);
  });

  it('decodes the polyline when there is one', () => {
    // Google's documentation example: (38.5,-120.2) (40.7,-120.95) (43.252,-126.453)
    const box = segmentBounds({ points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', start_lat: 0, start_lng: 0 });

    expect(box).toEqual({
      min_lat: 38.5, max_lat: 43.252, min_lng: -126.453, max_lng: -120.2,
      center_lat: 40.876, center_lng: -123.3265,
    });
  });
});

describe('parseBounds', () => {
  it('accepts the string form the endpoint receives', () => {
    expect(parseBounds('47,8,47.5,9')).toEqual({
      ok: true, bounds: { south: 47, west: 8, north: 47.5, east: 9 },
    });
  });

  it('accepts the array form the map emits', () => {
    expect(parseBounds([47, 8, 47.5, 9]).ok).toBe(true);
  });

  it.each([
    ['', 'empty'],
    ['47,8,47.5', 'three numbers'],
    ['47,8,abc,9', 'not a number'],
    ['47.5,8,47,9', 'south above north'],
    ['47,9,47.5,8', 'west right of east'],
    ['47,8,91,9', 'beyond the pole'],
  ])('rejects %s (%s)', (input) => {
    expect(parseBounds(input)).toMatchObject({ ok: false, code: 'invalid_bounds' });
  });

  it('rejects an area larger than the limit', () => {
    const tooTall = [47, 8, 47 + MAX_LAT_SPAN + 0.01, 9];
    const tooWide = [47, 8, 47.5, 8 + MAX_LNG_SPAN + 0.01];

    expect(parseBounds(tooTall)).toMatchObject({ ok: false, code: 'area_too_large' });
    expect(parseBounds(tooWide)).toMatchObject({ ok: false, code: 'area_too_large' });
    expect(parseBounds([47, 8, 47 + MAX_LAT_SPAN, 8 + MAX_LNG_SPAN]).ok).toBe(true);
  });
});

describe('isSearchable', () => {
  it('is true for a regional view and false for a continental one', () => {
    expect(isSearchable([47, 8, 47.5, 9])).toBe(true);
    expect(isSearchable([36, -10, 60, 30])).toBe(false);
    expect(isSearchable(null)).toBe(false);
  });
});
