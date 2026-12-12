import type { AudioLevels, MediaAsset, Project } from "../types";
import { SECOND, clamp, duration } from "./demoProject";
import { drawLayers, layers, level } from "./frame";
import { mediaUrl } from "./media";
import { Mixer, blankLevels } from "./mixer";
import { monitorChanged, monitorClosed } from "./scopes";

type Media = HTMLVideoElement | HTMLImageElement;
interface Entry {
  source: Media;
  url: string;
  used: number;
}

export class BrowserPlayer {
  private media = new Map<string, Entry>();
  private ctx: CanvasRenderingContext2D;
  private disposed = false;
  private schedule = 0;
  private paint?: () => void;
  private nextId = 0;
  private starting = new Set<string>();
  private mixer?: Mixer;
  private metersActive = false;
  private onLevels: (levels: AudioLevels) => void;
  constructor(
    canvas: HTMLCanvasElement,
    onLevels: (levels: AudioLevels) => void,
    private onPaint?: () => void,
  ) {
    this.onLevels = onLevels;
    this.ctx = canvas.getContext("2d", { alpha: false })!;
  }
  private request = () => {
    if (this.disposed || this.schedule) return;
    this.schedule = requestAnimationFrame(() => {
      this.schedule = 0;
      this.paint?.();
    });
  };
  private unload(key: string, entry: Entry) {
    const el = entry.source;
    el.onload = null;
    if (el instanceof HTMLVideoElement) {
      this.mixer?.release(el);
      el.onloadeddata = el.onseeked = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    this.media.delete(key);
    this.starting.delete(key);
  }
  private getMedia(key: string, a: MediaAsset) {
    const url = mediaUrl(a);
    if (!url) return;
    let entry = this.media.get(key);
    if (entry?.url !== url) {
      if (entry) this.unload(key, entry);
      const el = a.kind === "image" ? new Image() : document.createElement("video");
      if (el instanceof HTMLVideoElement) {
        el.preload = "auto";
        el.playsInline = true;
        el.muted = true;
        el.onloadeddata = el.onseeked = this.request;
      } else el.onload = this.request;
      el.src = url;
      entry = { url, source: el, used: 0 };
      this.media.set(key, entry);
    }
    entry.used = ++this.nextId;
    return entry.source;
  }
  render(p: Project, us: number, rate: number, volume: number) {
    const paint = () => {
      if (this.disposed) return;
      const d = duration(p);
      const t = us === d ? Math.max(0, d - 1) : us;
      const stack = layers(p, t);
      const active = new Set<string>();
      const frames = new Map<string, CanvasImageSource>();
      const solo = p.tracks.some((t) => t.solo);
      let waiting = false;
      for (const layer of stack) {
        const { clip: c, asset: a, track, local } = layer;
        if (!a || a.offline) continue;
        const el = this.getMedia(c.id, a);
        if (!el) continue;
        active.add(c.id);
        if (el instanceof HTMLVideoElement) {
          const gain = level(c, track, local) * volume;
          el.muted = !a.has_audio || gain <= 0 || rate <= 0 || (solo && !track.solo);
          if (a.has_audio && rate > 0 && typeof AudioContext !== "undefined") {
            try {
              this.mixer ??= new Mixer();
              this.mixer.update(el, track, el.muted ? 0 : gain, track.pan + c.audio.pan);
            } catch {
              el.volume = clamp(gain, 0, 1);
            }
          } else el.volume = clamp(gain, 0, 1);
          const speed = c.speed * rate;
          const run = speed >= 0.0625 && speed <= 16;
          if (!run && !el.paused) el.pause();
          if (run && el.playbackRate !== speed) el.playbackRate = speed;
          const goal = clamp(layer.time, 0, Math.max(0, (el.duration || a.duration_us / SECOND) - 0.001));
          if (
            el.readyState >= 1 &&
            Math.abs(goal - el.currentTime) > (run ? 0.095 : 0.003) &&
            (!el.seeking || !rate)
          ) {
            el.currentTime = goal;
          }
          if (run && el.paused && !this.starting.has(c.id) && !el.ended) {
            this.starting.add(c.id);
            void el
              .play()
              .catch(() => {})
              .finally(() => this.starting.delete(c.id));
          }
          if (track.kind === "audio") continue;
          if (el.readyState < 2 || el.seeking) {
            waiting = true;
            continue;
          }
        } else if (!el.complete || !el.naturalWidth) {
          waiting = true;
          continue;
        }
        frames.set(c.id, el);
      }
      for (const [key, entry] of this.media) {
        if (!active.has(key) && entry.source instanceof HTMLVideoElement && !entry.source.paused)
          entry.source.pause();
      }
      // Preload only the next edit on each visible lane. Detached players never
      // accumulate as the playhead crosses long sequences.
      if (rate > 0) {
        for (const track of p.tracks) {
          if (!track.visible) continue;
          const c = track.clips.find(
            (c) => c.enabled && c.timeline_start_us > t && c.timeline_start_us < t + SECOND,
          );
          const asset = c && p.assets.find((a) => a.id === c.asset_id);
          if (asset && c && !asset.offline && !this.media.has(c.id)) {
            const el = this.getMedia(c.id, asset);
            if (el instanceof HTMLVideoElement) el.currentTime = c.source_in_us / SECOND;
          }
        }
      }
      if (this.media.size > active.size + 4) {
        const oldest = Array.from(this.media)
          .filter(([key]) => !active.has(key))
          .sort((a, b) => a[1].used - b[1].used);
        oldest.slice(0, -4).forEach(([k, entry]) => this.unload(k, entry));
      }
      if (this.mixer && rate > 0) {
        const levels = this.mixer.levels();
        if (levels) {
          this.onLevels(levels);
          this.metersActive = true;
        }
      } else if (this.metersActive) {
        this.metersActive = false;
        this.onLevels(blankLevels());
      }
      if (!waiting) {
        drawLayers(this.ctx, stack, frames);
        monitorChanged(this.ctx.canvas);
        this.onPaint?.();
        this.onPaint = undefined;
      }
    };
    this.paint = paint;
    paint();
  }
  dispose() {
    this.disposed = true;
    monitorClosed(this.ctx.canvas);
    cancelAnimationFrame(this.schedule);
    this.media.forEach((entry, key) => this.unload(key, entry));
    this.mixer?.close();
  }
}
