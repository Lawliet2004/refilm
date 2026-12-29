import type { Clip, Keyframe, MediaAsset, Project } from "../types";
import { clamp, createDefaultClip, endOf, id, SECOND, titleStyle } from "./demoProject";
import { layerMap, maskAt } from "./geometry";
import { lumaFrames } from "./samples";
import { localFor, sourceAt, velocity } from "./timing";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const GRID = 28;
/** Follows one patch of a grey picture from frame to frame. */
export class Tracker {
  private patch: Float32Array;
  private vx = 0;
  private vy = 0;
  constructor(
    first: Uint8Array,
    private w: number,
    private h: number,
    public box: Box,
  ) {
    this.patch = this.sample(first, box.x, box.y, 1).slice();
    // A flat patch looks the same everywhere, so there is nothing to follow.
    if (this.spread < 2.5) throw new Error("This area is too plain to follow. Cover something with detail.");
  }
  private scratch = new Float32Array(GRID * GRID);
  private spread = 0;
  /** The patch around a centre, with its average removed and its length set to one. */
  private sample(luma: Uint8Array, cx: number, cy: number, scale: number) {
    const { w, h, scratch: out } = this;
    const stepX = (this.box.w * scale) / GRID,
      stepY = (this.box.h * scale) / GRID;
    let mean = 0;
    for (let j = 0, i = 0; j < GRID; j++) {
      const y = clamp(cy + (j + 0.5 - GRID / 2) * stepY, 0, h - 1.001),
        y0 = y | 0,
        fy = y - y0;
      for (let k = 0; k < GRID; k++, i++) {
        const x = clamp(cx + (k + 0.5 - GRID / 2) * stepX, 0, w - 1.001),
          x0 = x | 0,
          fx = x - x0,
          at = y0 * w + x0;
        const top = luma[at] + (luma[at + 1] - luma[at]) * fx,
          low = luma[at + w] + (luma[at + w + 1] - luma[at + w]) * fx;
        mean += out[i] = top + (low - top) * fy;
      }
    }
    mean /= out.length;
    let sum = 0;
    for (let i = 0; i < out.length; i++) sum += (out[i] -= mean) ** 2;
    this.spread = Math.sqrt(sum / out.length);
    const norm = 1 / Math.max(1e-6, Math.sqrt(sum));
    for (let i = 0; i < out.length; i++) out[i] *= norm;
    return out;
  }
  private score(luma: Uint8Array, x: number, y: number, scale: number) {
    const now = this.sample(luma, x, y, scale);
    let sum = 0;
    for (let i = 0; i < now.length; i++) sum += now[i] * this.patch[i];
    return sum;
  }
  /** Finds the patch in the next frame. Returns false once it is lost. */
  next(luma: Uint8Array) {
    const { box, w, h } = this;
    const reach = Math.max(8, w * 0.07);
    const px = box.x + this.vx,
      py = box.y + this.vy;
    let best = { x: px, y: py, s: 1, score: -2 };
    const look = (x: number, y: number, s: number) => {
      if (x < 0 || y < 0 || x > w || y > h) return;
      // Prefer the expected place when two spots match equally well.
      const score = this.score(luma, x, y, s) - Math.hypot(x - px, y - py) * 0.0006;
      if (score > best.score) best = { x, y, s, score };
    };
    const coarse = clamp(Math.min(box.w, box.h) / 8, 1.5, 4);
    for (let y = -reach; y <= reach; y += coarse)
      for (let x = -reach; x <= reach; x += coarse) look(px + x, py + y, 1);
    for (let step = coarse / 2; step > 0.12; step /= 2) {
      const { x, y, s } = best;
      for (const dy of [-step, 0, step]) for (const dx of [-step, 0, step]) look(x + dx, y + dy, s);
    }
    for (const s of [0.96, 0.98, 1.02, 1.04]) look(best.x, best.y, s);
    if (best.score < 0.6) return false;
    this.vx = best.x - box.x;
    this.vy = best.y - box.y;
    this.box = { x: best.x, y: best.y, w: box.w * best.s, h: box.h * best.s };
    // Learn slow changes such as turning or light, but never from a doubtful match.
    if (best.score > 0.8) {
      const now = this.sample(luma, best.x, best.y, 1);
      let sum = 0;
      for (let i = 0; i < now.length; i++) sum += (this.patch[i] = this.patch[i] * 0.92 + now[i] * 0.08) ** 2;
      const norm = 1 / Math.sqrt(sum);
      for (let i = 0; i < now.length; i++) this.patch[i] *= norm;
    }
    return true;
  }
}

/** Drops points that a straight line between their neighbours already describes. */
export function simplify(points: { time_us: number; value: number }[], tolerance: number) {
  const keep = new Set([0, points.length - 1]);
  const walk = (a: number, b: number) => {
    let far = 0,
      at = -1;
    for (let i = a + 1; i < b; i++) {
      const x = (points[i].time_us - points[a].time_us) / (points[b].time_us - points[a].time_us);
      const off = Math.abs(points[a].value + (points[b].value - points[a].value) * x - points[i].value);
      if (off > far) [far, at] = [off, i];
    }
    if (far <= tolerance) return;
    keep.add(at);
    walk(a, at);
    walk(at, b);
  };
  if (points.length > 2) walk(0, points.length - 1);
  return points.filter((_, i) => keep.has(i));
}

/** Follow what is under a clip's mask from `at` to the end of the clip. */
export async function trackMask(
  c: Clip,
  asset: MediaAsset,
  at: number,
  signal: AbortSignal,
  onProgress: (done: number) => void,
) {
  const from = clamp(Math.round(at - c.timeline_start_us), 0, c.duration_us - 1);
  const mask = maskAt(c, from)!;
  const scale = 320 / Math.max(asset.width, asset.height, 320);
  const w = Math.max(16, Math.round((asset.width * scale) / 2) * 2),
    h = Math.max(16, Math.round((asset.height * scale) / 2) * 2);
  const start = sourceAt(c, from),
    end = sourceAt(c, c.duration_us),
    backwards = !!c.reverse;
  const span = Math.abs(end - start);
  const rate = Math.abs(velocity(c, from)) || c.speed;
  const fps = clamp(Math.round(15 / rate), 4, 30);
  const chunk = 4 * SECOND;
  const x: { time_us: number; value: number }[] = [],
    y: typeof x = [],
    size: typeof x = [];
  let tracker: Tracker | undefined,
    lost = false;
  for (let done = 0; done < span && !lost; done += chunk) {
    signal.throwIfAborted();
    const length = Math.min(chunk, span - done);
    const low = backwards ? start - done - length : start + done;
    const frames = await lumaFrames(asset, low, length, fps, w, h, signal);
    signal.throwIfAborted();
    const order = frames.map((luma, i) => ({ luma, source: low + (i * SECOND) / fps }));
    if (backwards) order.reverse();
    for (const { luma, source } of order) {
      if (!tracker)
        tracker = new Tracker(luma, w, h, {
          x: (0.5 + mask.x) * w,
          y: (0.5 + mask.y) * h,
          w: Math.max(12, mask.width * w),
          h: Math.max(12, mask.height * h),
        });
      else if (!tracker.next(luma)) {
        lost = true;
        break;
      }
      const { box } = tracker;
      const time_us = Math.round(clamp(localFor(c, source - c.source_in_us), from, c.duration_us));
      if (x.length && time_us <= x[x.length - 1].time_us) continue;
      x.push({ time_us, value: box.x / w - 0.5 });
      y.push({ time_us, value: box.y / h - 0.5 });
      size.push({ time_us, value: box.w / Math.max(12, mask.width * w) });
      onProgress((time_us - from) / (c.duration_us - from));
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  if (x.length < 2) throw new Error("Nothing could be followed from here. Move the playhead or the mask.");
  const smooth = (list: typeof x) =>
    list.map((p, i) => ({
      ...p,
      value: i && i < list.length - 1 ? (list[i - 1].value + 2 * p.value + list[i + 1].value) / 4 : p.value,
    }));
  const keys = (
    name: string,
    list: typeof x,
    tolerance: number,
  ): { property: string; keyframes: Keyframe[] } => ({
    property: "mask." + name,
    keyframes: [
      ...(c.keyframes["mask." + name] ?? []).filter((k) => k.time_us < from),
      ...simplify(smooth(list), tolerance).map((p) => ({
        time_us: p.time_us,
        value: +p.value.toFixed(5),
        easing: "linear" as const,
      })),
    ],
  });
  const times = (n: number) => size.map((p) => ({ ...p, value: p.value * n }));
  const lists = [keys("x", x, 0.0012), keys("y", y, 0.0012)];
  if (size.some((p) => Math.abs(p.value - 1) > 0.03))
    lists.push(keys("width", times(mask.width), 0.004), keys("height", times(mask.height), 0.004));
  return {
    /** Where the subject was last seen, on the timeline. */
    until: c.timeline_start_us + x[x.length - 1].time_us,
    lost,
    commands: lists.map((l) => ({ type: "set_keyframes", clip_id: c.id, ...l })),
  };
}

/** A title that moves with a clip's mask, sitting just above it. */
export function followingTitle(p: Project, c: Clip, at: number): Clip {
  const start = clamp(at, c.timeline_start_us, endOf(c) - 1),
    from = start - c.timeline_start_us;
  const times = new Set([from]);
  for (const name of ["mask.x", "mask.y", "mask.height"])
    for (const k of c.keyframes[name] ?? [])
      if (k.time_us > from && k.time_us < c.duration_us) times.add(k.time_us);
  const x: Keyframe[] = [],
    y: Keyframe[] = [];
  for (const time of [...times].sort((a, b) => a - b)) {
    const m = maskAt(c, time)!;
    const [px, py] = layerMap(p, c, time).toFrame([0.5 + m.x, 0.5 + m.y - m.height / 2]);
    const key = { time_us: Math.round(time - from), easing: "linear" as const };
    x.push({ ...key, value: px - 0.5 });
    y.push({ ...key, value: py - 0.06 - 0.5 });
  }
  const clip = createDefaultClip({
    id: id("clp"),
    asset_id: "title",
    name: "Label",
    timeline_start_us: start,
    duration_us: endOf(c) - start,
    text: "Label",
    text_style: { ...titleStyle(), font_size: 54, position_y: 0.5, animation: "none" },
  });
  clip.transform = { ...clip.transform, x: x[0].value, y: y[0].value };
  if (x.length > 1) clip.keyframes = { "transform.x": x, "transform.y": y };
  return clip;
}
