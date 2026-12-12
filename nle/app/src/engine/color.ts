import type { ColorGrade } from "../types";

// Keep the formulas in sync with refilm-engine/src/composite.wgsl. Both the
// browser preview and browser export enter here. Neutral clips skip the upload.
const vertex = `#version 300 es
out vec2 uv;
void main(){
  vec2 xy=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(xy*2.0-1.0,0.0,1.0);
  uv=vec2(xy.x,1.0-xy.y);
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec4 basic;
uniform vec4 tone;
uniform vec4 detail;
in vec2 uv;
out vec4 pixel;
const vec3 REC709=vec3(.2126,.7152,.0722);
void main(){
  vec4 base=texture(src,uv);
  vec3 c=base.rgb;
  if(detail.w>.01){
    vec2 stepSize=1.0/vec2(textureSize(src,0));
    vec2 dx=vec2(stepSize.x,0.0),dy=vec2(0.0,stepSize.y);
    vec3 mean=(texture(src,uv+dx).rgb+texture(src,uv-dx).rgb+
               texture(src,uv+dy).rgb+texture(src,uv-dy).rgb)*.25;
    c=clamp(c+(c-mean)*detail.w*1.4,0.0,1.0);
  }
  float temp=basic.w*.16,tint=tone.x*.12;
  c=(c+vec3(temp+tint*.5,-tint,-temp+tint*.5))*exp2(basic.x);
  c+=(detail.x*(1.0-c)+tone.w*c)*.15;
  float y=clamp(dot(c,REC709),0.0,1.0);
  c+=(tone.z*(1.0-y)*(1.0-y)+tone.y*y*y)*.25;
  c=(c-.5)*basic.y+.5;
  float chroma=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
  float boost=1.0+detail.y*(1.0-clamp(chroma,0.0,1.0));
  c=mix(vec3(dot(c,REC709)),c,boost*basic.z);
  vec2 centered=uv*2.0-1.0;
  c*=clamp(1.0-detail.z*.55*dot(centered,centered),0.0,2.0);
  pixel=vec4(clamp(c,0.0,1.0),base.a);
}`;

function gpuGrade() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    premultipliedAlpha: false,
    depth: false,
    stencil: false,
    antialias: false,
  });
  if (!gl) return;
  const program = gl.createProgram()!;
  for (const [stage, src] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(stage)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  const basic = gl.getUniformLocation(program, "basic");
  const tone = gl.getUniformLocation(program, "tone");
  const detail = gl.getUniformLocation(program, "detail");
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const edge of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, edge, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  let tw = 0,
    th = 0;
  return function (src: TexImageSource, g: ColorGrade, w: number, h: number) {
    if (gl.isContextLost()) return;
    const sw =
      src instanceof HTMLVideoElement ? src.videoWidth : "displayWidth" in src ? src.displayWidth : src.width;
    const sh =
      src instanceof HTMLVideoElement
        ? src.videoHeight
        : "displayWidth" in src
          ? src.displayHeight
          : src.height;
    if (typeof sw !== "number" || typeof sh !== "number" || Math.max(sw, sh, w, h) > max) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    if (tw !== sw || th !== sh) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      tw = sw;
      th = sh;
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.uniform4f(basic, g.exposure, g.contrast, g.saturation, g.temperature);
    gl.uniform4f(tone, g.tint, g.highlights, g.shadows, g.whites);
    gl.uniform4f(detail, g.blacks, g.vibrance, g.vignette, g.sharpen);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return canvas;
  };
}

// A deterministic fallback for software browsers or a lost WebGL context.
let software: CanvasRenderingContext2D | undefined;
function cpuGrade(src: CanvasImageSource, g: ColorGrade, w: number, h: number) {
  const ctx = (software ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })!);
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  }
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(src, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  const pixels = image.data;
  const original = g.sharpen > 0.01 ? pixels.slice() : undefined;
  const ev = 2 ** g.exposure,
    base = ev * (1 + 0.15 * (g.whites - g.blacks));
  const black = g.blacks * 0.15,
    tint = g.tint * 0.12,
    temp = g.temperature * 0.16;
  for (let y = 0; y < h; y++) {
    const dy = ((y + 0.5) * 2) / h - 1;
    for (let x = 0; x < w; x++) {
      const i = (x + y * w) * 4;
      if (original) {
        for (let j = i; j < i + 3; j++) {
          const avg =
            (original[x ? j - 4 : j] +
              original[x < w - 1 ? j + 4 : j] +
              original[y ? j - w * 4 : j] +
              original[y < h - 1 ? j + w * 4 : j]) *
            0.25;
          pixels[j] = original[j] + (original[j] - avg) * g.sharpen * 1.4;
        }
      }
      let r = (pixels[i] / 255 + temp + tint * 0.5) * base + black;
      let green = (pixels[i + 1] / 255 - tint) * base + black;
      let b = (pixels[i + 2] / 255 - temp + tint * 0.5) * base + black;
      const l = Math.min(1, Math.max(0, 0.2126 * r + 0.7152 * green + 0.0722 * b));
      const k = ((g.shadows * (1 - l) * (1 - l) + g.highlights * l * l) * 0.25 - 0.5) * g.contrast + 0.5;
      r = r * g.contrast + k;
      green = green * g.contrast + k;
      b = b * g.contrast + k;
      const sat = Math.min(1, Math.max(r, green, b) - Math.min(r, green, b));
      const s = (1 + g.vibrance * (1 - sat)) * g.saturation;
      const m = (0.2126 * r + 0.7152 * green + 0.0722 * b) * (1 - s);
      const dx = ((x + 0.5) * 2) / w - 1,
        falloff = 255 * Math.max(0, 1 - g.vignette * 0.55 * (dx * dx + dy * dy));
      pixels[i] = (m + r * s) * falloff;
      pixels[i + 1] = (m + green * s) * falloff;
      pixels[i + 2] = (m + b * s) * falloff;
    }
  }
  ctx.putImageData(image, 0, 0);
  return ctx.canvas;
}
let gpu: ReturnType<typeof gpuGrade> | null;
export function colorFrame(
  src: CanvasImageSource,
  g: ColorGrade,
  width: number,
  height: number,
): CanvasImageSource {
  if (
    !g.exposure &&
    g.contrast === 1 &&
    g.saturation === 1 &&
    !g.temperature &&
    !g.tint &&
    !g.shadows &&
    !g.highlights &&
    !g.whites &&
    !g.blacks &&
    !g.vibrance &&
    !g.sharpen &&
    !g.vignette
  )
    return src;
  const w = Math.max(1, Math.round(width)),
    h = Math.max(1, Math.round(height));
  try {
    if (gpu === undefined) gpu = gpuGrade() ?? null;
    const frame = gpu?.(src as TexImageSource, g, w, h);
    if (frame) return frame;
  } catch {
    gpu = null;
  }
  return cpuGrade(src, g, w, h);
}
