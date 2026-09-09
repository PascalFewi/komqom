-- Migration 003 — Workstream C: personalised power model
--
--   cd worker
--   npx wrangler d1 execute komqom-segments --remote --file=migrations/003_power_model.sql
--
-- The `athletes` table already has cp / w_prime / p_max / model_source /
-- model_fitted_at / model_confidence from migration 001, so only the
-- per-activity MMP store is new.
--
-- Twelve numbers per activity, not the streams themselves: a three-hour ride is
-- ~10k samples, and once the mean-maximal curve is extracted the raw stream has
-- no further use.

CREATE TABLE IF NOT EXISTS activity_mmp (
  activity_id INTEGER PRIMARY KEY,
  athlete_id  INTEGER NOT NULL,
  start_date  INTEGER,
  mmp_json    TEXT,       -- { "5": 912.4, "60": 498.1, … } duration → watts
  computed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_mmp_athlete ON activity_mmp(athlete_id, start_date);
