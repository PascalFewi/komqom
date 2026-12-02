import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getRiddenSegments } from '../lib/api.js';
import { toSegmentRow, sortRows, filterByName, formatKm, formatDay, formatGap } from '../lib/overview.js';
import { formatSeconds } from '../lib/segmentMetrics.js';

/**
 * Every segment the athlete has ever ridden, as a sortable table.
 *
 * The map answers "what is around here"; this answers "what do I have" — which
 * segments were ridden most, and where the best time is closest to the KOM.
 * It lists segments whose detail is still queued too, so the table and the
 * sync page add up to the same numbers.
 */

const PAGE_SIZE = 200;

// `first` is the direction a column takes on its first click: the one that
// puts the interesting rows on top.
const COLUMNS = [
  { key: 'name', label: 'Segment', first: 'asc', align: 'left' },
  { key: 'distance', label: 'Distanz', first: 'desc' },
  { key: 'avgGrade', label: 'Ø Steigung', first: 'desc' },
  { key: 'effortCount', label: 'Fahrten', first: 'desc', title: 'Wie oft du das Segment gefahren bist' },
  { key: 'lastEffort', label: 'Zuletzt', first: 'desc' },
  { key: 'pbSeconds', label: 'Bestzeit', first: 'asc' },
  { key: 'komSeconds', label: 'KOM/QOM', first: 'asc' },
  { key: 'proximity', label: 'KOM-Nähe', first: 'desc', title: 'KOM-Zeit ÷ deine Bestzeit. 100 % = du hältst den KOM' },
  { key: 'gapSeconds', label: 'Rückstand', first: 'asc', title: 'Deine Bestzeit minus KOM-Zeit' },
];

const PRESETS = [
  { key: 'effortCount', direction: 'desc', label: 'Meistgefahren' },
  { key: 'proximity', direction: 'desc', label: 'Am nächsten am KOM' },
  { key: 'gapSeconds', direction: 'asc', label: 'Kleinster Rückstand' },
];

export default function SegmentTable({ getValidToken, genderType, segments, onShowOnMap, refreshKey }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [sort, setSort] = useState({ key: 'effortCount', direction: 'desc' });
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);

  const load = useCallback(async () => {
    try {
      const token = await getValidToken();
      if (!token) return;
      const { segments: list } = await getRiddenSegments(token);
      setRows(list);
      setError(null);
    } catch (err) {
      console.error('Segment table load error:', err);
      setError('Segmente konnten nicht geladen werden.');
    }
  }, [getValidToken]);

  // Reload when the sync changes state (finished, paused), not on every step:
  // a first sync runs hundreds of steps and the table would never sit still.
  useEffect(() => { load(); }, [load, refreshKey]);

  const prepared = useMemo(
    () => (rows || []).map((row) => toSegmentRow(row, genderType)),
    [rows, genderType],
  );

  const visible = useMemo(
    () => sortRows(filterByName(prepared, query), sort.key, sort.direction),
    [prepared, query, sort],
  );

  // A new sort or filter starts at the top again.
  useEffect(() => { setShown(PAGE_SIZE); }, [sort, query]);

  const handleSort = (column) => setSort((prev) => (
    prev.key === column.key
      ? { key: column.key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
      : { key: column.key, direction: column.first }
  ));

  const pending = prepared.filter((r) => r.detailPending).length;
  const crowns = prepared.filter((r) => r.holdsKom).length;

  return (
    <section className="page" aria-label="Segmente">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1 className="page-title">Gefahrene Segmente</h1>
            <p className="page-sub">
              {rows == null
                ? 'Lade…'
                : `${prepared.length} Segmente · ${crowns} ${genderType === 'queen' ? 'QOM' : 'KOM'}`
                  + (pending > 0 ? ` · bei ${pending} fehlen die Details noch (KOM-Zeit, Route)` : '')}
            </p>
          </div>

          <input
            className="page-search"
            type="search"
            placeholder="Segment suchen"
            aria-label="Segment suchen"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </header>

        <div className="page-presets">
          {PRESETS.map((preset) => (
            <button
              key={preset.key}
              className={`page-chip ${sort.key === preset.key && sort.direction === preset.direction ? 'active' : ''}`}
              onClick={() => setSort({ key: preset.key, direction: preset.direction })}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {error && <div className="page-error">{error}</div>}

        {rows != null && visible.length === 0 ? (
          <div className="page-empty">
            {prepared.length === 0
              ? 'Noch keine Segmente. Sobald der Sync Fahrten verarbeitet hat, erscheinen sie hier.'
              : 'Kein Segment passt zur Suche.'}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th
                      key={column.key}
                      className={column.align === 'left' ? 'left' : ''}
                      aria-sort={sort.key === column.key
                        ? (sort.direction === 'asc' ? 'ascending' : 'descending')
                        : 'none'}
                    >
                      <button className="th-btn" title={column.title} onClick={() => handleSort(column)}>
                        {column.label}
                        <span className="th-arrow" aria-hidden="true">
                          {sort.key === column.key ? (sort.direction === 'asc' ? '▲' : '▼') : ''}
                        </span>
                      </button>
                    </th>
                  ))}
                  <th aria-label="Aktionen" />
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, shown).map((r) => {
                  const onMap = !!segments[r.id] && !segments[r.id].explored;
                  return (
                    <tr key={r.id}>
                      <td className="left name">
                        {r.name}
                        {r.holdsKom && <span className="tag tag-crown">{genderType === 'queen' ? 'QOM' : 'KOM'}</span>}
                      </td>
                      <td>{formatKm(r.distance)}</td>
                      <td>{r.avgGrade != null ? `${r.avgGrade.toFixed(1)} %` : '—'}</td>
                      <td>{r.effortCount}</td>
                      <td>{formatDay(r.lastEffort)}</td>
                      <td>{formatSeconds(r.pbSeconds)}</td>
                      <td>{r.detailPending ? <span className="muted">ausstehend</span> : formatSeconds(r.komSeconds)}</td>
                      <td>{r.proximity != null ? `${r.proximity.toFixed(1)} %` : '—'}</td>
                      <td className={r.gapSeconds != null && r.gapSeconds <= 0 ? 'good' : ''}>{formatGap(r.gapSeconds)}</td>
                      <td className="actions">
                        {onMap && (
                          <button className="link-btn" onClick={() => onShowOnMap(r.id)}>Karte</button>
                        )}
                        <a
                          className="link-btn"
                          href={`https://www.strava.com/segments/${r.id}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Strava
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {visible.length > shown && (
          <button className="page-more" onClick={() => setShown((n) => n + PAGE_SIZE)}>
            Weitere {Math.min(PAGE_SIZE, visible.length - shown)} von {visible.length - shown} anzeigen
          </button>
        )}
      </div>
    </section>
  );
}
