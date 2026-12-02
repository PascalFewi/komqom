import { useState, useCallback, useRef, useEffect } from 'react';
import { syncStart, syncStep, getAthleteProfile } from '../lib/api.js';

/**
 * Drives the activity sync.
 *
 * The Worker does a bounded amount of work per call and reports what is left,
 * so the client's job is simply to keep calling until `done` — and to wait out
 * a rate limit rather than failing. A first sync of a long history genuinely
 * takes several 15-minute windows; the status text says so instead of pretending
 * the app is broken.
 *
 *   list     → /api/sync/start   one batch of activity pages per call
 *   efforts  → /api/sync/step    segment efforts, ~20 activities per call
 *   segments → /api/sync/step    details for newly seen segments
 *   profiles → /api/sync/step    elevation streams for the power simulation
 *   streams  → /api/sync/step    watts streams, for the personalised model
 */

// Longer than this and we stop rather than leave a timer running for hours —
// a wait that long is the daily limit, not the 15-minute one.
const MAX_AUTO_WAIT_SECONDS = 20 * 60;

const PHASE_LABELS = {
  list: 'Aktivitäten werden gelesen',
  efforts: 'Segment-Zeiten werden geladen',
  segments: 'Segment-Details werden geladen',
  profiles: 'Höhenprofile werden geladen',
  streams: 'Leistungsdaten werden geladen',
};

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Sync cancelled', 'AbortError'));
    }, { once: true });
  });
}

/**
 * A failure the user can report: what failed and what the server said.
 *
 * "Sync fehlgeschlagen" on its own is undiagnosable — the same words covered a
 * Strava refusal, a Worker crash and a stalled queue. The detail is short, but
 * it is the difference between a bug report and a shrug.
 */
export function describeSyncError(err) {
  if (!err) return '';
  if (err.status) {
    const origin = err.code === 'strava_error' ? 'Strava' : 'Server';
    const text = err.message && !/^Worker error/.test(err.message) ? `: ${err.message}` : '';
    return `${origin} ${err.status}${text}`;
  }
  return err.message || String(err);
}

/** Length of the queue the step just worked on (falls back to the total). */
export function phaseQueue(result) {
  const own = result.counts?.[`${result.phase}_pending`];
  return typeof own === 'number' ? own : result.remaining;
}

/** Worth retrying with less work per call: the Worker itself fell over. */
function isServerFailure(err) {
  return !err.status || err.status >= 500;
}

// Activities per step. A full ride with every effort is a large document, and
// a Worker has a hard CPU budget per call — so when a step dies on the server
// side, the same step is retried with a quarter of the work before giving up.
const STEP_LIMITS = [20, 5, 1];

function resumeTimeString(seconds) {
  return new Date(Date.now() + seconds * 1000)
    .toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * @param {() => Promise<string|null>} getValidToken
 * @param {{ onSegmentsChanged?: () => void }} [options]
 */
export function useSync(getValidToken, { onSegmentsChanged } = {}) {
  // 'idle' | 'syncing' | 'waiting' | 'paused' | 'done' | 'error'
  const [status, setStatus] = useState('idle');
  const [phase, setPhase] = useState(null);
  const [counts, setCounts] = useState(null);
  const [message, setMessage] = useState(null);

  const abortRef = useRef(null);
  const runningRef = useRef(false);

  // Latest callback without making `start` change identity on every render.
  const changedRef = useRef(onSegmentsChanged);
  changedRef.current = onSegmentsChanged;

  useEffect(() => () => abortRef.current?.abort(), []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    runningRef.current = false;
    setStatus('idle');
    setPhase(null);
    setMessage(null);
  }, []);

  const start = useCallback(async () => {
    if (runningRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;
    runningRef.current = true;

    setStatus('syncing');
    setMessage(null);

    /**
     * Wait out a rate limit and report when work resumes.
     * @returns {Promise<boolean>} false if the wait is too long to sit through
     */
    const waitOut = async (retryAfter) => {
      const seconds = retryAfter || 60;
      if (seconds > MAX_AUTO_WAIT_SECONDS) {
        setStatus('paused');
        setMessage(
          'Tägliches Strava-Limit erreicht. Der Sync läuft weiter, sobald das Limit ' +
          'zurückgesetzt ist (Mitternacht UTC).',
        );
        return false;
      }
      setStatus('waiting');
      setMessage(`API-Limit erreicht — weiter um ${resumeTimeString(seconds)}`);
      await sleep(seconds * 1000, controller.signal);
      setStatus('syncing');
      setMessage(null);
      return true;
    };

    /**
     * The Worker reports a rate limit in the response body when it happened
     * mid-batch, but a call that is refused outright (identifying the athlete,
     * for instance) still surfaces as a 429. Normalise both into one shape.
     */
    const attempt = async (call) => {
      try {
        return await call();
      } catch (err) {
        if (err.status === 429) {
          return { rateLimited: true, retryAfter: err.retryAfter, done: false, processed: 0 };
        }
        throw err;
      }
    };

    try {
      const token = await getValidToken();
      if (!token) throw new Error('Not authenticated');

      // ── Phase 1: list activities ────────────────────────────────────
      setPhase('list');
      let page = 1;
      let after = 0;

      for (;;) {
        if (controller.signal.aborted) return;

        const result = await attempt(() => syncStart(token, { page, after }));
        if (result.counts) setCounts(result.counts);
        if (result.after != null) after = result.after;

        if (result.rateLimited) {
          if (!(await waitOut(result.retryAfter))) return;
          continue;  // same page — the pass is resumed, not restarted
        }
        if (result.done) break;

        // The same guard as below: a call that neither finished nor advanced
        // would otherwise spin. Only a rate limit is allowed to stand still,
        // and that path already continued above.
        const next = result.nextPage ?? page;
        if (next <= page) {
          throw new Error(`Sync stalled while listing activities at page ${page}`);
        }
        page = next;
      }

      // ── Phases 2 and 3: efforts, then segment details ───────────────
      let sawSegments = false;
      // Last seen queue length per phase. Profiles and details alternate step
      // by step, so each phase is compared with its own previous turn.
      const lastQueue = {};
      let limitIndex = 0;

      for (;;) {
        if (controller.signal.aborted) return;

        let result;
        try {
          result = await attempt(() => syncStep(token, { limit: STEP_LIMITS[limitIndex] }));
        } catch (err) {
          if (isServerFailure(err) && limitIndex < STEP_LIMITS.length - 1) {
            limitIndex++;
            console.warn(`Sync step failed (${describeSyncError(err)}) — retrying with ` +
              `${STEP_LIMITS[limitIndex]} per step`);
            continue;
          }
          throw err;
        }

        if (result.counts) setCounts(result.counts);
        if (result.phase) setPhase(result.phase);

        if (result.rateLimited) {
          if (!(await waitOut(result.retryAfter))) return;
          continue;
        }

        // Let the map fill in as work lands rather than only at the end. Both
        // phases change what is shown: details add the segment, profiles change
        // its score.
        if ((result.phase === 'segments' || result.phase === 'profiles') && result.processed > 0) {
          sawSegments = true;
          changedRef.current?.();
        }

        if (result.done) break;

        // Progress is "the queue got shorter", not "something was fetched": a
        // batch of segments Strava refuses to serve counts as progress too.
        // Without this check a stuck queue becomes a tight request loop.
        //
        // It is measured on the running phase's own queue. The total is no use:
        // every ride processed in the efforts phase reveals dozens of segments,
        // so the total grows while the sync is doing exactly what it should.
        const own = phaseQueue(result);
        if (lastQueue[result.phase] != null && own >= lastQueue[result.phase]
            && !(result.processed > 0)) {
          throw new Error(`Sync stalled in phase ${result.phase} at ${own} remaining`);
        }
        lastQueue[result.phase] = own;
      }

      setPhase(null);
      setStatus('done');
      if (!sawSegments) changedRef.current?.();
    } catch (err) {
      if (err.name === 'AbortError') return;

      console.error('Sync error:', err);
      setStatus('error');
      if (err.status === 403 && err.code === 'scope_required') {
        setMessage('Strava-Berechtigungen fehlen. Bitte abmelden und neu verbinden.');
      } else if (err.status === 401) {
        setMessage('Sitzung abgelaufen. Bitte neu verbinden.');
      } else {
        setMessage(`Sync fehlgeschlagen (${describeSyncError(err)}). Später erneut versuchen.`);
      }
    } finally {
      runningRef.current = false;
    }
  }, [getValidToken]);

  /** Load stored progress so the UI knows whether a sync is worth offering. */
  const refreshStatus = useCallback(async () => {
    const token = await getValidToken();
    if (!token) return null;
    try {
      const profile = await getAthleteProfile(token);
      setCounts(profile.counts);
      return profile;
    } catch (err) {
      console.warn('Could not read sync status:', err);
      return null;
    }
  }, [getValidToken]);

  const total = counts?.activities ?? 0;
  const doneCount = Math.max(0, total - (counts?.efforts_pending ?? 0));

  return {
    status,
    phase,
    counts,
    message,
    start,
    cancel,
    refreshStatus,
    isSyncing: status === 'syncing' || status === 'waiting',
    progress: {
      total,
      done: doneCount,
      segments: counts?.segments ?? 0,
      segmentsPending: counts?.segments_pending ?? 0,
      label: phase ? PHASE_LABELS[phase] : null,
    },
  };
}
