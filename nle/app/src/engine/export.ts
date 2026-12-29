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
import { drawLayers, layers, level, overhang } from "./frame";
import { loadLut } from "./lut";
import { mediaBlob } from "./media";
import { offlineTrack, softLimit } from "./mixer";
import { isSteady, sourceSeconds } from "./timing";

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
/** The sound of a clip that plays backwards or changes speed, sample by sample. */
export function retimed(ctx: BaseAudioContext, data: AudioBuffer, c: Clip, local: number, length: number) {
  const count = Math.max(1, Math.ceil(length * sampleRate));
  const out = ctx.createBuffer(data.numberOfChannels, count, sampleRate);
  const positions = new Float64Array(count);
  for (let i = 0; i < count; i++)
    positions[i] = sourceSeconds(c, local + (i / sampleRate) * SECOND) * data.sampleRate;
  for (let ch = 0; ch < data.numberOfChannels; ch++) {
    const from = data.getChannelData(ch),
      to = out.getChannelData(ch);
    for (let i = 0; i < count; i++) {
      const at = Math.floor(positions[i]),
        a = from[at] ?? 0;
      to[i] = a + ((from[at + 1] ?? a) - a) * (positions[i] - at);
    }
  }
  return out;
}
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
      const steady = isSteady(c);
      src.buffer = steady ? data : retimed(ctx, data, c, local, length);
      src.playbackRate.value = steady ? c.speed : 1;
      const trim = ctx.createGain(),
        pan = ctx.createStereoPanner();
      pan.pan.value = clamp(t.pan + c.audio.pan, -1, 1);
      const n = Math.max(2, Math.ceil(length * 100) + 1);
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) curve[i] = level(c, t, local + (length * SECOND * i) / (n - 1));
      trim.gain.setValueCurveAtTime(curve, at, length);
      master ??= softLimit(ctx).input;
      offlineTrack(ctx, src, t).connect(trim).connect(pan).connect(master);
      src.start(at, steady ? sourceSeconds(c, local) : 0);
      src.stop(at + length);
    }
  }
  return ctx?.startRendering();
}

/** Video only decodes forwards, so a reversed clip is read in short runs. */
const RUN = 12;
// One sequential decoder per visible clip. A seek to each frame would repeatedly decode the same GOP.
async function* readFrames(
  blob: Blob,
  a: MediaAsset,
  c: Clip,
  first: number,
  end: number,
  until: number,
  when: (frame: number) => number,
  signal: AbortSignal,
) {
  if (a.kind === "image") {
    const image = await createImageBitmap(blob);
    try {
      for (let i = first; i < end && when(i) < until; i++) yield image;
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
    const sink = new CanvasSink(track, { poolSize: c.reverse ? RUN + 2 : 2 });
    const origin = Math.max(0, await track.getFirstTimestamp());
    const stamp = (i: number) =>
      origin +
      clamp(sourceSeconds(c, when(i) - c.timeline_start_us), 0, Math.max(0, a.duration_us / SECOND - 0.0001));
    const missing = () => new Error("Missing frame in " + a.name + ". Check the clip trim.");
    if (c.reverse && !c.freeze) {
      for (let i = first; i < end && when(i) < until;) {
        signal.throwIfAborted();
        const times: number[] = [];
        while (times.length < RUN && i < end && when(i) < until) times.unshift(stamp(i++));
        const run: CanvasImageSource[] = [];
        for await (const pic of sink.canvasesAtTimestamps(times)) {
          if (!pic) throw missing();
          run.unshift(pic.canvas);
        }
        yield* run;
      }
      return;
    }
    function* stamps() {
      for (let i = first; i < end && when(i) < until; i++) {
        signal.throwIfAborted();
        yield stamp(i);
      }
    }
    for await (const pic of sink.canvasesAtTimestamps(stamps())) {
      if (!pic) throw missing();
      yield pic.canvas;
    }
  } finally {
    input.dispose();
  }
}
/** Every lookup table must be ready before the first frame is drawn. */
async function loadLuts(p: Project) {
  for (const c of p.tracks.flatMap((t) => t.clips))
    if (c.enabled && c.color.lut_path && !(await loadLut(c.color.lut_path)))
      throw new Error("The LUT on " + c.name + " is missing. Choose the .cube file again.");
}
/** One full-size picture of the sequence. */
export async function renderStill(p: Project, time: number) {
  const canvas = document.createElement("canvas");
  canvas.width = p.settings.width;
  canvas.height = p.settings.height;
  const signal = new AbortController().signal;
  const stack = layers(p, time);
  const frames = new Map<string, CanvasImageSource>();
  const open: ReturnType<typeof readFrames>[] = [];
  await Promise.all([document.fonts.ready, loadLuts(p)]);
  try {
    for (const { clip: c, asset: a, track } of stack) {
      if (!a || track.kind === "audio" || a.kind === "audio") continue;
      if (a.offline) throw new Error("Relink " + a.name + " first.");
      const reader = readFrames(await mediaBlob(a), a, c, 0, 1, Infinity, () => time, signal);
      open.push(reader);
      const frame = await reader.next();
      if (!frame.done) frames.set(c.id, frame.value);
    }
    drawLayers(canvas.getContext("2d", { alpha: false })!, stack, frames, p);
  } finally {
    await Promise.allSettled(open.map((r) => r.return()));
  }
  return new Promise<Blob>((done, fail) =>
    canvas.toBlob((b) => (b ? done(b) : fail(new Error("The picture could not be encoded."))), "image/png"),
  );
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
      if (
        !c.enabled ||
        c.text != null ||
        c.asset_id === "adjustment" ||
        endOf(c) <= from ||
        c.timeline_start_us >= to
      )
        continue;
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
  await Promise.all([document.fonts.ready, loadLuts(p)]);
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
          reader = readFrames(await getBlob(a), a, c, i, count, endOf(c) + overhang(track, c), when, signal);
          decoders.set(c.id, reader);
        }
        const frame = await reader.next();
        if (frame.done) throw new Error("Unexpected end of " + a.name);
        frames.set(c.id, frame.value);
      }
      drawLayers(ctx, stack, frames, p);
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
