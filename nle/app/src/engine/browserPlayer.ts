import type { AudioLevels, MediaAsset, Project } from "../types";
import { SECOND, clamp, duration } from "./demoProject";
import { drawLayers, layers, level } from "./frame";
import { onLut } from "./lut";
import { mediaUrl } from "./media";
import { Mixer, blankLevels } from "./mixer";
import { velocity } from "./timing";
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
  private stopLut: () => void;
  private schedule = 0;
  private paint?: () => void;
  private nextId = 0;
  private starting = new Set<string>();
  private mixer?: Mixer;
  private metersActive = false;
  /** Videos that showed a new picture since the last draw. */
  private presented = new Set<string>();
  private drawn: { p?: Project; frame: number; view: string } = { frame: -1, view: "" };
  private onLevels: (levels: AudioLevels) => void;
  constructor(
    canvas: HTMLCanvasElement,
    onLevels: (levels: AudioLevels) => void,
    private onPaint?: () => void,
    private measured = true,
  ) {
    this.onLevels = onLevels;
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    this.stopLut = onLut(this.request);
  }
  private request = () => {
    if (this.disposed || this.schedule) return;
    this.schedule = requestAnimationFrame(() => {
      this.schedule = 0;
      // Media finished loading or seeking, so the last draw is out of date.
      this.drawn.frame = -1;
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
    this.presented.delete(key);
  }
  private watch(key: string, el: HTMLVideoElement) {
    if (!el.requestVideoFrameCallback) return;
    const seen = () => {
      if (this.disposed || this.media.get(key)?.source !== el) return;
      this.presented.add(key);
      el.requestVideoFrameCallback(seen);
    };
    el.requestVideoFrameCallback(seen);
  }
  /**
   * Displays refresh faster than sequences play. While playing, compose each
   * sequence frame once, when its video arrives. Everything else draws at once.
   */
  private due(p: Project, frame: number, view: string, running: string[]) {
    const last = this.drawn;
    if (last.p !== p || last.view !== view || frame < last.frame || frame > last.frame + 1) return true;
    if (frame === last.frame) return false;
    return (
      !running.length ||
      running.some((key) => {
        const el = this.media.get(key)?.source;
        return this.presented.has(key) || !(el as HTMLVideoElement).requestVideoFrameCallback;
      })
    );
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
        // Exports change pitch with speed, so the preview does too.
        el.preservesPitch = false;
        el.onloadeddata = el.onseeked = this.request;
      } else el.onload = this.request;
      el.src = url;
      entry = { url, source: el, used: 0 };
      this.media.set(key, entry);
      if (el instanceof HTMLVideoElement) this.watch(key, el);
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
      const running: string[] = [];
      let waiting = false;
      for (const layer of stack) {
        const { clip: c, asset: a, track, local, under } = layer;
        if (!a || a.offline) continue;
        const el = this.getMedia(c.id, a);
        if (!el) continue;
        active.add(c.id);
        if (el instanceof HTMLVideoElement) {
          const gain = under ? 0 : level(c, track, local) * volume;
          el.muted = !a.has_audio || gain <= 0 || rate <= 0 || (solo && !track.solo);
          if (a.has_audio && rate > 0 && typeof AudioContext !== "undefined") {
            try {
              this.mixer ??= new Mixer();
              this.mixer.update(el, track, el.muted ? 0 : gain, track.pan + c.audio.pan);
            } catch {
              el.volume = clamp(gain, 0, 1);
            }
          } else el.volume = clamp(gain, 0, 1);
          // Browsers cannot play backwards. Those clips step from frame to frame.
          const speed = c.freeze ? 0 : velocity(c, local) * rate;
          const run = speed >= 0.0625 && speed <= 16;
          if (!run && !el.paused) el.pause();
          if (run && Math.abs(el.playbackRate - speed) > speed * 0.01) el.playbackRate = speed;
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
          if (!el.paused) running.push(c.id);
        } else if (track.kind === "audio") continue;
        else if (!el.complete || !el.naturalWidth) {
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
      const { canvas } = this.ctx;
      const frame = Math.floor((t * p.settings.fps) / SECOND + 0.001);
      const view = [canvas.width, canvas.height, ...frames.keys()].join();
      if (!waiting && (rate <= 0 || this.due(p, frame, view, running))) {
        this.drawn = { p, frame, view };
        this.presented.clear();
        drawLayers(this.ctx, stack, frames, p);
        if (this.measured) monitorChanged(this.ctx.canvas);
        this.onPaint?.();
        this.onPaint = undefined;
      }
    };
    this.paint = paint;
    paint();
  }
  dispose() {
    this.disposed = true;
    this.stopLut();
    if (this.measured) monitorClosed(this.ctx.canvas);
    cancelAnimationFrame(this.schedule);
    this.media.forEach((entry, key) => this.unload(key, entry));
    this.mixer?.close();
  }
}
