import type { ColorGrade, CropProps } from "../types";
import { isPlain, type Look } from "./effects";
import type { Lut } from "./lut";
import type { MaskNumbers } from "./mask";
import { softwareFrame } from "./software";

export interface FrameStyle {
  look: Look;
  /** Dip transitions: fade toward black or white. */
  dip?: { white: boolean; progress: number };
  /** Set only when the crop has soft edges. Hard crops are clipped by the canvas. */
  crop?: CropProps;
  mask?: MaskNumbers;
  lut?: Lut;
  /** Where a point of the frame falls on the layer. Set for adjustment layers, which read the whole frame. */
  toLayer?: [number, number, number, number, number, number];
}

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
uniform vec4 styleA; // glow, mosaic, color split, grain
uniform vec4 styleB; // invert, posterize, mirror, grain seed
uniform vec4 keyed;  // similarity, smoothness, blur radius, crop feather
uniform vec3 keyColor;
uniform vec4 crop;
uniform vec2 dip;    // 1 black or 2 white, progress
uniform sampler2D lut;
uniform vec2 lutUse;  // steps per side, strength
uniform vec4 maskA;  // x, y, half width, half height
uniform vec4 maskB;  // cos, sin, feather, shape
uniform vec4 maskC;  // limits effects only, invert
uniform mat3 toLayer;
in vec2 uv;
out vec4 pixel;
const vec3 REC709=vec3(.2126,.7152,.0722);
vec4 fetch(vec2 p){return texture(src,clamp(p,0.0,1.0));}
vec4 soft(vec2 p,float radius,float aspect){
  vec4 acc=fetch(p);
  acc.rgb*=acc.a;
  float total=1.0;
  for(int i=0;i<24;i++){
    float n=(float(i)+.5)/24.0,angle=float(i)*2.39996,w=exp(-2.0*n);
    vec4 s=fetch(p+vec2(cos(angle)/aspect,sin(angle))*sqrt(n)*radius);
    acc+=vec4(s.rgb*s.a,s.a)*w;
    total+=w;
  }
  acc/=total;
  return vec4(acc.rgb/max(acc.a,.0001),acc.a);
}
float hash(vec2 p){
  vec2 q=fract(p*vec2(.1031,.1030));
  q+=dot(q,q.yx+33.33);
  return fract((q.x+q.y)*q.y);
}
vec3 graded(vec3 c){
  float n=lutUse.x;
  c=clamp(c,0.0,1.0);
  float slice=c.b*(n-1.0),low=floor(slice);
  vec2 at=vec2(c.r*(n-1.0)+.5,(c.g*(n-1.0)+.5)/n);
  vec3 a=texture(lut,vec2((low*n+at.x)/(n*n),at.y)).rgb;
  vec3 b=texture(lut,vec2((min(low+1.0,n-1.0)*n+at.x)/(n*n),at.y)).rgb;
  return mix(a,b,slice-low);
}
float inside(vec2 p,float aspect){
  if(maskB.w<.5)return 1.0;
  p=(p-.5-maskA.xy)*vec2(aspect,1.0);
  vec2 q=vec2(p.x*maskB.x+p.y*maskB.y,p.y*maskB.x-p.x*maskB.y);
  float d=q.y;
  if(maskB.w<1.5)d=max(abs(q.x)-maskA.z,abs(q.y)-maskA.w);
  else if(maskB.w<2.5)d=(length(q/maskA.zw)-1.0)*min(maskA.z,maskA.w);
  float a=1.0-smoothstep(-maskB.z,maskB.z,d);
  return mix(a,1.0-a,maskC.y);
}
float edge(float inset,float at){return inset>.0001?smoothstep(inset-keyed.w,inset+keyed.w,at):1.0;}
void main(){
  vec2 size=vec2(textureSize(src,0));
  float aspect=size.x/size.y;
  vec2 at=uv;
  if(styleB.z>.5)at.x=.5-abs(at.x-.5);
  if(styleA.y>.001){
    float rows=mix(120.0,8.0,sqrt(styleA.y));
    vec2 cells=vec2(rows*aspect,rows);
    at=(floor(at*cells)+.5)/cells;
  }
  vec4 base=keyed.z>.0005?soft(at,keyed.z,aspect):fetch(at);
  if(styleA.z>.001){
    vec2 shift=vec2(styleA.z*.03,0.0);
    vec4 r=fetch(at+shift),b=fetch(at-shift);
    base=vec4(r.r,base.g,b.b,max(base.a,max(r.a,b.a)));
  }
  vec3 c=base.rgb;
  if(detail.w>.01){
    vec2 stepSize=1.0/size;
    vec2 dx=vec2(stepSize.x,0.0),dy=vec2(0.0,stepSize.y);
    vec3 mean=(fetch(at+dx).rgb+fetch(at-dx).rgb+fetch(at+dy).rgb+fetch(at-dy).rgb)*.25;
    c=clamp(c+(c-mean)*detail.w*1.4,0.0,1.0);
  }
  if(keyed.x>.001){
    float mask=smoothstep(keyed.x,keyed.x+max(keyed.y,.04),distance(c,keyColor));
    c=mix(vec3(dot(c,REC709)),c,clamp(mask*1.15,.25,1.0));
    base.a*=mask;
  }
  if(styleA.x>.001){
    vec3 halo=max(soft(at,.05,aspect).rgb-.45,0.0)*1.8*styleA.x;
    c=1.0-(1.0-c)*(1.0-clamp(halo,0.0,1.0));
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
  if(lutUse.y>.001)c=mix(c,graded(c),lutUse.y);
  vec2 centered=at*2.0-1.0;
  c*=clamp(1.0-detail.z*.55*dot(centered,centered),0.0,2.0);
  c=clamp(c,0.0,1.0);
  if(styleB.y>.001){
    float steps=floor(mix(16.0,2.0,styleB.y)+.5);
    c=clamp(floor(c*steps)/(steps-1.0),0.0,1.0);
  }
  c=mix(c,1.0-c,styleB.x);
  if(styleA.w>.001)
    c=clamp(c+(hash(floor(at*vec2(540.0*aspect,540.0))+styleB.w)-.5)*styleA.w*.4,0.0,1.0);
  vec2 own=(toLayer*vec3(uv,1.0)).xy;
  float within=inside(own,aspect);
  if(maskC.x>.5){
    vec4 plain=fetch(uv);
    c=mix(plain.rgb,c,within);
    base.a=mix(plain.a,base.a,within);
  }else base.a*=within;
  if(dip.x>.5)c=mix(vec3(dip.x>1.5?1.0:0.0),c,dip.y);
  if(keyed.w>0.0)
    base.a*=edge(crop.x,own.x)*edge(crop.y,1.0-own.x)*edge(crop.z,own.y)*edge(crop.w,1.0-own.y);
  pixel=vec4(c,base.a);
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
  const [styleA, styleB, keyed, keyColor, cropped, dipped, lutUse, maskA, maskB, maskC, toLayer] = [
    "styleA",
    "styleB",
    "keyed",
    "keyColor",
    "crop",
    "dip",
    "lutUse",
    "maskA",
    "maskB",
    "maskC",
    "toLayer",
  ].map((name) => gl.getUniformLocation(program, name));
  gl.uniform1i(gl.getUniformLocation(program, "lut"), 1);
  // The table sits in slot 1. Slot 0 stays active for the picture.
  for (const slot of [gl.TEXTURE1, gl.TEXTURE0]) {
    gl.activeTexture(slot);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const edge of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, edge, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  let table: Lut | undefined;
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  let tw = 0,
    th = 0;
  return function (src: TexImageSource, g: ColorGrade, w: number, h: number, style?: FrameStyle) {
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
    const l = style?.look,
      crop = style?.crop,
      dip = style?.dip;
    gl.uniform4f(styleA, l?.glow ?? 0, l?.mosaic ?? 0, l?.rgb_split ?? 0, l?.grain ?? 0);
    gl.uniform4f(styleB, l?.invert ?? 0, l?.posterize ?? 0, l?.mirror ?? 0, l?.seed ?? 0);
    gl.uniform4f(keyed, l?.key?.similarity ?? 0, l?.key?.smoothness ?? 0, l?.blur ?? 0, crop?.feather ?? 0);
    gl.uniform3fv(keyColor, l?.key?.color ?? [0, 0, 0]);
    gl.uniform4f(cropped, crop?.left ?? 0, crop?.right ?? 0, crop?.top ?? 0, crop?.bottom ?? 0);
    gl.uniform2f(dipped, dip ? (dip.white ? 2 : 1) : 0, dip?.progress ?? 1);
    const lut = style?.lut;
    if (lut && lut !== table) {
      gl.activeTexture(gl.TEXTURE1);
      const { size, strip } = lut;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size * size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, strip);
      gl.activeTexture(gl.TEXTURE0);
      table = lut;
    }
    gl.uniform2f(lutUse, lut?.size ?? 2, lut ? Math.min(1, Math.max(0, g.lut_strength)) : 0);
    const none = [0, 0, 0, 0];
    gl.uniform4fv(maskA, style?.mask?.a ?? none);
    gl.uniform4fv(maskB, style?.mask?.b ?? none);
    gl.uniform4fv(maskC, style?.mask?.c ?? none);
    const [a, b, c, d, e, f] = style?.toLayer ?? [1, 0, 0, 1, 0, 0];
    gl.uniformMatrix3fv(toLayer, false, [a, b, 0, c, d, 0, e, f, 1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return canvas;
  };
}

let gpu: ReturnType<typeof gpuGrade> | null;
export function colorFrame(
  src: CanvasImageSource,
  g: ColorGrade,
  width: number,
  height: number,
  style?: FrameStyle,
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
    !g.vignette &&
    !style?.dip &&
    !style?.crop &&
    !style?.mask &&
    !(style?.lut && g.lut_strength) &&
    (!style || isPlain(style.look))
  )
    return src;
  const w = Math.max(1, Math.round(width)),
    h = Math.max(1, Math.round(height));
  try {
    if (gpu === undefined) gpu = gpuGrade() ?? null;
    const frame = gpu?.(src as TexImageSource, g, w, h, style);
    if (frame) return frame;
  } catch {
    gpu = null;
  }
  return softwareFrame(src, g, w, h, style);
}
