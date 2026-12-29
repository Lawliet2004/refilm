import type { Clip } from "../types";
import { clamp } from "./demoProject";
import { property } from "./frame";

/** Every effect a clip can carry. The same kinds are read by read_effects in compositor.rs. */
export interface EffectKind {
  name: string;
  about: string;
  /** Starting amount from 0 to 100. Left out when the effect is only on or off. */
  amount?: number;
}
export const effectKinds: Record<string, EffectKind> = {
  blur: { name: "Blur", about: "Softens the whole picture.", amount: 25 },
  glow: { name: "Glow", about: "Bright areas spread a soft light.", amount: 45 },
  mosaic: { name: "Mosaic", about: "Turns the picture into large blocks.", amount: 40 },
  rgb_split: { name: "Color split", about: "Pulls red and blue apart sideways.", amount: 30 },
  grain: { name: "Film grain", about: "Adds moving film texture.", amount: 35 },
  posterize: { name: "Posterize", about: "Reduces the picture to a few flat tones.", amount: 60 },
  invert: { name: "Invert", about: "Swaps every color for its opposite.", amount: 100 },
  mirror: { name: "Mirror", about: "Reflects the left half onto the right." },
  chroma_key: { name: "Green screen", about: "Makes one color see-through." },
};
export function effectKind(kind: string) {
  if (kind.startsWith("plugin:")) return kind;
  const id = kind.toLowerCase().replace(/[ -]/g, "_");
  if (id in effectKinds) return id;
  return id.includes("blur") ? "blur" : /key|chroma/.test(id) ? "chroma_key" : id;
}

export interface Look {
  /** Radius as a share of the picture height. */
  blur: number;
  glow: number;
  mosaic: number;
  rgb_split: number;
  grain: number;
  posterize: number;
  invert: number;
  mirror: number;
  seed: number;
  key: { similarity: number; smoothness: number; color: [number, number, number] } | null;
}
export const plainLook = (): Look => ({
  blur: 0,
  glow: 0,
  mosaic: 0,
  rgb_split: 0,
  grain: 0,
  posterize: 0,
  invert: 0,
  mirror: 0,
  seed: 0,
  key: null,
});
const rgb = (hex: unknown): [number, number, number] => {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(String(hex).trim());
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0, 0.85, 0.2];
};
export function lookOf(c: Clip, local: number): Look {
  const look = plainLook();
  for (const fx of c.effects) {
    if (!fx.enabled) continue;
    const number = (name: string, fallback: number) =>
      property(
        c,
        `effect.${fx.id}.${name}`,
        local,
        typeof fx.params[name] === "number" ? (fx.params[name] as number) : fallback,
      );
    const amount = () => clamp(number("amount", 50) / 100, 0, 1);
    const kind = effectKind(fx.kind);
    switch (kind) {
      case "glow":
      case "mosaic":
      case "rgb_split":
      case "posterize":
      case "invert":
        look[kind] = amount();
        break;
      case "grain":
        look.grain = amount();
        look.seed = (Math.floor(local / 41_667) % 997) * 1.7;
        break;
      case "mirror":
        look.mirror = 1;
        break;
      case "blur": {
        // Earlier projects stored a radius in pixels.
        const px = fx.params.radius;
        look.blur = clamp(Math.max(look.blur, typeof px === "number" ? px / 1080 : amount() * 0.08), 0, 0.2);
        break;
      }
      case "chroma_key":
        look.key = {
          similarity: clamp(number("similarity", 0.32), 0, 1),
          smoothness: clamp(number("smoothness", 0.12), 0, 1),
          color: rgb(fx.params.color),
        };
    }
  }
  return look;
}
export const isPlain = (l: Look) =>
  l.blur <= 0.0005 &&
  !l.glow &&
  !l.mosaic &&
  !l.rgb_split &&
  !l.grain &&
  !l.posterize &&
  !l.invert &&
  !l.mirror &&
  !l.key;
