import { describe, it, expect } from 'vitest';
import { toSegmentRow, sortRows, filterByName, formatGap, formatKm } from './overview.js';

const row = (extra) => ({
  id: 1, name: 'Albispass', distance: 3000, avg_grade: 6,
  kom_time: '8:00', qom_time: '9:30', detail_fetched: 1,
  effort_count: 4, last_effort_date: 1_750_000_000, pb_elapsed_time: 600,
  ...extra,
});

describe('toSegmentRow', () => {
  it('compares the best time against the KOM', () => {
    const r = toSegmentRow(row());

    expect(r.komSeconds).toBe(480);
    expect(r.proximity).toBeCloseTo(80, 6);
    expect(r.gapSeconds).toBe(120);
    expect(r.holdsKom).toBe(false);
  });

  it('uses the QOM for the queen leaderboard', () => {
    expect(toSegmentRow(row(), 'queen').gapSeconds).toBe(30);
  });

  it('marks a crown when the best time matches or beats the stored KOM', () => {
    expect(toSegmentRow(row({ pb_elapsed_time: 480 })).holdsKom).toBe(true);
    expect(toSegmentRow(row({ pb_elapsed_time: 470 })).gapSeconds).toBe(-10);
  });

  it('has no comparison while the detail is still pending', () => {
    const r = toSegmentRow(row({ kom_time: null, qom_time: null, detail_fetched: 0 }));

    expect(r.detailPending).toBe(true);
    expect(r.proximity).toBe(null);
    expect(r.gapSeconds).toBe(null);
    expect(r.pbSeconds).toBe(600);   // the own time is still shown
  });

  it('names a segment that has no name', () => {
    expect(toSegmentRow(row({ id: 7, name: '' })).name).toBe('Segment 7');
  });
});

describe('sortRows', () => {
  const rows = [
    { name: 'b', proximity: 80 },
    { name: 'c', proximity: null },
    { name: 'a', proximity: 95 },
  ];

  it('sorts descending and ascending', () => {
    expect(sortRows(rows, 'proximity', 'desc').map((r) => r.name)).toEqual(['a', 'b', 'c']);
    expect(sortRows(rows, 'proximity', 'asc').map((r) => r.name)).toEqual(['b', 'a', 'c']);
  });

  it('keeps rows without a value last in both directions', () => {
    expect(sortRows(rows, 'proximity', 'asc').at(-1).name).toBe('c');
    expect(sortRows(rows, 'proximity', 'desc').at(-1).name).toBe('c');
  });

  it('sorts text and leaves the input alone', () => {
    expect(sortRows(rows, 'name', 'asc').map((r) => r.name)).toEqual(['a', 'b', 'c']);
    expect(rows[0].name).toBe('b');
  });
});

describe('filterByName', () => {
  const rows = [{ name: 'Albispass' }, { name: 'Sprint Seestrasse' }];

  it('matches case-insensitively', () => {
    expect(filterByName(rows, 'ALBIS')).toHaveLength(1);
    expect(filterByName(rows, '  ')).toHaveLength(2);
  });
});

describe('formatting', () => {
  it('formats the gap to the KOM', () => {
    expect(formatGap(42)).toBe('+42 s');
    expect(formatGap(125)).toBe('+2:05');
    expect(formatGap(-5)).toBe('−5 s');
    expect(formatGap(0)).toBe('±0');
    expect(formatGap(null)).toBe('—');
  });

  it('formats distances', () => {
    expect(formatKm(400)).toBe('0.40 km');
    expect(formatKm(3200)).toBe('3.2 km');
    expect(formatKm(42000)).toBe('42 km');
  });
});

describe('table row extras', () => {
  it('links the best time only when a synced effort set it', () => {
    const synced = toSegmentRow(row({ best_effort_time: 600, best_effort_activity_id: 99 }));
    const older = toSegmentRow(row({ pb_elapsed_time: 580, best_effort_time: 600, best_effort_activity_id: 99 }));

    expect(synced.pbActivityId).toBe(99);
    expect(older.pbActivityId).toBe(null);   // the 580 PR predates the synced rides
  });

  it('takes required watts and score from the metrics', () => {
    const metrics = { difficulty: { isValid: true, komPower: 420, komPowerWKg: 5.6, difficultyScore: 97, difficultyClass: { label: 'Schwer' }, method: 'simulated' } };
    const r = toSegmentRow(row(), 'king', metrics);

    expect(r).toMatchObject({ wattRequired: 420, wattRequiredWkg: 5.6, difficulty: 97 });
    expect(toSegmentRow(row()).wattRequired).toBe(null);
  });
});

describe('table filters', () => {
  const byKey = async (key) => (await import('./overview.js')).TABLE_FILTERS.find((f) => f.key === key);

  const rows = [
    toSegmentRow(row({ id: 1, pb_elapsed_time: 470 })),                       // holds the KOM
    toSegmentRow(row({ id: 2, best_kom_rank: 3 })),                            // 3rd at the time
    toSegmentRow(row({ id: 3, best_kom_rank: 8 })),                            // 8th
    toSegmentRow(row({ id: 4 })),                                              // no place
    toSegmentRow(row({ id: 5, effort_count: null, pb_elapsed_time: null, starred: 1 })), // favourite, never ridden
  ];
  const ids = (f) => rows.filter(f.test).map((r) => r.id);

  it('narrows to crowns and top places', async () => {
    expect(ids(await byKey('kom'))).toEqual([1]);
    expect(ids(await byKey('top3'))).toEqual([1, 2]);
    expect(ids(await byKey('top10'))).toEqual([1, 2, 3]);
  });

  it('shows never-ridden segments only under favourites', async () => {
    expect(ids(await byKey('all'))).toEqual([1, 2, 3, 4]);
    expect(ids(await byKey('favorites'))).toEqual([5]);
  });
});
