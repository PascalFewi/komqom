-- Migration 002 — Workstream B: elevation profiles for the power simulation
--
--   cd worker
--   npx wrangler d1 execute komqom-segments --remote --file=migrations/002_segment_profiles.sql
--
-- Additive only. As in migration 001, re-running reports "duplicate column
-- name" for the ALTERs — harmless, it means the column is already there.
--
-- Only the profile is stored, not a required-power figure: required power
-- depends on the rider's mass, and `segments` is shared between athletes.
-- The simulation therefore runs on the client, where the athlete's own weight
-- is known. See src/lib/segmentDifficulty.js.

ALTER TABLE segments ADD COLUMN profile_json TEXT;         -- {v,ds,lastDs,grades[]}
ALTER TABLE segments ADD COLUMN profile_fetched_at INTEGER;
ALTER TABLE segments ADD COLUMN profile_status TEXT;       -- 'ok' | 'unavailable' | why it was rejected
