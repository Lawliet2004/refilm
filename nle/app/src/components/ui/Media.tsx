import { AudioWave, MediaBin } from "./StudioIcons";
import { FileWarning } from "lucide-react";
import { useEffect, useRef } from "react";
import { clamp, sampleName } from "../../engine/demoProject";
import { useStudioStore as useStudio } from "../../store/useStudioStore";
import type { MediaAsset } from "../../types";

export function Thumb({
  asset,
  position = 0.33,
  className = "",
  cover,
}: {
  asset: MediaAsset;
  position?: number;
  className?: string;
  cover?: { width: number; height: number };
}) {
  const list = useStudio((s) => s.thumbnails[asset.id]);
  const name = sampleName(asset);
  const index = Math.floor(clamp(position, 0, 0.9999) * (name ? 8 : (list?.length ?? 0)));
  // A sprite is eight frames wide. Size one complete 16:9 frame to cover
  // the cell, then crop its edges. Scaling the sheet to a narrow cell
  // instead would stretch the subject or reveal the adjacent frame.
  const coverWidth = name && cover ? Math.max(cover.width, (cover.height * 16) / 9) : 0;
  const frame = name ? "/reel/" + name + ".webp" : list?.[index];
  if (asset.offline)
    return (
      <span className="thumb offline">
        <FileWarning size={21} />
      </span>
    );
  if (asset.kind === "audio")
    return (
      <span className="thumb audio-art">
        <AudioWave />
        <Wave asset={asset} />
      </span>
    );
  return (
    <span
      aria-hidden
      className={"thumb " + className}
      style={
        frame
          ? {
              ...(coverWidth ? { width: coverWidth, height: (coverWidth * 9) / 16 } : {}),
              backgroundImage: "url(" + JSON.stringify(frame) + ")",
              backgroundSize: name ? "800% 100%" : "cover",
              backgroundPosition: name ? (index / 7) * 100 + "% center" : "center",
            }
          : undefined
      }
    >
      {!frame && <MediaBin size={19} />}
    </span>
  );
}

export function Wave({
  asset,
  start = 0,
  length = 1,
  gain = 1,
  fadeIn = 0,
  fadeOut = 0,
  warp,
}: {
  asset: MediaAsset;
  start?: number;
  length?: number;
  gain?: number;
  fadeIn?: number;
  fadeOut?: number;
  /** Position in the media for each point along the width, when it is not a straight run. */
  warp?: (along: number) => number;
}) {
  const peaks = useStudio((s) => s.waveforms[asset.id]);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !peaks?.length) return;
    function draw() {
      if (!el || !peaks) return;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(2, devicePixelRatio, 8192 / w);
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      const ctx = el.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.fillStyle = getComputedStyle(el).color;
      const cnt = peaks.length;
      for (let x = 0; x < w; x += 1.8) {
        const f = x / w;
        const g = Math.min(1, (x + 1.8) / w);
        const from = (warp ? warp(f) : start + f * length) * cnt,
          to = (warp ? warp(g) : start + g * length) * cnt;
        const a = Math.max(0, Math.min(from, to)),
          b = Math.max(from, to);
        let amp = 0;
        for (let k = Math.floor(a); k < Math.min(Math.ceil(b), cnt); k++)
          amp = Math.max(amp, Math.abs(peaks[k]));
        const fade = Math.min(1, fadeIn ? f / fadeIn : 1, fadeOut ? (1 - f) / fadeOut : 1);
        const height = Math.max(1, Math.min(1, Math.pow(amp, 0.84) * gain * fade) * h);
        ctx.fillRect(x, (h - height) / 2, 1.36, height);
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    draw();
    return () => observer.disconnect();
  }, [peaks, start, length, gain, fadeIn, fadeOut, warp]);
  return <canvas aria-hidden ref={canvas} className="wave" />;
}
