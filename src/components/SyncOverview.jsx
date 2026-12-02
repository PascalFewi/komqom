import React, { useCallback, useEffect, useState } from 'react';
import { getActivities, getActivityEfforts } from '../lib/api.js';
import { parseKomTime } from '../lib/segmentDifficulty.js';
import { formatSeconds } from '../lib/segmentMetrics.js';
import { formatKm, formatDay, formatGap, rideStatus } from '../lib/overview.js';

/**
 * What the sync has done, ride by ride.
 *
 * The sync is slow by design — Strava's rate limit decides its pace — so this
 * page shows where it stands instead of asking for trust: which rides have
 * been processed, how many efforts and segments each one produced, and, on
 * click, the efforts themselves.
 */

const STATUS_TITLE = {
  wait: 'Die Efforts dieser Fahrt sind noch nicht geholt.',
  busy: 'Efforts sind geholt; KOM-Zeit, Route oder Höhenprofil einiger Segmente fehlen noch.',
  done: 'Alle Segmente dieser Fahrt sind vollständig.',
};

function Tile({ label, value, hint }) {
  return (
    <div className="tile">
      <div className="tile-value">{value}</div>
      <div className="tile-label">{label}</div>
      {hint && <div className="tile-hint">{hint}</div>}
    </div>
  );
}

function EffortRows({ state, genderType }) {
  if (!state || state.status === 'loading') {
    return <div className="sub-note"><span className="loading-spinner" /> Lade Efforts…</div>;
  }
  if (state.status === 'error') {
    return <div className="sub-note">Efforts konnten nicht geladen werden.</div>;
  }
  if (state.efforts.length === 0) {
    return <div className="sub-note">Diese Fahrt enthält keine Segmente.</div>;
  }

  return (
    <table className="data-table sub-table">
      <thead>
        <tr>
          <th className="left">Segment</th>
          <th>Distanz</th>
          <th>Zeit</th>
          <th>KOM/QOM</th>
          <th>Rückstand</th>
          <th title="Platz in deinen eigenen Zeiten zum Zeitpunkt der Fahrt">PR</th>
          <th title="Platz in der Bestenliste zum Zeitpunkt der Fahrt (nur Top 10)">Rang</th>
        </tr>
      </thead>
      <tbody>
        {state.efforts.map((e, i) => {
          const kom = parseKomTime(genderType === 'queen' ? e.qom_time : e.kom_time);
          const gap = kom > 0 && e.elapsed_time > 0 ? e.elapsed_time - kom : null;
          return (
            <tr key={`${e.segment_id}-${e.start_date}-${i}`}>
              <td className="left name">{e.segment_name || `Segment ${e.segment_id}`}</td>
              <td>{formatKm(e.distance)}</td>
              <td>{formatSeconds(e.elapsed_time)}</td>
              <td>{e.detail_fetched ? formatSeconds(kom) : <span className="muted">ausstehend</span>}</td>
              <td className={gap != null && gap <= 0 ? 'good' : ''}>{formatGap(gap)}</td>
              <td>{e.pr_rank ?? '—'}</td>
              <td>{e.kom_rank ?? '—'}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function SyncOverview({ getValidToken, genderType, sync }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [efforts, setEfforts] = useState({});   // activityId → { status, efforts }

  const load = useCallback(async () => {
    try {
      const token = await getValidToken();
      if (!token) return;
      setData(await getActivities(token));
      setError(null);
    } catch (err) {
      console.error('Sync overview load error:', err);
      setError('Fahrten konnten nicht geladen werden.');
    }
  }, [getValidToken]);

  // Follow the sync: the list is small, and "processed 40 of 121" changing as
  // you watch is the point of the page.
  const doneCount = sync?.progress?.done ?? 0;
  const segmentsPending = sync?.progress?.segmentsPending ?? 0;
  useEffect(() => { load(); }, [load, sync?.status, doneCount, Math.ceil(segmentsPending / 100)]);

  const toggle = useCallback(async (activity) => {
    if (openId === activity.id) { setOpenId(null); return; }
    setOpenId(activity.id);

    if (efforts[activity.id]?.status === 'done') return;
    setEfforts((prev) => ({ ...prev, [activity.id]: { status: 'loading', efforts: [] } }));

    try {
      const token = await getValidToken();
      const { efforts: list } = await getActivityEfforts(token, activity.id);
      setEfforts((prev) => ({ ...prev, [activity.id]: { status: 'done', efforts: list } }));
    } catch (err) {
      console.error('Effort load error:', err);
      setEfforts((prev) => ({ ...prev, [activity.id]: { status: 'error', efforts: [] } }));
    }
  }, [openId, efforts, getValidToken]);

  const activities = data?.activities || [];
  const counts = data?.counts;
  const finished = activities.filter((a) => rideStatus(a).key === 'done').length;
  const totalEfforts = activities.reduce((sum, a) => sum + a.effort_count, 0);

  return (
    <section className="page" aria-label="Sync">
      <div className="page-inner">
        <header className="page-head">
          <div>
            <h1 className="page-title">Sync</h1>
            <p className="page-sub">
              {sync?.isSyncing
                ? (sync.progress?.label || 'Sync läuft') + ' …'
                : sync?.status === 'error' || sync?.status === 'paused'
                  ? sync.message
                  : 'Was aus deinen Strava-Fahrten übernommen wurde.'}
            </p>
          </div>

          {!sync?.isSyncing && (
            <button className="page-chip" onClick={() => sync.start()}>Jetzt synchronisieren</button>
          )}
        </header>

        {error && <div className="page-error">{error}</div>}

        {data && (
          <div className="tiles">
            <Tile
              label="Fahrten fertig"
              value={`${finished} / ${activities.length}`}
              hint={counts?.efforts_pending > 0
                ? `${counts.efforts_pending} warten auf ihre Efforts`
                : finished < activities.length ? 'Efforts geholt, Segmente laden noch' : 'alles synchronisiert'}
            />
            <Tile label="Efforts" value={totalEfforts.toLocaleString('de-CH')} />
            <Tile
              label="Segmente"
              value={(counts?.segments ?? 0).toLocaleString('de-CH')}
              hint={counts?.segments_pending > 0 ? `${counts.segments_pending} ohne Details` : 'alle mit Details'}
            />
            <Tile
              label="Höhenprofile offen"
              value={(counts?.profiles_pending ?? 0).toLocaleString('de-CH')}
              hint="für das Leistungsmodell"
            />
          </div>
        )}

        {data && activities.length === 0 ? (
          <div className="page-empty">Noch keine Fahrten. Der erste Sync listet sie auf.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="left">Datum</th>
                  <th className="left">Fahrt</th>
                  <th>Distanz</th>
                  <th>Status</th>
                  <th>Efforts</th>
                  <th>Segmente</th>
                </tr>
              </thead>
              <tbody>
                {activities.map((a) => {
                  const open = openId === a.id;
                  return (
                    <React.Fragment key={a.id}>
                      <tr
                        className={`clickable ${open ? 'open' : ''}`}
                        onClick={() => toggle(a)}
                      >
                        <td className="left">{formatDay(a.start_date)}</td>
                        <td className="left name">
                          <button
                            className="row-toggle"
                            aria-expanded={open}
                            onClick={(e) => { e.stopPropagation(); toggle(a); }}
                          >
                            <span className="row-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
                            {a.name || `Fahrt ${a.id}`}
                          </button>
                        </td>
                        <td>{formatKm(a.distance)}</td>
                        <td>
                          {(() => {
                            const st = rideStatus(a);
                            return <span className={`tag tag-${st.key}`} title={STATUS_TITLE[st.key]}>{st.label}</span>;
                          })()}
                        </td>
                        <td>{a.efforts_fetched ? a.effort_count : '—'}</td>
                        <td>{a.efforts_fetched ? a.segment_count : '—'}</td>
                      </tr>
                      {open && (
                        <tr className="sub-row">
                          <td colSpan={6}>
                            {a.efforts_fetched
                              ? <EffortRows state={efforts[a.id]} genderType={genderType} />
                              : <div className="sub-note">Diese Fahrt ist noch nicht verarbeitet.</div>}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
