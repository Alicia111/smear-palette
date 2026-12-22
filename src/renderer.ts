/**
 * Renderers for PaintSurface.
 *
 *  - WebGLRenderer (preferred): uploads the surface layers as float textures and
 *    lights the paint in a fragment shader — normals from paint thickness,
 *    diffuse + specular, gloss that fades as the paint dries.
 *  - Canvas2DRenderer (fallback): CPU shading from thickness, no gloss.
 *
 * Both only re-upload / redraw the surface's dirty rect.
 */
import type { PaintSurface, Rect } from './surface';
import { linToSrgb8 } from './pigment';

export interface Renderer {
  readonly kind: 'webgl2' | 'canvas2d';
  /** Call once per animation frame. */
  frame(): void;
}

export function createRenderer(canvas: HTMLCanvasElement, surface: PaintSurface): Renderer {
  canvas.width = surface.w;
  canvas.height = surface.h;
  try {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (gl) return new WebGLRenderer(gl, surface);
  } catch (err) {
    console.warn('WebGL2 unavailable, falling back to Canvas 2D', err);
  }
  return new Canvas2DRenderer(canvas, surface);
}

// ---------------------------------------------------------------------------
// WebGL2
// ---------------------------------------------------------------------------

const VERT = `#version 300 es
// Full-screen triangle from gl_VertexID; no vertex buffers needed.
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D uCol;   // RGB  linear paint colour
uniform sampler2D uAmt;   // R    coverage
uniform sampler2D uHt;    // R    thickness
uniform sampler2D uWet;   // R    time paint was laid (s)
uniform float uNow;       // current time (s)
uniform float uDry;       // seconds to dry (huge = never)
uniform float uRelief;    // normal strength

out vec4 outColor;

ivec2 SZ;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

float H(ivec2 p) { return texelFetch(uHt, clamp(p, ivec2(0), SZ - 1), 0).r; }

void main() {
  SZ = textureSize(uHt, 0);
  // Texture row 0 is the TOP of the surface; GL's y axis points up.
  ivec2 p = ivec2(int(gl_FragCoord.x), SZ.y - 1 - int(gl_FragCoord.y));

  // Neutral white palette with a faint ceramic grain (no colour cast: this is a colour tool).
  vec3 bg = vec3(0.953 + (hash(vec2(p)) - 0.5) * 0.012);

  float a = texelFetch(uAmt, p, 0).r;
  if (a <= 0.002) { outColor = vec4(bg, 1.0); return; }
  float cov = smoothstep(0.04, 0.5, a);

  // Sobel gradient of thickness → surface normal (image space: x right, y down, z up).
  float tl = H(p + ivec2(-1, -1)), t = H(p + ivec2(0, -1)), tr = H(p + ivec2(1, -1));
  float l  = H(p + ivec2(-1,  0)), c = H(p),                r  = H(p + ivec2(1,  0));
  float bl = H(p + ivec2(-1,  1)), b = H(p + ivec2(0,  1)), br = H(p + ivec2(1,  1));
  float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
  float gy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
  vec3 n = normalize(vec3(-gx * uRelief, -gy * uRelief, 1.0));

  vec3 L = normalize(vec3(-0.55, -0.65, 0.75)); // light from the top-left
  vec3 V = vec3(0.0, 0.0, 1.0);

  float wet = uDry > 1e8 ? 1.0 : clamp(1.0 - (uNow - texelFetch(uWet, p, 0).r) / uDry, 0.0, 1.0);

  float diff = 1.0 + 0.6 * (dot(n, L) - L.z);              // flat paint = unchanged colour
  // Highlights use a steeper normal than diffuse so ridges catch the light
  // even when the overall relief is gentle. Wet = bright gloss, dry = matte.
  // The slope is measured over ±3 px so pixel-level noise doesn't turn into glitter.
  float sx = (H(p + ivec2(3, 0)) + H(p + ivec2(2, 0))) - (H(p + ivec2(-3, 0)) + H(p + ivec2(-2, 0)));
  float sy = (H(p + ivec2(0, 3)) + H(p + ivec2(0, 2))) - (H(p + ivec2(0, -3)) + H(p + ivec2(0, -2)));
  vec3 ns = normalize(vec3(-sx * uRelief * 2.7, -sy * uRelief * 2.7, 1.0));
  float spec = pow(max(dot(ns, normalize(L + V)), 0.0), mix(8.0, 22.0, wet))
             * mix(0.02, 0.3, wet * wet);
  float ao = 1.0 - clamp(((t + b + l + r) * 0.25 - c) * 0.4, 0.0, 0.08); // darken valleys

  vec3 lin = texelFetch(uCol, p, 0).rgb;
  vec3 paint = toSRGB(lin * diff * ao) + spec;
  outColor = vec4(mix(bg, paint, cov), 1.0);
}`;

class WebGLRenderer implements Renderer {
  readonly kind = 'webgl2' as const;
  private prog: WebGLProgram;
  private tex: { col: WebGLTexture; amt: WebGLTexture; ht: WebGLTexture; wet: WebGLTexture };
  private uNow: WebGLUniformLocation | null;
  private uDry: WebGLUniformLocation | null;
  private wasDrying = false;

  constructor(private gl: WebGL2RenderingContext, private s: PaintSurface) {
    this.prog = this.link(VERT, FRAG);
    gl.useProgram(this.prog);

    const mk = (unit: number, name: string, internal: number, format: number, data: Float32Array) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      // Float textures aren't filterable everywhere; we only use texelFetch anyway.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, s.w, s.h, 0, format, gl.FLOAT, data);
      gl.uniform1i(gl.getUniformLocation(this.prog, name), unit);
      return t;
    };
    this.tex = {
      col: mk(0, 'uCol', gl.RGB32F, gl.RGB, s.col),
      amt: mk(1, 'uAmt', gl.R32F, gl.RED, s.amt),
      ht: mk(2, 'uHt', gl.R32F, gl.RED, s.ht),
      wet: mk(3, 'uWet', gl.R32F, gl.RED, s.wetT),
    };
    this.uNow = gl.getUniformLocation(this.prog, 'uNow');
    this.uDry = gl.getUniformLocation(this.prog, 'uDry');
    gl.uniform1f(gl.getUniformLocation(this.prog, 'uRelief'), 0.18);
    gl.viewport(0, 0, s.w, s.h);
    s.takeDirty(); // initial upload covered everything
    this.draw();
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader error');
      return sh;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error');
    return p;
  }

  /** Upload just the dirty rectangle of each layer. */
  private upload(d: Rect) {
    const { gl, s } = this;
    const w = d.x1 - d.x0 + 1, h = d.y1 - d.y0 + 1;
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, s.w); // rows in the source arrays are full-width
    const put = (unit: number, t: WebGLTexture, format: number, ch: number, data: Float32Array) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, d.x0, d.y0, w, h, format, gl.FLOAT, data, (d.y0 * s.w + d.x0) * ch);
    };
    put(0, this.tex.col, gl.RGB, 3, s.col);
    put(1, this.tex.amt, gl.RED, 1, s.amt);
    put(2, this.tex.ht, gl.RED, 1, s.ht);
    put(3, this.tex.wet, gl.RED, 1, s.wetT);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  }

  private draw() {
    const { gl, s } = this;
    gl.uniform1f(this.uNow, s.clock());
    gl.uniform1f(this.uDry, s.dryTime === Infinity ? 1e9 : s.dryTime);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  frame() {
    const d = this.s.takeDirty();
    if (d) this.upload(d);
    // Redraw while anything is still drying (gloss changes), plus one frame after.
    const drying = this.s.isDrying();
    if (d || drying || this.wasDrying) this.draw();
    this.wasDrying = drying;
  }
}

// ---------------------------------------------------------------------------
// Canvas 2D fallback
// ---------------------------------------------------------------------------

class Canvas2DRenderer implements Renderer {
  readonly kind = 'canvas2d' as const;
  private ctx: CanvasRenderingContext2D;
  private img: ImageData;

  constructor(canvas: HTMLCanvasElement, private s: PaintSurface) {
    this.ctx = canvas.getContext('2d')!;
    this.img = this.ctx.createImageData(s.w, s.h);
    this.frame();
  }

  frame() {
    const d = this.s.takeDirty();
    if (!d) return;
    const { w, h, col, amt, ht, grain } = this.s;
    const data = this.img.data;

    for (let y = d.y0; y <= d.y1; y++) {
      for (let x = d.x0; x <= d.x1; x++) {
        const i = y * w + x;
        const p = i * 4;
        const bg = 243 + (grain[i] - 0.5) * 3;
        const a = amt[i];
        if (a <= 0.002) {
          data[p] = data[p + 1] = data[p + 2] = bg; data[p + 3] = 255;
          continue;
        }
        let cov = a >= 0.5 ? 1 : a <= 0.04 ? 0 : (a - 0.04) / 0.46;
        cov = cov * cov * (3 - 2 * cov);
        // Relief from thickness gradient (light from top-left).
        const c = ht[i];
        const xl = x > 0 ? ht[i - 1] : c, yu = y > 0 ? ht[i - w] : c;
        const xr = x < w - 1 ? ht[i + 1] : c, yd = y < h - 1 ? ht[i + w] : c;
        const shade = 1 + ((xl - xr) + (yu - yd)) * 0.21;

        data[p] = bg + (linToSrgb8(col[i * 3]) * shade - bg) * cov;
        data[p + 1] = bg + (linToSrgb8(col[i * 3 + 1]) * shade - bg) * cov;
        data[p + 2] = bg + (linToSrgb8(col[i * 3 + 2]) * shade - bg) * cov;
        data[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.img, 0, 0, d.x0, d.y0, d.x1 - d.x0 + 1, d.y1 - d.y0 + 1);
  }
}
