/**
 * What a sheet of marbled paper is made of: a palette, the ink drops in the order they fall,
 * and the combs dragged through them afterwards. The same seed always gives the same sheet.
 *
 * Lengths are in sheet units: a sheet of any shape has an area of 1. Drop positions are
 * stored as fractions of the sheet, so a recipe survives a resize.
 */

/** The first colour is the size (the bath under the ink); the rest are inks. */
export const PALETTES = {
  cobalt:   ['#e9eefb', '#1d2f9e', '#2f55e0', '#ffffff', '#86aef5', '#f2b632', '#10174a'],
  carmine:  ['#fdeef0', '#b81f3f', '#e2415f', '#ffffff', '#f7a8b4', '#1c2a7a', '#f3bb45'],
  marigold: ['#fff6df', '#f0a010', '#f9c645', '#ffffff', '#d9482b', '#14205c', '#fbe3a0'],
  sea:      ['#e6f5f2', '#0a6f66', '#17a08f', '#ffffff', '#8fd8c9', '#f4b63c', '#0c2f4a'],
  sky:      ['#ecf6fd', '#2f86c9', '#7cc3ee', '#ffffff', '#c6e6f8', '#e2523f', '#15306b'],
  indigo:   ['#e8ebf6', '#171a45', '#33408f', '#ffffff', '#93a2d8', '#e0b04a', '#c3374d'],
};
const NAMES = Object.keys(PALETTES);

/** The house paper, kept for the cover of the site itself. */
PALETTES.house = ['#eef1fb', '#2846cf', '#171a3d', '#ffffff', '#f2a81d', '#cf2e4d', '#7cc3ee'];

/** The five traditional patterns the combs make. Angles in turns; `s` spacing, `z` pull, `l` sharpness. */
const PATTERNS = {
  stone:     [],
  gelgit:    [{ comb: 0.25, s: 0.17, z: 0.3, l: 0.05, alt: 1 }],
  nonpareil: [{ comb: 0.25, s: 0.2, z: 0.34, l: 0.06, alt: 1 }, { comb: 0, s: 0.09, z: 0.11, l: 0.03 }],
  bouquet:   [{ comb: 0.25, s: 0.2, z: 0.3, l: 0.06, alt: 1 }, { comb: 0, s: 0.13, z: 0.17, l: 0.04 }, { wave: 0, a: 0.03, f: 12 }],
  curl:      [{ comb: 0, s: 0.15, z: 0.2, l: 0.04, alt: 1 }, { curls: 7 }],
};

export const MAX_STEPS = 64;

/** FNV-1a, then mulberry32: a small seeded random generator. */
export const seededRandom = (seed) => {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const rgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
export const paletteRgb = (name) => PALETTES[name].map(rgb);

/** A sheet for `seed`. Anything not given is chosen by the seed. */
export const recipe = (seed, { palette, pattern, drops = 40 } = {}) => {
  const rand = seededRandom(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const chosen = { palette: pick(NAMES), pattern: pick(['gelgit', 'nonpareil', 'nonpareil', 'bouquet', 'curl']) };
  palette ??= chosen.palette;
  pattern ??= chosen.pattern;

  // Drops land in a few spots over and over, which is what makes the rings.
  const spots = Array.from({ length: 11 }, (_, i) => ({ x: ((i * 0.618) % 1) - 0.5, y: (i + rand()) / 11 - 0.5 }));
  const inks = [1, 2, 3, 4, 1, 3, 2, 5, 1, 4, 3, 6];
  const steps = Array.from({ length: drops }, (_, i) => {
    const spot = pick(spots);
    return {
      drop: true,
      x: spot.x * 1.06 + (rand() - 0.5) * 0.12,
      y: spot.y * 1.06 + (rand() - 0.5) * 0.12,
      r: (0.09 + rand() * 0.09) * (1 - 0.35 * (i / drops)),
      ink: inks[(i + Math.floor(rand() * 2)) % inks.length],
    };
  });

  for (const c of PATTERNS[pattern]) {
    if (c.curls) {
      for (let i = 0; i < c.curls; i++) {
        steps.push({ curl: true, x: ((i * 0.618 + rand() * 0.1) % 1) - 0.5, y: (i + 0.5) / c.curls - 0.5, r: 0.13 + rand() * 0.06, z: (i % 2 ? -1 : 1) * (3.2 + rand()) });
      }
    } else if (c.wave !== undefined) steps.push({ wave: true, angle: c.wave, z: c.a, f: c.f });
    else steps.push({ comb: true, angle: c.comb, s: c.s, z: c.z, l: c.l, alt: c.alt ?? 0, shift: rand() });
  }
  return { palette, pattern, steps: steps.slice(0, MAX_STEPS) };
};
