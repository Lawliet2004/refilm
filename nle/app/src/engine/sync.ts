import { ENVELOPE_RATE } from "./samples";

/** In-place Fourier transform of `re` and `im`, whose length is a power of two. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1,
      angle = (-2 * Math.PI) / size;
    const cos = new Float64Array(half),
      sin = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      cos[i] = Math.cos(angle * i);
      sin[i] = Math.sin(angle * i);
    }
    for (let base = 0; base < n; base += size)
      for (let i = 0; i < half; i++) {
        const a = base + i,
          b = a + half;
        const x = re[b] * cos[i] - im[b] * sin[i],
          y = re[b] * sin[i] + im[b] * cos[i];
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
  }
}
/** Emphasises changes in loudness, so different microphones look alike. */
function shape(envelope: Float32Array, step: number) {
  const n = Math.floor(envelope.length / step);
  const level = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < step; j++) sum += envelope[i * step + j];
    level[i] = Math.log(Math.max(0, sum / step) + 1e-4);
  }
  // Remove the slow part: a running average over about a second.
  const reach = Math.max(1, Math.round(ENVELOPE_RATE / step / 2));
  const total = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) total[i + 1] = total[i] + level[i];
  return level.map((v, i) => {
    const a = Math.max(0, i - reach),
      b = Math.min(n, i + reach + 1);
    return v - (total[b] - total[a]) / (b - a);
  });
}
const energy = (v: Float64Array) => {
  const sums = new Float64Array(v.length + 1);
  for (let i = 0; i < v.length; i++) sums[i + 1] = sums[i] + v[i] * v[i];
  return sums;
};
/** How alike two recordings are when `b` is read `lag` steps later than `a`. */
function likeness(a: Float64Array, b: Float64Array, lag: number) {
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = Math.max(0, -lag); i < Math.min(a.length, b.length - lag); i++) {
    ab += a[i] * b[i + lag];
    aa += a[i] * a[i];
    bb += b[i + lag] * b[i + lag];
  }
  return ab / Math.sqrt(aa * bb + 1e-9);
}
/**
 * Finds how much later a moment comes in `other` than in `reference`, in
 * microseconds. Returns nothing when the recordings do not share a sound.
 */
export function findOffset(reference: Float32Array, other: Float32Array): number | undefined {
  const step = 4,
    rate = ENVELOPE_RATE / step;
  const a = shape(reference, step),
    b = shape(other, step);
  const least = Math.min(3 * rate, Math.floor(Math.min(a.length, b.length) * 0.8));
  if (least < rate) return;
  let size = 1;
  while (size < a.length + b.length) size <<= 1;
  // Both real signals fit in one transform.
  const re = new Float64Array(size),
    im = new Float64Array(size);
  re.set(a);
  im.set(b);
  fft(re, im);
  const cr = new Float64Array(size),
    ci = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const j = (size - i) & (size - 1);
    const ar = (re[i] + re[j]) / 2,
      ai = (im[i] - im[j]) / 2,
      br = (im[i] + im[j]) / 2,
      bi = (re[j] - re[i]) / 2;
    // The conjugate of the product, so a forward transform inverts it.
    cr[i] = ar * br + ai * bi;
    ci[i] = -(ar * bi - ai * br);
  }
  fft(cr, ci);
  const ea = energy(a),
    eb = energy(b);
  let best = -1,
    lag = 0;
  const scores = new Map<number, number>();
  for (let k = least - a.length; k <= b.length - least; k++) {
    const from = Math.max(0, -k),
      to = Math.min(a.length, b.length - k);
    const power = (ea[to] - ea[from]) * (eb[to + k] - eb[from + k]);
    const score = cr[k & (size - 1)] / size / Math.sqrt(power + 1e-9);
    // A short overlap matches by chance more easily.
    const fair = score * Math.min(1, 0.6 + (to - from) / (20 * rate));
    scores.set(k, fair);
    if (fair > best) [best, lag] = [fair, k];
  }
  let second = 0;
  for (const [k, score] of scores) if (Math.abs(k - lag) > rate / 2) second = Math.max(second, score);
  if (best < 0.25 || best < second * 1.15) return;
  const fineA = shape(reference, 1),
    fineB = shape(other, 1);
  let sharp = -1,
    at = lag * step;
  for (let k = (lag - 2) * step; k <= (lag + 2) * step; k++) {
    const score = likeness(fineA, fineB, k);
    if (score > sharp) [sharp, at] = [score, k];
  }
  return Math.round((at * 1e6) / ENVELOPE_RATE);
}
