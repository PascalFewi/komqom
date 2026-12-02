import React, { useState, useEffect, useRef } from 'react';
import SegmentCard from './SegmentCard.jsx';
import RangeFilter from './RangeFilter.jsx';
import { SORT_MODES } from '../lib/segmentMetrics.js';

const SCROLL_AMOUNT = 252; // card width + gap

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
      card?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      setTimeout(updateArrows, 400);
    }
  }, [activeId]);

  function scrollBy(dir) {
    scrollRef.current?.scrollBy({ left: dir * SCROLL_AMOUNT, behavior: 'smooth' });
    setTimeout(updateArrows, 350);
  }

  const mode = SORT_MODES[sortMode] || SORT_MODES.beatability;

  return (
    <div className="panel" ref={panelRef}>
      <div className="panel-toolbar">
        <div className="topbar-type-toggle">
          {Object.values(SORT_MODES).map((option) => (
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
      </div>

      <div className="panel-row">
        <button
          className={`panel-arrow panel-arrow-left ${canLeft ? '' : 'panel-arrow-hidden'}`}
          onClick={() => scrollBy(-1)}
        >&lt;</button>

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
              <div key={id} data-seg-id={id}>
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

        <button
          className={`panel-arrow panel-arrow-right ${canRight ? '' : 'panel-arrow-hidden'}`}
          onClick={() => scrollBy(1)}
        >&gt;</button>
      </div>
    </div>
  );
}
