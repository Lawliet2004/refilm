import { useState, type PointerEvent } from "react";
import { clamp } from "../engine/demoProject";
import type { RampPoint } from "../engine/edits";
import { curve, MAX_RAMP, MIN_RAMP, rampOf } from "../engine/timing";
import { studio } from "../store/useStudioStore";
import type { Clip } from "../types";

const p = (...speeds: number[]): RampPoint[] =>
  speeds.map((speed, i) => ({ at: i / Math.max(1, speeds.length - 1), speed }));
export const ramps: [string, RampPoint[]][] = [
  ["Steady", []],
  ["Slow middle", p(2, 2, 0.35, 2, 2)],
  ["Fast middle", p(0.6, 0.6, 4, 0.6, 0.6)],
  ["Speed up", p(0.5, 1, 3)],
  ["Slow down", p(3, 1, 0.5)],
  ["Pulse", p(1.5, 0.4, 1.5, 0.4, 1.5)],
];
/** The clip's own points, with ends added where a cut removed them. */
function pointsOf(c: Clip): RampPoint[] {
  const keys = rampOf(c);
  if (!keys) return [];
  const inside = keys.filter((k) => k.time_us > 0 && k.time_us < c.duration_us);
  return [0, ...inside.map((k) => k.time_us), c.duration_us].map((time) => ({
    at: time / c.duration_us,
    speed: curve(keys, time),
  }));
}
// Halving and doubling cover the same distance on the graph.
const TOP = 5,
  BOTTOM = 0.2;
const height = (speed: number) => clamp(Math.log(speed / BOTTOM) / Math.log(TOP / BOTTOM), 0, 1);
const speedAt = (y: number) => clamp(BOTTOM * (TOP / BOTTOM) ** y, MIN_RAMP, MAX_RAMP);
const say = (n: number) => +n.toFixed(n < 1 ? 2 : 1) + "×";

export function RampEditor({ clip: c }: { clip: Clip }) {
  const own = pointsOf(c);
  const [draft, setDraft] = useState<RampPoint[] | null>(null);
  const points = draft ?? own;
  const send = (list: RampPoint[], label = "Speed ramp") =>
    studio()
      .dispatch({ type: "set_speed_ramp", clip_id: c.id, points: list }, { label })
      .finally(() => setDraft(null));
  const same = (list: RampPoint[]) =>
    list.length === own.length &&
    list.every((q, i) => Math.abs(q.speed - own[i].speed) < 0.02 && Math.abs(q.at - own[i].at) < 0.01);
  const change = (i: number, speed: number) =>
    points.map((q, j) => (j === i ? { ...q, speed: +speed.toFixed(3) } : q));
  function drag(e: PointerEvent<HTMLButtonElement>, i: number) {
    const box = e.currentTarget.parentElement!.getBoundingClientRect(),
      el = e.currentTarget;
    let next: RampPoint[] | null = null;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (ev) =>
      setDraft((next = change(i, speedAt(clamp(1 - (ev.clientY - box.top) / box.height, 0, 1)))));
    el.onpointerup = el.onpointercancel = (ev) => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      if (next && ev.type === "pointerup") void send(next);
      else setDraft(null);
    };
  }
  const keys = points.map((q) => ({ time_us: q.at * 1000, value: q.speed, easing: "ease_in_out" as const }));
  const path = Array.from({ length: keys.length ? 81 : 0 }, (_, i) => {
    const x = i / 80;
    return `${i ? "L" : "M"}${x * 100} ${(1 - height(curve(keys, x * 1000))) * 100}`;
  });
  return (
    <>
      <div className="segments ramp-presets" role="group" aria-label="Speed ramp">
        {ramps.map(([name, list]) => (
          <button
            key={name}
            className={same(list) ? "selected" : ""}
            onClick={() => void send(list, list.length ? name : "Remove speed ramp")}
          >
            {name}
          </button>
        ))}
      </div>
      {points.length > 0 && (
        <>
          <div className="ramp-graph">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
              <path className="base" d={`M0 ${(1 - height(1)) * 100}H100`} />
              <path d={path.join("")} />
            </svg>
            {points.map((q, i) => (
              <button
                key={i}
                type="button"
                role="slider"
                aria-orientation="vertical"
                aria-label={`Speed at ${Math.round(q.at * 100)}% of the clip`}
                aria-valuemin={MIN_RAMP}
                aria-valuemax={MAX_RAMP}
                aria-valuenow={+q.speed.toFixed(2)}
                aria-valuetext={say(q.speed)}
                style={{ left: q.at * 100 + "%", top: (1 - height(q.speed)) * 100 + "%" }}
                className={q.speed > 2.4 ? "low" : ""}
                onPointerDown={(e) => drag(e, i)}
                onKeyDown={(e) => {
                  const step = e.key === "ArrowUp" ? 1.1 : e.key === "ArrowDown" ? 1 / 1.1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  void send(change(i, clamp(q.speed * step, MIN_RAMP, MAX_RAMP)));
                }}
              >
                <span>{say(q.speed)}</span>
              </button>
            ))}
          </div>
          <p className="property-note">Drag a point up to go faster or down to go slower.</p>
        </>
      )}
    </>
  );
}
