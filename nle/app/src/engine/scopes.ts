import type { VideoScopes } from "../types";

// Read only a small, evenly spaced sample of the composited image. A full 4K
// readback on every preview tick would stall the GPU just to draw a tiny graph.
export function analyzeFrame(data: Uint8ClampedArray, width: number, height: number): VideoScopes {
  const cols = 96,
    rows = 32,
    bins = 64,
    vec_size = 48;
  const table = (n: number) => new Uint32Array(n);
  const wave = table(cols * rows),
    red = table(cols * rows),
    green = table(cols * rows),
    blue = table(cols * rows);
  const hr = table(bins),
    hg = table(bins),
    hb = table(bins),
    hl = table(bins),
    vec = table(vec_size * vec_size);
  const dx = Math.max(1, Math.floor(width / 192)),
    dy = Math.max(1, Math.floor(height / 108));
  for (let y = 0; y < height; y += dy) {
    for (let x = 0; x < width; x += dx) {
      const i = (y * width + x) * 4,
        col = Math.floor((x * cols) / width);
      const r = data[i] / 255,
        g = data[i + 1] / 255,
        b = data[i + 2] / 255;
      const light = r * 0.2126 + g * 0.7152 + b * 0.0722;
      wave[Math.round(light * (rows - 1)) * cols + col]++;
      red[Math.round(r * (rows - 1)) * cols + col]++;
      green[Math.round(g * (rows - 1)) * cols + col]++;
      blue[Math.round(b * (rows - 1)) * cols + col]++;
      hr[Math.floor(r * (bins - 1))]++;
      hg[Math.floor(g * (bins - 1))]++;
      hb[Math.floor(b * (bins - 1))]++;
      hl[Math.floor(light * (bins - 1))]++;
      const cb = 0.5 - r * 0.1146 - g * 0.3854 + b * 0.5,
        cr = 0.5 + r * 0.5 - g * 0.4542 - b * 0.0458;
      vec[Math.floor((1 - cr) * (vec_size - 1)) * vec_size + Math.floor(cb * (vec_size - 1))]++;
    }
  }
  const normalize = (v: Uint32Array, gamma = 0.45) => {
    const max = Math.max(1, ...v);
    return Array.from(v, (n) => (n ? Math.floor(255 * (n / max) ** gamma) : 0));
  };
  return {
    cols,
    rows,
    bins,
    vec_size,
    parade_r: normalize(red),
    parade_g: normalize(green),
    parade_b: normalize(blue),
    hist_r: normalize(hr, 0.7),
    hist_g: normalize(hg, 0.7),
    hist_b: normalize(hb, 0.7),
    hist_luma: normalize(hl, 0.7),
    luma_wave: normalize(wave),
    vectorscope: normalize(vec, 0.38),
  };
}

type Input = HTMLCanvasElement | ArrayBuffer;
let frame: Input | undefined;
let update: (() => void) | undefined;
export function monitorChanged(source: Input) {
  frame = source;
  update?.();
}
export function monitorClosed(source: Input) {
  if (source === frame) frame = undefined;
}

// Scopes subscribe only while the editor has this tool open. Coalesce bursts
// during fast scrubs and always sample the last frame, including live grading.
export function watchScopes(onData: (data: VideoScopes) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = 108;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  let timer = 0;
  function read() {
    timer = 0;
    if (!frame) return;
    if (frame instanceof HTMLCanvasElement) {
      if (!frame.width || !frame.height) return;
      ctx.drawImage(frame, 0, 0, 192, 108);
      onData(analyzeFrame(ctx.getImageData(0, 0, 192, 108).data, 192, 108));
    } else if (frame.byteLength >= 24) {
      const header = new DataView(frame);
      const width = header.getUint32(0, true),
        height = header.getUint32(4, true);
      if (width && height && width * height * 4 <= frame.byteLength - 24)
        onData(analyzeFrame(new Uint8ClampedArray(frame, 24), width, height));
    }
  }
  update = () => {
    if (!timer) timer = window.setTimeout(read, 105);
  };
  read();
  return () => {
    clearTimeout(timer);
    update = undefined;
  };
}
