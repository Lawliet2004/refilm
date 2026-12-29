import type { Clip, Plugin, Project } from "../types";
import { clamp } from "./demoProject";
import { checkPlugin, PLUGIN_PARAMS } from "./edits";
import { property } from "./frame";
import { maskNumbers } from "./mask";

// Wraps a plugin's GLSL function. The desktop app wraps the same function in
// refilm-engine/src/plugins.rs, so both must offer the same names.
const head = `#version 300 es
precision highp float;
uniform sampler2D refilm_picture;
uniform vec4 refilm[6];
out vec4 refilm_pixel;
#define u_time refilm[2].x
#define u_size refilm[2].yz
vec4 pick(vec2 p) { return textureLod(refilm_picture, clamp(p, 0.0, 1.0), 0.0); }
`;
const tail = `
float refilm_mask(vec2 uv) {
  float shape = refilm[4].w;
  if (shape < 0.5) return 1.0;
  vec2 p = (uv - 0.5 - refilm[3].xy) * vec2(refilm[2].y / refilm[2].z, 1.0);
  vec2 q = vec2(p.x * refilm[4].x + p.y * refilm[4].y, p.y * refilm[4].x - p.x * refilm[4].y);
  vec2 size = refilm[3].zw;
  float d = q.y;
  if (shape < 1.5) d = max(abs(q.x) - size.x, abs(q.y) - size.y);
  else if (shape < 2.5) d = (length(q / size) - 1.0) * min(size.x, size.y);
  float a = 1.0 - smoothstep(-refilm[4].z, refilm[4].z, d);
  return mix(a, 1.0 - a, refilm[5].y);
}
void main() {
  vec2 uv = vec2(gl_FragCoord.x, refilm[2].z - gl_FragCoord.y) / refilm[2].yz;
  refilm_pixel = mix(pick(uv), clamp(effect(uv), 0.0, 1.0), refilm_mask(uv));
}`;
const vertex = `#version 300 es
void main(){vec2 xy=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(xy*2.0-1.0,0.0,1.0);}`;
function source(p: Plugin) {
  const names = (p.params ?? [])
    .slice(0, PLUGIN_PARAMS)
    .map((s, i) => `#define u_${s.id} refilm[${i >> 2}].${"xyzw"[i % 4]}\n`);
  return head + names.join("") + p.code + tail;
}

function runner() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    premultipliedAlpha: false,
    depth: false,
    antialias: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return;
  const built = new Map<string, { program: WebGLProgram; data: WebGLUniformLocation | null } | string>();
  const shader = (stage: number, text: string) => {
    const s = gl.createShader(stage)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const edge of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, edge, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  function build(p: Plugin) {
    const code = source(p);
    const hit = built.get(code);
    if (hit) return hit;
    const program = gl!.createProgram()!;
    const picture = shader(gl!.FRAGMENT_SHADER, code);
    gl!.attachShader(program, shader(gl!.VERTEX_SHADER, vertex));
    gl!.attachShader(program, picture);
    gl!.linkProgram(program);
    const ok = gl!.getProgramParameter(program, gl!.LINK_STATUS);
    const offset = head.split("\n").length - 1 + (p.params?.length ?? 0);
    const log = (gl!.getShaderInfoLog(picture) || gl!.getProgramInfoLog(program) || "Unknown problem")
      .split("\n")[0]
      .replace(/^ERROR: \d+:(\d+):/, (_, n) => `Line ${Math.max(1, Number(n) - offset)}:`);
    const result = ok ? { program, data: gl!.getUniformLocation(program, "refilm") } : log;
    built.set(code, result);
    return result;
  }
  return {
    build,
    run(src: CanvasImageSource, w: number, h: number, jobs: { plugin: Plugin; numbers: Float32Array }[]) {
      if (gl.isContextLost()) return;
      let from = src as TexImageSource;
      for (const { plugin, numbers } of jobs) {
        const made = build(plugin);
        if (typeof made === "string") continue;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        gl.viewport(0, 0, w, h);
        gl.useProgram(made.program);
        gl.uniform4fv(made.data, numbers);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        from = canvas;
      }
      return from === canvas ? canvas : undefined;
    },
  };
}
let gpu: ReturnType<typeof runner> | null;
const ready = () => (gpu === undefined ? (gpu = runner() ?? null) : gpu);
export const pluginsWork = () => !!ready();

/** What is wrong with a plugin's code, or nothing. */
export function pluginProblem(p: Plugin) {
  const r = ready();
  if (!r) return "Plugins need graphics acceleration, which is turned off in this browser.";
  const made = r.build(p);
  return typeof made === "string" ? made : undefined;
}
/** Run a clip's own plugins on its picture, before the built-in effects. */
export function pluginFrame(
  p: Pick<Project, "plugins"> | undefined,
  c: Clip,
  local: number,
  src: CanvasImageSource,
  width: number,
  height: number,
): CanvasImageSource {
  if (!p?.plugins?.length) return src;
  const w = Math.max(1, Math.round(width)),
    h = Math.max(1, Math.round(height));
  const jobs = c.effects.flatMap((fx) => {
    const plugin = fx.enabled && p.plugins!.find((x) => "plugin:" + x.id === fx.kind);
    if (!plugin) return [];
    const numbers = new Float32Array(24);
    (plugin.params ?? []).slice(0, PLUGIN_PARAMS).forEach((s, i) => {
      const own = fx.params[s.id];
      const value = property(c, `effect.${fx.id}.${s.id}`, local, typeof own === "number" ? own : s.default);
      numbers[i] = clamp(value, s.min ?? 0, s.max ?? 100);
    });
    numbers.set([local / 1e6, w, h], 8);
    const mask = c.mask?.mode === "effects" ? maskNumbers(c, local, w / h) : undefined;
    if (mask) numbers.set([...mask.a, ...mask.b, ...mask.c], 12);
    return [{ plugin, numbers }];
  });
  if (!jobs.length) return src;
  try {
    return ready()?.run(src, w, h, jobs) ?? src;
  } catch {
    return src;
  }
}

/** A plugin is one .glsl file. Comment lines at the top describe it. */
export function parsePlugin(text: string): Plugin {
  const field = (name: string) =>
    new RegExp(`^\\s*//\\s*${name}\\s*:\\s*(.+)$`, "im").exec(text)?.[1].trim() ?? "";
  const name = field("name");
  if (!name || !/\bvec4\s+effect\s*\(\s*vec2\s+\w+\s*\)/.test(text))
    throw new Error("This is not a ReFilm plugin. It needs a name line and an effect function.");
  const params = [...text.matchAll(/^\s*\/\/\s*setting\s*:\s*(.+)$/gim)].map(([, line]) => {
    const m = /^(\w+)\s+"([^"]+)"\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)$/.exec(line.trim());
    if (!m) throw new Error(`Could not read the setting "${line.trim()}". Write: id "Name" min max start`);
    return { id: m[1], name: m[2], min: +m[3], max: +m[4], default: +m[5] };
  });
  const id =
    field("id") ||
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") ||
    "plugin";
  return checkPlugin({ id, name, about: field("about"), author: field("author"), params, code: text });
}

const KEY = "refilm-plugins";
/** Plugins added on this computer. Each project also carries the ones it uses. */
export function savedPlugins(): Plugin[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown[];
    return list.flatMap((p) => {
      try {
        return [checkPlugin(p)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
export function savePlugins(list: Plugin[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

export const examplePlugin = `// name: Duotone
// about: Recolors the picture from one tone to another.
// author: ReFilm
// setting: strength "Strength" 0 100 80
// setting: warmth "Warmth" 0 100 60

// Return the new color for one point of the picture.
//   uv            position, from 0,0 at the top left to 1,1 at the bottom right
//   pick(uv)      the original color at any position
//   u_strength    a setting, named after its id
//   u_time        seconds since the clip started
//   u_size        picture size in pixels
vec4 effect(vec2 uv) {
  vec4 color = pick(uv);
  float light = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 dark = vec3(0.08, 0.10, 0.28);
  vec3 bright = mix(vec3(0.75, 0.95, 1.0), vec3(1.0, 0.82, 0.55), u_warmth / 100.0);
  return vec4(mix(color.rgb, mix(dark, bright, light), u_strength / 100.0), color.a);
}
`;
