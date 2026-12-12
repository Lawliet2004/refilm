import React, { useEffect, useRef } from "react";

interface Props {
  /** Raw packed frame bytes: [w:u32, h:u32, time_us:i64, seq:u64, rgba...] */
  frameBuffer: ArrayBuffer | null;
  zoomMode: "fit" | "50" | "100" | "200";
  showSafeMargins?: boolean;
  emptyLabel?: string;
}

const VS_SRC = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  const vec2 pos[6] = vec2[6](
    vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0),
    vec2(-1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0)
  );
  const vec2 uv[6] = vec2[6](
    vec2(0.0, 1.0), vec2(1.0, 1.0), vec2(1.0, 0.0),
    vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(0.0, 0.0)
  );
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
  v_uv = uv[gl_VertexID];
}
`;

const FS_SRC = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 outColor;
void main() {
  outColor = texture(u_tex, v_uv);
}
`;

/**
 * Hardware-accelerated WebGL2 video monitor canvas.
 * Uploads raw RGBA binary frames straight to GPU texture memory via texSubImage2D
 * with zero PNG/Base64/ImageData overhead.
 */
export const WebGLMonitorCanvas: React.FC<Props> = ({
  frameBuffer,
  zoomMode,
  showSafeMargins = false,
  emptyLabel = "No Media",
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<{
    gl: WebGL2RenderingContext;
    tex: WebGLTexture;
    texW: number;
    texH: number;
  } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      // Keep the paused frame through WebKit resizes and visibility changes.
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS_SRC));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS_SRC));
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    glRef.current = { gl, tex, texW: 0, texH: 0 };
    return () => {
      gl.deleteTexture(tex);
      gl.deleteProgram(prog);
      glRef.current = null;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = glRef.current;
    if (!canvas || !frameBuffer || frameBuffer.byteLength < 24) return;

    const view = new DataView(frameBuffer);
    const width = view.getUint32(0, true);
    const height = view.getUint32(4, true);
    const expected = 24 + width * height * 4;
    if (width === 0 || height === 0 || frameBuffer.byteLength < expected) return;

    const pixels = new Uint8Array(frameBuffer, 24, width * height * 4);

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    if (!ctx) {
      const cpu = canvas.getContext("2d", { alpha: false });
      if (cpu)
        cpu.putImageData(
          new ImageData(new Uint8ClampedArray(frameBuffer, 24, width * height * 4), width, height),
          0,
          0,
        );
      return;
    }
    const { gl, tex } = ctx;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (ctx.texW !== width || ctx.texH !== height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      ctx.texW = width;
      ctx.texH = height;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    }

    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }, [frameBuffer]);

  const zoomStyle: React.CSSProperties =
    zoomMode === "fit"
      ? { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" }
      : {
          width: `${zoomMode}%`,
          height: "auto",
        };

  return (
    <div className="monitor-stage">
      <div className="monitor-frame-wrap" style={zoomMode === "fit" ? undefined : { overflow: "auto" }}>
        <canvas
          ref={canvasRef}
          className="monitor-canvas"
          style={{
            ...zoomStyle,
            display: frameBuffer ? "block" : "none",
          }}
        />
        {!frameBuffer && <div className="monitor-empty">{emptyLabel}</div>}
        {showSafeMargins && frameBuffer && (
          <div className="safe-margins-overlay">
            <div className="safe-action" />
            <div className="safe-title" />
            <div className="safe-cross-h" />
            <div className="safe-cross-v" />
          </div>
        )}
      </div>
    </div>
  );
};
