import { useLayoutEffect, useRef, useState } from "react";
import { clamp } from "../../engine/demoProject";
import { useStudioStore as useStudio } from "../../store/useStudioStore";
import { formatSmpteTimecode as timecode, parseSmpteTimecode } from "../../types";

type State = ReturnType<typeof useStudio.getState>;
type Clock = (s: State) => number;

/** Writes straight to the element. Playback updates it every frame without rendering React. */
export function Timecode({
  label,
  clock,
  fps,
  total,
  onSeek,
  className = "",
}: {
  label: string;
  clock: Clock;
  fps: number;
  total: number;
  onSeek: (us: number) => void;
  className?: string;
}) {
  const el = useRef<HTMLButtonElement>(null);
  const [edit, draft] = useState<string | null>(null);
  useLayoutEffect(() => {
    const show = (s: State) => {
      const text = timecode(clock(s), fps);
      if (el.current && el.current.textContent !== text) el.current.textContent = text;
    };
    show(useStudio.getState());
    return useStudio.subscribe(show);
  });
  if (edit === null)
    return (
      <button
        ref={el}
        className={"play-time " + className}
        aria-label={label}
        title={label}
        onClick={() => draft(timecode(clock(useStudio.getState()), fps))}
      />
    );
  return (
    <input
      autoFocus
      className={"play-time " + className}
      aria-label="Timecode"
      value={edit}
      onFocus={(e) => e.target.select()}
      onChange={(e) => draft(e.target.value)}
      onBlur={() => draft(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          const time = parseSmpteTimecode(edit, fps);
          if (time != null) onSeek(clamp(time, 0, total));
        }
        if (e.key === "Enter" || e.key === "Escape") draft(null);
      }}
    />
  );
}

/** A seek bar that follows the clock without rendering React. */
export function ScrubBar({
  label,
  clock,
  total,
  range,
  onSeek,
}: {
  label: string;
  clock: Clock;
  total: number;
  range?: [number, number] | null;
  onSeek: (us: number) => void;
}) {
  const el = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    let shown = -1;
    const show = (s: State) => {
      // A fraction of a pixel is invisible. Skip the style work for it.
      const at = total ? Math.round((clock(s) / total) * 2000) : 0;
      if (at === shown || !el.current) return;
      shown = at;
      el.current.value = String(at);
    };
    show(useStudio.getState());
    return useStudio.subscribe(show);
  });
  return (
    <div className="scrub-bar">
      {range && total > 0 && (
        <i
          style={{
            left: (range[0] / total) * 100 + "%",
            right: 100 - (range[1] / total) * 100 + "%",
          }}
        />
      )}
      <input
        ref={el}
        type="range"
        aria-label={label}
        min={0}
        max={2000}
        defaultValue={0}
        disabled={!total}
        onInput={(e) => onSeek((e.currentTarget.valueAsNumber / 2000) * total)}
      />
    </div>
  );
}
