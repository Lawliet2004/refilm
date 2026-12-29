import type { Clip } from "../types";
import { clamp } from "./demoProject";
import { property } from "./frame";

export interface MaskNumbers {
  /** Centre, then half the width and height, all in picture heights except the centre. */
  a: [number, number, number, number];
  /** Cosine, sine, feather, shape (1 rectangle, 2 ellipse, 3 line). */
  b: [number, number, number, number];
  /** Limits effects only, inverted. */
  c: [number, number, number, number];
}
const shapes = { rectangle: 1, ellipse: 2, line: 3 };
/** The mask as the shaders read it. Matches mask_numbers in compositor.rs. */
export function maskNumbers(c: Clip, local: number, aspect: number): MaskNumbers | undefined {
  const m = c.mask;
  if (!m) return;
  const at = (key: "x" | "y" | "width" | "height" | "rotation_deg" | "feather") =>
    property(c, "mask." + key, local, m[key]);
  const angle = (at("rotation_deg") * Math.PI) / 180;
  return {
    a: [at("x"), at("y"), Math.max(0.0005, at("width") * aspect * 0.5), Math.max(0.0005, at("height") * 0.5)],
    b: [Math.cos(angle), Math.sin(angle), clamp(at("feather"), 0.001, 0.5), shapes[m.shape]],
    c: [m.mode === "effects" ? 1 : 0, m.invert ? 1 : 0, 0, 0],
  };
}
