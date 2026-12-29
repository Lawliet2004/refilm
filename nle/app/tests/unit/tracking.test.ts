import { describe, expect, it } from "vitest";
import { emptyProject } from "../../src/engine/demoProject";
import { createDefaultClip } from "../../src/engine/demoProject";
import { effectKind } from "../../src/engine/effects";
import { fromMask, layerMap, toMask } from "../../src/engine/geometry";
import { parseCube } from "../../src/engine/lut";
import { examplePlugin, parsePlugin } from "../../src/engine/plugins";
import { findOffset } from "../../src/engine/sync";
import { simplify, Tracker } from "../../src/engine/tracking";

const noise = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
describe("tracking", () => {
  const w = 320,
    h = 180;
  /** Soft spots around a centre, over a fixed textured background. */
  function picture(cx: number, cy: number, zoom = 1) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = 90 + 25 * Math.sin(x * 0.11) * Math.cos(y * 0.07);
        const dx = (x - cx) / zoom,
          dy = (y - cy) / zoom;
        if (Math.hypot(dx, dy) < 18) v = 150 + 80 * Math.sin(dx * 0.4) * Math.cos(dy * 0.33 + 1);
        out[y * w + x] = v;
      }
    return out;
  }
  it("follows a moving, growing subject to within a pixel", () => {
    const at = (i: number) => [80 + i * 3.3, 90 + 30 * Math.sin(i / 9), 1 + i * 0.006] as const;
    const t = new Tracker(picture(...at(0)), w, h, { x: 80, y: 90, w: 34, h: 34 });
    for (let i = 1; i < 45; i++) {
      expect(t.next(picture(...at(i)))).toBe(true);
      expect(Math.hypot(t.box.x - at(i)[0], t.box.y - at(i)[1])).toBeLessThan(1.5);
    }
    expect(t.box.w / 34).toBeGreaterThan(1.12);
  });
  it("stops when the subject disappears and refuses a flat area", () => {
    const t = new Tracker(picture(100, 90), w, h, { x: 100, y: 90, w: 34, h: 34 });
    expect(t.next(picture(-500, 0))).toBe(false);
    expect(() => new Tracker(new Uint8Array(w * h).fill(80), w, h, { x: 50, y: 50, w: 30, h: 30 })).toThrow(
      /plain/,
    );
  });
  it("keeps only the points a curve needs", () => {
    const line = Array.from({ length: 50 }, (_, i) => ({ time_us: i * 1000, value: Math.abs(i - 20) }));
    expect(simplify(line, 0.01).map((p) => p.time_us)).toEqual([0, 20000, 49000]);
  });
});
describe("camera sync", () => {
  const talk = (seconds: number, seed: number) => {
    const next = noise(seed),
      out = new Float32Array(seconds * 200);
    for (let i = 0; i < out.length;) {
      const loud = next() * 0.5,
        length = 10 + next() * 60;
      for (let j = 0; j < length && i < out.length; j++) out[i++] = loud;
    }
    return out;
  };
  it("finds the delay between two recordings in either direction", () => {
    const room = talk(120, 7),
      hiss = noise(3);
    const cut = (from: number, to: number, gain: number) =>
      room.slice(from * 200, to * 200).map((v) => v * gain + hiss() * 0.03);
    const a = cut(0, 100, 1),
      b = cut(12.5, 110, 0.4);
    expect(Math.abs(findOffset(a, b)! + 12.5e6)).toBeLessThanOrEqual(10_000);
    expect(Math.abs(findOffset(b, a)! - 12.5e6)).toBeLessThanOrEqual(10_000);
    expect(Math.abs(findOffset(cut(20, 28, 1), a)! - 20e6)).toBeLessThanOrEqual(10_000);
  });
  it("does not guess when the sounds are unrelated", () => {
    expect(findOffset(talk(60, 1), talk(60, 99))).toBeUndefined();
    expect(findOffset(new Float32Array(4000), new Float32Array(4000))).toBeUndefined();
  });
});
describe("geometry and files", () => {
  it("maps between the frame, a turned clip and its mask", () => {
    const p = emptyProject();
    const c = createDefaultClip({ id: "a", asset_id: "none", name: "a", duration_us: 1e6 });
    c.transform = {
      ...c.transform,
      x: 0.1,
      y: -0.2,
      scale_x: -0.5,
      scale_y: 0.7,
      rotation_deg: 30,
      anchor_x: 0.2,
    };
    const map = layerMap(p, c, 0);
    const back = map.toClip(map.toFrame([0.2, 0.9]));
    expect(back[0]).toBeCloseTo(0.2);
    expect(back[1]).toBeCloseTo(0.9);
    const m = { x: 0.1, y: 0.05, rotation_deg: 40 };
    const own = toMask(m, 1.6, fromMask(m, 1.6, [0.3, -0.1]));
    expect(own[0]).toBeCloseTo(0.3);
    expect(own[1]).toBeCloseTo(-0.1);
  });
  it("reads lookup tables and plugins, and explains broken ones", () => {
    const rows = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2].join(" "));
    const lut = parseCube('# note\nTITLE "x"\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\n' + rows.join("\r\n"));
    // Blue picks the slice, red the column and green the row.
    expect([...lut.strip.slice(4, 8)]).toEqual([255, 0, 0, 255]);
    expect([...lut.strip.slice(8, 12)]).toEqual([0, 0, 255, 255]);
    expect(() => parseCube("LUT_3D_SIZE 3\n0 0 0")).toThrow(/incomplete/);
    const plugin = parsePlugin(examplePlugin);
    expect(plugin).toMatchObject({ id: "duotone", name: "Duotone" });
    expect(plugin.params).toHaveLength(2);
    expect(() => parsePlugin("void main() {}")).toThrow(/not a ReFilm plugin/);
    expect(effectKind("plugin:soft-blur")).toBe("plugin:soft-blur");
  });
});
