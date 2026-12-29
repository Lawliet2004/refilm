import { isTauriRuntime } from "./commandBus";
import { stored } from "./media";

/** A colour lookup table as a flat strip: size² wide, size high, red fastest. */
export interface Lut {
  size: number;
  strip: Uint8Array;
}
/** Reads a .cube file. Same rules as Lut3D::from_cube_file in lut.rs. */
export function parseCube(text: string): Lut {
  let size = 0;
  const entries: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("LUT_3D_SIZE")) size = Number(line.slice(11));
    else if (/^[-+.\d]/.test(line)) {
      const v = line.split(/\s+/).map(Number);
      if (v.length >= 3 && v.slice(0, 3).every(Number.isFinite)) entries.push(v[0], v[1], v[2]);
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > 65)
    throw new Error("Choose a 3D .cube file with up to 65 steps per side.");
  if (entries.length < size ** 3 * 3) throw new Error("This .cube file is incomplete.");
  const strip = new Uint8Array(size ** 3 * 4);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const at = (g * size * size + b * size + r) * 4;
        for (let c = 0; c < 3; c++) strip[at + c] = Math.round(Math.min(1, Math.max(0, entries[i++])) * 255);
        strip[at + 3] = 255;
      }
  return { size, strip };
}

const loaded = new Map<string, Lut | Promise<Lut | undefined>>();
const waiting = new Set<() => void>();
/** Called when a table that a frame asked for has arrived. */
export function onLut(listener: () => void) {
  waiting.add(listener);
  return () => void waiting.delete(listener);
}
export function loadLut(path: string): Promise<Lut | undefined> {
  const known = loaded.get(path);
  if (known) return Promise.resolve(known);
  if (isTauriRuntime() || !path.startsWith("local:")) return Promise.resolve(undefined);
  const load = stored(path)
    .then((file) => file && file.text().then(parseCube))
    .catch(() => undefined)
    .then((lut) => {
      if (lut) {
        loaded.set(path, lut);
        waiting.forEach((f) => f());
      }
      return lut;
    });
  loaded.set(path, load);
  return load;
}
export function lutNow(path?: string | null) {
  if (!path) return;
  const hit = loaded.get(path);
  if (hit && !(hit instanceof Promise)) return hit;
  if (!hit) void loadLut(path);
}
/** Keep a chosen file in this browser and return the path the project refers to. */
export async function saveLut(file: File) {
  const lut = parseCube(await file.text());
  const path = "local:lut-" + crypto.randomUUID() + "/" + file.name;
  await stored(path, file);
  loaded.set(path, lut);
  return path;
}
