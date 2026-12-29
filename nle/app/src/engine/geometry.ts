import type { Clip, Mask, Project } from "../types";
import { property } from "./frame";

type Point = [number, number];
/** Moves points between a clip's own picture and the frame, both from 0 to 1. */
export function layerMap(p: Project, c: Clip, local: number) {
  const { width: w, height: h } = p.settings;
  const a = p.assets.find((a) => a.id === c.asset_id);
  const fit = a?.width && a.height ? Math.min(w / a.width, h / a.height) : 0;
  const sw = fit ? a!.width * fit : w,
    sh = fit ? a!.height * fit : h;
  const t = c.transform;
  const read = (key: keyof typeof t) => property(c, "transform." + key, local, t[key]);
  const angle = (read("rotation_deg") * Math.PI) / 180,
    cos = Math.cos(angle),
    sin = Math.sin(angle);
  const sx = read("scale_x") || 1e-4,
    sy = read("scale_y") || 1e-4;
  // The layer turns and scales around its anchor.
  const ax = w * t.anchor_x,
    ay = h * t.anchor_y;
  const cx = w * (0.5 + read("x")) + ax,
    cy = h * (0.5 + read("y")) + ay;
  return {
    aspect: sw / sh,
    toFrame([u, v]: Point): Point {
      const x = ((u - 0.5) * sw - ax) * sx,
        y = ((v - 0.5) * sh - ay) * sy;
      return [(cx + x * cos - y * sin) / w, (cy + x * sin + y * cos) / h];
    },
    toClip([x, y]: Point): Point {
      const dx = x * w - cx,
        dy = y * h - cy;
      return [((dx * cos + dy * sin) / sx + ax) / sw + 0.5, ((dy * cos - dx * sin) / sy + ay) / sh + 0.5];
    },
  };
}
type Shape = Pick<Mask, "x" | "y" | "rotation_deg">;
/** From the mask's own axes, in picture heights, to a point on the clip. */
export function fromMask(m: Shape, aspect: number, [x, y]: Point): Point {
  const angle = (m.rotation_deg * Math.PI) / 180,
    cos = Math.cos(angle),
    sin = Math.sin(angle);
  return [0.5 + m.x + (x * cos - y * sin) / aspect, 0.5 + m.y + y * cos + x * sin];
}
export function toMask(m: Shape, aspect: number, [u, v]: Point): Point {
  const angle = (m.rotation_deg * Math.PI) / 180,
    cos = Math.cos(angle),
    sin = Math.sin(angle);
  const x = (u - 0.5 - m.x) * aspect,
    y = v - 0.5 - m.y;
  return [x * cos + y * sin, y * cos - x * sin];
}
/** The mask as it is at one moment, with its animation applied. */
export function maskAt(c: Clip, local: number): Mask | null {
  if (!c.mask) return null;
  const now = { ...c.mask };
  for (const key of ["x", "y", "width", "height", "rotation_deg", "feather"] as const)
    now[key] = property(c, "mask." + key, local, now[key]);
  return now;
}
