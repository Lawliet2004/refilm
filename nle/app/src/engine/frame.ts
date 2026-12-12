import type { Clip, ClipTransition, MediaAsset, Project, Track } from "../types";
import { colorFrame } from "./color";
import { clamp, endOf, SECOND, titleStyle } from "./demoProject";

export type Layer = { clip: Clip; asset?: MediaAsset; track: Track; local: number; time: number };
export function layers(p: Project, us: number) {
  const out: Layer[] = [];
  const solo = p.tracks.some((t) => t.solo);
  for (const t of p.tracks) {
    if (!t.visible || (solo && !t.solo && t.kind === "audio")) continue;
    for (const c of t.clips) {
      if (c.timeline_start_us > us) break;
      if (!c.enabled || endOf(c) <= us) continue;
      const local = us - c.timeline_start_us;
      out.push({
        clip: c,
        asset: p.assets.find((a) => a.id === c.asset_id),
        track: t,
        local,
        time: (local * c.speed + c.source_in_us) / SECOND,
      });
    }
  }
  return out;
}
export function property(c: Clip, key: string, time: number, fallback: number) {
  const ks = c.keyframes[key];
  if (!ks?.length) return fallback;
  const i = ks.findIndex((k) => k.time_us >= time);
  if (i === 0) return ks[0].value;
  if (i < 0) return ks[ks.length - 1].value;
  const a = ks[i - 1],
    b = ks[i];
  const x = (time - a.time_us) / Math.max(1, b.time_us - a.time_us);
  const t =
    a.easing === "hold"
      ? 0
      : a.easing === "ease_in"
        ? x * x
        : a.easing === "ease_out"
          ? 1 - (1 - x) ** 2
          : a.easing === "ease_in_out"
            ? x < 0.5
              ? 2 * x * x
              : 1 - 2 * (1 - x) ** 2
            : x;
  return a.value + (b.value - a.value) * t;
}
export function level(c: Clip, t: Track, local: number) {
  const a = c.audio;
  if (t.muted || a.muted) return 0;
  const fi = a.fade_in_us ? Math.min(local / a.fade_in_us, 1) : 1;
  const fo = a.fade_out_us ? Math.min((c.duration_us - local) / a.fade_out_us, 1) : 1;
  const fade = (n: number) => n * n * (3 - 2 * n);
  return t.gain * property(c, "audio.gain", local, a.gain) * fade(clamp(fi, 0, 1)) * fade(clamp(fo, 0, 1));
}
function transition(
  ctx: CanvasRenderingContext2D,
  tr: ClipTransition | undefined | null,
  elapsed: number,
  w: number,
  h: number,
) {
  if (!tr || tr.duration_us <= 0 || elapsed >= tr.duration_us) return;
  const f = clamp(elapsed / tr.duration_us, 0, 1);
  if (tr.kind.startsWith("wipe")) {
    const horiz = tr.kind === "wipe_left" || tr.kind === "wipe_right";
    ctx.beginPath();
    ctx.rect(
      tr.kind === "wipe_left" ? w * (1 - f) : 0,
      tr.kind === "wipe_up" ? h * (1 - f) : 0,
      horiz ? w * f : w,
      horiz ? h : h * f,
    );
    ctx.clip();
  } else if (tr.kind === "push_left") ctx.translate(w * (1 - f), 0);
  else {
    if (tr.kind === "dip_to_white" || tr.kind === "dip_to_black") {
      ctx.fillStyle = tr.kind === "dip_to_white" ? "white" : "black";
      ctx.fillRect(0, 0, w, h);
    }
    if (tr.kind === "zoom") {
      ctx.translate(w / 2, h / 2);
      ctx.scale(1.5 - f * 0.5, 1.5 - f * 0.5);
      ctx.translate(-w / 2, -h / 2);
    }
    ctx.globalAlpha *= f;
  }
}
export function drawLayers(
  ctx: CanvasRenderingContext2D,
  stack: Layer[],
  frames: Map<string, CanvasImageSource>,
) {
  const { width: w, height: h } = ctx.canvas;
  ctx.fillStyle = "#060607";
  ctx.fillRect(0, 0, w, h);
  const sorted = stack
    .filter((l) => l.track.kind !== "audio")
    .sort((a, b) => Number(!!a.clip.text) - Number(!!b.clip.text));
  for (const { clip: c, local, asset } of sorted) {
    const src = frames.get(c.id);
    const tr = c.transform;
    if (c.text == null && !src) continue;
    ctx.save();
    transition(ctx, c.transition_in, local, w, h);
    transition(ctx, c.transition_out, c.duration_us - local, w, h);
    const read = (key: keyof typeof tr) => property(c, "transform." + key, local, tr[key]);
    ctx.translate(w * (0.5 + read("x")), h * (0.5 + read("y")));
    ctx.rotate((read("rotation_deg") * Math.PI) / 180);
    ctx.scale(read("scale_x"), read("scale_y"));
    ctx.translate(-w * 0.5, -h * 0.5);
    ctx.globalAlpha *= clamp(read("opacity"), 0, 1);
    ctx.globalCompositeOperation =
      c.blend_mode === "normal"
        ? "source-over"
        : c.blend_mode === "add"
          ? "lighter"
          : c.blend_mode === "soft_light"
            ? "soft-light"
            : c.blend_mode;
    if (c.text != null) {
      const style = c.text_style ?? titleStyle(c.asset_id === "subtitle");
      const size = (style.font_size * h) / 1080;
      ctx.font = `600 ${size}px "Inter Variable",sans-serif`;
      ctx.textBaseline = "middle";
      ctx.textAlign = style.align;
      const rows = c.text.split("\n");
      rows.forEach((row, i) => {
        const x = style.align === "center" ? w / 2 : style.align === "left" ? w * 0.08 : w * 0.92;
        const y = h * style.position_y + (i - (rows.length - 1) * 0.5) * size * 1.16;
        const width = Math.min(w * 0.84, ctx.measureText(row).width);
        if (style.bg_opacity) {
          ctx.save();
          ctx.fillStyle = style.bg_color;
          ctx.globalAlpha *= style.bg_opacity;
          const origin = x - (style.align === "center" ? width * 0.5 : style.align === "left" ? 0 : width);
          ctx.fillRect(origin - size * 0.26, y - size * 0.66, width + 0.52 * size, size * 1.27);
          ctx.restore();
        }
        if (style.stroke_width) {
          ctx.strokeStyle = "#14141c";
          ctx.lineWidth = (style.stroke_width * h) / 1080;
          ctx.strokeText(row, x, y, w * 0.84);
        }
        ctx.fillStyle = style.color;
        ctx.fillText(row, x, y, w * 0.84);
      });
    } else if (asset && src) {
      const fit = Math.min(w / Math.max(asset.width, 1), h / Math.max(asset.height, 1));
      const sw = asset.width * fit,
        sh = asset.height * fit,
        left = (w - sw) / 2,
        top = (h - sh) / 2;
      const crop = c.crop;
      if (crop) {
        ctx.beginPath();
        ctx.rect(
          left + crop.left * sw,
          top + crop.top * sh,
          sw * (1 - crop.left - crop.right),
          sh * (1 - crop.top - crop.bottom),
        );
        ctx.clip();
      }
      const g = c.color;
      const graded = colorFrame(
        src,
        {
          ...g,
          exposure: property(c, "color.exposure", local, g.exposure),
          contrast: property(c, "color.contrast", local, g.contrast),
          saturation: property(c, "color.saturation", local, g.saturation),
          temperature: property(c, "color.temperature", local, g.temperature),
        },
        sw,
        sh,
      );
      ctx.drawImage(graded, left, top, sw, sh);
    }
    ctx.restore();
  }
}
