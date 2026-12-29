import type { Clip, Easing, Keyframe } from "../types";

// How clip time maps to media time. Keep in sync with source_offset and
// local_for_offset in refilm-core/src/model.rs.

/** Keyframes that multiply the clip's speed. Edited with `set_speed_ramp`. */
export const RAMP = "speed";
export const MIN_RAMP = 0.05,
  MAX_RAMP = 16;
type Timed = Pick<Clip, "source_in_us" | "speed"> &
  Partial<Pick<Clip, "freeze" | "reverse" | "keyframes" | "duration_us">>;

export function ease(kind: Easing, x: number) {
  if (kind === "hold") return 0;
  if (kind === "ease_in") return x * x;
  if (kind === "ease_out") return 1 - (1 - x) ** 2;
  if (kind === "ease_in_out") return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) ** 2;
  return x;
}
/** Area under `ease` from 0 to x. */
function easeArea(kind: Easing, x: number) {
  if (kind === "hold") return 0;
  if (kind === "ease_in") return x ** 3 / 3;
  if (kind === "ease_out") return x * x - x ** 3 / 3;
  if (kind === "ease_in_out") return x < 0.5 ? (2 * x ** 3) / 3 : x - 0.5 + (2 * (1 - x) ** 3) / 3;
  return (x * x) / 2;
}
export function curve(keys: Keyframe[], time: number) {
  const i = keys.findIndex((k) => k.time_us >= time);
  if (i === 0) return keys[0].value;
  if (i < 0) return keys[keys.length - 1].value;
  const a = keys[i - 1],
    b = keys[i];
  const x = (time - a.time_us) / Math.max(1, b.time_us - a.time_us);
  return a.value + (b.value - a.value) * ease(a.easing, x);
}
function rampArea(keys: Keyframe[], t: number) {
  const first = keys[0],
    last = keys[keys.length - 1];
  if (t <= first.time_us) return (t - first.time_us) * first.value;
  let area = 0;
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1],
      b = keys[i];
    const span = Math.max(1, b.time_us - a.time_us),
      part = Math.min(1, (t - a.time_us) / span);
    area += span * (a.value * part + (b.value - a.value) * easeArea(a.easing, part));
    if (t <= b.time_us) return area;
  }
  return area + (t - last.time_us) * last.value;
}
export function rampOf(c: Timed) {
  const keys = c.keyframes?.[RAMP];
  return keys?.length ? keys : undefined;
}
const direction = (c: Timed) => (c.reverse ? -1 : 1);
/** Playback rate at a clip-local time. Negative while playing backwards. */
export function velocity(c: Timed, local: number) {
  const ramp = rampOf(c);
  return c.speed * (ramp ? curve(ramp, local) : 1) * direction(c);
}
/** Media time travelled since the clip's first frame, the area under its speed curve. */
export function sourceOffset(c: Timed, local: number) {
  const ramp = rampOf(c);
  return (ramp ? rampArea(ramp, local) - rampArea(ramp, 0) : local) * c.speed * direction(c);
}
export function sourceAt(c: Timed, local: number) {
  return c.freeze ? c.source_in_us : Math.max(0, c.source_in_us + Math.round(sourceOffset(c, local)));
}
export const sourceSeconds = (c: Timed, local: number) =>
  (c.freeze ? c.source_in_us : Math.max(0, c.source_in_us + sourceOffset(c, local))) / 1_000_000;
/** Clip-local time at which the media has moved by `offset`. */
export function localFor(c: Timed, offset: number) {
  const forward = offset * direction(c),
    flat = forward / c.speed;
  if (!rampOf(c)) return flat;
  let low = flat / (flat < 0 ? MIN_RAMP : MAX_RAMP) - 1,
    high = flat / (flat < 0 ? MAX_RAMP : MIN_RAMP) + 1;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (sourceOffset(c, mid) * direction(c) < forward) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}
/** The stretch of media a clip plays, whichever way it runs. */
export function sourceRange(c: Timed & { duration_us: number }): [number, number] {
  const end = sourceAt(c, c.duration_us);
  return [Math.min(c.source_in_us, end), Math.max(c.source_in_us, end)];
}
/** True when one constant forward rate describes the clip. */
export const isSteady = (c: Timed) => !c.reverse && !rampOf(c);
