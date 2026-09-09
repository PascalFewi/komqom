import { useState, useCallback, useRef } from 'react';
import { getModel, saveModel, getEstimationEfforts } from '../lib/api.js';
import { buildAthleteModel, modelFromFtp } from '../lib/cpFit.js';
import { estimatedMmpCurve } from '../lib/estimatedPower.js';

/**
 * The athlete's own critical-power model.
 *
 * Three sources, best first:
 *   1. measured   — a real power meter, via activity streams (Worker-side MMP)
 *   2. estimated  — the physics model run backwards over their own climbs
 *   3. ftp        — Strava's FTP field, with reference-shaped W' and Pmax
 *
 * The fit itself runs here rather than in the Worker: assessing confidence
 * means fitting four times over, which is nothing in a browser but awkward
 * inside a Worker's CPU limit. The result is persisted so a reload does not
 * have to redo it.
 */

const MIN_POINTS_FOR_FIT = 3;

/** A stored model row → the shape the difficulty score takes (per kilogram). */
function fromStored(stored) {
  if (!stored?.cp) return null;
  return {
    perKg: { cp: stored.cp, wPrime: stored.wPrime, pMax: stored.pMax },
    confidence: stored.confidence || {},
    source: stored.source || 'measured',
    fittedAt: stored.fittedAt,
    points: null,
    mmp: [],
  };
}

export function useAthleteModel(getValidToken) {
  // 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
  const [status, setStatus] = useState('idle');
  const [result, setResult] = useState(null);
  const [detail, setDetail] = useState(null);
  const runningRef = useRef(false);

  /**
   * Load or rebuild the model.
   *
   * @param {object} options
   * @param {number} options.riderMass
   * @param {string} options.bikeProfile
   * @param {object} options.segments     the loaded segment map, for the estimated path
   * @param {boolean} [options.refit]     ignore the stored model and fit again
   */
  const load = useCallback(async ({ riderMass, bikeProfile = 'road', segments = {}, refit = false }) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setStatus('loading');

    try {
      const token = await getValidToken();
      if (!token) throw new Error('Not authenticated');

      const data = await getModel(token);
      setDetail({
        windowDays: data.windowDays,
        activities: data.activities,
        streamsPending: data.streamsPending,
        measuredPoints: data.mmp?.length ?? 0,
      });

      // A stored fit is reused unless the caller explicitly asks for a new one,
      // or the athlete's weight has changed enough to matter.
      if (!refit && data.stored) {
        // Keep the measured curve alongside it: the settings panel lists which
        // ride produced each point, which is the first thing to check when a
        // number looks wrong.
        setResult({ ...fromStored(data.stored), mmp: data.mmp || [] });
        setStatus('ready');
        return;
      }

      const mass = riderMass || data.athlete?.weight;
      if (!(mass > 0)) {
        setStatus('unavailable');
        setResult(null);
        return;
      }

      // ── 1. Measured ──────────────────────────────────────────────
      let built = null;
      let curve = data.mmp || [];

      if (curve.length >= MIN_POINTS_FOR_FIT) {
        built = buildAthleteModel(curve, { mass, source: 'measured' });
      }

      // ── 2. Estimated from the athlete's own climbs ───────────────
      if (!built) {
        const { efforts } = await getEstimationEfforts(token, { window: data.windowDays });
        curve = estimatedMmpCurve(efforts, segments, { riderMass: mass, bikeProfile });

        if (curve.length >= MIN_POINTS_FOR_FIT) {
          built = buildAthleteModel(curve, { mass, source: 'estimated' });
        }
      }

      // ── 3. Strava's FTP field ────────────────────────────────────
      if (!built && data.athlete?.ftp) {
        built = modelFromFtp(data.athlete.ftp, mass);
        curve = [];
      }

      if (!built) {
        setStatus('unavailable');
        setResult(null);
        return;
      }

      const next = { ...built, mmp: curve };
      setResult(next);
      setStatus('ready');

      // Persist per kilogram, matching how the reference model is expressed.
      try {
        await saveModel(token, {
          cp: next.perKg.cp,
          wPrime: next.perKg.wPrime,
          pMax: next.perKg.pMax,
          source: next.source,
          confidence: next.confidence,
        });
      } catch (err) {
        // A model we could not store is still a model we can use right now.
        console.warn('Could not persist the fitted model:', err);
      }
    } catch (err) {
      console.error('Model error:', err);
      setStatus('error');
    } finally {
      runningRef.current = false;
    }
  }, [getValidToken]);

  return {
    status,
    /** { cp, wPrime, pMax } in W/kg and J/kg, or null. */
    model: result?.perKg ?? null,
    confidence: result?.confidence ?? null,
    source: result?.source ?? null,
    mmp: result?.mmp ?? [],
    detail,
    load,
    isReady: status === 'ready' && !!result?.perKg,
  };
}
