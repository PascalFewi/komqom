import React, { useState, useEffect, useRef } from 'react';
import SegmentCard from './SegmentCard.jsx';
import RangeFilter from './RangeFilter.jsx';
import { SORT_MODES } from '../lib/segmentMetrics.js';

const CARD_GAP = 12; // px, matches .panel-scroll gap

// The map's sort modes. KOM-Nähe lives in the segment table only: on the map
// it hid every segment without a time of your own.
const MAP_SORT_MODES = Object.values(SORT_MODES).filter((m) => m.key !== 'proximity');

/**
 * The ranked segment list.
 *
 * Ranking and filtering happen in useRankedSegments, because the map needs the
 * same answer — this component only presents it.
 */
export default function SegmentPanel({
  ranked,
  activeId,
  onSelect,
  loading,
  genderType,
  onRefreshSegment,
  onHeightChange,
  sortMode,
  onSortModeChange,
  range,
  onRangeChange,
  metricBounds,
}) {
  const scrollRef = useRef(null);
  const panelRef = useRef(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  useEffect(() => {
    const el = panelRef.current;
    if (!el || !onHeightChange) return;
    const report = () => {
      const parent = el.offsetParent;
      if (!parent) return;
      const coverage = parent.getBoundingClientRect().bottom - el.getBoundingClientRect().top;
      onHeightChange(Math.max(0, coverage));
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange]);

  function updateArrows() {
    const el = scrollRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 0);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }

  useEffect(() => {
    updateArrows();
  }, [ranked.length]);

  useEffect(() => {
    if (activeId && scrollRef.current) {
      const card = scrollRef.current.querySelector(`[data-seg-id="${activeId}"]`);
      card?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      setTimeout(updateArrows, 400);
    }
  }, [activeId]);

  // One card per click. Card width follows the screen (see .seg-slot), so it
  // is measured rather than assumed; scroll snapping lands on a whole card.
  function scrollBy(dir) {
    const el = scrollRef.current;
    if (!el) return;
    const slot = el.querySelector('.seg-slot');
    const step = slot ? slot.offsetWidth + CARD_GAP : el.clientWidth;
    el.scrollBy({ left: dir * step, behavior: 'smooth' });
    setTimeout(updateArrows, 400);
  }

  const mode = SORT_MODES[sortMode] || SORT_MODES.beatability;

  return (
    <div className="panel" ref={panelRef}>
      <div className="panel-toolbar">
        <div className="topbar-type-toggle">
          {MAP_SORT_MODES.map((option) => (
            <button
              key={option.key}
              className={`topbar-type-btn ${sortMode === option.key ? 'active' : ''}`}
              onClick={() => onSortModeChange(option.key)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <RangeFilter
          label={mode.label}
          unit={mode.unit}
          bounds={metricBounds}
          value={range}
          onChange={onRangeChange}
        />

        {/* In the toolbar, not over the cards: the cards fill the row edge to
            edge, so floating arrows would cover their content. */}
        {(canLeft || canRight) && (
          <div className="panel-nav">
            <button
              className="panel-arrow"
              onClick={() => scrollBy(-1)}
              disabled={!canLeft}
              aria-label="Vorherige Segmente"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
            </button>
            <button
              className="panel-arrow"
              onClick={() => scrollBy(1)}
              disabled={!canRight}
              aria-label="Weitere Segmente"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
            </button>
          </div>
        )}
      </div>

      <div className="panel-row">
        <div className="panel-scroll" ref={scrollRef} onScroll={updateArrows}>
          {loading && ranked.length === 0 ? (
            <div className="status-msg">
              <span className="loading-spinner" /> Segmente laden…
            </div>
          ) : ranked.length === 0 ? (
            <div className="status-msg">
              {sortMode === 'koms'
                ? 'Noch kein KOM/QOM unter deinen gefahrenen Segmenten.'
                : sortMode === 'proximity'
                ? 'Keine gefahrenen Segmente mit eigener Zeit im Sichtbereich.'
                : 'Keine Segmente im Sichtbereich. Karte bewegen oder Filter zurücksetzen.'}
            </div>
          ) : (
            ranked.map(({ id, seg, metrics }) => (
              <div key={id} data-seg-id={id} className="seg-slot">
                <SegmentCard
                  segment={seg}
                  metrics={metrics}
                  isActive={id === activeId}
                  onClick={() => onSelect(id)}
                  genderType={genderType}
                  sortMode={sortMode}
                  onRefresh={onRefreshSegment ? () => onRefreshSegment(id) : undefined}
                />
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
