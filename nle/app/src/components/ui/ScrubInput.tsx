import React, { useRef, useState } from "react";
import { Diamond, RotateCcw } from "lucide-react";
import { Tooltip } from "./Tooltip";

interface ScrubInputProps {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  suffix?: string;
  defaultValue?: number;
  hasKeyframe?: boolean;
  onToggleKeyframe?: () => void;
  onChange: (val: number) => void;
}

export const ScrubInput: React.FC<ScrubInputProps> = ({
  label,
  value,
  min = -10000,
  max = 10000,
  step = 1,
  precision = 1,
  suffix = "",
  defaultValue,
  hasKeyframe,
  onToggleKeyframe,
  onChange,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const dragRef = useRef<{ startX: number; startVal: number; moved: boolean } | null>(null);

  const clamp = (v: number) => Math.max(min, Math.min(max, v));

  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (editing || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startVal: value, moved: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    if (Math.abs(dx) > 2) dragRef.current.moved = true;
    const mult = e.shiftKey ? 5 : e.altKey ? 0.1 : 1;
    const next = clamp(dragRef.current.startVal + dx * step * 0.5 * mult);
    onChange(Number(next.toFixed(precision)));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!dragRef.current) return;
    const moved = dragRef.current.moved;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (!moved) {
      setDraft(value.toFixed(precision));
      setEditing(true);
    }
  };

  const commit = () => {
    setEditing(false);
    const parsed = parseFloat(draft);
    if (!Number.isNaN(parsed)) {
      onChange(Number(clamp(parsed).toFixed(precision)));
    }
  };

  const isModified = defaultValue !== undefined && Math.abs(value - defaultValue) > 0.001;

  return (
    <div className="rf-prop-row">
      {label && <span className="rf-prop-label">{label}</span>}
      <div className="rf-prop-controls">
        {editing ? (
          <input
            className="rf-scrub-input"
            value={draft}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <span
            className="rf-scrub-pill"
            role="spinbutton"
            tabIndex={0}
            aria-label={label ?? "Numeric parameter"}
            aria-valuenow={value}
            title="Drag horizontally to scrub · Click to type · Shift=5x · Alt=0.1x"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowRight") {
                e.preventDefault();
                onChange(Number(clamp(value + step).toFixed(precision)));
              } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
                e.preventDefault();
                onChange(Number(clamp(value - step).toFixed(precision)));
              } else if (e.key === "Enter") {
                setDraft(value.toFixed(precision));
                setEditing(true);
              }
            }}
          >
            {value.toFixed(precision)}
            {suffix}
          </span>
        )}

        {onToggleKeyframe && (
          <Tooltip label={hasKeyframe ? "Remove / update keyframe" : "Add keyframe at playhead"}>
            <button
              type="button"
              className={`rf-kf-btn ${hasKeyframe ? "is-active" : ""}`}
              onClick={onToggleKeyframe}
              aria-label={`Toggle keyframe for ${label ?? "property"}`}
            >
              <Diamond size={11} strokeWidth={1.75} fill={hasKeyframe ? "currentColor" : "none"} />
            </button>
          </Tooltip>
        )}

        {defaultValue !== undefined && (
          <Tooltip label={`Reset ${label ?? "property"}`}>
            <button
              type="button"
              className={`rf-reset-btn ${isModified ? "is-visible" : ""}`}
              onClick={() => onChange(defaultValue)}
              disabled={!isModified}
              aria-label={`Reset ${label ?? "property"}`}
            >
              <RotateCcw size={11} strokeWidth={1.5} />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  );
};

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  precision?: number;
  suffix?: string;
  defaultValue?: number;
  onChange: (val: number) => void;
}

export const Slider: React.FC<SliderProps> = ({
  label,
  value,
  min,
  max,
  step = 0.01,
  precision = 2,
  suffix = "",
  defaultValue,
  onChange,
}) => {
  const isModified = defaultValue !== undefined && Math.abs(value - defaultValue) > 0.001;
  return (
    <div className="rf-slider-row">
      <div className="rf-slider-head">
        <span className="rf-prop-label">{label}</span>
        <div className="rf-slider-val-group">
          <span className="rf-mono-val">
            {value.toFixed(precision)}
            {suffix}
          </span>
          {defaultValue !== undefined && (
            <button
              type="button"
              className={`rf-reset-btn ${isModified ? "is-visible" : ""}`}
              disabled={!isModified}
              onClick={() => onChange(defaultValue)}
              title={`Reset ${label}`}
              aria-label={`Reset ${label}`}
            >
              <RotateCcw size={11} strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>
      <input
        type="range"
        className="rf-range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
};
