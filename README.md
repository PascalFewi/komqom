# KOM QOM

Which Strava KOMs/QOMs could you actually take? KOM QOM collects every segment you have ridden, works out how much power each KOM/QOM time really took, and ranks the segments by how beatable they are. It shows them on a map, in a sortable table, and next to your own best times.

> [!NOTE]
> KOM QOM started as a map search over Strava's `/segments/explore`. Since 2026-09-01 that endpoint is limited to Strava's Extended Access tier, so the app now builds its segment list from your own rides instead.

---

## What you get

- **Karte**: your ridden segments on a map, with a ranked list underneath. **In diesem Bereich suchen** adds segments in the current view that other users of the same installation have ridden and you have not.
- **Segmente**: every segment you have ever ridden as a table, in four views: easiest to take, closest to the KOM/QOM, most ridden, and **Favoriten**. Favoriten are your starred segments from Strava, including ones you have never ridden; those get a difficulty score but no time of your own.
- **Road / MTB**: Road shows the segments you rode on a road bike, MTB shows all. The bike comes from the gear attached to each ride in Strava; a bike Strava classifies wrongly can be switched in the settings.
- **Sync**: which rides have been processed and which segment efforts came out of each one.

Three rankings:

| Mode | Order |
|---|---|
| **Machbarkeit** | easiest KOM/QOM first, by the difficulty score below |
| **KOM-Nähe** | where your best time is closest to the KOM/QOM: `t_KOM / t_PB × 100`, 100 = you hold it |
| **Meine KOMs** | the segments where your best time beats the stored KOM/QOM, hardest first |

---

## How "easy to beat" is calculated

The question: *how much power does it take to ride this segment in the KOM/QOM time, and how does that compare to what a rider can sustain for that long?*

### 1. The power the KOM/QOM time required

With an elevation profile, the app replays the segment. It assumes constant power `P`, integrates the equation of motion along the road in 10 m steps, and searches for the `P` that reproduces the KOM/QOM time:

```
m · v · dv/ds = P·η/v − m·g·sin θ − m·g·Crr·cos θ − ½·ρ·CdA·v²
```

This replaces an earlier shortcut, which plugged the *average* grade and *average* speed into the same forces. That shortcut is systematically wrong on anything but a steady climb:

- **Descents don't pay you back.** On average grade, a −5 % kilometre cancels a +5 % one. A rider can't store that energy; they coast. In the simulation nobody pedals above 55 km/h, and speed is capped at 60 km/h as a stand-in for braking. A KOM/QOM averaging more than that is treated as not physically explainable and gets no score.
- **Air drag grows with the cube of speed.** Averaging speed first always underestimates it.

On rolling terrain the two disagree by 20 % or more. On a constant climb they agree within 2 %, which [`powerModel.test.js`](src/lib/powerModel.test.js) checks.

The elevation profile comes from Strava's altitude stream for the segment. It is smoothed over about 40 m, because raw barometric altitude is too jittery for point-to-point grade. It is then checked against the segment's own elevation gain and rejected if the two differ by more than 15 %. Without a usable profile, a steady climb (average grade of 3 % or more) falls back to the average-grade formula, marked **Ø** on the card with the reason. Flat, rolling and descending segments get no score until their profile arrives, because there the formula is systematically wrong.

Physics constants:

| | CdA | Bike | Crr paved / unpaved |
|---|---|---|---|
| Road | 0.32 | 8 kg | 0.004 / 0.004 |
| MTB | 0.40 | 12 kg | 0.008 / 0.012 |

Air density is 1.2 kg/m³, drivetrain efficiency 98 %, and rider mass is the weight set in the app.

### 2. Compared against a power curve

400 W for 20 seconds is easy and 400 W for 20 minutes is not, so the required power is divided by what a rider can hold *for that duration*. That curve is the 3-parameter critical-power model:

```
P(t) = CP + W'·(Pmax − CP) / (W' + (Pmax − CP)·t)
```

Two curves are available:

- **Referenz**: a fixed good amateur with `CP 4.77 W/kg`, `W' 280 J/kg` and `Pmax 21.8 W/kg`.
- **Ich**: your own curve, fitted from your data. The best source is power-meter rides from the last 90 days. Without a power meter, the model is run backwards over your own hard, solo climbs to estimate the power. As a last resort it uses Strava's FTP field. Each parameter is marked low confidence when your data never tested that part of the curve, for example Pmax for someone who never sprints.

### 3. The score

```
score = required W/kg ÷ curve(KOM time) × 100
```

100 means the KOM/QOM sits exactly at the chosen curve's limit.

| Score | Label |
|---|---|
| < 50 | Einfach |
| 50–70 | Machbar |
| 70–90 | Moderat |
| 90–110 | Schwer |
| 110–130 | Sehr schwer |
| 130–150 | Extrem |
| ≥ 150 | flagged as suspicious: usually a tailwind, a group ride or a bad GPS track rather than a superhuman effort |

Where both your best time and the KOM/QOM time can be simulated, the card also shows the gap in W/kg: "+0.4 W/kg for this KOM".

---

## Running it yourself

You need a Strava API app, a Cloudflare account, and a domain on Cloudflare. The frontend (Cloudflare Pages) and the Worker must share that domain, because the app calls `/api/...` on its own origin.

### 1. Strava API app

Create an app at [strava.com/settings/api](https://www.strava.com/settings/api), set the **Authorization Callback Domain** to your domain (or `localhost` for local development), and note the Client ID and Client Secret.

The app asks for `read`, `profile:read_all` (weight, sex and FTP for the power model) and `activity:read_all` (your rides and their segment efforts, which is where the segments come from).

### 2. Worker and database

In [`worker/wrangler.toml`](worker/wrangler.toml), replace the three `komqom.app` routes with your domain. Keep `routes` above the `[[d1_databases]]` header, or TOML silently ignores it.

```bash
cd worker
npx wrangler login

npx wrangler d1 create segments
# copy the printed database_id into worker/wrangler.toml

npx wrangler d1 execute segments --remote --file=schema.sql

npx wrangler secret put STRAVA_CLIENT_ID
npx wrangler secret put STRAVA_CLIENT_SECRET

npx wrangler deploy
```

`schema.sql` creates a fresh database. The files in `worker/migrations/` only upgrade an existing one.

### 3. Frontend

```bash
cp .env.example .env
# VITE_STRAVA_CLIENT_ID   your Strava Client ID
# VITE_AUTH_WORKER_URL    your domain; `npm run dev` proxies /api to it
# VITE_CARTO_KEY          optional, see below

npm install
npm test
npm run build
npx wrangler pages deploy dist
```

For local development, `npm run dev` serves on port 3000 and talks to the deployed Worker.

**Map tiles:** without `VITE_CARTO_KEY` the map uses OpenStreetMap's standard tiles. CARTO's lighter basemap has required a key since 2026-12-01; it is free for small sites at [carto.com/basemaps/apikey](https://carto.com/basemaps/apikey).

### What to expect from Strava's rate limits

Strava's limits apply to your whole API app, not to each user: by default 100 requests per 15 minutes and 1,000 per day. A first sync costs one request per ride, one per segment found and one per elevation profile, so a year of riding easily takes a few thousand requests. That first sync therefore runs over several 15-minute windows and, for a long history, several days. It stops when the limit is reached and resumes where it stopped the next time the app is opened. After that, opening the app costs about one request unless there are new rides.

### Privacy

Each user's rides and times are stored in D1 and only ever returned to that user. The `segments` table is shared between users of one installation, but it holds only what Strava shows publicly anyway: the route and the KOM/QOM time. The area search reads from that table alone. Access tokens are passed through to Strava and never stored, only a hash of them.
