import { useEffect, useRef, useCallback } from 'react';
import L from 'leaflet';
import { decodePolyline } from '../lib/polyline.js';
import {
  TILE_URL,
  TILE_ATTRIBUTION,
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  COLOR_DEFAULT,
  COLOR_ACTIVE,
  COLOR_MARKER_STROKE,
  SEGMENT_WEIGHT,
  SEGMENT_OPACITY,
  MOVE_DEBOUNCE,
} from '../lib/constants.js';

/**
 * Leaflet map component.
 *
 * Responsibilities:
 * - Initialize Leaflet map with light CARTO (Positron) tiles
 * - Draw segment polylines + start markers
 * - Frame the athlete's segments on first load
 * - Highlight active segment
 * - Emit bounds on map move (debounced), for the panel's client-side filter
 *
 * Segments are no longer fetched per map view (that needed /segments/explore),
 * so there is no minimum zoom and no "search here": everything the athlete has
 * ridden is already loaded, and moving the map only changes what is listed.
 *
 * Props:
 * - segments: { [id]: { data, details } } — everything that could be drawn
 * - visibleIds: Set of ids that pass the current filters; others are hidden
 * - activeId: currently highlighted segment ID
 * - onBoundsChange(bounds): called with [SW_lat, SW_lng, NE_lat, NE_lng]
 * - onSegmentClick(id): called when a segment is clicked on the map
 */
function getAdjustedBounds(map, panelOffset) {
  const b = map.getBounds();
  if (!panelOffset) return [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
  const size = map.getSize();
  const adjustedSouth = map.containerPointToLatLng(
    L.point(size.x / 2, size.y - panelOffset)
  ).lat;
  return [adjustedSouth, b.getWest(), b.getNorth(), b.getEast()];
}

export default function MapView({ segments, activeId, onBoundsChange, onSegmentClick, visibleIds, panelOffset }) {
  const mapRef = useRef(null);         // Leaflet Map instance
  const containerRef = useRef(null);   // DOM element
  const layersRef = useRef({});        // segmentId -> { polyline, marker }
  const debounceRef = useRef(null);
  const hasFramedRef = useRef(false);   // segments have been fitted once
  const panelOffsetRef = useRef(panelOffset || 0);
  panelOffsetRef.current = panelOffset || 0;

  // ── Initialize map ──────────────────────────────────────────────
  useEffect(() => {
    if (mapRef.current) return; // already initialized

    const map = L.map(containerRef.current, {
      zoomControl: true,
      attributionControl: true,
    }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);

    L.tileLayer(TILE_URL, {
      attribution: TILE_ATTRIBUTION,
      subdomains: 'abcd',
      maxZoom: 19,
    }).addTo(map);

    // Debounced move handler
    map.on('moveend', () => {
      clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        boundsCallbackRef.current(getAdjustedBounds(map, panelOffsetRef.current));
      }, MOVE_DEBOUNCE);
    });

    mapRef.current = map;

    // Trigger initial load
    setTimeout(() => {
      boundsCallbackRef.current(getAdjustedBounds(map, panelOffsetRef.current));
    }, 600);

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []); // intentionally stable — onBoundsChange is captured via ref below

  // Keep onBoundsChange ref stable for the effect above
  const boundsCallbackRef = useRef(onBoundsChange);
  boundsCallbackRef.current = onBoundsChange;

  // ── Sync segments to map layers ─────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Add new segments
    for (const [id, seg] of Object.entries(segments)) {
      if (layersRef.current[id]) continue; // already drawn

      const coords = decodePolyline(seg.data.points);

      const polyline = L.polyline(coords, {
        color: COLOR_DEFAULT,
        weight: SEGMENT_WEIGHT,
        opacity: SEGMENT_OPACITY,
      }).addTo(map);

      const marker = L.circleMarker(seg.data.start_latlng, {
        radius: 5,
        fillColor: COLOR_DEFAULT,
        fillOpacity: 1,
        stroke: true,
        color: COLOR_MARKER_STROKE,
        weight: 1.5,
      }).addTo(map);

      marker.bindTooltip(seg.data.name, {
        className: 'segment-tooltip',
        direction: 'top',
        offset: [0, -8],
      });

      // Click handlers
      const handleClick = () => onSegmentClick(Number(id));
      polyline.on('click', handleClick);
      marker.on('click', handleClick);

      layersRef.current[id] = { polyline, marker };
    }

    // Remove segments that no longer exist (e.g. after clearAll)
    for (const id of Object.keys(layersRef.current)) {
      if (!segments[id]) {
        layersRef.current[id].polyline.remove();
        layersRef.current[id].marker.remove();
        delete layersRef.current[id];
      }
    }

    // Frame the athlete's segments once, when the first batch arrives. Only
    // once: a long sync keeps adding segments, and refitting mid-pan would
    // yank the map out from under the user.
    const drawn = Object.values(layersRef.current);
    if (!hasFramedRef.current && drawn.length > 0) {
      hasFramedRef.current = true;
      const group = L.featureGroup(drawn.map((l) => l.polyline));
      map.fitBounds(group.getBounds(), { padding: [40, 40], maxZoom: 14 });
    }
  }, [segments, onSegmentClick]);

  // ── Show only what the panel is listing ─────────────────────────
  // The map and the list must agree: the same bike profile, metric range and
  // ranking decide both, and that decision is made once in useRankedSegments.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !visibleIds) return;

    for (const [id, layers] of Object.entries(layersRef.current)) {
      if (visibleIds.has(Number(id))) {
        if (!map.hasLayer(layers.polyline)) layers.polyline.addTo(map);
        if (!map.hasLayer(layers.marker)) layers.marker.addTo(map);
      } else {
        layers.polyline.remove();
        layers.marker.remove();
      }
    }
  }, [visibleIds, segments]);

  // ── Highlight active segment ────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    for (const [id, layers] of Object.entries(layersRef.current)) {
      if (!map?.hasLayer(layers.polyline)) continue; // skip hidden layers
      const isActive = Number(id) === activeId;
      layers.polyline.setStyle({
        color: isActive ? COLOR_ACTIVE : COLOR_DEFAULT,
        weight: isActive ? SEGMENT_WEIGHT + 2 : SEGMENT_WEIGHT,
        opacity: isActive ? 1 : SEGMENT_OPACITY,
      });
      layers.marker.setStyle({ fillColor: isActive ? COLOR_ACTIVE : COLOR_DEFAULT });
      layers.marker.setRadius(isActive ? 7 : 5);

      if (isActive) {
        layers.polyline.bringToFront();
        layers.marker.bringToFront();
      }
    }
  }, [activeId]);

  // ── Expose invalidateSize for parent (panel toggle) ─────────────
  // The parent can call this via a ref if needed; for now we also
  // watch for window resize.
  useEffect(() => {
    const handleResize = () => mapRef.current?.invalidateSize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div ref={containerRef} id="map" style={{ width: '100%', height: '100%' }} />
    </div>
  );
}

