import React, { useRef, useState } from "react";

interface Props {
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  decimals?: number;
  onChange: (val: number) => void;
}

/**
 * Premiere Pro signature blue scrubbable numeric control:
 * Drag left/right to scrub smoothly (Shift = 10x, Alt = 0.1x), double-click to type.
 */
export const ScrubNumber: React.FC<Props> = ({
  value,
  min,
  max,
  step = 0.01,
  suffix = "",
  decimals = 2,
  onChange,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const dragRef = useRef<{ startX: number; startVal: number } | null>(null);

  const clamp = (v: number) => Math.max(min, Math.min(max, v));

  const onMouseDown = (e: React.MouseEvent) => {
    if (editing) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startVal: value };

    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const mult = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const dx = ev.clientX - dragRef.current.startX;
      const next = clamp(dragRef.current.startVal + dx * step * mult);
      onChange(Number(next.toFixed(decimals)));
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  if (editing) {
    return (
      <input
        className="scrub-input"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const parsed = parseFloat(draft);
          if (Number.isFinite(parsed)) onChange(clamp(parsed));
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const parsed = parseFloat(draft);
            if (Number.isFinite(parsed)) onChange(clamp(parsed));
            setEditing(false);
          } else if (e.key === "Escape") {
            setEditing(false);
          }
        }}
      />
    );
  }

  return (
    <span
      className="scrub-value"
      title="Drag horizontally to scrub, double-click to type"
      onMouseDown={onMouseDown}
      onDoubleClick={() => {
        setDraft(value.toFixed(decimals));
        setEditing(true);
      }}
    >
      {value.toFixed(decimals)}
      {suffix}
    </span>
  );
};
