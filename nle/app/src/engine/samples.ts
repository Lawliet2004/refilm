import { invoke } from "@tauri-apps/api/core";
import type { MediaAsset } from "../types";
import { isTauriRuntime } from "./commandBus";
import { SECOND } from "./demoProject";
import { mediaBlob } from "./media";

/** Small grey pictures of a stretch of video, evenly spaced from `start`. */
export async function lumaFrames(
  asset: MediaAsset,
  start: number,
  length: number,
  fps: number,
  width: number,
  height: number,
  signal: AbortSignal,
): Promise<Uint8Array[]> {
  const size = width * height;
  if (isTauriRuntime()) {
    const data = new Uint8Array(
      await invoke<ArrayBuffer>("sample_luma", {
        assetId: asset.id,
        startUs: Math.round(start),
        durationUs: Math.round(length),
        fps,
        width,
        height,
      }),
    );
    return Array.from({ length: Math.floor(data.length / size) }, (_, i) =>
      data.subarray(i * size, (i + 1) * size),
    );
  }
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(await mediaBlob(asset)), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode()))
      throw new Error("This browser cannot decode " + asset.name + ".");
    const origin = Math.max(0, await track.getFirstTimestamp());
    const sink = new CanvasSink(track, { width, height, fit: "fill", poolSize: 1 });
    const copy = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
    const times = Array.from(
      { length: Math.max(1, Math.floor((length / SECOND) * fps)) },
      (_, i) => origin + start / SECOND + i / fps,
    );
    const out: Uint8Array[] = [];
    for await (const pic of sink.canvasesAtTimestamps(times)) {
      signal.throwIfAborted();
      if (!pic) break;
      copy.drawImage(pic.canvas, 0, 0);
      const { data } = copy.getImageData(0, 0, width, height);
      const luma = new Uint8Array(size);
      for (let i = 0; i < size; i++)
        luma[i] = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114;
      out.push(luma);
    }
    return out;
  } finally {
    input.dispose();
  }
}

export const ENVELOPE_RATE = 200;
/** Loudness over time, 200 values a second. */
export async function soundEnvelope(asset: MediaAsset): Promise<Float32Array> {
  if (isTauriRuntime())
    return new Float32Array(await invoke<ArrayBuffer>("sound_envelope", { assetId: asset.id }));
  const rate = 8000,
    step = rate / ENVELOPE_RATE;
  const data = await new OfflineAudioContext(1, 1, rate).decodeAudioData(
    await (await mediaBlob(asset)).arrayBuffer(),
  );
  const channels = Array.from({ length: data.numberOfChannels }, (_, i) => data.getChannelData(i));
  const out = new Float32Array(Math.floor(data.length / step));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = i * step; j < (i + 1) * step; j++) {
      let v = 0;
      for (const ch of channels) v += ch[j];
      sum += Math.abs(v);
    }
    out[i] = sum / step / channels.length;
  }
  return out;
}
