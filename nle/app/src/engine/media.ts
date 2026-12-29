import type { MediaAsset, Project } from "../types";
import { isTauriRuntime } from "./commandBus";
import { id, sampleName, SECOND } from "./demoProject";

const urls = new Map<string, string>();
const sources = new Map<string, File>();
let database: Promise<IDBDatabase> | undefined;
function library() {
  return (database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("refilm-media", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}
export async function stored(key: string, value?: File) {
  const db = await library();
  return new Promise<File | undefined>((resolve, reject) => {
    const tx = db.transaction("files", value ? "readwrite" : "readonly");
    const store = tx.objectStore("files");
    const request = value ? store.put(value, key) : store.get(key);
    tx.oncomplete = () => resolve(value ?? (request.result as File));
    tx.onabort = () => reject(tx.error);
  });
}
export function mediaUrl(asset: MediaAsset) {
  const name = sampleName(asset);
  if (name) return "/reel/" + name + (asset.kind === "audio" ? ".mp3" : ".mp4");
  return urls.get(asset.path) ?? "";
}
export async function mediaBlob(asset: MediaAsset): Promise<Blob> {
  const src = sources.get(asset.path);
  if (src) return src;
  const url = mediaUrl(asset);
  if (!url) throw new Error("Relink " + asset.name + " first.");
  const res = await fetch(url);
  if (!res.ok) throw new Error("Could not load " + asset.name);
  return res.blob();
}
function register(path: string, file: File) {
  if (urls.has(path)) URL.revokeObjectURL(urls.get(path)!);
  sources.set(path, file);
  urls.set(path, URL.createObjectURL(file));
}
export function releaseExcept(project: Project) {
  const keep = new Set(project.assets.map((a) => a.path));
  for (const [key, url] of urls) {
    if (keep.has(key)) continue;
    URL.revokeObjectURL(url);
    urls.delete(key);
    sources.delete(key);
  }
}
export async function restoreSources(project: Project) {
  if (isTauriRuntime()) return;
  await Promise.all(
    project.assets.map(async (a) => {
      if (!mediaUrl(a)) {
        const file = await stored(a.path).catch(() => undefined);
        if (file) register(a.path, file);
      }
      a.offline = !mediaUrl(a);
    }),
  );
}
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.download = name;
  a.href = url;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function chooseFiles(accept: string, multiple = false, folder = false) {
  return new Promise<File[]>((resolve) => {
    const el = document.createElement("input");
    el.type = "file";
    el.multiple = multiple;
    el.accept = accept;
    if (folder) el.setAttribute("webkitdirectory", "");
    el.onchange = () => resolve(Array.from(el.files ?? []));
    el.oncancel = () => resolve([]);
    el.click();
  });
}
export const MEDIA_TYPES = "video/*,image/*,audio/*,.mkv,.m4v,.mov,.m4a,.flac";
export function mediaEvent(el: HTMLMediaElement | HTMLImageElement, event: string, ms = 12000) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(fail, ms);
    function finish() {
      clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener("error", fail);
    }
    function fail() {
      finish();
      reject(new Error("The browser cannot decode this file. Try MP4, WebM or the desktop app."));
    }
    function ok() {
      finish();
      resolve();
    }
    el.addEventListener(event, ok);
    el.addEventListener("error", fail);
  });
}
export async function importFile(file: File, onStorageError: () => void): Promise<MediaAsset> {
  const key = id("file");
  const path = "local:" + key;
  const kind =
    file.type.startsWith("image/") || /\.(jpe?g|png|webp|bmp|avif)$/i.test(file.name)
      ? "image"
      : file.type.startsWith("audio/") || /\.(mp3|flac|ogg|wav|m4a|aac)$/i.test(file.name)
        ? "audio"
        : "video";
  const url = URL.createObjectURL(file);
  const asset: MediaAsset = {
    id: key,
    name: file.name,
    path,
    kind,
    duration_us: 5 * SECOND,
    width: 0,
    height: 0,
    fps: 0,
    has_audio: kind === "audio",
    sample_rate: 0,
    file_size_bytes: file.size,
  };
  try {
    if (kind === "image") {
      const img = new Image();
      img.src = url;
      await img.decode();
      asset.width = img.naturalWidth;
      asset.height = img.naturalHeight;
    } else {
      const el = document.createElement("video");
      el.muted = true;
      el.preload = "metadata";
      const ready = mediaEvent(el, "loadedmetadata");
      el.src = url;
      await ready;
      asset.duration_us = Math.round(el.duration * SECOND);
      asset.width = el.videoWidth;
      asset.height = el.videoHeight;
      el.removeAttribute("src");
      el.load();
      // Read the container, without decoding the movie, for real frame rate and channels.
      try {
        const { Input, BlobSource, ALL_FORMATS } = await import("mediabunny");
        const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
        try {
          const audio = await input.getPrimaryAudioTrack();
          const video = kind === "audio" ? null : await input.getPrimaryVideoTrack();
          asset.has_audio = !!audio;
          if (audio) {
            asset.sample_rate = await audio.getSampleRate();
            asset.audio_channels = await audio.getNumberOfChannels();
          }
          if (video) asset.fps = (await video.computePacketStats(60)).averagePacketRate;
          if (!Number.isFinite(asset.duration_us))
            asset.duration_us = Math.round((await input.computeDuration()) * SECOND);
        } finally {
          input.dispose();
        }
      } catch {
        asset.has_audio = true;
      }
      if (!Number.isFinite(asset.duration_us) || asset.duration_us <= 0)
        throw new Error("Could not read media duration.");
    }
    await stored(path, file).catch(onStorageError);
    register(path, file);
    return asset;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function browserThumbs(asset: MediaAsset) {
  const url = mediaUrl(asset);
  if (!url || asset.offline || asset.kind === "audio") return [];
  const canvas = document.createElement("canvas");
  canvas.width = 240;
  canvas.height = 135;
  const ctx = canvas.getContext("2d")!;
  function snapshot(src: HTMLImageElement | HTMLVideoElement) {
    const scale = Math.max(canvas.width / asset.width, canvas.height / asset.height);
    const w = asset.width * scale,
      h = asset.height * scale;
    ctx.clearRect(0, 0, 240, 135);
    ctx.drawImage(src, (240 - w) / 2, (135 - h) / 2, w, h);
    return canvas.toDataURL("image/jpeg", 0.82);
  }
  if (asset.kind === "image") {
    const img = new Image();
    img.src = url;
    await img.decode();
    return [snapshot(img)];
  }
  const el = document.createElement("video");
  el.muted = true;
  el.preload = "auto";
  el.playsInline = true;
  const frames: string[] = [];
  try {
    const ready = mediaEvent(el, "loadeddata");
    el.src = url;
    await ready;
    const count = Math.min(12, Math.max(3, Math.ceil(el.duration)));
    for (let i = 0; i < count; i++) {
      const seek = mediaEvent(el, "seeked", 5000);
      el.currentTime = (el.duration * (i + 0.35)) / count;
      await seek;
      frames.push(snapshot(el));
    }
  } finally {
    el.removeAttribute("src");
    el.load();
  }
  return frames;
}
export async function browserPeaks(asset: MediaAsset) {
  if (
    asset.offline ||
    !asset.has_audio ||
    asset.duration_us > 1800 * SECOND ||
    (asset.file_size_bytes ?? 0) > 256e6
  )
    return [];
  const ctx = new OfflineAudioContext(1, 1, 8000);
  const data = await ctx.decodeAudioData(await (await mediaBlob(asset)).arrayBuffer());
  const ch = data.getChannelData(0);
  const step = Math.max(1, Math.ceil(ch.length / 3000)),
    peaks: number[] = [];
  for (let i = 0; i < ch.length; i += step) {
    let peak = 0;
    for (let j = i; j < Math.min(ch.length, i + step); j++) peak = Math.max(peak, Math.abs(ch[j]));
    peaks.push(peak);
  }
  return peaks;
}

export function validateProject(value: unknown): Project {
  const p = value as Project;
  const validNumber = (n: number) => Number.isFinite(n) && n >= 0;
  if (
    !p ||
    typeof p.id !== "string" ||
    typeof p.name !== "string" ||
    !Array.isArray(p.tracks) ||
    !Array.isArray(p.assets) ||
    !Array.isArray(p.markers) ||
    !Array.isArray(p.selected_clip_ids) ||
    !p.settings ||
    !validNumber(p.revision) ||
    ![p.settings.width, p.settings.height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) ||
    !(p.settings.fps >= 1 && p.settings.fps <= 240) ||
    p.assets.some(
      (a) =>
        typeof a.id !== "string" ||
        typeof a.name !== "string" ||
        typeof a.path !== "string" ||
        !validNumber(a.duration_us),
    ) ||
    p.tracks.some(
      (t) =>
        !Array.isArray(t.clips) ||
        !["audio", "video", "subtitle"].includes(t.kind) ||
        t.clips.some(
          (c) =>
            !c.transform ||
            !c.audio ||
            !c.color ||
            !c.keyframes ||
            !validNumber(c.duration_us) ||
            !validNumber(c.timeline_start_us) ||
            !validNumber(c.source_in_us) ||
            !(c.speed > 0) ||
            c.keyframes.speed?.some((k) => !(k.value >= 0.05 && k.value <= 16)),
        ),
    )
  ) {
    throw new Error("Choose a valid ReFilm project file.");
  }
  return p;
}
