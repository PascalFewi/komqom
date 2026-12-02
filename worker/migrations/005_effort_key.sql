-- 005: segment efforts keyed by what they are, not by Strava's effort id.
--
-- Strava's effort ids are around 3.5e18 — beyond 2^53, the largest integer a
-- JavaScript number holds exactly. JSON.parse rounded them to a multiple of
-- 512, so different efforts ended up with the same id, and the upsert then
-- wrote one effort's time onto another effort's segment (a 2 km segment with a
-- "best time" of 45 s).
--
-- An effort is identified by the ride, the segment and the moment it started,
-- so that is the key now and the Strava id is no longer stored.
--
-- The rows already stored cannot be told apart into right and wrong, so they
-- are dropped and every ride is queued again. Re-fetching costs one Strava
-- request per ride. Segment details, profiles and PRs from segment detail are
-- untouched.

DROP TABLE IF EXISTS segment_efforts;

CREATE TABLE segment_efforts (
  athlete_id    INTEGER NOT NULL,
  activity_id   INTEGER NOT NULL,
  segment_id    INTEGER NOT NULL,
  start_date    INTEGER NOT NULL,     -- epoch seconds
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

UPDATE activities SET efforts_fetched = 0;
