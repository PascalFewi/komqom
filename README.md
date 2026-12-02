# KOM QOM

Your ridden Strava segments on an interactive map, sorted by a physics-based difficulty score so you can find the ones worth chasing.

Inspired by [stravanity](https://github.com/emilebres/stravanity) for understanding the Strava API request structure.

> [!NOTE]
> KOM QOM used to discover segments with Strava's `/segments/explore` endpoint. As of **2026-09-01** that endpoint requires the Extended Access Tier ([developer program update](https://communityhub.strava.com/insider-journal-9/an-update-to-our-developer-program-13428)), which this app does not have. Segment discovery now works the other way round: the app walks **your own activities** and collects the segments you have actually ridden.

---

## How segments get here

Strava's map-area search is gone, so the data flow is one direction, from your activity history into a cache:

```
GET /athlete/activities          →  activities        (which rides exist)
GET /activities/{id}             →  segment_efforts   (which segments you rode, and how fast)
    ?include_all_efforts=true
GET /segments/{id}               →  segments          (geometry, KOM/QOM, your PR)
```

Everything lands in D1 and is served back to the browser as one list. The map then filters client-side — a few hundred rows is nothing to filter locally, and it costs no API requests.

The sync runs every time the app is opened. It is incremental, so with nothing new it costs one activity-list request.

### Searching an area — our own "explore"

The `segments` table is shared: one row per segment, whoever rode it. Every user's sync therefore fills in the map for everyone else, and **In diesem Bereich suchen** on the map queries that table for segments in the current view that *you* have not ridden. They are drawn dashed and grey, tagged **Neu**, and get a difficulty score like any other segment; KOM-Nähe and the watt gap need a time of your own and stay empty.

Each segment stores its bounding box (`min_lat`, `max_lat`, `min_lng`, `max_lng`) and centre, computed from the polyline. A search is a box-overlap test on those four numbers, so a long segment is found even when both its ends lie outside the view.

The search never touches Strava, only D1. Four limits keep it cheap:

| Limit | Value |
|---|---|
| Trigger | a button press, never map movement |
| Area | at most 1.5° latitude × 3° longitude — otherwise "näher heranzoomen" |
| Results | 100 per search (200 max), most-starred first, flagged when cut off |
| Rate | 30 searches per athlete per 5 minutes, then `429` with `retryAfter` |

**Other athletes' efforts are never returned.** The search selects from `segments` only — segment facts, the same for everyone. Your own segments are excluded from it (the browser already has them, with your times), so the query has no reason to read anyone's efforts or PRs at all; its one use of `segment_efforts` is a `NOT EXISTS` pinned to the caller's id. [`explore.test.js`](worker/lib/explore.test.js) runs the real SQL with two athletes and asserts that every returned key is a column of `segments`.

What is shared is what Strava shows publicly anyway: that a segment exists, and its KOM/QOM time.

### The sync is stepped, on purpose

Strava's rate limits are per app, not per user, and a long ride history is thousands of requests. So the Worker does a **bounded batch per call** and reports what is left; the browser keeps calling until it is done.

| Phase | Endpoint | Work per call |
|---|---|---|
| `list` | `POST /api/sync/start` | up to 5 × 200 activities |
| `efforts` | `POST /api/sync/step` | 20 activities |
| `segments` | `POST /api/sync/step` | 20 segment details |
| `profiles` | `POST /api/sync/step` | 20 elevation streams |
| `streams` | `POST /api/sync/step` | 12 power streams (power-meter rides only) |

Phases run strictly in order — a segment has no detail until an effort reveals it, and no profile until it has detail. The later phases are optional: if Strava does not serve streams to this app's tier, those segments simply keep the average-grade formula and say so on the card.

Three properties make this safe to interrupt:

- **Queues, not cursors.** `activities.efforts_fetched` marks work as done only after it is written. Kill the tab mid-sync and the next one resumes at exactly the right row.
- **A reserve.** The Worker reads `X-RateLimit-Usage` from every Strava response and stops while ~10 requests are still left in the window, so opening a segment still works while a sync runs.
- **A 429 is not an error.** Whatever was already fetched is committed, and the response carries `retryAfter`. The UI waits and continues; only the daily limit pauses until you come back.

The incremental cursor is `athletes.last_activity_sync`, advanced only when a full listing pass completes — an interrupted pass repeats rather than leaving a hole.

---

## How difficulty is calculated

The goal is to answer: *how hard is it to match the current KOM/QOM on this segment?*

### Step 1 — Required power

Given the segment and a target time, how many watts does that time cost? Two models, and each card says which one it used — and, for the fallback, why (profile not loaded yet, not served by Strava, or rejected with the numbers that failed the check).

**Simulated (preferred).** With an elevation profile, the app assumes constant power `P` and integrates the equation of motion along the road, stepping by distance:

```
m · v · dv/ds = P·η/v − m·g·sin θ − m·g·Crr·cos θ − ½·ρ·CdA·v²
```

then solves for the `P` that reproduces the target time. That `P` *is* the required average power, by construction.

**Average grade (fallback, marked Ø).** The closed form at average speed and average grade:

```
P = (P_gravity + P_rolling + P_aero) / η
```

The fallback has two systematic errors, both pointing the same way:

- **Descents give energy back.** A −5 % kilometre cancels a +5 % kilometre in the formula. A rider cannot recover that energy — they coast, and real power is clipped at zero.
- **Drag is cubic in speed**, and `mean(v³) > mean(v)³` whenever speed varies, so averaging first always understates it.

On rolling terrain the two disagree by 20 % or more; on a constant-grade climb they agree to within 2 %, which is what [`powerModel.test.js`](src/lib/powerModel.test.js) asserts.

Constants vary by bike profile:

| Profile | CdA | Bike mass | Crr (paved / unpaved) |
|---|---|---|---|
| Road | 0.32 | 8 kg | 0.004 / 0.004 |
| MTB | 0.40 | 12 kg | 0.008 / 0.012 |

The elevation profile comes from the segment's `distance` and `altitude` streams: smoothed with a local linear fit over ~40 m (raw barometric altitude is jittery enough that point-to-point grade is mostly noise), resampled to 10 m steps, then checked against the segment's own `total_elevation_gain`. If they disagree by more than 15 %, the profile is rejected and that segment falls back to the formula — bad data is worse than none when the whole point is to be more accurate.

### Step 2 — Normalise against a power curve

Raw watts aren't comparable across durations. A 10-second sprint and a 60-minute climb can't be ranked on watts alone. Both are normalised with **Coggan's 3-parameter critical-power model**:

```
P(t) = CP + (W' · (Pmax − CP)) / (W' + (Pmax − CP) · t)
```

| Mode | Curve | A score of 100 means |
|---|---|---|
| **Referenz** | fixed "Good" athlete: `Pmax 21.8`, `CP 4.77 W/kg`, `W' 280 J/kg` | as hard as a good rider's limit |
| **Ich** | your own curve, fitted to your data | exactly at *your* limit |

### Step 3 — Difficulty score

```
score = (required W/kg / curve(t)) × 100
```

| Score | Label |
|---|---|
| > 130 | Extrem |
| 110–130 | Sehr schwer |
| 90–110 | Schwer |
| 70–90 | Moderat |
| 50–70 | Machbar |
| < 50 | Einfach |

---

## Your own power curve

"Ich" mode replaces the reference athlete with a curve fitted to your own mean-maximal power. Three sources, best first:

1. **Measured** — the `watts` stream of every ride with `device_watts = true` in the last 90 days. The Worker reduces each ride to twelve numbers (best average over 5 s … 60 min), so the streams themselves never reach the browser.
2. **Estimated** — the physics model run *backwards* over your own efforts. Only where gravity dominates and nothing else explains the time: solo rides, grade ≥ 3 %, no stops, and only on segments that have an elevation profile.
3. **FTP** — Strava's FTP field as `CP ≈ 0.95 × FTP`, with the reference W' and Pmax scaled by your CP ratio. Marked low confidence.

Fitting is Nelder–Mead over three parameters, minimising **relative** error so a 1200 W sprint point doesn't drown out a 250 W hour point.

### Confidence

A fit will always report a Pmax — even for someone who never sprints. So each parameter is checked against the region of the curve that actually determines it:

| Parameter | Determined by |
|---|---|
| Pmax | 1–20 s |
| W' | 45 s – 6 min |
| CP | 10–90 min |

Each region is judged by refitting on the *other* regions and asking whether your best effort in this one lives up to the result. More than 15 % below it means you never went all-out at that duration, so the parameter is marked low confidence and replaced by the reference value scaled to your CP. The settings panel shows all three, and which ride produced each point.

---

## Ranking

Three modes, in the toolbar above the cards. Both numbers appear on every card regardless of which one is sorting.

| Mode | Shows | Metric | Order |
|---|---|---|---|
| **Machbarkeit** | segments in the map view | difficulty score | ascending — most beatable first |
| **KOM-Nähe** | segments in the map view | `t_KOM / t_PB × 100` (100 = you hold it) | descending — closest first |
| **Meine KOMs** | every segment you hold, anywhere | difficulty score | descending — hardest crown first |

"Hold" means your best time equals or beats the stored KOM/QOM time. That time is as old as the segment's last refresh (shown on the card), so a crown may have been taken since.

A range slider filters on the active metric, and the map draws exactly what the list shows. Segments you have never timed can't be placed on the proximity scale, so they sort last and are greyed out rather than pretending to be comparable.

Where both times can be simulated, the card also shows the **watt gap** — `requiredPower(t_KOM) − requiredPower(t_PB)` in W/kg, i.e. "you need +0.4 W/kg for this KOM". It falls out for free, since both simulations already run.

---

## Setup

### 1. Strava API app

Create an app at [strava.com/settings/api](https://www.strava.com/settings/api). Set the **Authorization Callback Domain** to your production domain (or `localhost` for local dev). Note your **Client ID** and **Client Secret**.

The app requests these scopes:

| Scope | Needed for |
|---|---|
| `read` | basic profile |
| `profile:read_all` | weight, sex, FTP — these feed the power model |
| `activity:read_all` | your activities and their segment efforts — this *is* segment discovery |

> Anyone who authorised before the scopes changed only granted `read`. Their token cannot list activities, so they have to disconnect and reconnect once.

### 2. Cloudflare Worker + D1

The Worker handles OAuth token exchange, the activity sync, and the D1 cache.

```bash
cd worker

npm install -g wrangler
npx wrangler login

# Create the D1 database
npx wrangler d1 create segments
# → copy the database_id into worker/wrangler.toml

# Fresh database: create every table
npx wrangler d1 execute segments --remote --file=schema.sql

# Existing database: apply the additive migrations instead (keeps cached segments)
npx wrangler d1 execute segments --remote --file=migrations/001_activity_sync.sql
npx wrangler d1 execute segments --remote --file=migrations/002_segment_profiles.sql
npx wrangler d1 execute segments --remote --file=migrations/003_power_model.sql
npx wrangler d1 execute segments --remote --file=migrations/004_explore.sql
npx wrangler d1 execute segments --remote --file=migrations/005_effort_key.sql   # drops stored efforts and re-queues every ride

# Set secrets
npx wrangler secret put STRAVA_CLIENT_ID
npx wrangler secret put STRAVA_CLIENT_SECRET

# Deploy
npx wrangler deploy
```

The migrations add columns with `ALTER TABLE`, which SQLite cannot make idempotent — running one twice reports `duplicate column name`. That error is harmless and means the column is already there.

Configure `worker/wrangler.toml` with your domain in the `routes` array. `routes` must appear **before** the first `[[table]]` header, or TOML reads it as a field of that table and the routes are silently ignored.

### 3. Frontend

```bash
cp .env.example .env
# Set VITE_STRAVA_CLIENT_ID, and VITE_AUTH_WORKER_URL if you want `npm run dev`
# to reach the deployed Worker (it proxies /api, /exchange and /refresh-token
# so the browser stays same-origin and the Worker needs no CORS headers).

npm install
npm run dev
npm test        # unit tests (Vitest)
```

---

## API surface

| Endpoint | Purpose |
|---|---|
| `POST /exchange`, `POST /refresh-token` | OAuth |
| `GET /api/athlete` | stored profile + sync progress |
| `POST /api/sync/start` | list activities (one page batch per call) |
| `POST /api/sync/step` | drain the efforts, detail, profile and stream queues |
| `GET /api/model` | your MMP curve and the stored fit |
| `PUT /api/model` | store a model fitted in the browser |
| `GET /api/efforts` | efforts usable as power estimates |
| `GET /api/segments` | every segment you have ridden, with KOM/QOM and your PB |
| `GET /api/explore?bounds=s,w,n,e` | segments in a map area you have *not* ridden — segment facts only |
| `GET /api/ridden-segments` | lean table of every segment you have ridden, including those still waiting for details — the **Segmente** page |
| `GET /api/activities` | your rides with effort and segment counts, plus the queue sizes — the **Sync** page |
| `GET /api/activities/:id/efforts` | your own efforts on one ride; empty for a ride that is not yours |
| `GET /api/segments/:id` | cache-first detail lookup |
| `POST /api/segments/:id/refresh` | force re-fetch (KOMs change; geometry doesn't) |

Your access token is forwarded to Strava and never stored. Only a SHA-256 hash of it is kept, as the key of a token → athlete lookup that saves one `/athlete` request per sync step.

---

## Project structure

```
├── src/
│   ├── components/       # MapView, SegmentPanel, SegmentCard, TopBar, …
│   ├── hooks/            # useAuth, useSegments, useSync, useAthleteModel,
│   │                     #   useRankedSegments
│   └── lib/              # api.js (Worker client) + pure models:
│                         #   powerModel.js      simulation + root finding
│                         #   segmentProfile.js  streams -> { ds, grade }
│                         #   segmentDifficulty  required power -> score
│                         #   segmentMetrics.js  ranking + watt gap
│                         #   geoBounds.js       bounding boxes + search limits
│                         #   mmp.js, cpFit.js   the personal power curve
│                         #   estimatedPower.js  power without a power meter
│
└── worker/
    ├── worker.js         # Cloudflare Worker: router
    ├── lib/
    │   ├── strava.js     #   Strava client + rate-limit budget
    │   ├── db.js         #   every SQL statement
    │   └── sync.js       #   the three sync phases
    ├── schema.sql        # full schema for a fresh D1 database
    ├── migrations/       # additive migrations for an existing one
    └── wrangler.toml     # deployment config (routes, D1 binding)
```

### D1 tables

| Table | Holds |
|---|---|
| `segments` | shared: geometry, bounding box, KOM/QOM, surface. One row per segment, whoever rode it |
| `athletes` | profile, sync cursor, and (later) the fitted power model |
| `activities` | ride summaries + the `efforts_fetched` / `streams_fetched` work queues |
| `segment_efforts` | your times on each segment |
| `activity_mmp` | mean-maximal power per ride — twelve numbers, not the stream |
| `athlete_segments` | per-athlete facts about a shared segment — chiefly `pr_elapsed_time` |
| `token_athletes` | hashed access token → athlete id |

Your best time on a segment is the better of two sources: the fastest synced effort, and `athlete_segment_stats.pr_elapsed_time` from the segment detail — the latter also covers efforts from before the synced window.
