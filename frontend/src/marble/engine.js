/**
 * Mathematical marbling (after Aubrey Jaffer) in a fragment shader. Every pixel is traced
 * backwards through the combs and drops to find which ink it came from, so a sheet is
 * sharp at any size and each step can be animated by scaling its strength.
 *
 * One hidden WebGL canvas paints every sheet in the app, then copies it to that sheet's
 * own 2D canvas. Browsers allow only a handful of WebGL contexts per page.
 */
import { MAX_STEPS } from './recipes.js';

const VERT = `#version 300 es
in vec2 a; out vec2 uv;
void main() { uv = a * .5 + .5; gl_Position = vec4(a, 0., 1.); }`;

/** A baked sheet reaches this much further than its canvas, for ink that drifts in from outside. */
const MARGIN = 1.16;

const PAINT = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform vec4 steps[${MAX_STEPS * 2}];
uniform int count;
uniform vec3 inks[7];
uniform vec2 ext;
uniform float time, drift, px;
uniform sampler2D stir, sheet;
uniform float stirred, baked;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

void main() {
  vec2 p = (uv - .5) * ext;
  if (stirred > .5) p += texture(stir, uv).xy;
  // The bath never lies quite still.
  p += drift * .012 * vec2(sin(p.y * 5. + time * .35) + .5 * sin(p.y * 11. - time * .5), cos(p.x * 4.5 - time * .3));

  vec3 sum = vec3(0.);
  float left = 1.;
  // How p moves per screen pixel. Carried through every step, it gives each edge its exact width on screen.
  mat2 J = mat2(px, 0., 0., px);
  for (int i = count - 1; i >= 0; i--) {
    vec4 a = steps[2 * i], b = steps[2 * i + 1];
    if (a.x < .5) {                       // drop: centre, radius | ink
      vec2 q = p - a.yz, g = q * J;
      float d = max(length(q), 1e-5);
      float inside = clamp((a.w - d) * d / max(length(g), 1e-9) + .5, 0., 1.) * step(1e-4, a.w);
      vec3 ink = inks[int(b.x)];
      ink *= 1. - (.13 - .1 * ink.g) * smoothstep(.55, 1., d / max(a.w, 1e-4));   // pigment gathers at the rim
      sum += left * inside * ink;
      left *= 1. - inside;
      if (left < .004) break;
      float r2 = a.w * a.w, k = max(sqrt(max(1. - r2 / (d * d), 0.)), .03);
      J = k * J + outerProduct(q, g * r2 / (d * d * d * d * k));
      p = a.yz + q * k;
    } else if (a.x < 1.5) {               // comb: direction, pull | spacing, sharpness, alternate, front
      vec2 m = a.yz, n = vec2(-m.y, m.x);
      float along = dot(p, m), across = dot(p, n) / b.x + fract(b.z);
      float k = floor(across + .5), off = (across - k) * b.x, d = abs(off);
      float least = b.y / (b.x * .5 + b.y);
      float pull = (b.y / (d + b.y) - least) / (1. - least);
      float slope = -sign(off) * b.y / ((d + b.y) * (d + b.y) * (1. - least));
      if (b.z >= 1. && mod(k, 2.) > .5) { pull = -pull; slope = -slope; along = -along; }
      float reach = a.w * smoothstep(0., .7, b.w - along);
      J -= outerProduct(m, (n * J) * slope * reach);
      p -= m * pull * reach;
    } else if (a.x < 2.5) {               // curl: centre, radius | turn
      vec2 q = p - a.yz;
      float t = -b.x * exp(-dot(q, q) / (a.w * a.w)), c = cos(t), s = sin(t);
      mat2 turn = mat2(c, s, -s, c);
      vec2 moved = turn * q;
      J = turn * J + outerProduct(vec2(-moved.y, moved.x), (q * J) * t * -2. / (a.w * a.w));
      p = a.yz + moved;
    } else {                              // wave: direction, height | frequency
      vec2 n = vec2(-a.z, a.y);
      float at = dot(p, n) * b.x;
      J -= outerProduct(a.yz, (n * J) * a.w * b.x * cos(at));
      p -= a.yz * a.w * sin(at);
    }
  }
  if (baked > .5) sum += left * texture(sheet, p / (ext * ${MARGIN}) + .5).rgb;
  else sum = (sum + left * inks[0]) * (.965 + .07 * noise(p * 46.));   // uneven pigment, carried along with the ink
  color = vec4(sum, 1.);
}`;

/** A map of how far each point of the bath has been pushed. Heals slowly. */
const STIR = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform sampler2D map;
uniform vec2 ext, at, push;
uniform float reach, heal;
void main() {
  vec2 p = (uv - .5) * ext, q = p - at;
  vec2 s = push * exp(-dot(q, q) / (reach * reach));
  color = vec4((texture(map, (p - s) / ext + .5).xy - s) * heal, 0., 1.);
}`;

let gl, glCanvas, paintProgram, stirProgram, blank;
let broken = false;

const program = (frag) => {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.bindAttribLocation(p, 0, 'a');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader failed');
  const at = {};
  return { p, u: (name) => (at[name] ??= gl.getUniformLocation(p, name)) };
};

const makeMap = (w, h, colour = false) => {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (colour) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
};

/** Goes up when a lost GPU context comes back, so owners of stir maps know to rebuild them. */
let generation = 0;
const listeners = new Set();
export const onContextRestored = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

const setup = () => {
  gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
  paintProgram = program(PAINT);
  stirProgram = program(STIR);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  blank = makeMap(1, 1);
};

/** False where WebGL 2 is missing or blocked; sheets then show their flat ground colour. */
const ready = () => {
  if (broken) return false;
  if (gl) return !gl.isContextLost();
  try {
    glCanvas = document.createElement('canvas');
    gl = glCanvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no WebGL 2');
    glCanvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    glCanvas.addEventListener('webglcontextrestored', () => {
      setup();
      generation++;
      listeners.forEach(fn => fn());
    });
    setup();
    return true;
  } catch (err) {
    console.warn('Marbled paper is off:', err.message);
    broken = true;
    return false;
  }
};

const draw = ({ data, count, inks, ext, time = 0, drift = 0, stir, baked }, px) => {
  const { p, u } = paintProgram;
  gl.useProgram(p);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, (baked ?? blank).tex);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, (stir?.live() ?? blank).tex);
  gl.uniform1i(u('stir'), 0);
  gl.uniform1i(u('sheet'), 1);
  gl.uniform1f(u('stirred'), stir?.live() ? 1 : 0);
  gl.uniform1f(u('baked'), baked ? 1 : 0);
  gl.uniform4fv(u('steps'), data);
  gl.uniform1i(u('count'), count);
  gl.uniform3fv(u('inks'), inks);
  gl.uniform2f(u('ext'), ext[0], ext[1]);
  gl.uniform1f(u('time'), time);
  gl.uniform1f(u('drift'), drift);
  gl.uniform1f(u('px'), px);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
};

/** Paint one sheet into `ctx`. `data` is the packed steps, `inks` 21 floats. */
export const paint = (ctx, { fine = 1, ...sheet }) => {
  if (!ready()) return;
  const { width, height } = ctx.canvas;
  const w = Math.round(width * fine), h = Math.round(height * fine);  // drawn at another size, then scaled
  if (glCanvas.width < w) glCanvas.width = w;
  if (glCanvas.height < h) glCanvas.height = h;
  gl.viewport(0, 0, w, h);
  draw(sheet, sheet.ext[0] / w);
  ctx.drawImage(glCanvas, 0, glCanvas.height - h, w, h, 0, 0, width, height);
};

/**
 * A finished sheet kept as a picture. Tracing every pixel through fifty steps is too slow to
 * repeat 60 times a second on a laptop; bending a picture is nearly free. It is drawn one
 * band per frame, so making it doesn't hold up a frame either.
 */
export class BakedSheet {
  constructor(width, height, sheet) {
    this.w = Math.round(width * MARGIN);
    this.h = Math.round(height * MARGIN);
    this.sheet = { ...sheet, data: sheet.data.slice(), ext: sheet.ext.map(v => v * MARGIN) };
    this.bands = Math.ceil(this.w * this.h / 120_000);
    this.done = 0;
    this.generation = generation;
    if (ready()) this.map = makeMap(this.w, this.h, true);
  }

  /** Draw the next band. True once the sheet is whole. */
  advance() {
    if (!this.map || this.generation !== generation) return false;
    if (this.done === this.bands) return true;
    const y = Math.floor(this.h * this.done / this.bands), end = Math.floor(this.h * ++this.done / this.bands);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.map.fbo);
    gl.viewport(0, 0, this.w, this.h);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, y, this.w, end - y);
    draw(this.sheet, this.sheet.ext[0] / this.w);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.done === this.bands;
  }

  destroy() {
    if (this.map && this.generation === generation) { gl.deleteTexture(this.map.tex); gl.deleteFramebuffer(this.map.fbo); }
    this.map = null;
  }
}

/** The pushed-around state of one bath. */
export class StirMap {
  constructor(ext) {
    this.ext = ext;
    this.build();
  }

  build() {
    this.generation = generation;
    if (!ready()) return;
    const h = Math.round(256 / Math.sqrt(this.ext[0] / this.ext[1])), w = Math.round(256 * 256 / h);
    this.maps = [makeMap(w, h), makeMap(w, h)];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maps[0].fbo);
    // Some phones can't draw into this kind of texture. The bath then can't be stirred.
    this.ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  live() { return this.ok && this.generation === generation ? this.maps[0] : null; }

  /** Drag the ink near `at` by `push`; `heal` below 1 lets the bath settle back. */
  step(at, push, reach, heal) {
    if (!ready()) return;
    if (!this.live()) { this.build(); if (!this.ok) return; }
    const [from, to] = this.maps;
    const { p, u } = stirProgram;
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, to.w, to.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from.tex);
    gl.uniform1i(u('map'), 0);
    gl.uniform2f(u('ext'), ...this.ext);
    gl.uniform2f(u('at'), ...at);
    gl.uniform2f(u('push'), ...push);
    gl.uniform1f(u('reach'), reach);
    gl.uniform1f(u('heal'), heal);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.maps = [to, from];
  }

  /** Where the ink now at `at` lay before anyone stirred. */
  origin(at) {
    const map = ready() && this.live();
    if (!map) return at;
    const px = new Float32Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, map.fbo);
    gl.readPixels(Math.floor((at[0] / this.ext[0] + 0.5) * map.w), Math.floor((at[1] / this.ext[1] + 0.5) * map.h), 1, 1, gl.RGBA, gl.FLOAT, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return [at[0] + px[0], at[1] + px[1]];
  }

  destroy() {
    if (this.live()) for (const { tex, fbo } of this.maps) { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); }
    this.maps = null;
    this.ok = false;
  }
}
