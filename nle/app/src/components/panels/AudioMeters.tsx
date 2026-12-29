import { useLayoutEffect, useRef } from "react";
import { clamp } from "../../engine/demoProject";
import { useStudioStore as useStudio } from "../../store/useStudioStore";

const scale = [0, -6, -12, -18, -24, -30, -36, -42, -48, -54];
const place = (db: number) => clamp((db + 60) / 60, 0, 1);

/** Sequence output levels. Updated every frame, so it never goes through React. */
export function AudioMeters() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bars = Array.from(root.current!.querySelectorAll<HTMLElement>(".vu > b"));
    const holds = Array.from(root.current!.querySelectorAll<HTMLElement>(".vu > i"));
    const peaks = [
      { db: -60, at: 0 },
      { db: -60, at: 0 },
    ];
    let before = useStudio.getState().levels;
    return useStudio.subscribe(({ levels }) => {
      if (levels === before) return;
      before = levels;
      const now = performance.now();
      [levels.master_left_db, levels.master_right_db].forEach((db, i) => {
        const peak = peaks[i];
        if (db >= peak.db || now - peak.at > 1400 || db <= -60) Object.assign(peak, { db, at: now });
        bars[i].style.transform = `scaleY(${1 - place(db)})`;
        holds[i].style.bottom = place(peak.db) * 100 + "%";
        holds[i].hidden = peak.db <= -60;
      });
    });
  }, []);
  return (
    <aside className="audio-meters panel" aria-label="Audio meters" ref={root}>
      <div className="vu-scale" aria-hidden>
        {scale.map((db) => (
          <span key={db} style={{ bottom: place(db) * 100 + "%" }}>
            {db}
          </span>
        ))}
      </div>
      {["Left", "Right"].map((side) => (
        <div className="vu" key={side} title={side + " channel"}>
          <b />
          <i hidden />
        </div>
      ))}
    </aside>
  );
}
