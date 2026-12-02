// The Strava API base URL lives in worker/lib/strava.js and only there: the
// browser no longer calls Strava directly, so there is one value to change when
// Strava's new host https://api-v3.strava.com goes live on 2027-01-04.
//
// Our Worker is routed on the app's own domain, so API paths are relative.
// `npm run dev` proxies them to VITE_AUTH_WORKER_URL instead (vite.config.js),
// which keeps the browser same-origin and avoids needing CORS on the Worker.
export const API_BASE = '';

// OAuth config — client_id from env for self-hosted copies, falling back to
// komqom.app's own app id; the secret stays on the worker.
export const STRAVA_CLIENT_ID = import.meta.env?.VITE_STRAVA_CLIENT_ID?.trim() || 202156;

// OAuth redirect: back to the app root
export const REDIRECT_URI = `${window.location.origin}/`;

/**
 * Scopes we ask for:
 *   read              basic profile
 *   profile:read_all  weight, sex, FTP — feed the power model
 *   activity:read_all private rides and their segment efforts — segment discovery
 *
 * Anyone who authorised before this changed only granted `read`; their token
 * cannot list activities and they have to reconnect once.
 */
export const STRAVA_SCOPE = 'read,profile:read_all,activity:read_all';

// Map defaults
export const DEFAULT_CENTER = [47.37, 8.54]; // Zürich
export const DEFAULT_ZOOM = 13;

// Tile layer — a light basemap under the dark UI chrome. Light tiles make the
// terrain and street names legible; the panel and cards stay dark, so they read
// as a layer above the map rather than part of it.
//
// CARTO Positron is the intended look, but since 2026-12-01 CARTO serves an
// "API KEY REQUIRED" watermark to requests without a key
// (https://carto.com/basemaps/apikey — free for small sites, by e-mail). So:
//   VITE_CARTO_KEY set   → CARTO Positron, key appended as ?key=
//   not set              → OpenStreetMap's standard tiles, which need no key
// The key ends up in the browser bundle like any map key; restrict it in
// CARTO's dashboard rather than treating it as a secret.
const CARTO_KEY = import.meta.env?.VITE_CARTO_KEY?.trim();

export const TILE_URL = CARTO_KEY
  ? `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(CARTO_KEY)}`
  : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

export const TILE_ATTRIBUTION = CARTO_KEY
  ? '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/">CARTO</a>'
  : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// Segment colours, tuned for the light basemap.
// Strava orange stays — it is the brand colour and holds up on Positron's pale
// ground — but the active colour is a deeper blue than the dark theme used,
// because #3B82F6 is a mid-tone that goes muddy against light grey.
export const COLOR_DEFAULT = '#FC5200';
export const COLOR_ACTIVE = '#1D4ED8';

// Segments found by an area search that the athlete has not ridden: a muted
// slate, dashed, so "mine" and "new to me" are told apart without a legend.
export const COLOR_EXPLORED = '#475569';
export const EXPLORED_DASH = '6 6';

// Marker outline. A white halo vanished into the light tiles; a dark ring is
// what separates the start point from the road underneath it.
export const COLOR_MARKER_STROKE = '#1A1A2E';

// Lines need a touch more weight and opacity on light than they did on dark.
export const SEGMENT_WEIGHT = 4;
export const SEGMENT_OPACITY = 0.85;

// Debounce delay for map moves (ms)
export const MOVE_DEBOUNCE = 350;

// LocalStorage keys
export const LS_ACCESS_TOKEN = 'strava_access_token';
export const LS_REFRESH_TOKEN = 'strava_refresh_token';
export const LS_TOKEN_EXPIRES = 'strava_token_expires';
export const LS_GENDER_TYPE = 'strava_gender_type';
export const LS_RIDER_MASS = 'rider_mass';
export const LS_BIKE_PROFILE = 'strava_bike_profile';
export const LS_MODEL_MODE = 'komqom_model_mode';   // 'reference' | 'me'
export const LS_SORT_MODE = 'komqom_sort_mode';     // 'beatability' | 'proximity'

// Bike physics constants live in bikeProfiles.js — they have to be importable
// from code that runs outside a browser, and this module reads `window` above.
