import React from 'react';

/**
 * Two-handle range filter on the active ranking metric.
 *
 * Built from two overlaid native range inputs rather than a drag library: the
 * inputs stay keyboard-accessible and need no dependency. Only the thumbs
 * receive pointer events, so the lower slider does not swallow clicks meant for
 * the upper one.
 */
export default function RangeFilter({ label, unit = '', bounds, value, onChange }) {
  if (!bounds) return null;

  const [min, max] = bounds;
  if (!(max > min)) return null;

  const [lo, hi] = value || bounds;

  const setLo = (next) => onChange([Math.min(next, hi), hi]);
  const setHi = (next) => onChange([lo, Math.max(next, lo)]);

  const percent = (v) => ((v - min) / (max - min)) * 100;
  const isFiltered = lo > min || hi < max;

  return (
    <div className="range-filter">
      <div className="range-filter-head">
        <span className="range-filter-label">{label}</span>
        <span className="range-filter-value">
          {Math.round(lo)}–{Math.round(hi)}{unit}
        </span>
        {isFiltered && (
          <button
            className="range-filter-reset"
            onClick={() => onChange(bounds)}
            title="Filter zurücksetzen"
          >
            ×
          </button>
        )}
      </div>

      <div className="range-filter-track">
        <div
          className="range-filter-fill"
          style={{ left: `${percent(lo)}%`, right: `${100 - percent(hi)}%` }}
        />
        <input
          type="range"
          min={min}
          max={max}
          value={lo}
          onChange={(e) => setLo(Number(e.target.value))}
          aria-label={`${label} Minimum`}
        />
        <input
          type="range"
          min={min}
          max={max}
          value={hi}
          onChange={(e) => setHi(Number(e.target.value))}
          aria-label={`${label} Maximum`}
        />
      </div>
    </div>
  );
}
