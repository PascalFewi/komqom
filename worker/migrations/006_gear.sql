-- 006: which bike each ride was on — the basis of the Road/MTB filter.
--
-- Strava has no surface on segments, so "Road" now means: segments ridden on
-- a road bike. Every activity carries the bike it was ridden on (gear_id),
-- and GET /gear/{id} says what kind of bike that is (frame_type).
--
-- The stored rides were listed before gear_id was kept, so the listing cursor
-- is reset: the next sync lists all rides once more to pick it up. That costs
-- one Strava request per 200 rides; efforts already fetched are kept.

ALTER TABLE activities ADD COLUMN gear_id TEXT;

CREATE TABLE IF NOT EXISTS athlete_gear (
  id          TEXT PRIMARY KEY,     -- Strava gear id, e.g. "b1234567"
  athlete_id  INTEGER NOT NULL,
  name        TEXT,
  frame_type  INTEGER,              -- Strava: 1 MTB, 2 cross, 3 road, 4 time trial, 5 gravel
  is_road     INTEGER,              -- the athlete's own override; NULL = go by frame_type
  fetched_at  INTEGER               -- NULL = GET /gear/{id} still to do
);

CREATE INDEX IF NOT EXISTS idx_gear_athlete ON athlete_gear(athlete_id);

-- Favourites (starred segments) are imported from GET /segments/starred,
-- including ones never ridden. Refreshed at most every few hours.
ALTER TABLE athletes ADD COLUMN starred_synced_at INTEGER;

UPDATE athletes SET last_activity_sync = NULL;
