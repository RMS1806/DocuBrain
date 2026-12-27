import { MAX_STEPS, paletteRgb } from './recipes.js';
import { BakedSheet, onContextRestored, paint, StirMap } from './engine.js';

const FALL = 1.1;         // seconds for one drop to spread
const COMB = 1.25;        // seconds for one comb to cross the sheet
const COMB_GAP = 0.6;     // seconds between the starts of two combs
const MAX_GUESTS = 10;    // drops added by the visitor
const LIVE_PIXELS = 1.6e6, STILL_PIXELS = 3e6;
const MOVING_PIXELS = 4.5e5;  // while ink falls or combs pass; nobody sees the softness in motion

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeOut = (x) => 1 - (1 - clamp01(x)) ** 4;
const easeInOut = (x) => { x = clamp01(x); return x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2; };

export const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* One animation loop for every bath on the page. */
const awake = new Set();
let last = 0, frame = 0;
const loop = (now) => {
  const dt = Math.min(0.05, (now - last) / 1000);  // a hidden tab must not jump ahead
  last = now;
  for (const bath of awake) if (!bath.tick(dt)) awake.delete(bath);
  frame = awake.size ? requestAnimationFrame(loop) : 0;
};
const wake = (bath) => {
  awake.add(bath);
  if (!frame) { last = performance.now(); frame = requestAnimationFrame(loop); }
};

/** One sheet of marbled paper on one 2D canvas: still, being made, or being stirred. */
export class Bath {
  constructor(canvas, recipe, { drift = 0 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.recipe = recipe;
    this.drift = drift;
    this.clock = 0;
    this.visible = true;
    this.inks = paletteRgb(recipe.palette).flat();
    this.dye = null;
    this.guests = [];
    this.swirls = [];
    this.heat = 0;               // how recently the bath was stirred
    this.dropsAt = -Infinity;    // when the first drop falls; -Infinity: all have fallen
    this.combsAt = -Infinity;
    this.pace = 0;
    this.data = new Float32Array(MAX_STEPS * 8);
    this.forget = onContextRestored(() => { this.unbake(); this.touch(); });

    this.sizes = new ResizeObserver(([entry]) => this.resize(entry.contentRect));
    this.sizes.observe(canvas);
    this.views = new IntersectionObserver(([entry]) => {
      // A cover seen edge-on counts as not intersecting, and no news follows when it has turned flat.
      this.visible = entry.isIntersecting || entry.boundingClientRect.width < canvas.offsetWidth * 0.2;
      if (this.visible) this.touch();
    });
    this.views.observe(canvas);
  }

  destroy() {
    this.sizes.disconnect();
    this.views.disconnect();
    this.forget();
    this.stir?.destroy();
    this.unbake();
    awake.delete(this);
  }

  unbake() { this.baked?.destroy(); this.baked = null; }

  touch() { if (this.visible && this.ext) wake(this); }

  resize({ width, height }) {
    if (!width || !height) return;
    const limit = this.drift ? LIVE_PIXELS : STILL_PIXELS;
    const scale = Math.min(Math.min(window.devicePixelRatio, 2), Math.sqrt(limit / (width * height)));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (this.canvas.width === w && this.canvas.height === h && this.ext) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.ext = [Math.sqrt(width / height), Math.sqrt(height / width)];
    this.stir?.destroy();
    this.stir = null;
    this.unbake();
    this.draw();      // in the same frame, so a resized sheet never flashes empty
    this.touch();
  }

  /* ── Making the sheet ─────────────────────────────────────────────────── */

  /** Let the ink fall from an empty bath. Combing starts by itself unless `wait`. */
  pour({ pace = 0.07, wait = false } = {}) {
    if (prefersStill()) {
      this.finish();
      if (wait) this.combsAt = Infinity;
      return;
    }
    const drops = this.recipe.steps.filter(s => s.drop).length;
    this.pace = pace;
    this.dropsAt = this.clock + 0.1;
    this.combsAt = wait ? Infinity : this.dropsAt + drops * pace + 0.45;
    this.touch();
  }

  /** Drag the combs through what is there now. */
  comb() {
    if (this.combsAt !== Infinity) return;
    this.pace = Math.min(this.pace, 0.03);  // any ink still to fall falls now
    this.combsAt = prefersStill() ? -Infinity : this.clock + 0.35;
    this.touch();
  }

  finish() {
    this.dropsAt = this.combsAt = -Infinity;
    this.touch();
  }

  setRecipe(recipe) {
    if (recipe.palette !== this.recipe.palette) {
      const to = paletteRgb(recipe.palette).flat();
      if (prefersStill()) this.inks = to;
      else this.dye = { from: [...this.inks], to, at: this.clock };
    }
    this.recipe = recipe;
    this.unbake();
    this.touch();
  }

  /* ── Playing with it. Coordinates are fractions of the canvas, from its top left. ── */

  place([fx, fy]) { return [(fx - 0.5) * this.ext[0], (0.5 - fy) * this.ext[1]]; }

  stroke(from, to) {
    if (!this.ext) return;
    this.stir ??= new StirMap(this.ext);
    const a = this.place(from), b = this.place(to);
    const v = [b[0] - a[0], b[1] - a[1]];
    const length = Math.hypot(...v);
    if (!length) return;
    const pieces = Math.min(8, Math.ceil(length / 0.03));   // a fast stroke must not tear the ink
    for (let i = 0; i < pieces; i++) {
      this.stir.step([a[0] + v[0] * i / pieces, a[1] + v[1] * i / pieces], [v[0] / pieces * 0.8, v[1] / pieces * 0.8], 0.06, 1);
    }
    this.heat = 1;
    this.touch();
  }

  drip(at, ink = 1 + Math.floor(Math.random() * 6), r = 0.07) {
    if (!this.ext) return;
    const spot = this.place(at);
    const [x, y] = this.stir?.origin(spot) ?? spot;
    this.guests.push({ x, y, r, ink, at: this.clock });
    if (this.guests.length > MAX_GUESTS) this.guests.shift();
    this.touch();
  }

  /** A slow turn of the whole bath that comes back to rest. */
  swirl({ at = [0.5, 0.5], r = 0.6, turn = 1.4, time = 1.6 } = {}) {
    if (prefersStill() || !this.ext) return;
    const [x, y] = this.place(at);
    this.swirls = [...this.swirls.slice(-1), { x, y, r, turn, time, at: this.clock }];
    this.touch();
  }

  /* ── Drawing ──────────────────────────────────────────────────────────── */

  tick(dt) {
    if (!this.visible || !this.canvas.isConnected) return false;
    this.clock += dt;
    if (this.heat > 0) {
      this.heat = Math.max(0, this.heat - dt / 14);
      this.stir?.step([9, 9], [0, 0], 0.01, 1 - 0.35 * dt);  // settle, about 3 s to halfway
    }
    this.draw();
    return this.drift > 0 || this.heat > 0 || this.busy;
  }

  put(i, a, b) { this.data.set(a, i * 8); this.data.set(b, i * 8 + 4); }

  /** Pack the drops and combs of the recipe. Returns whether any of them is still moving. */
  putRecipe(put) {
    const [ex, ey] = this.ext;
    const turnTo = (angle) => { const t = angle * Math.PI * 2; return [Math.cos(t), Math.sin(t)]; };
    let moving = this.combsAt === Infinity && this.recipe.steps.some(s => !s.drop);
    let combs = 0, drops = 0;
    for (const s of this.recipe.steps) {
      if (s.drop) {
        const t = (this.clock - this.dropsAt - drops++ * this.pace) / FALL;
        if (t < 1) moving = true;
        if (t > 0) put([0, s.x * ex, s.y * ey, s.r * easeOut(t)], [s.ink, 0, 0, 0]);
        continue;
      }
      const t = (this.clock - this.combsAt - combs++ * COMB_GAP) / COMB;
      if (t < 1) moving = true;
      if (!(t > 0)) continue;
      if (s.curl) put([2, s.x * ex, s.y * ey, s.r], [s.z * easeInOut(t), 0, 0, 0]);
      else if (s.wave) put([3, ...turnTo(s.angle), s.z * easeInOut(t)], [s.f, 0, 0, 0]);
      else {
        const m = turnTo(s.angle);
        const reach = (Math.abs(m[0]) * ex + Math.abs(m[1]) * ey) / 2;
        const front = -reach + (2 * reach + 0.7) * easeInOut(t);
        put([1, ...m, s.z], [s.s, s.l, s.alt + s.shift * 0.999, front]);
      }
    }
    return moving;
  }

  draw() {
    let n = 0;
    const put = (a, b) => { if (n < MAX_STEPS) this.put(n++, a, b); };
    const { width, height } = this.canvas;
    this.busy = false;

    if (this.dye) {
      const t = (this.clock - this.dye.at) / 0.9;
      const k = easeInOut(t);
      this.inks = this.dye.from.map((v, i) => v + (this.dye.to[i] - v) * k);
      if (t >= 1) this.dye = null; else this.busy = true;
    }

    let whole = this.baked?.advance();
    if (!whole) {
      if (this.putRecipe(put)) this.busy = true;
      else if (this.drift && !this.dye && !this.baked) {
        this.baked = new BakedSheet(width, height, { data: this.data, count: n, inks: this.inks, ext: this.ext });
      }
    }

    for (const s of this.swirls) {
      const t = (this.clock - s.at) / s.time;
      if (t < 1) { this.busy = true; put([2, s.x, s.y, s.r], [s.turn * Math.sin(Math.PI * easeInOut(t)), 0, 0, 0]); }
    }
    for (const g of this.guests) {
      const t = (this.clock - g.at) / FALL;
      if (t < 1) this.busy = true;
      put([0, g.x, g.y, g.r * easeOut(t)], [g.ink, 0, 0, 0]);
    }

    const area = width * height;
    const live = this.busy || this.drift > 0;
    paint(this.ctx, {
      data: this.data, count: n, inks: this.inks, ext: this.ext, baked: whole ? this.baked.map : null,
      time: this.clock, drift: prefersStill() ? 0 : this.drift, stir: this.stir,
      fine: whole ? 1 : live ? Math.min(1, Math.sqrt(MOVING_PIXELS / area)) : Math.max(1, Math.min(2, Math.sqrt(4e6 / area))),
    });
  }
}
