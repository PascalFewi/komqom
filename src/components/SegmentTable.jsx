import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getRiddenSegments } from '../lib/api.js';
import { toSegmentRow, sortRows, filterByName, formatKm, formatGap } from '../lib/overview.js';
import { formatSeconds } from '../lib/segmentMetrics.js';

/**
 * Every segment the athlete has ever ridden, as a sortable table.
 *
 * The map answers "what is around here"; this answers "what do I have". Four
 * views ask four questions of the same rows. The columns stay the same in all
 * of them so the eye does not have to re-learn the table — only "Fahrten"
 * comes and goes, because it only matters where riding often is the point.
 */

const PAGE_SIZE = 200;

const VIEWS = [
  { key: 'easiest', label: 'Am leichtesten zu holen', sort: { key: 'difficulty', direction: 'asc' } },
  { key: 'closest', label: 'Am nächsten am KOM', sort: { key: 'proximity', direction: 'desc' } },
  { key: 'most', label: 'Meistgefahren', sort: { key: 'effortCount', direction: 'desc' }, rides: true },
  {
    key: 'favorites', label: 'Favoriten', sort: { key: 'proximity', direction: 'desc' }, rides: true,
    filter: (row) => row.starred,
  },
];

// `first` is the direction a column takes on its first click: the one that
// puts the interesting rows on top.
const COLUMNS = [
  { key: 'name', label: 'Segment', first: 'asc', align: 'left' },
  { key: 'distance', label: 'Distanz', first: 'desc' },
  { key: 'avgGrade', label: 'Ø Steigung', first: 'desc' },
  { key: 'effortCount', label: 'Fahrten', first: 'desc', title: 'Wie oft du das Segment gefahren bist', ridesOnly: true },
  { key: 'pbSeconds', label: 'Bestzeit', first: 'asc', title: 'Deine Bestzeit — verlinkt auf die Fahrt, auf der du sie gefahren bist' },
  { key: 'komSeconds', label: 'KOM/QOM', first: 'asc' },
  { key: 'gapSeconds', label: 'Rückstand', first: 'asc', title: 'Deine Bestzeit minus KOM-Zeit' },
  { key: 'proximity', label: 'KOM-Nähe', first: 'desc', title: 'KOM-Zeit ÷ deine Bestzeit. 100 % = du hältst den KOM' },
  {
    key: 'wattRequiredWkg', label: 'Watt nötig', first: 'asc',
    title: 'Durchschnittsleistung, die die KOM/QOM-Zeit verlangt — mit deinem Gewicht',
  },
  {
    key: 'difficulty', label: 'Machbarkeit', first: 'asc',
    title: 'Wie schwer der KOM/QOM zu holen ist: benötigte Leistung im Verhältnis zur Vergleichskurve. 100 = genau an der Grenze',
  },
];

function BestTime({ row }) {
  if (row.pbSeconds == null) return '—';
  if (!row.pbActivityId) return formatSeconds(row.pbSeconds);
  return (
    <a
      className="cell-link"
      href={`https://www.strava.com/activities/${row.pbActivityId}`}
      target="_blank"
      rel="noreferrer"
      title="Fahrt mit deiner Bestzeit auf Strava öffnen"
    >
      {formatSeconds(row.pbSeconds)}
    </a>
  );
}

function Score({ row }) {
  if (row.difficulty == null) return '—';
  const approx = row.difficultyMethod === 'average-grade';
  return (
    <span className="score" title={`${row.difficultyClass.label}${approx ? ' · mit Durchschnittssteigung gerechnet' : ''}`}>
      <span className="score-dot" style={{ backgroundColor: row.difficultyClass.color }} />
      {Math.round(row.difficulty)}
      {approx && <span className="score-approx">Ø</span>}
    </span>
  );
}

export default function SegmentTable({
  getValidToken, genderType, segments, metricsById, bikeProfile, onShowOnMap, refreshKey,
}) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [viewKey, setViewKey] = useState('easiest');
  const [sort, setSort] = useState(VIEWS[0].sort);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);

  const view = VIEWS.find((v) => v.key === viewKey) || VIEWS[0];
  const columns = COLUMNS.filter((c) => !c.ridesOnly || view.rides);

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
    () => (rows || [])
      .map((row) => toSegmentRow(row, genderType, metricsById?.get(row.id)))
      // Same rule as the map: Road = ridden on the road bike.
      .filter((row) => bikeProfile !== 'road' || row.roadEffortCount == null || row.roadEffortCount > 0),
    [rows, genderType, metricsById, bikeProfile],
  );

  // Favourites include segments never ridden; every other view is about what
  // you have ridden.
  const ridden = useMemo(() => prepared.filter((r) => r.effortCount > 0), [prepared]);

  const inView = useMemo(
    () => (view.filter ? prepared.filter(view.filter) : ridden),
    [prepared, ridden, view],
  );

  const visible = useMemo(
    () => sortRows(filterByName(inView, query), sort.key, sort.direction),
    [inView, query, sort],
  );

  // A new view, sort or filter starts at the top again.
  useEffect(() => { setShown(PAGE_SIZE); }, [viewKey, sort, query]);

  const chooseView = (next) => {
    setViewKey(next.key);
    setSort(next.sort);
  };

  const handleSort = (column) => setSort((prev) => (
    prev.key === column.key
      ? { key: column.key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
      : { key: column.key, direction: column.first }
  ));

  const pending = ridden.filter((r) => r.detailPending).length;
  const crowns = ridden.filter((r) => r.holdsKom).length;

  let emptyText = 'Kein Segment passt zur Suche.';
  if (ridden.length === 0 && view.key !== 'favorites') {
    emptyText = 'Noch keine Segmente. Sobald der Sync Fahrten verarbeitet hat, erscheinen sie hier.';
  } else if (inView.length === 0 && view.key === 'favorites') {
    emptyText = 'Keine Favoriten. Segmente markierst du in Strava mit dem Stern; sie erscheinen nach dem nächsten Sync.';
  }

  return (
    <section className="page" aria-label="Segmente">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1 className="page-title">Gefahrene Segmente</h1>
            <p className="page-sub">
              {rows == null
                ? 'Lade…'
                : `${ridden.length} Segmente${bikeProfile === 'road' ? ' mit dem Rennvelo' : ''}`
                  + ` · ${crowns} ${genderType === 'queen' ? 'QOM' : 'KOM'}`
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

        <div className="page-presets" role="tablist" aria-label="Ansicht">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              role="tab"
              aria-selected={viewKey === v.key}
              className={`page-chip ${viewKey === v.key ? 'active' : ''}`}
              onClick={() => chooseView(v)}
            >
              {v.label}
              {v.key === 'favorites' && rows != null && ` (${prepared.filter((r) => r.starred).length})`}
            </button>
          ))}
        </div>

        {error && <div className="page-error">{error}</div>}

        {rows != null && visible.length === 0 ? (
          <div className="page-empty">{emptyText}</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  {columns.map((column) => (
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
                        {r.starred && <span className="star" title="Favorit" aria-label="Favorit">★</span>}
                        {r.name}
                        {r.holdsKom && <span className="tag tag-crown">{genderType === 'queen' ? 'QOM' : 'KOM'}</span>}
                      </td>
                      <td>{formatKm(r.distance)}</td>
                      <td>{r.avgGrade != null ? `${r.avgGrade.toFixed(1)} %` : '—'}</td>
                      {view.rides && <td>{r.effortCount}</td>}
                      <td>{r.effortCount > 0 ? <BestTime row={r} /> : <span className="muted">nie gefahren</span>}</td>
                      <td>{r.detailPending ? <span className="muted">ausstehend</span> : formatSeconds(r.komSeconds)}</td>
                      <td className={r.gapSeconds != null && r.gapSeconds <= 0 ? 'good' : ''}>{formatGap(r.gapSeconds)}</td>
                      <td>{r.proximity != null ? `${r.proximity.toFixed(1)} %` : '—'}</td>
                      <td>
                        {r.wattRequired != null ? (
                          <span className="watt">
                            {Math.round(r.wattRequired)} W
                            <span className="watt-wkg">{r.wattRequiredWkg.toFixed(1)} W/kg</span>
                          </span>
                        ) : '—'}
                      </td>
                      <td><Score row={r} /></td>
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
