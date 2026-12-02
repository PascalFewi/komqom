import { describe, it, expect } from 'vitest';
import { rideStatus } from './overview.js';

describe('rideStatus', () => {
  const ride = (extra) => ({ efforts_fetched: 1, segment_count: 10, details_pending: 0, profiles_pending: 0, ...extra });

  it('waits until the efforts are fetched', () => {
    expect(rideStatus(ride({ efforts_fetched: 0 })).key).toBe('wait');
  });

  it('is not done while segment details or profiles are missing', () => {
    expect(rideStatus(ride({ details_pending: 4 }))).toEqual({ key: 'busy', label: 'Segmente 6/10' });
    expect(rideStatus(ride({ profiles_pending: 1 }))).toEqual({ key: 'busy', label: 'Profile 9/10' });
  });

  it('is done when every segment is complete', () => {
    expect(rideStatus(ride()).key).toBe('done');
  });
});
