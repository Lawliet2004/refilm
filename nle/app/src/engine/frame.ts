import type { Clip, MediaAsset, Project, TextAnimation, TextFont, Track, TransitionKind } from "../types";
import { colorFrame, type FrameStyle } from "./color";
import { clamp, endOf, titleStyle } from "./demoProject";
import { lookOf } from "./effects";
import { lutNow } from "./lut";
import { maskNumbers } from "./mask";
import { pluginFrame } from "./plugins";
import { curve, sourceSeconds } from "./timing";

export type Layer = {
  clip: Clip;
  asset?: MediaAsset;
  track: Track;
  local: number;
  time: number;
  /** The other side of a cut, seen beneath a transition. It makes no sound. */
  under?: { x: number; y: number };
};
/** Frames may sit a rounding error apart at 24 or 29.97 fps. */
const TOUCHING = 17_000;

export function layers(p: Project, us: number) {
  const out: Layer[] = [];
  const solo = p.tracks.some((t) => t.solo);
  const place = (track: Track, clip: Clip, under?: Layer["under"]) => {
    const local = us - clip.timeline_start_us;
    out.push({
      clip,
      asset: p.assets.find((a) => a.id === clip.asset_id),
      track,
      local,
      time: sourceSeconds(clip, local),
      under,
    });
  };
  for (const t of p.tracks) {
    if (!t.visible || (solo && !t.solo && t.kind === "audio")) continue;
    for (const c of t.clips) {
      if (c.timeline_start_us > us) break;
      if (!c.enabled || endOf(c) <= us) continue;
      const below = t.kind !== "audio" && c.text == null && beneath(t, c, us - c.timeline_start_us);
      if (below) place(t, below.clip, below.shift);
      place(t, c);
    }
  }
  return out;
}
export function property(c: Clip, key: string, time: number, fallback: number) {
  const ks = c.keyframes[key];
  if (!ks?.length) return fallback;
  return curve(ks, time);
}
export function level(c: Clip, t: Track, local: number) {
  const a = c.audio;
  if (t.muted || a.muted || c.freeze) return 0;
  const fi = a.fade_in_us ? Math.min(local / a.fade_in_us, 1) : 1;
  const fo = a.fade_out_us ? Math.min((c.duration_us - local) / a.fade_out_us, 1) : 1;
  const fade = (n: number) => n * n * (3 - 2 * n);
  return t.gain * property(c, "audio.gain", local, a.gain) * fade(clamp(fi, 0, 1)) * fade(clamp(fo, 0, 1));
}
type Side = { kind: TransitionKind; p: number };
function active(c: Clip, local: number, leaving: boolean): Side | undefined {
  const tr = leaving ? c.transition_out : c.transition_in;
  const elapsed = leaving ? c.duration_us - local : local;
  if (tr && tr.duration_us > 0 && elapsed >= 0 && elapsed < tr.duration_us)
    return { kind: tr.kind, p: elapsed / tr.duration_us };
}
/** The side a pushed clip arrives from. */
const pushes: Partial<Record<TransitionKind, [number, number]>> = {
  push_left: [1, 0],
  push_right: [-1, 0],
  push_up: [0, 1],
  push_down: [0, -1],
};
const wipes: Partial<Record<TransitionKind, [string, string]>> = {
  wipe_left: ["right", "left"],
  wipe_right: ["left", "right"],
  wipe_up: ["bottom", "top"],
  wipe_down: ["top", "bottom"],
};
/** What a transition does to a clip at one moment. Matches eval_clip_transition in compositor.rs. */
export function moment(c: Clip, local: number) {
  const m = {
    opacity: 1,
    x: 0,
    y: 0,
    scale: 1,
    blur: 0,
    /** Part of the picture left visible, measured from one side, or a growing circle. */
    reveal: null as null | { from: string; p: number },
    dip: undefined as FrameStyle["dip"],
  };
  for (const leaving of [false, true]) {
    const now = active(c, local, leaving);
    if (!now) continue;
    const { kind, p } = now;
    const from = pushes[kind];
    if (from) {
      const side = leaving ? p - 1 : 1 - p;
      m.x += from[0] * side;
      m.y += from[1] * side;
    } else if (wipes[kind]) m.reveal = { from: wipes[kind][+leaving], p };
    else if (kind === "iris") m.reveal = { from: "center", p };
    else if (kind === "dip_to_black" || kind === "dip_to_white")
      m.dip = { white: kind === "dip_to_white", progress: p };
    else {
      m.opacity *= p;
      if (kind === "zoom") m.scale *= leaving ? 1 + 0.15 * (1 - p) : 0.85 + 0.15 * p;
      if (kind === "blur") m.blur = 0.06 * (1 - p);
    }
  }
  return m;
}
/** Which clip shows through beneath a transition, and how far a push has moved it. */
function beneath(t: Track, c: Clip, local: number) {
  for (const leaving of [false, true]) {
    const now = active(c, local, leaving);
    if (!now || now.kind.startsWith("dip")) continue;
    const clip = t.clips.find(
      (o) =>
        o !== c &&
        o.enabled &&
        o.text == null &&
        (leaving
          ? !o.transition_in && Math.abs(o.timeline_start_us - endOf(c)) <= TOUCHING
          : !o.transition_out && Math.abs(endOf(o) - c.timeline_start_us) <= TOUCHING),
    );
    if (!clip) continue;
    const from = pushes[now.kind] ?? [0, 0];
    const along = leaving ? now.p : -now.p;
    return { clip, shift: { x: from[0] * along, y: from[1] * along } };
  }
}
/** How far past its own end a clip can be asked for, by a transition on the next one. */
export function overhang(t: Track, c: Clip) {
  const next = t.clips.find((o) => o !== c && Math.abs(o.timeline_start_us - endOf(c)) <= TOUCHING);
  return !c.transition_out && next?.transition_in ? next.transition_in.duration_us + TOUCHING : 0;
}

/** One frame of a title animation. Matches TextAnimation::at in model.rs. */
export function textMotion(kind: TextAnimation | undefined, local: number, duration: number) {
  const m = { opacity: 1, y: 0, scale: 1, reveal: 1 };
  if (!kind || kind === "none") return m;
  const span = clamp(duration / 3, 1, 500_000);
  const enter = clamp(local / span, 0, 1),
    leave = clamp((duration - local) / span, 0, 1);
  if (kind === "fade") m.opacity = Math.min(enter, leave);
  else if (kind === "rise") {
    m.opacity = Math.min(enter, leave);
    m.y = 0.06 * (1 - enter) ** 3;
  } else if (kind === "pop") {
    const n = enter - 1;
    m.scale = 1 + 2.7 * n ** 3 + 1.7 * n ** 2;
    m.opacity = Math.min(1, enter * 3, leave);
  } else m.reveal = clamp(local / clamp(duration / 2, 1, 2_000_000), 0, 1);
  return m;
}
const fonts: Record<TextFont, string> = {
  sans: '"Inter Variable",sans-serif',
  serif: '"Noto Serif",Georgia,serif',
  mono: '"JetBrains Mono Variable",monospace',
};
function wrap(ctx: CanvasRenderingContext2D, text: string, limit: number) {
  return text.split("\n").flatMap((line) => {
    const rows = [""];
    for (const word of line.split(/\s+/)) {
      const longer = (rows[rows.length - 1] + " " + word).trim();
      if (rows[rows.length - 1] && ctx.measureText(longer).width > limit) rows.push(word);
      else rows[rows.length - 1] = longer;
    }
    return rows;
  });
}
function drawText(ctx: CanvasRenderingContext2D, c: Clip, reveal: number, w: number, h: number) {
  const style = c.text_style ?? titleStyle(c.asset_id === "subtitle");
  const size = (style.font_size * h) / 1080;
  ctx.font = `600 ${size}px ${fonts[style.font ?? "sans"]}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  const rows = wrap(ctx, c.text!, w * 0.84);
  let left = Math.round(rows.join("").length * reveal);
  rows.forEach((row, i) => {
    const width = Math.min(w * 0.84, ctx.measureText(row).width);
    const x =
      style.align === "center" ? (w - width) / 2 : style.align === "left" ? w * 0.08 : w * 0.92 - width;
    const y = h * style.position_y + (i - (rows.length - 1) * 0.5) * size * 1.16;
    if (style.bg_opacity && row) {
      ctx.save();
      ctx.fillStyle = style.bg_color;
      ctx.globalAlpha *= style.bg_opacity;
      ctx.fillRect(x - size * 0.26, y - size * 0.66, width + 0.52 * size, size * 1.27);
      ctx.restore();
    }
    const shown = row.slice(0, Math.max(0, left));
    left -= row.length;
    if (!shown) return;
    const shadow = style.shadow ?? 0.55;
    if (shadow) {
      ctx.save();
      ctx.fillStyle = "#000";
      ctx.globalAlpha *= shadow;
      const off = Math.max(1, size * 0.05);
      ctx.fillText(shown, x + off, y + off, w * 0.84);
      ctx.restore();
    }
    if (style.stroke_width) {
      ctx.strokeStyle = style.stroke_color ?? "#14141c";
      // A stroke is centred on the outline, and half of it is under the letter.
      ctx.lineWidth = (2 * style.stroke_width * h) / 1080;
      ctx.strokeText(shown, x, y, w * 0.84);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(shown, x, y, w * 0.84);
  });
}
let spare: CanvasRenderingContext2D | undefined;
function textFrame(c: Clip, reveal: number, w: number, h: number) {
  const ctx = (spare ??= document.createElement("canvas").getContext("2d")!);
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  } else ctx.clearRect(0, 0, w, h);
  drawText(ctx, c, reveal, w, h);
  return ctx.canvas;
}
const graded = ["exposure", "contrast", "saturation", "temperature", "tint", "highlights"] as const;
const detailed = ["shadows", "whites", "blacks", "vibrance", "vignette", "sharpen"] as const;

export function drawLayers(
  ctx: CanvasRenderingContext2D,
  stack: Layer[],
  frames: Map<string, CanvasImageSource>,
  project?: Pick<Project, "plugins">,
) {
  const { width: w, height: h } = ctx.canvas;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  // Text tracks sit above the whole video stack, wherever they are in the list.
  const sorted = stack
    .filter((l) => l.track.kind !== "audio")
    .sort((a, b) => Number(a.track.kind === "subtitle") - Number(b.track.kind === "subtitle"));
  for (const { clip: c, local, asset, under } of sorted) {
    const adjustment = c.asset_id === "adjustment";
    const media = frames.get(c.id);
    if (c.text == null && !adjustment && !(media && asset)) continue;
    const m = under ? { ...moment(c, -1), ...under } : moment(c, local);
    const motion = textMotion(c.text != null ? c.text_style?.animation : "none", local, c.duration_us);
    const tr = c.transform;
    const read = (key: keyof typeof tr) => property(c, "transform." + key, local, tr[key]);
    ctx.save();
    ctx.translate(
      w * (0.5 + read("x") + m.x + tr.anchor_x),
      h * (0.5 + read("y") + m.y + motion.y + tr.anchor_y),
    );
    ctx.rotate((read("rotation_deg") * Math.PI) / 180);
    const zoom = m.scale * motion.scale;
    ctx.scale(read("scale_x") * zoom, read("scale_y") * zoom);
    ctx.translate(-w * (0.5 + tr.anchor_x), -h * (0.5 + tr.anchor_y));
    ctx.globalAlpha = clamp(read("opacity"), 0, 1) * m.opacity * motion.opacity;
    ctx.globalCompositeOperation =
      c.blend_mode === "normal"
        ? "source-over"
        : c.blend_mode === "add"
          ? "lighter"
          : c.blend_mode === "soft_light"
            ? "soft-light"
            : c.blend_mode;
    // Generated layers cover the frame. Media is fitted inside it.
    const fit = media && asset ? Math.min(w / Math.max(asset.width, 1), h / Math.max(asset.height, 1)) : 0;
    const sw = fit ? asset!.width * fit : w,
      sh = fit ? asset!.height * fit : h,
      left = (w - sw) / 2,
      top = (h - sh) / 2;
    const crop = c.crop;
    const cropped = !!crop && (crop.left || crop.right || crop.top || crop.bottom);
    const softCrop = cropped && crop.feather > 0 ? crop : undefined;
    if (adjustment || (cropped && !softCrop)) {
      const e = (!softCrop && crop) || { left: 0, right: 0, top: 0, bottom: 0 };
      ctx.beginPath();
      ctx.rect(
        left + e.left * sw,
        top + e.top * sh,
        sw * (1 - e.left - e.right),
        sh * (1 - e.top - e.bottom),
      );
      ctx.clip();
    }
    if (m.reveal) {
      const { from, p } = m.reveal;
      ctx.beginPath();
      if (from === "center")
        ctx.arc(w / 2, h / 2, p * (Math.hypot(sw / sh, 1) * 0.5 + 0.02) * sh, 0, Math.PI * 2);
      else
        ctx.rect(
          from === "right" ? left + sw * (1 - p) : left,
          from === "bottom" ? top + sh * (1 - p) : top,
          from === "left" || from === "right" ? sw * p : sw,
          from === "top" || from === "bottom" ? sh * p : sh,
        );
      ctx.clip();
    }
    const grade = { ...c.color };
    for (const key of [...graded, ...detailed]) grade[key] = property(c, "color." + key, local, grade[key]);
    const look = lookOf(c, local);
    look.blur = Math.max(look.blur, m.blur);
    const style: FrameStyle = {
      look,
      dip: m.dip,
      crop: softCrop,
      mask: maskNumbers(c, local, sw / sh),
      lut: lutNow(grade.lut_path),
    };
    if (adjustment) {
      const back = ctx.getTransform().inverse();
      style.toLayer = [back.a, (back.b * w) / h, (back.c * h) / w, back.d, back.e / w, back.f / h];
      // Its own shape is the mask. What shows through it is the picture so far.
      const result = colorFrame(ctx.canvas, grade, w, h, style);
      if (result !== ctx.canvas) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(result, 0, 0, w, h);
      }
    } else {
      const picture = c.text != null ? textFrame(c, motion.reveal, w, h) : media!;
      const source = pluginFrame(project, c, local, picture, sw, sh);
      ctx.drawImage(colorFrame(source, grade, sw, sh, style), left, top, sw, sh);
    }
    ctx.restore();
  }
}
