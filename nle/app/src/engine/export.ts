import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  canEncodeVideo,
  CanvasSink,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
} from "mediabunny";
import type { Clip, ExportOptions, MediaAsset, Project } from "../types";
import { clamp, duration, endOf, SECOND } from "./demoProject";
import { drawLayers, layers, level } from "./frame";
import { mediaBlob } from "./media";
import { offlineTrack, softLimit } from "./mixer";

let aac: Promise<boolean> | undefined;
async function canWriteAac() {
  if (!globalThis.AudioEncoder && !globalThis.VideoEncoder) return false;
  if (await canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000 })) return true;
  // Native encoders take precedence. Load WebAssembly only for a browser that lacks AAC.
  const { registerAacEncoder } = await import("@mediabunny/aac-encoder");
  registerAacEncoder();
  return canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000 });
}
export async function browserFormats(width: number, height: number, fps: number, sound: boolean) {
  const video = { width, height, frameRate: fps };
  const audio = { numberOfChannels: 2, sampleRate: 48000 };
  const [mp4, webm] = await Promise.all([
    Promise.all([canEncodeVideo("avc", video), !sound || (aac ??= canWriteAac())])
      .then((a) => a.every(Boolean))
      .catch(() => false),
    Promise.all([canEncodeVideo("vp9", video), !sound || canEncodeAudio("opus", audio)])
      .then((a) => a.every(Boolean))
      .catch(() => false),
  ]);
  return [...(mp4 ? ["mp4"] : []), ...(webm ? ["webm"] : [])];
}
const sampleRate = 48000;
async function mix(
  p: Project,
  from: number,
  to: number,
  signal: AbortSignal,
  getBlob: (asset: MediaAsset) => Promise<Blob>,
) {
  const solo = p.tracks.some((t) => t.solo);
  const decoded = new Map<string, AudioBuffer>();
  let ctx: OfflineAudioContext | undefined;
  let master: AudioNode | undefined;
  for (const t of p.tracks) {
    if (!t.visible || t.muted || !t.gain || (solo && !t.solo)) continue;
    for (const c of t.clips) {
      if (!c.enabled || c.audio.muted || endOf(c) <= from || c.timeline_start_us >= to) continue;
      const a = p.assets.find((a) => a.id === c.asset_id);
      if (!a?.has_audio) continue;
      ctx ??= new OfflineAudioContext(2, Math.ceil(((to - from) * sampleRate) / SECOND), sampleRate);
      signal.throwIfAborted();
      let data = decoded.get(a.id);
      if (!data) {
        const blob = await getBlob(a);
        try {
          data = await ctx.decodeAudioData(await blob.arrayBuffer());
        } catch {
          throw new Error("Could not decode the sound in " + a.name + ". Try desktop export.");
        }
        decoded.set(a.id, data);
      }
      signal.throwIfAborted();
      const start = Math.max(from, c.timeline_start_us);
      const local = start - c.timeline_start_us;
      const at = (start - from) / SECOND;
      const length = (Math.min(to, endOf(c)) - start) / SECOND;
      const src = ctx.createBufferSource();
      src.buffer = data;
      src.playbackRate.value = c.speed;
      const trim = ctx.createGain(),
        pan = ctx.createStereoPanner();
      pan.pan.value = clamp(t.pan + c.audio.pan, -1, 1);
      const n = Math.max(2, Math.ceil(length * 100) + 1);
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) curve[i] = level(c, t, local + (length * SECOND * i) / (n - 1));
      trim.gain.setValueCurveAtTime(curve, at, length);
      master ??= softLimit(ctx).input;
      offlineTrack(ctx, src, t).connect(trim).connect(pan).connect(master);
      src.start(at, (c.source_in_us + local * c.speed) / SECOND);
      src.stop(at + length);
    }
  }
  return ctx?.startRendering();
}

// One sequential decoder per visible clip. A seek to each frame would repeatedly decode the same GOP.
async function* readFrames(
  blob: Blob,
  a: MediaAsset,
  c: Clip,
  first: number,
  end: number,
  when: (frame: number) => number,
  signal: AbortSignal,
) {
  if (a.kind === "image") {
    const image = await createImageBitmap(blob);
    try {
      for (let i = first; i < end && when(i) < endOf(c); i++) yield image;
    } finally {
      image.close();
    }
    return;
  }
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw new Error("Cannot decode " + a.name + ". Use desktop export for this codec.");
    const sink = new CanvasSink(track, { poolSize: 2 });
    const origin = Math.max(0, await track.getFirstTimestamp());
    function* stamps() {
      for (let i = first; i < end && when(i) < endOf(c); i++) {
        signal.throwIfAborted();
        yield (
          origin +
          clamp(
            (c.source_in_us + (when(i) - c.timeline_start_us) * c.speed) / SECOND,
            0,
            Math.max(0, a.duration_us / SECOND - 0.0001),
          )
        );
      }
    }
    for await (const pic of sink.canvasesAtTimestamps(stamps())) {
      if (!pic) throw new Error("Missing frame in " + a.name + ". Check the clip trim.");
      yield pic.canvas;
    }
  } finally {
    input.dispose();
  }
}
export async function renderMovie(
  p: Project,
  o: ExportOptions,
  signal: AbortSignal,
  onProgress: (n: number) => void,
) {
  const w = o.width ?? p.settings.width,
    h = o.height ?? p.settings.height,
    fps = o.fps ?? p.settings.fps;
  const from = o.use_in_out_range ? (p.in_point_us ?? 0) : 0;
  const to = o.use_in_out_range ? Math.min(duration(p), p.out_point_us ?? Infinity) : duration(p);
  if (to <= from) throw new Error("The selected range is empty.");
  const count = Math.ceil(((to - from) * fps) / SECOND - 1e-8),
    when = (i: number) => from + Math.round((i * SECOND) / fps);
  const blobs = new Map<string, Promise<Blob>>();
  function getBlob(a: MediaAsset) {
    if (a.offline) throw new Error("Relink " + a.name + " before export.");
    if (!blobs.has(a.id)) blobs.set(a.id, mediaBlob(a));
    return blobs.get(a.id)!;
  }
  for (const t of p.tracks) {
    if (!t.visible) continue;
    for (const c of t.clips) {
      if (!c.enabled || c.text != null || endOf(c) <= from || c.timeline_start_us >= to) continue;
      const a = p.assets.find((a) => a.id === c.asset_id);
      if (!a || a.offline) throw new Error("Relink " + c.name + " before export.");
      void getBlob(a).catch(() => {});
    }
  }
  const mixdown = await mix(p, from, to, signal, getBlob);
  signal.throwIfAborted();
  const formats = await browserFormats(w, h, fps, !!mixdown);
  const format = o.format ?? formats[0];
  if (!format || !formats.includes(format))
    throw new Error("Your browser cannot encode this format. Choose another format or use the desktop app.");
  const mp4 = format === "mp4";
  const target = new BufferTarget();
  const output = new Output({
    target,
    format: mp4 ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(),
  });
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.imageSmoothingQuality = "high";
  const video = new CanvasSource(canvas, {
    codec: mp4 ? "avc" : "vp9",
    bitrate: (o.video_bitrate_kbps || 8000) * 1000,
    keyFrameInterval: 2,
  });
  output.addVideoTrack(video, { frameRate: fps });
  const audio = mixdown
    ? new AudioBufferSource({ codec: mp4 ? "aac" : "opus", bitrate: (o.audio_bitrate_kbps || 192) * 1000 })
    : null;
  if (audio) output.addAudioTrack(audio);
  const decoders = new Map<string, ReturnType<typeof readFrames>>();
  await document.fonts.ready;
  try {
    await output.start();
    if (mixdown && audio) {
      await audio.add(mixdown);
      audio.close();
    }
    let last = -1;
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const t = when(i),
        stack = layers(p, t);
      const frames = new Map<string, CanvasImageSource>();
      for (const { track, clip: c, asset: a } of stack) {
        if (!a || track.kind === "audio" || a.kind === "audio") continue;
        let reader = decoders.get(c.id);
        if (!reader) {
          reader = readFrames(await getBlob(a), a, c, i, count, when, signal);
          decoders.set(c.id, reader);
        }
        const frame = await reader.next();
        if (frame.done) throw new Error("Unexpected end of " + a.name);
        frames.set(c.id, frame.value);
      }
      drawLayers(ctx, stack, frames);
      for (const [k, r] of decoders)
        if (!frames.has(k)) {
          await r.return();
          decoders.delete(k);
        }
      await video.add(i / fps, Math.min(1 / fps, (to - from) / SECOND - i / fps));
      const n = Math.floor((i / count) * 99);
      if (n !== last) {
        onProgress(n);
        last = n;
      }
      if (i % 12 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    video.close();
    signal.throwIfAborted();
    await output.finalize();
    return new Blob([target.buffer!], { type: mp4 ? "video/mp4" : "video/webm" });
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    await Promise.allSettled(Array.from(decoders.values(), (r) => r.return()));
    canvas.width = canvas.height = 1;
  }
}
