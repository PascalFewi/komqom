import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useAuth } from './hooks/useAuth.js';
import { useSegments } from './hooks/useSegments.js';
import { useSync } from './hooks/useSync.js';
import { useAthleteModel } from './hooks/useAthleteModel.js';
import { useRankedSegments } from './hooks/useRankedSegments.js';
import AuthScreen from './components/AuthScreen.jsx';
import TopBar from './components/TopBar.jsx';
import MapView from './components/MapView.jsx';
import SegmentPanel from './components/SegmentPanel.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import StatusBar from './components/StatusBar.jsx';
import SegmentTable from './components/SegmentTable.jsx';
import SyncOverview from './components/SyncOverview.jsx';
import {
  LS_GENDER_TYPE, LS_RIDER_MASS, LS_BIKE_PROFILE, LS_MODEL_MODE, LS_SORT_MODE,
} from './lib/constants.js';

const DEFAULT_MASS = 75;

export default function App() {
  const { getValidToken, loading: authLoading, error: authError, login, logout, isAuthenticated } = useAuth();
  const {
    segments, activeId, setActiveId, loading, error, load, refreshDetail, explore, exploreState,
  } = useSegments(getValidToken);

  // Reload the segment list whenever the sync has fetched new segment details,
  // so the map fills in during a long first sync instead of only at the end.
  const sync = useSync(getValidToken, { onSegmentsChanged: load });
  const athleteModel = useAthleteModel(getValidToken);

  const [genderType, setGenderType] = useState(
    () => localStorage.getItem(LS_GENDER_TYPE) || 'king'
  );
  const [bikeProfile, setBikeProfile] = useState(
    () => localStorage.getItem(LS_BIKE_PROFILE) || 'road'
  );
  const [riderMass, setRiderMass] = useState(
    () => parseFloat(localStorage.getItem(LS_RIDER_MASS)) || DEFAULT_MASS
  );
  const [modelMode, setModelMode] = useState(
    () => localStorage.getItem(LS_MODEL_MODE) || 'reference'
  );
  const [sortMode, setSortMode] = useState(
    // KOM-Nähe is no longer a map mode (it is a view in the segment table).
    () => {
      const stored = localStorage.getItem(LS_SORT_MODE);
      return stored && stored !== 'proximity' ? stored : 'beatability';
    }
  );
  const [range, setRange] = useState(null);
  const [stravaWeight, setStravaWeight] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [mapBounds, setMapBounds] = useState(null);
  const [displayError, setDisplayError] = useState(null);
  const [panelOffset, setPanelOffset] = useState(0);
  // 'map' | 'segments' | 'sync'. The map stays mounted underneath the other
  // two, so switching back is instant and it keeps its position.
  const [view, setView] = useState('map');
  const [focus, setFocus] = useState(null);
  const bootstrapped = useRef(false);
  const segmentCountRef = useRef(0);

  // Auto-dismiss API errors after 5 s
  useEffect(() => {
    if (!error) { setDisplayError(null); return; }
    setDisplayError(error);
    const t = setTimeout(() => setDisplayError(null), 5000);
    return () => clearTimeout(t);
  }, [error]);

  const statusMessage = displayError
    ? { type: 'error', text: displayError }
    : sync.status === 'error' || sync.status === 'paused'
    ? { type: 'error', text: sync.message }
    : sync.status === 'waiting'
    ? { type: 'info', text: sync.message }
    : null;

  // `sync` is a fresh object every render, so the bootstrap below reads its
  // functions through a ref instead of listing them as effect dependencies —
  // otherwise the effect would tear down and restart on every render.
  const bootRef = useRef(null);
  bootRef.current = { load, refreshStatus: sync.refreshStatus, startSync: sync.start };

  /**
   * Building the model needs the segments: without a power meter it is fitted
   * from the athlete's own climbs, which means their elevation profiles.
   */
  const loadModel = useCallback((options = {}) => athleteModel.load({
    riderMass,
    bikeProfile,
    segments,
    ...options,
  }), [athleteModel.load, riderMass, bikeProfile, segments]);

  // Comparing against the athlete's own curve only makes sense once one exists.
  const activeModel = modelMode === 'me' && athleteModel.isReady ? athleteModel.model : null;

  const { ranked, visibleIds, metricBounds, metricsById } = useRankedSegments(segments, {
    riderMass,
    genderType,
    bikeProfile,
    model: activeModel,
    sortMode,
    range,
    mapBounds,
  });

  const handleSortModeChange = useCallback((mode) => {
    setSortMode(mode);
    localStorage.setItem(LS_SORT_MODE, mode);
    // The two metrics live on different scales, so a range carried across would
    // filter out everything.
    setRange(null);
  }, []);

  const handleModelModeChange = useCallback((mode) => {
    setModelMode(mode);
    localStorage.setItem(LS_MODEL_MODE, mode);
    if (mode === 'me' && athleteModel.status === 'idle') loadModel();
  }, [athleteModel.status, loadModel]);

  // Restore a previously chosen personal model on startup.
  useEffect(() => {
    if (modelMode === 'me' && athleteModel.status === 'idle' && segmentCountRef.current > 0) {
      loadModel();
    }
  }, [modelMode, athleteModel.status, loadModel]);

  /**
   * First render after login:
   *   1. show whatever is already cached, so the map is never empty for long
   *   2. read the athlete profile (weight, sex, sync progress)
   *   3. start a sync if there is anything new to fetch
   */
  useEffect(() => {
    if (!isAuthenticated || bootstrapped.current) return;
    bootstrapped.current = true;

    (async () => {
      const { load: loadSegments, refreshStatus, startSync } = bootRef.current;

      await loadSegments();
      const profile = await refreshStatus();
      if (!profile) return;

      const { athlete } = profile;

      if (athlete?.weight) {
        setStravaWeight(athlete.weight);
        if (!localStorage.getItem(LS_RIDER_MASS)) {
          setRiderMass(athlete.weight);
          setShowSettings(true);
        }
      } else if (!localStorage.getItem(LS_RIDER_MASS)) {
        setShowSettings(true);
      }

      // Strava's sex field picks the leaderboard we compare against, unless the
      // athlete has already chosen one by hand.
      if (athlete?.sex && !localStorage.getItem(LS_GENDER_TYPE)) {
        setGenderType(athlete.sex === 'F' ? 'queen' : 'king');
      }

      // Sync on every open, so a ride from this morning is there without
      // anyone pressing a button. It is incremental: with nothing new it costs
      // one activity-list request to Strava and one empty queue check, and it
      // also resumes whatever an interrupted sync left in the queues.
      startSync();
    })();
  }, [isAuthenticated]);

  /** From a table row to that segment on the map. */
  const handleShowOnMap = useCallback((id) => {
    setActiveId(id);
    setFocus((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 }));
    setView('map');
  }, [setActiveId]);

  const handleGenderChange = useCallback((gender) => {
    setGenderType(gender);
    localStorage.setItem(LS_GENDER_TYPE, gender);
  }, []);

  const handleBikeProfileChange = useCallback((profile) => {
    setBikeProfile(profile);
    localStorage.setItem(LS_BIKE_PROFILE, profile);
  }, []);

  const handleSaveMass = useCallback((val) => {
    setRiderMass(val);
    localStorage.setItem(LS_RIDER_MASS, String(val));
    setShowSettings(false);
  }, []);

  if (!isAuthenticated) {
    return <AuthScreen onLogin={login} loading={authLoading} error={authError} />;
  }

  // "Your" segments are the ridden ones; what a search added is not counted.
  const segmentCount = Object.values(segments).filter((s) => !s.explored).length;
  segmentCountRef.current = segmentCount;

  return (
    <div className="app-screen">
      <TopBar
        view={view}
        onViewChange={setView}
        segmentCount={segmentCount}
        onSettingsOpen={() => setShowSettings(true)}
        sync={sync}
        bikeProfile={bikeProfile}
        onBikeProfileChange={handleBikeProfileChange}
      />

      <StatusBar message={statusMessage} />

      <div className="main-content">
        <MapView
          segments={segments}
          activeId={activeId}
          onBoundsChange={setMapBounds}
          onSegmentClick={setActiveId}
          visibleIds={visibleIds}
          panelOffset={panelOffset}
          onExplore={explore}
          exploreState={exploreState}
          focus={focus}
        />

        <SegmentPanel
          ranked={ranked}
          activeId={activeId}
          onSelect={setActiveId}
          loading={loading || (sync.isSyncing && segmentCount === 0)}
          genderType={genderType}
          onRefreshSegment={refreshDetail}
          onHeightChange={setPanelOffset}
          sortMode={sortMode}
          onSortModeChange={handleSortModeChange}
          range={range}
          onRangeChange={setRange}
          metricBounds={metricBounds}
        />

        {view === 'segments' && (
          <SegmentTable
            getValidToken={getValidToken}
            genderType={genderType}
            segments={segments}
            metricsById={metricsById}
            bikeProfile={bikeProfile}
            onShowOnMap={handleShowOnMap}
            refreshKey={sync.status}
          />
        )}

        {view === 'sync' && (
          <SyncOverview
            getValidToken={getValidToken}
            genderType={genderType}
            sync={sync}
          />
        )}
      </div>

      {showSettings && (
        <SettingsModal
          riderMass={riderMass}
          stravaWeight={stravaWeight}
          onSave={handleSaveMass}
          onClose={() => setShowSettings(false)}
          genderType={genderType}
          onTypeChange={handleGenderChange}
          bikeProfile={bikeProfile}
          onBikeProfileChange={handleBikeProfileChange}
          onLogout={logout}
          sync={sync}
          athleteModel={athleteModel}
          modelMode={modelMode}
          onModelModeChange={handleModelModeChange}
          onRefitModel={() => loadModel({ refit: true })}
          onOpenSync={() => { setShowSettings(false); setView('sync'); }}
          getValidToken={getValidToken}
          onGearChanged={load}
        />
      )}
    </div>
  );
}
