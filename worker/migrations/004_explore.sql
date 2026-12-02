-- Migration 004 — our own "explore": search the shared segments table by area
--
--   cd worker
--   npx wrangler d1 execute segments --remote --file=migrations/004_explore.sql
--
-- Each segment gets a bounding box (southern-, northern-, western- and
-- easternmost point) and its centre. A map search is then a box-overlap test on
-- four indexed numbers instead of decoding polylines.
--
-- The box is computed from the polyline, which SQL cannot decode. So this file
-- only adds the columns; the Worker fills them in:
--   - for new and refreshed segments, when the detail is stored
--   - for rows that already exist, lazily on the first searches (a few hundred
--     per call, see backfillSegmentBounds in lib/db.js)
--
-- The two athlete columns are the per-athlete search throttle.

ALTER TABLE segments ADD COLUMN min_lat    REAL;
ALTER TABLE segments ADD COLUMN max_lat    REAL;
ALTER TABLE segments ADD COLUMN min_lng    REAL;
ALTER TABLE segments ADD COLUMN max_lng    REAL;
ALTER TABLE segments ADD COLUMN center_lat REAL;
ALTER TABLE segments ADD COLUMN center_lng REAL;

CREATE INDEX IF NOT EXISTS idx_segments_bbox ON segments(min_lat, max_lat, min_lng, max_lng);

ALTER TABLE athletes ADD COLUMN explore_window_start INTEGER;
ALTER TABLE athletes ADD COLUMN explore_count        INTEGER;
