import type { ColorGrade } from "../types";
import type { FrameStyle } from "./color";

// The shader in color.ts, one pixel at a time, for browsers without WebGL.
// The desktop twin is refilm-engine/src/software.rs.

const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const luma = (r: number, g: number, b: number) => r * 0.2126 + g * 0.7152 + b * 0.0722;
function smooth(a: number, b: number, x: number) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
const fract = (n: number) => n - Math.floor(n);
function hash(x: number, y: number) {
  let a = fract(x * 0.1031),
    b = fract(y * 0.103);
  const d = a * (b + 33.33) + b * (a + 33.33);
  a += d;
  b += d;
  return fract((a + b) * b);
}
const taps = Array.from({ length: 24 }, (_, i) => {
  const n = (i + 0.5) / 24,
    angle = i * 2.39996;
  return { x: Math.cos(angle) * Math.sqrt(n), y: Math.sin(angle) * Math.sqrt(n), w: Math.exp(-2 * n) };
});

let work: CanvasRenderingContext2D | undefined;
export function softwareFrame(
  src: CanvasImageSource,
  g: ColorGrade,
  w: number,
  h: number,
  style?: FrameStyle,
) {
  const ctx = (work ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })!);
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  }
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(src, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  shadePixels(image.data, w, h, g, style);
  ctx.putImageData(image, 0, 0);
  return ctx.canvas;
}

/** Changes RGBA pixels in place. */
export function shadePixels(out: Uint8ClampedArray, w: number, h: number, g: ColorGrade, style?: FrameStyle) {
  const look = style?.look,
    { crop, dip, mask, lut, toLayer: m }: Partial<FrameStyle> = style ?? {};
  const aspect = w / h;
  const lookup =
    look?.blur ||
    look?.glow ||
    look?.mosaic ||
    look?.rgb_split ||
    look?.mirror ||
    look?.key ||
    g.sharpen > 0.01;
  // Effects that read neighbours need the picture as it was.
  const from = lookup ? out.slice() : out;
  const px = new Float64Array(4),
    acc = new Float64Array(4);
  function fetch(u: number, v: number) {
    const x = clamp01(u) * w - 0.5,
      y = clamp01(v) * h - 0.5;
    const x0 = Math.floor(x),
      y0 = Math.floor(y),
      fx = x - x0,
      fy = y - y0;
    const l = Math.max(0, x0),
      r = Math.min(w - 1, x0 + 1),
      t = Math.max(0, y0) * w,
      b = Math.min(h - 1, y0 + 1) * w;
    for (let c = 0; c < 4; c++) {
      const top = mix(from[(t + l) * 4 + c], from[(t + r) * 4 + c], fx);
      const low = mix(from[(b + l) * 4 + c], from[(b + r) * 4 + c], fx);
      px[c] = mix(top, low, fy) / 255;
    }
  }
  function soft(u: number, v: number, radius: number) {
    fetch(u, v);
    for (let c = 0; c < 3; c++) acc[c] = px[c] * px[3];
    acc[3] = px[3];
    let total = 1;
    for (const tap of taps) {
      fetch(u + (tap.x * radius) / aspect, v + tap.y * radius);
      for (let c = 0; c < 3; c++) acc[c] += px[c] * px[3] * tap.w;
      acc[3] += px[3] * tap.w;
      total += tap.w;
    }
    for (let c = 0; c < 3; c++) px[c] = acc[c] / Math.max(acc[3], 0.0001 * total);
    px[3] = acc[3] / total;
  }
  const temp = g.temperature * 0.16,
    tint = g.tint * 0.12,
    ev = 2 ** g.exposure;
  const strength = lut ? clamp01(g.lut_strength) : 0;
  const steps = look?.posterize ? Math.floor(mix(16, 2, look.posterize) + 0.5) : 0;
  const rows = look?.mosaic ? mix(120, 8, Math.sqrt(look.mosaic)) : 0;
  const cols = rows * aspect;
  const feather = Math.max(crop?.feather ?? 0, 0.0005);
  const side = (inset: number, at: number) =>
    inset > 0.0001 ? smooth(inset - feather, inset + feather, at) : 1;

  for (let row = 0; row < h; row++) {
    const v0 = (row + 0.5) / h;
    for (let col = 0; col < w; col++) {
      const u0 = (col + 0.5) / w,
        i = (row * w + col) * 4;
      let u = u0,
        v = v0;
      if (look?.mirror) u = 0.5 - Math.abs(u - 0.5);
      if (rows) {
        u = (Math.floor(u * cols) + 0.5) / cols;
        v = (Math.floor(v * rows) + 0.5) / rows;
      }
      const plainR = from[i] / 255,
        plainG = from[i + 1] / 255,
        plainB = from[i + 2] / 255,
        plainA = from[i + 3] / 255;
      let r = plainR,
        green = plainG,
        b = plainB,
        a = plainA;
      if (lookup) {
        if (look?.blur && look.blur > 0.0005) soft(u, v, look.blur);
        else fetch(u, v);
        [r, green, b, a] = px;
        if (look?.rgb_split) {
          const shift = look.rgb_split * 0.03;
          fetch(u + shift, v);
          r = px[0];
          a = Math.max(a, px[3]);
          fetch(u - shift, v);
          b = px[2];
          a = Math.max(a, px[3]);
        }
        if (g.sharpen > 0.01) {
          acc.fill(0);
          for (const [x, y] of [
            [1 / w, 0],
            [-1 / w, 0],
            [0, 1 / h],
            [0, -1 / h],
          ]) {
            fetch(u + x, v + y);
            for (let c = 0; c < 3; c++) acc[c] += px[c] * 0.25;
          }
          const k = g.sharpen * 1.4;
          r = clamp01(r + (r - acc[0]) * k);
          green = clamp01(green + (green - acc[1]) * k);
          b = clamp01(b + (b - acc[2]) * k);
        }
        if (look?.key && look.key.similarity > 0.001) {
          const { similarity, smoothness, color } = look.key;
          const far = Math.hypot(r - color[0], green - color[1], b - color[2]);
          const keep = smooth(similarity, similarity + Math.max(smoothness, 0.04), far);
          const y = luma(r, green, b),
            k = Math.min(1, Math.max(0.25, keep * 1.15));
          r = mix(y, r, k);
          green = mix(y, green, k);
          b = mix(y, b, k);
          a *= keep;
        }
        if (look?.glow) {
          soft(u, v, 0.05);
          const add = (c: number, n: number) =>
            1 - (1 - c) * (1 - clamp01(Math.max(0, n - 0.45) * 1.8 * look.glow));
          r = add(r, px[0]);
          green = add(green, px[1]);
          b = add(b, px[2]);
        }
      }
      r = (r + temp + tint * 0.5) * ev;
      green = (green - tint) * ev;
      b = (b - temp + tint * 0.5) * ev;
      r += (g.blacks * (1 - r) + g.whites * r) * 0.15;
      green += (g.blacks * (1 - green) + g.whites * green) * 0.15;
      b += (g.blacks * (1 - b) + g.whites * b) * 0.15;
      const y = clamp01(luma(r, green, b));
      const lift = (g.shadows * (1 - y) * (1 - y) + g.highlights * y * y) * 0.25;
      r = (r + lift - 0.5) * g.contrast + 0.5;
      green = (green + lift - 0.5) * g.contrast + 0.5;
      b = (b + lift - 0.5) * g.contrast + 0.5;
      const chroma = clamp01(Math.max(r, green, b) - Math.min(r, green, b));
      const sat = (1 + g.vibrance * (1 - chroma)) * g.saturation,
        grey = luma(r, green, b);
      r = mix(grey, r, sat);
      green = mix(grey, green, sat);
      b = mix(grey, b, sat);
      if (lut && strength > 0.001) {
        const n = lut.size,
          top = n - 1;
        const x = clamp01(r) * top,
          yy = clamp01(green) * top,
          z = clamp01(b) * top;
        const xi = Math.floor(x),
          yi = Math.floor(yy),
          zi = Math.floor(z);
        acc.fill(0);
        for (let corner = 0; corner < 8; corner++) {
          const dx = corner & 1,
            dy = (corner >> 1) & 1,
            dz = corner >> 2;
          const weight =
            (dx ? x - xi : 1 - x + xi) * (dy ? yy - yi : 1 - yy + yi) * (dz ? z - zi : 1 - z + zi);
          if (!weight) continue;
          const at =
            (Math.min(top, yi + dy) * n * n + Math.min(top, zi + dz) * n + Math.min(top, xi + dx)) * 4;
          for (let c = 0; c < 3; c++) acc[c] += (lut.strip[at + c] / 255) * weight;
        }
        r = mix(r, acc[0], strength);
        green = mix(green, acc[1], strength);
        b = mix(b, acc[2], strength);
      }
      const falloff = g.vignette
        ? Math.min(2, Math.max(0, 1 - g.vignette * 0.55 * ((u * 2 - 1) ** 2 + (v * 2 - 1) ** 2)))
        : 1;
      r = clamp01(r * falloff);
      green = clamp01(green * falloff);
      b = clamp01(b * falloff);
      if (steps) {
        r = clamp01(Math.floor(r * steps) / (steps - 1));
        green = clamp01(Math.floor(green * steps) / (steps - 1));
        b = clamp01(Math.floor(b * steps) / (steps - 1));
      }
      if (look?.invert) {
        r = mix(r, 1 - r, look.invert);
        green = mix(green, 1 - green, look.invert);
        b = mix(b, 1 - b, look.invert);
      }
      if (look?.grain) {
        const n =
          (hash(Math.floor(u * 540 * aspect) + look.seed, Math.floor(v * 540) + look.seed) - 0.5) *
          look.grain *
          0.4;
        r = clamp01(r + n);
        green = clamp01(green + n);
        b = clamp01(b + n);
      }
      // Masks and crops follow the layer, which an adjustment layer can move.
      const lu = m ? m[0] * u0 + m[2] * v0 + m[4] : u0,
        lv = m ? m[1] * u0 + m[3] * v0 + m[5] : v0;
      if (mask) {
        const [x, my, halfW, halfH] = mask.a,
          [cos, sin, edge, shape] = mask.b;
        const dx = (lu - 0.5 - x) * aspect,
          dy = lv - 0.5 - my;
        const qx = dx * cos + dy * sin,
          qy = dy * cos - dx * sin;
        const d =
          shape < 1.5
            ? Math.max(Math.abs(qx) - halfW, Math.abs(qy) - halfH)
            : shape < 2.5
              ? (Math.hypot(qx / halfW, qy / halfH) - 1) * Math.min(halfW, halfH)
              : qy;
        let inside = 1 - smooth(-edge, edge, d);
        if (mask.c[1]) inside = 1 - inside;
        if (mask.c[0]) {
          r = mix(plainR, r, inside);
          green = mix(plainG, green, inside);
          b = mix(plainB, b, inside);
          a = mix(plainA, a, inside);
        } else a *= inside;
      }
      if (dip) {
        const to = dip.white ? 1 : 0;
        r = mix(to, r, dip.progress);
        green = mix(to, green, dip.progress);
        b = mix(to, b, dip.progress);
      }
      if (crop)
        a *= side(crop.left, lu) * side(crop.right, 1 - lu) * side(crop.top, lv) * side(crop.bottom, 1 - lv);
      out[i] = r * 255;
      out[i + 1] = green * 255;
      out[i + 2] = b * 255;
      out[i + 3] = a * 255;
    }
  }
}
