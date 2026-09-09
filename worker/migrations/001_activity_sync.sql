-- Migration 001 — Workstream A: activity sync & ridden segments
--
--   cd worker
--   npx wrangler d1 execute komqom-segments --remote --file=migrations/001_activity_sync.sql
--
-- Additive only: no existing column is dropped or retyped, cached segments survive.
--
-- NOTE: SQLite has no "ADD COLUMN IF NOT EXISTS". If you run this twice, the two
-- ALTER statements fail with "duplicate column name" — that error is harmless and
-- means the column is already there. The CREATE/INSERT statements are idempotent.

-- ─── new per-athlete tables ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS athletes (
  id                 INTEGER PRIMARY KEY,
  sex                TEXT,
  weight             REAL,
  ftp                INTEGER,
  last_activity_sync INTEGER,
  cp                 REAL,
  w_prime            REAL,
  p_max              REAL,
  model_source       TEXT,
  model_fitted_at    INTEGER,
  model_confidence   TEXT
);

CREATE TABLE IF NOT EXISTS activities (
  id              INTEGER PRIMARY KEY,
  athlete_id      INTEGER NOT NULL,
  name            TEXT,
  start_date      INTEGER,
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
  streams_fetched INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_activities_athlete       ON activities(athlete_id);
CREATE INDEX IF NOT EXISTS idx_activities_efforts_queue ON activities(athlete_id, efforts_fetched);
CREATE INDEX IF NOT EXISTS idx_activities_streams_queue ON activities(athlete_id, streams_fetched);

CREATE TABLE IF NOT EXISTS segment_efforts (
  id            INTEGER PRIMARY KEY,
  athlete_id    INTEGER NOT NULL,
  segment_id    INTEGER NOT NULL,
  activity_id   INTEGER NOT NULL,
  start_date    INTEGER,
  elapsed_time  INTEGER,
  moving_time   INTEGER,
  average_watts REAL,
  device_watts  INTEGER,
  kom_rank      INTEGER,
  pr_rank       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_efforts_athlete_segment ON segment_efforts(athlete_id, segment_id);
CREATE INDEX IF NOT EXISTS idx_efforts_activity        ON segment_efforts(activity_id);

CREATE TABLE IF NOT EXISTS athlete_segments (
  athlete_id      INTEGER NOT NULL,
  segment_id      INTEGER NOT NULL,
  pr_elapsed_time INTEGER,
  effort_count    INTEGER,
  starred         INTEGER,
  updated_at      INTEGER,
  PRIMARY KEY (athlete_id, segment_id)
);

CREATE TABLE IF NOT EXISTS token_athletes (
  token_hash TEXT PRIMARY KEY,
  athlete_id INTEGER NOT NULL,
  seen_at    INTEGER
);

-- ─── segments: two additive columns ─────────────────────────────────────────

ALTER TABLE segments ADD COLUMN activity_type TEXT;
ALTER TABLE segments ADD COLUMN detail_fetched INTEGER DEFAULT 0;

-- Everything already cached came from GET /segments/{id}, so it is fully detailed.
UPDATE segments SET detail_fetched = 1 WHERE extracted_at IS NOT NULL;
