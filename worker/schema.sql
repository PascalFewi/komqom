-- KOM QOM — full D1 schema (fresh database)
--
--   npx wrangler d1 execute komqom-segments --file=schema.sql
--
-- For an EXISTING database, do not run this file. Run the numbered files in
-- migrations/ instead — they are additive and preserve the cached segments.

-- ─── segments ───────────────────────────────────────────────────────────────
-- Shared across all athletes: a segment's geometry and KOM/QOM belong to the
-- segment, not to a person. Per-athlete data lives in athlete_segments.

CREATE TABLE IF NOT EXISTS segments (
  id                   INTEGER PRIMARY KEY,
  name                 TEXT NOT NULL,  -- NOT NULL as in the production table
  distance             REAL,           -- meters
  avg_grade            REAL,           -- percent
  elev_difference      REAL,           -- meters (elevation_high - elevation_low)
  start_lat            REAL,
  start_lng            REAL,
  end_lat              REAL,
  end_lng              REAL,
  points               TEXT,           -- encoded polyline (map.polyline)
  surface              TEXT,           -- 'paved' | 'unpaved'
  total_elevation_gain REAL,
  kom_time             TEXT,           -- "5:32"  (xoms.kom)
  qom_time             TEXT,           -- "6:11"  (xoms.qom)
  star_count           INTEGER,
  strava_href          TEXT,
  extracted_at         INTEGER NOT NULL, -- epoch seconds of last detail fetch; 0 = never (seed only)
  activity_type        TEXT,           -- 'Ride' | 'Run' … from the effort summary
  detail_fetched       INTEGER DEFAULT 0, -- 0 = seeded from an effort summary only

  -- Workstream B: resampled elevation profile for the power simulation.
  -- Mass-independent, so it can live in this shared table; required power
  -- itself depends on the rider and is computed client-side.
  profile_json         TEXT,           -- {v, ds, lastDs, grades[]}
  profile_fetched_at   INTEGER,
  profile_status       TEXT,           -- 'ok' | 'unavailable' | why it was rejected

  -- Bounding box + centre, from the polyline. This is what the area search
  -- (GET /api/explore) filters on.
  min_lat              REAL,
  max_lat              REAL,
  min_lng              REAL,
  max_lng              REAL,
  center_lat           REAL,
  center_lng           REAL
);

CREATE INDEX IF NOT EXISTS idx_segments_bbox ON segments(min_lat, max_lat, min_lng, max_lng);

-- ─── athletes ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS athletes (
  id                 INTEGER PRIMARY KEY,
  sex                TEXT,             -- 'M' | 'F' | NULL  → KOM vs QOM
  weight             REAL,             -- kg
  ftp                INTEGER,          -- W
  last_activity_sync INTEGER,          -- epoch seconds, used as `after`
  cp                 REAL,             -- Workstream C, W/kg
  w_prime            REAL,             -- Workstream C, J/kg
  p_max              REAL,             -- Workstream C, W/kg
  model_source       TEXT,             -- 'measured' | 'estimated' | 'ftp' | 'reference'
  model_fitted_at    INTEGER,
  model_confidence   TEXT,             -- JSON: { cp, wprime, pmax }
  explore_window_start INTEGER,        -- area-search throttle: window start, epoch s
  explore_count        INTEGER,        --   and searches made inside that window
  starred_synced_at    INTEGER         -- last import of GET /segments/starred
);

-- ─── activities ─────────────────────────────────────────────────────────────
-- Summary rows from /athlete/activities. efforts_fetched / streams_fetched are
-- the work queues the stepped sync drains.

CREATE TABLE IF NOT EXISTS activities (
  id              INTEGER PRIMARY KEY,
  athlete_id      INTEGER NOT NULL,
  name            TEXT,
  start_date      INTEGER,            -- epoch seconds
  sport_type      TEXT,
  distance        REAL,
  elapsed_time    INTEGER,
  moving_time     INTEGER,
  athlete_count   INTEGER,
  trainer         INTEGER,
  commute         INTEGER,
  device_watts    INTEGER,
  average_watts   REAL,
  efforts_fetched INTEGER DEFAULT 0,
  streams_fetched INTEGER DEFAULT 0,
  gear_id         TEXT                -- the bike it was ridden on (Strava gear id)
);

CREATE INDEX IF NOT EXISTS idx_activities_athlete       ON activities(athlete_id);
CREATE INDEX IF NOT EXISTS idx_activities_efforts_queue ON activities(athlete_id, efforts_fetched);
CREATE INDEX IF NOT EXISTS idx_activities_streams_queue ON activities(athlete_id, streams_fetched);

-- ─── segment_efforts ────────────────────────────────────────────────────────

-- Keyed by ride + segment + start time. Strava's own effort id is not stored:
-- it exceeds 2^53 and JSON.parse rounds it, which made distinct efforts collide.

CREATE TABLE IF NOT EXISTS segment_efforts (
  athlete_id    INTEGER NOT NULL,
  activity_id   INTEGER NOT NULL,
  segment_id    INTEGER NOT NULL,
  start_date    INTEGER NOT NULL,
  elapsed_time  INTEGER,
  moving_time   INTEGER,
  average_watts REAL,
  device_watts  INTEGER,
  kom_rank      INTEGER,
  pr_rank       INTEGER,
  PRIMARY KEY (athlete_id, activity_id, segment_id, start_date)
);

CREATE INDEX IF NOT EXISTS idx_efforts_athlete_segment ON segment_efforts(athlete_id, segment_id);
CREATE INDEX IF NOT EXISTS idx_efforts_activity        ON segment_efforts(activity_id);

-- ─── athlete_segments ───────────────────────────────────────────────────────
-- Per-athlete facts about a segment. Kept out of `segments` because that table
-- is shared: two athletes have different PRs on the same segment.
-- pr_elapsed_time comes from athlete_segment_stats on GET /segments/{id} and
-- covers efforts older than the synced activity window.

CREATE TABLE IF NOT EXISTS athlete_segments (
  athlete_id      INTEGER NOT NULL,
  segment_id      INTEGER NOT NULL,
  pr_elapsed_time INTEGER,
  effort_count    INTEGER,
  starred         INTEGER,
  updated_at      INTEGER,
  PRIMARY KEY (athlete_id, segment_id)
);

-- ─── token_athletes ─────────────────────────────────────────────────────────
-- Maps a SHA-256 hash of an access token to its athlete id, so the Worker can
-- identify the caller without spending a /athlete request on every sync step.
-- Only the hash is stored — the raw token never touches the database.

CREATE TABLE IF NOT EXISTS token_athletes (
  token_hash TEXT PRIMARY KEY,
  athlete_id INTEGER NOT NULL,
  seen_at    INTEGER
);

-- ─── activity_mmp ───────────────────────────────────────────────────────────
-- Mean-maximal power per activity (Workstream C). Twelve numbers per ride,
-- extracted from the watts stream so the stream itself never has to be kept.

CREATE TABLE IF NOT EXISTS activity_mmp (
  activity_id INTEGER PRIMARY KEY,
  athlete_id  INTEGER NOT NULL,
  start_date  INTEGER,
  mmp_json    TEXT,       -- { "5": 912.4, "60": 498.1, … } duration → watts
  computed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_mmp_athlete ON activity_mmp(athlete_id, start_date);

-- ─── athlete_gear ───────────────────────────────────────────────────────────
-- The athlete's bikes. frame_type decides whether a ride counts for the Road
-- filter; is_road is the athlete's own override of it.

CREATE TABLE IF NOT EXISTS athlete_gear (
  id          TEXT PRIMARY KEY,     -- Strava gear id, e.g. "b1234567"
  athlete_id  INTEGER NOT NULL,
  name        TEXT,
  frame_type  INTEGER,              -- Strava: 1 MTB, 2 cross, 3 road, 4 time trial, 5 gravel
  is_road     INTEGER,              -- override; NULL = go by frame_type
  fetched_at  INTEGER               -- NULL = GET /gear/{id} still to do
);

CREATE INDEX IF NOT EXISTS idx_gear_athlete ON athlete_gear(athlete_id);
