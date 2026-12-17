// Procedural pixel-art textures with full PBR material data.
//
// Every tile is 32x32 and generated from fixed seeds, so the game ships with no image assets and the
// output is identical on every device. Each tile produces three images:
//   albedo  RGBA  colour + cutout/translucency alpha
//   normal  RGBA  nx, ny (tangent space, from the height map), height, cavity occlusion
//   pbr     RGBA  roughness, metallic, emission, subsurface
// The look is deliberately pixel art: colours come from small hand-picked ramps (no smooth gradients),
// edges are bevelled with one-pixel highlights and shadows, and every pattern tiles seamlessly.

import { hash2 } from '../util/random.js';

export const TILE_SIZE = 32;
const N = TILE_SIZE;

export const TILE_NAMES = [
  'grass_top', 'grass_side', 'dirt', 'stone', 'cobblestone', 'log_side', 'log_top', 'leaves',
  'sand', 'glass', 'water', 'lava', 'coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore',
  'redstone_ore', 'bricks', 'planks', 'bedrock', 'snow', 'gravel', 'sandstone_side',
  'sandstone_top', 'lumen', 'crafting_table',
  'crafting_table_side', 'crafting_table_front',
  'furnace_top', 'furnace_side', 'furnace_front',
  'stone_bricks', 'mossy_cobble',
  'coal_block', 'iron_block', 'gold_block', 'diamond_block', 'redstone_block',
];

/** Texture-array layer index for a tile name. */
export function tileLayer(name) {
  const i = TILE_NAMES.indexOf(name);
  if (i < 0) throw new Error('Unknown tile: ' + name);
  return i;
}

// ---------- colour helpers ----------

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const ramp = (list) => list.map(hex);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const wrap = (v) => ((v % N) + N) % N;
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const add3 = (a, d) => [a[0] + d, a[1] + d, a[2] + d];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x, y) => BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5;

/** Picks a ramp colour for t in 0..1 with optional ordered dithering between steps (pixel-art banding). */
function pick(r, t, x = 0, y = 0, dither = 0) {
  const v = clamp01(t + bayer(x, y) * dither) * r.length;
  return r[Math.min(r.length - 1, v | 0)];
}

// ---------- tileable noise ----------

const lat = (ix, iy, seed) => hash2(ix, iy, seed) / 4294967296;
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

/** Value noise with lattice periods px, py (wraps seamlessly over the tile). u, v in lattice units. */
function vnoise(u, v, px, py, seed) {
  const x0 = Math.floor(u); const y0 = Math.floor(v);
  const fx = fade(u - x0); const fy = fade(v - y0);
  const w = (a, p) => ((a % p) + p) % p;
  const xa = w(x0, px); const xb = w(x0 + 1, px);
  const ya = w(y0, py); const yb = w(y0 + 1, py);
  const a = lat(xa, ya, seed); const b = lat(xb, ya, seed);
  const c = lat(xa, yb, seed); const d = lat(xb, yb, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** Fractal noise over pixel coordinates; periods are lattice cells per tile (powers of two keep it tileable). */
function fbm(x, y, period, octaves, seed, py = period) {
  let sum = 0; let amp = 0.5; let norm = 0; let px = period; let qy = py;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise((x / N) * px, (y / N) * qy, px, qy, seed + o * 31);
    norm += amp; amp *= 0.5; px *= 2; qy *= 2;
  }
  return sum / norm;
}

/** Tileable Voronoi on a jittered G x G grid. Distances are in pixels. */
function makeVoronoi(G, seed, jitter = 0.85) {
  const cs = N / G;
  const pts = new Float32Array(G * G * 2);
  for (let j = 0; j < G; j++) {
    for (let i = 0; i < G; i++) {
      pts[(j * G + i) * 2] = (i + 0.5 + (lat(i, j, seed) - 0.5) * jitter) * cs;
      pts[(j * G + i) * 2 + 1] = (j + 0.5 + (lat(i, j, seed + 101) - 0.5) * jitter) * cs;
    }
  }
  return (x, y) => {
    const px = x + 0.5; const py = y + 0.5;
    const ci = Math.floor(px / cs); const cj = Math.floor(py / cs);
    let d1 = 1e9; let d2 = 1e9; let id = 0; let ox = 0; let oy = 0;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const gi = ((ci + di) % G + G) % G; const gj = ((cj + dj) % G + G) % G;
        const sx = (ci + di - gi) / G * N; const sy = (cj + dj - gj) / G * N;
        const qx = pts[(gj * G + gi) * 2] + sx; const qy = pts[(gj * G + gi) * 2 + 1] + sy;
        const d = Math.hypot(qx - px, qy - py);
        if (d < d1) { d2 = d1; d1 = d; id = gj * G + gi; ox = qx; oy = qy; } else if (d < d2) d2 = d;
      }
    }
    return { d1, d2, edge: d2 - d1, id, cx: ox, cy: oy, r: lat(id, 7, seed + 5) };
  };
}

// ---------- tile canvas ----------

class Tile {
  constructor() {
    this.r = new Float32Array(N * N); this.g = new Float32Array(N * N); this.b = new Float32Array(N * N);
    this.a = new Float32Array(N * N).fill(255);
    this.h = new Float32Array(N * N).fill(0.5);
    this.rough = new Float32Array(N * N).fill(0.85);
    this.metal = new Float32Array(N * N);
    this.emis = new Float32Array(N * N);
    this.sss = new Float32Array(N * N);
    this.normalStrength = 2.0;
    this.cavityStrength = 1.0;
  }

  set(x, y, c, a = 255) {
    const i = wrap(y) * N + wrap(x);
    this.r[i] = c[0]; this.g[i] = c[1]; this.b[i] = c[2]; this.a[i] = a;
  }

  get(x, y) {
    const i = wrap(y) * N + wrap(x);
    return [this.r[i], this.g[i], this.b[i]];
  }

  shade(x, y, d) {
    const i = wrap(y) * N + wrap(x);
    this.r[i] += d; this.g[i] += d; this.b[i] += d;
  }

  height(x, y, v) { this.h[wrap(y) * N + wrap(x)] = v; }

  mat(x, y, rough, metal, emis, sss) {
    const i = wrap(y) * N + wrap(x);
    if (rough !== undefined && rough !== null) this.rough[i] = rough;
    if (metal !== undefined && metal !== null) this.metal[i] = metal;
    if (emis !== undefined && emis !== null) this.emis[i] = emis;
    if (sss !== undefined && sss !== null) this.sss[i] = sss;
  }

  each(fn) { for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) fn(x, y); }

  /** Bevel: highlight on the top-left of raised regions, shadow on the bottom-right (classic pixel-art lighting). */
  bevelByHeight(strength = 22) {
    const src = this.h.slice();
    const at = (x, y) => src[wrap(y) * N + wrap(x)];
    this.each((x, y) => {
      const d = at(x - 1, y - 1) - at(x + 1, y + 1);
      const e = at(x - 1, y) + at(x, y - 1) - at(x + 1, y) - at(x, y + 1);
      this.shade(x, y, (d * 0.6 + e * 0.4) * strength);
    });
  }

  finish() {
    const albedo = new Uint8Array(N * N * 4);
    const normal = new Uint8Array(N * N * 4);
    const pbr = new Uint8Array(N * N * 4);
    const h = this.h;
    const at = (x, y) => h[wrap(y) * N + wrap(x)];
    const byte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
    this.each((x, y) => {
      const i = y * N + x;
      const o = i * 4;
      albedo[o] = byte(this.r[i]); albedo[o + 1] = byte(this.g[i]); albedo[o + 2] = byte(this.b[i]); albedo[o + 3] = byte(this.a[i]);
      // Sobel gradient of the height map (wraps, so the normal map tiles).
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let nx = -dx * this.normalStrength * 0.25; let ny = -dy * this.normalStrength * 0.25;
      const m = Math.hypot(nx, ny, 1);
      nx /= m; ny /= m;
      // Cavity: how much lower a pixel sits than its 5x5 neighbourhood average.
      let avg = 0;
      for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) avg += at(x + k, y + j);
      avg /= 25;
      const cav = clamp01(1 - Math.max(0, avg - h[i]) * 3.2 * this.cavityStrength);
      normal[o] = byte(nx * 127.5 + 127.5); normal[o + 1] = byte(ny * 127.5 + 127.5);
      normal[o + 2] = byte(clamp01(h[i]) * 255); normal[o + 3] = byte(cav * 255);
      pbr[o] = byte(clamp01(this.rough[i]) * 255); pbr[o + 1] = byte(clamp01(this.metal[i]) * 255);
      pbr[o + 2] = byte(clamp01(this.emis[i]) * 255); pbr[o + 3] = byte(clamp01(this.sss[i]) * 255);
    });
    return { albedo, normal, pbr };
  }
}

// ---------- shared ramps ----------

const R_STONE = ramp(['#3f4147', '#505259', '#62656c', '#757880', '#888b93', '#9b9ea6', '#b0b3ba']);
const R_DIRT = ramp(['#2d1f14', '#3d2a1b', '#4e3623', '#604430', '#73523b', '#876148', '#9b7355']);
const R_GRASS = ramp(['#244a1c', '#2f6024', '#3d762c', '#4c8c34', '#5fa23d', '#76b946', '#92cf57']);
const R_BARK = ramp(['#241910', '#33241a', '#432f20', '#553c28', '#684a30', '#7c5a3a']);
const R_WOODL = ramp(['#7c5d33', '#926f3f', '#a98350', '#bf9860', '#d2ac72', '#e1c086']);
const R_PLANK = ramp(['#6e4d26', '#84602f', '#9a7439', '#b0884a', '#c49c5c', '#d6b072']);
const R_SAND = ramp(['#b9a56a', '#c9b678', '#d8c688', '#e4d498', '#ede0aa', '#f4e8bc']);
const R_SANDSTONE = ramp(['#b79e5f', '#c8b070', '#d6c081', '#e2cf93', '#ecdca6']);
const R_SNOW = ramp(['#b9cde6', '#cddcf0', '#dde9f8', '#eaf2fc', '#f6faff', '#ffffff']);
const R_BRICK = ramp(['#5c2418', '#732d1c', '#8c3922', '#a24829', '#b95a33', '#cd6e41']);
const R_MORTAR = ramp(['#7d7a75', '#8f8c86', '#a19e97', '#b3b0a8']);
const R_BEDROCK = ramp(['#141418', '#1e1e24', '#2a2a32', '#383842', '#4a4a56', '#5e5e6c']);
const R_LEAF = ramp(['#17391a', '#1f4d20', '#2a6327', '#36782f', '#468f36', '#5aa641', '#74bd50']);
const R_LAVA_CRUST = ramp(['#1b0905', '#2a0e07', '#3c140a', '#52190c', '#6d2210']);
const R_LAVA_GLOW = ramp(['#a62b05', '#d2480a', '#ee6c12', '#ff9422', '#ffbf3b', '#ffe784']);

// ---------- tile generators ----------

function stoneBase(seed, tint = 0) {
  const t = new Tile();
  const cracks = makeVoronoi(5, seed + 9, 0.95);
  t.normalStrength = 2.2;
  t.each((x, y) => {
    const n = fbm(x, y, 4, 4, seed);
    const fine = fbm(x, y, 16, 2, seed + 50);
    let v = n * 0.8 + fine * 0.35;
    const c = cracks(x, y);
    const crackOn = c.r > 0.55 && c.edge < 0.85;
    if (crackOn) v -= 0.34;
    let col = pick(R_STONE, v - 0.1, x, y, 0.18);
    if (tint) col = [col[0] + tint, col[1] + tint * 0.4, col[2] - tint * 0.3];
    t.set(x, y, col);
    t.height(x, y, clamp01(0.55 + (n - 0.5) * 0.7 - (crackOn ? 0.28 : 0)));
    t.mat(x, y, 0.86 - (n - 0.5) * 0.15, 0, 0, 0);
  });
  const rnd = (i, s) => lat(i, s, seed + 77);
  for (let i = 0; i < 26; i++) { // light flecks and chips
    const x = (rnd(i, 1) * N) | 0; const y = (rnd(i, 2) * N) | 0;
    const up = rnd(i, 3) < 0.55;
    t.shade(x, y, up ? 18 : -18);
    if (rnd(i, 4) < 0.35) t.shade(x + 1, y, up ? 12 : -12);
  }
  return t;
}

/** Stone with chunky bevelled ore deposits. pal: { mid, light, dark, spark } */
function oreTile(seed, pal, opts = {}) {
  const t = stoneBase(3);
  const count = opts.count ?? 5;
  const key = new Set();
  const has = (x, y) => key.has(wrap(y) * N + wrap(x));
  for (let k = 0; k < count; k++) {
    const cx = 5 + ((lat(k, 1, seed) * (N - 10)) | 0);
    const cy = 5 + ((lat(k, 2, seed) * (N - 10)) | 0);
    const stamps = 1 + ((lat(k, 3, seed) * 3) | 0);
    for (let s = 0; s < stamps; s++) {
      const ox = s === 0 ? 0 : Math.round((lat(k * 7 + s, 4, seed) - 0.5) * 5);
      const oy = s === 0 ? 0 : Math.round((lat(k * 7 + s, 5, seed) - 0.5) * 5);
      const rx = 1.6 + lat(k * 7 + s, 6, seed) * 1.7;
      const ry = 1.5 + lat(k * 7 + s, 7, seed) * 1.6;
      for (let y = -4; y <= 4; y++) {
        for (let x = -4; x <= 4; x++) {
          if ((x / rx) ** 2 + (y / ry) ** 2 <= 1.05) key.add(wrap(cy + oy + y) * N + wrap(cx + ox + x));
        }
      }
    }
  }
  for (const idx of key) {
    const x = idx % N; const y = (idx / N) | 0;
    const topLeft = !has(x - 1, y) || !has(x, y - 1);
    const bottomRight = !has(x + 1, y) || !has(x, y + 1);
    let c = pal.mid;
    if (bottomRight && !topLeft) c = pal.dark;
    else if (topLeft && !bottomRight) c = pal.light;
    else if (topLeft && bottomRight) c = mix3(pal.mid, pal.dark, 0.5);
    const j = (lat(x, y, seed + 3) - 0.5) * 10;
    t.set(x, y, add3(c, j));
    t.height(x, y, topLeft ? 0.95 : 0.82);
    t.mat(x, y, opts.rough ?? 0.5, opts.metal ?? 0, opts.emis ? opts.emis * (0.6 + 0.4 * (c[0] / 255)) : 0, 0);
    if (!topLeft && !bottomRight && lat(x, y, seed + 9) < 0.16) t.set(x, y, pal.spark);
  }
  for (const idx of key) { // grounding shadow on the stone around each deposit
    const x = idx % N; const y = (idx / N) | 0;
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]]) {
      if (!has(x + dx, y + dy)) { t.shade(x + dx, y + dy, -26); t.height(x + dx, y + dy, 0.35); }
    }
  }
  t.normalStrength = 2.6;
  return t;
}

function dirtBase(seed) {
  const t = new Tile();
  t.normalStrength = 2.4;
  t.each((x, y) => {
    const n = fbm(x, y, 4, 4, seed);
    const m = fbm(x, y, 8, 2, seed + 40);
    t.set(x, y, pick(R_DIRT, 0.12 + n * 0.78 + (m - 0.5) * 0.25, x, y, 0.22));
    t.height(x, y, 0.45 + n * 0.3);
    t.mat(x, y, 0.95, 0, 0, 0);
  });
  for (let i = 0; i < 9; i++) { // pebbles: bevelled 2-3 px stones
    const px = (lat(i, 1, seed) * N) | 0; const py = (lat(i, 2, seed) * N) | 0;
    const w = 2 + ((lat(i, 3, seed) * 2) | 0); const hgt = 2;
    const base = lat(i, 4, seed) < 0.5 ? [140, 126, 112] : [112, 100, 92];
    for (let y = 0; y < hgt; y++) {
      for (let x = 0; x < w; x++) {
        const c = (x === 0 || y === 0) ? add3(base, 22) : (x === w - 1 || y === hgt - 1) ? add3(base, -28) : base;
        t.set(px + x, py + y, c); t.height(px + x, py + y, 0.9); t.mat(px + x, py + y, 0.7, 0, 0, 0);
      }
    }
  }
  for (let i = 0; i < 16; i++) t.shade((lat(i, 11, seed) * N) | 0, (lat(i, 12, seed) * N) | 0, -22); // dark specks
  for (let i = 0; i < 3; i++) { // thin roots
    const x = (lat(i, 21, seed) * N) | 0; const y = (lat(i, 22, seed) * N) | 0;
    for (let k = 0; k < 6; k++) { t.set(x + k, y + (k > 2 ? 1 : 0), [158, 124, 86]); t.height(x + k, y, 0.8); }
  }
  return t;
}

const GEN = {
  grass_top() {
    const t = new Tile();
    t.normalStrength = 1.6;
    t.each((x, y) => {
      const n = fbm(x, y, 4, 3, 11);
      const m = fbm(x, y, 8, 3, 61);
      t.set(x, y, pick(R_GRASS, 0.25 + n * 0.5 + (m - 0.5) * 0.45, x, y, 0.2));
      t.height(x, y, 0.4 + m * 0.4);
      t.mat(x, y, 0.88, 0, 0, 0.12);
    });
    for (let i = 0; i < 90; i++) { // blade strokes seen from above
      const x = (lat(i, 1, 11) * N) | 0; const y = (lat(i, 2, 11) * N) | 0;
      const len = 2 + ((lat(i, 3, 11) * 3) | 0);
      const light = lat(i, 4, 11) < 0.5;
      for (let k = 0; k < len; k++) {
        const c = light ? R_GRASS[Math.min(6, 4 + (k === 0 ? 2 : k < len - 1 ? 1 : 0))] : R_GRASS[Math.max(0, 2 - (k === len - 1 ? 1 : 0))];
        t.set(x, y + k, c); t.height(x, y + k, 0.9 - k * 0.05);
      }
    }
    for (let i = 0; i < 10; i++) t.set((lat(i, 31, 11) * N) | 0, (lat(i, 32, 11) * N) | 0, [148, 190, 78]); // sun-bleached tips
    return t;
  },

  grass_side() {
    const t = dirtBase(2);
    for (let x = 0; x < N; x++) {
      const clump = vnoise((x / N) * 8, 0.5, 8, 1, 91);
      const d = 6 + Math.floor(clump * 5 + lat(x, 5, 12) * 2.2);
      for (let y = 0; y < d; y++) {
        const depthT = y / d;
        let tone = 0.78 - depthT * 0.55 + (lat(x, y, 13) - 0.5) * 0.3;
        if (y === d - 1) tone -= 0.18;
        t.set(x, y, pick(R_GRASS, tone, x, y, 0.15));
        t.height(x, y, 0.85 - depthT * 0.15);
        t.mat(x, y, 0.88, 0, 0, 0.12);
      }
      if (lat(x, 7, 14) < 0.32) { // hanging blades
        const extra = 1 + ((lat(x, 8, 14) * 3) | 0);
        for (let k = 0; k < extra; k++) {
          t.set(x, d + k, pick(R_GRASS, 0.3 - k * 0.08, x, d + k)); t.height(x, d + k, 0.75); t.mat(x, d + k, 0.88, 0, 0, 0.12);
        }
      }
      t.shade(x, d + 2, -10); // soft shadow under the grass on the dirt
      t.shade(x, d + 3, -5);
    }
    t.normalStrength = 2.2;
    return t;
  },

  dirt() { return dirtBase(2); },
  stone() { return stoneBase(3); },

  cobblestone() {
    const t = new Tile();
    const vor = makeVoronoi(4, 5, 0.9);
    t.normalStrength = 3.2;
    const tones = [];
    for (let i = 0; i < 16; i++) tones.push(0.25 + lat(i, 1, 5) * 0.5);
    t.each((x, y) => {
      const c = vor(x, y);
      const hh = clamp01((c.edge - 0.6) / 2.4);
      const dome = clamp01(1 - c.d1 / 9);
      const n = fbm(x, y, 8, 2, 31);
      const gap = c.edge < 1.5;
      t.set(x, y, gap ? pick(R_STONE, 0.02 + n * 0.12, x, y, 0.2) : pick(R_STONE, tones[c.id] + (n - 0.5) * 0.35 + dome * 0.12, x, y, 0.2));
      t.height(x, y, gap ? 0.12 : 0.55 + hh * 0.3 + dome * 0.15);
      t.mat(x, y, 0.82 + (n - 0.5) * 0.1, 0, 0, 0);
    });
    t.bevelByHeight(34);
    for (let i = 0; i < 18; i++) { // moss in the gaps
      const x = (lat(i, 1, 55) * N) | 0; const y = (lat(i, 2, 55) * N) | 0;
      if (vor(x, y).edge < 2.4 && lat(i, 3, 55) < 0.5) t.set(x, y, mix3(t.get(x, y), [74, 108, 52], 0.65));
    }
    return t;
  },

  log_side() {
    const t = new Tile();
    t.normalStrength = 3.0;
    t.each((x, y) => {
      const ridge = fbm(x, y, 8, 3, 6, 1); // stretched along y -> vertical grain
      const fine = vnoise((x / N) * 32, (y / N) * 4, 32, 4, 17);
      const furrow = ridge < 0.34;
      const v = 0.18 + ridge * 0.72 + (fine - 0.5) * 0.25 - (furrow ? 0.18 : 0);
      t.set(x, y, pick(R_BARK, v, x, y, 0.2));
      t.height(x, y, furrow ? 0.2 : 0.5 + ridge * 0.5);
      t.mat(x, y, 0.92, 0, 0, 0);
    });
    for (const [kx, ky, rx, ry] of [[9, 12, 3, 4], [24, 25, 3, 3]]) { // knots
      for (let y = -ry - 1; y <= ry + 1; y++) {
        for (let x = -rx - 1; x <= rx + 1; x++) {
          const d = Math.hypot(x / rx, y / ry);
          if (d < 1.0) {
            const ring = Math.floor(d * 3);
            t.set(kx + x, ky + y, R_BARK[Math.min(5, 1 + (ring % 2) * 2 + (d < 0.35 ? 1 : 0))]);
            t.height(kx + x, ky + y, 0.35 + (1 - d) * 0.2);
          } else if (d < 1.35) { t.set(kx + x, ky + y, R_BARK[0]); t.height(kx + x, ky + y, 0.15); }
        }
      }
    }
    return t;
  },

  log_top() {
    const t = new Tile();
    t.normalStrength = 2.0;
    t.each((x, y) => {
      const dx = x - 15.5; const dy = y - 15.5;
      const edge = Math.max(Math.abs(dx), Math.abs(dy));
      const warp = (fbm(x, y, 4, 2, 7) - 0.5) * 3.0;
      const r = Math.hypot(dx, dy) + warp;
      if (edge >= 13) { // bark ring
        const n = fbm(x, y, 8, 2, 8);
        t.set(x, y, pick(R_BARK, 0.25 + n * 0.5, x, y, 0.2));
        t.height(x, y, 0.55 + n * 0.25);
        t.mat(x, y, 0.92, 0, 0, 0);
        return;
      }
      const ring = Math.floor(r / 2.2);
      const inRing = (r / 2.2) - ring;
      let v = (ring % 2 === 0) ? 0.62 : 0.4;
      v += (fbm(x, y, 16, 2, 9) - 0.5) * 0.25;
      if (inRing < 0.2) v -= 0.18;
      if (r < 1.6) v = 0.18;
      t.set(x, y, pick(R_WOODL, v, x, y, 0.2));
      t.height(x, y, inRing < 0.2 ? 0.3 : 0.5);
      t.mat(x, y, 0.78, 0, 0, 0);
    });
    for (const [ax, ay] of [[1, 0.3], [-0.8, 0.6], [0.2, -1]]) { // radial checks
      for (let k = 4; k < 12; k++) {
        if (k % 3) { const x = Math.round(15.5 + ax * k); const y = Math.round(15.5 + ay * k); t.shade(x, y, -22); t.height(x, y, 0.2); }
      }
    }
    return t;
  },

  leaves() {
    const t = new Tile();
    const vor = makeVoronoi(8, 8, 0.9);
    t.normalStrength = 2.4;
    t.each((x, y) => {
      const c = vor(x, y);
      const n = fbm(x, y, 8, 2, 18);
      const hole = (c.d1 > 2.35 && c.r > 0.42) || (n < 0.24 && c.d1 > 1.7);
      const vein = Math.abs(c.cx - (x + 0.5)) < 0.55 && c.d1 < 3.2;
      const hl = ((x + y) & 1) === 0 && n > 0.62 && !vein ? 0.12 : 0;
      let v = 0.28 + c.r * 0.5 + (n - 0.5) * 0.3 + hl + (c.d1 < 1.4 ? 0.08 : 0);
      if (vein) v -= 0.12;
      t.set(x, y, pick(R_LEAF, v, x, y, 0.2), hole ? 0 : 255); // RGB kept under holes so mipmaps do not darken edges
      t.height(x, y, hole ? 0 : 0.55 + c.r * 0.3);
      t.mat(x, y, 0.72, 0, 0, 0.8);
    });
    const a = t.a.slice();
    const solid = (x, y) => a[wrap(y) * N + wrap(x)] > 128;
    t.each((x, y) => { // dark undersides next to holes, light rims on the other side
      if (!solid(x, y)) return;
      if (!solid(x + 1, y) || !solid(x, y + 1)) t.shade(x, y, -26);
      else if (!solid(x - 1, y) || !solid(x, y - 1)) t.shade(x, y, 16);
    });
    return t;
  },

  sand() {
    const t = new Tile();
    t.normalStrength = 1.4;
    t.each((x, y) => {
      const n = fbm(x, y, 4, 3, 9);
      const rip = Math.sin(((x * 0.55 + y * 0.28) / N) * Math.PI * 4 + n * 4.0) * 0.5 + 0.5;
      t.set(x, y, pick(R_SAND, 0.3 + n * 0.4 + rip * 0.18, x, y, 0.25));
      t.height(x, y, 0.45 + rip * 0.2 + n * 0.1);
      t.mat(x, y, 0.92, 0, 0, 0);
    });
    for (let i = 0; i < 70; i++) t.shade((lat(i, 1, 19) * N) | 0, (lat(i, 2, 19) * N) | 0, lat(i, 3, 19) < 0.5 ? -16 : 12); // grains
    for (let i = 0; i < 5; i++) { // tiny pebbles
      const x = (lat(i, 21, 19) * N) | 0; const y = (lat(i, 22, 19) * N) | 0;
      t.set(x, y, [150, 134, 100]); t.set(x + 1, y, [172, 156, 120]); t.set(x, y + 1, [124, 110, 82]);
    }
    return t;
  },

  glass() {
    const t = new Tile();
    t.normalStrength = 1.0;
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      let col; let a; let hgt = 0.5;
      if (e === 0) { col = [222, 242, 250]; a = 255; hgt = 1; } else if (e === 1) { col = [168, 208, 226]; a = 215; hgt = 0.8; } else if (e === 2) { col = [150, 196, 218]; a = 90; hgt = 0.6; } else { col = [190, 224, 238]; a = 34; }
      t.set(x, y, col, a);
      t.height(x, y, hgt);
      t.mat(x, y, 0.03, 0, 0, 0);
    });
    for (let k = 0; k < 14; k++) { // long diagonal glint
      t.set(5 + k, 22 - k, [255, 255, 255], 235);
      if (k > 1 && k < 11) t.set(6 + k, 22 - k, [236, 248, 252], 150);
    }
    for (let k = 0; k < 5; k++) t.set(18 + k, 27 - k, [255, 255, 255], 200);
    for (let k = 0; k < 3; k++) t.set(25 + k, 28 - k, [255, 255, 255], 190);
    return t;
  },

  water() {
    const t = new Tile();
    const vor = makeVoronoi(6, 10, 0.95);
    const R_W = ramp(['#1f4fb0', '#2a62c8', '#3677da', '#4a8fea', '#6aaaf4', '#9ccaff']);
    t.each((x, y) => {
      const c = vor(x, y);
      const n = fbm(x, y, 4, 3, 10);
      const caustic = c.edge < 1.6 ? 1 - c.edge / 1.6 : 0;
      t.set(x, y, pick(R_W, 0.3 + n * 0.35 + caustic * 0.35, x, y, 0.2), 190);
      t.height(x, y, 0.4 + n * 0.3 + caustic * 0.2);
      t.mat(x, y, 0.03, 0, 0, 0);
    });
    return t;
  },

  lava() {
    const t = new Tile();
    const vor = makeVoronoi(4, 13, 0.9);
    t.normalStrength = 3.0;
    t.each((x, y) => {
      const c = vor(x, y);
      const n = fbm(x, y, 8, 3, 14);
      const crack = c.edge < 2.4 ? 1 - c.edge / 2.4 : 0;
      const hot = clamp01(crack * 1.25 + (n - 0.55) * 1.2);
      if (hot > 0.42) {
        t.set(x, y, pick(R_LAVA_GLOW, hot * 0.95 + (n - 0.5) * 0.2, x, y, 0.15));
        t.height(x, y, 0.15);
        t.mat(x, y, 0.6, 0, 0.6 + hot * 0.9, 0);
      } else {
        const plate = clamp01(0.25 + n * 0.8 + (1 - c.d1 / 9) * 0.25);
        t.set(x, y, pick(R_LAVA_CRUST, plate, x, y, 0.25));
        t.height(x, y, 0.55 + plate * 0.4);
        t.mat(x, y, 0.85, 0, 0.04, 0);
      }
    });
    return t;
  },

  coal_ore() { return oreTile(21, { mid: [34, 34, 40], light: [78, 78, 88], dark: [14, 14, 18], spark: [120, 122, 134] }, { rough: 0.35, count: 6 }); },
  iron_ore() { return oreTile(22, { mid: [214, 172, 142], light: [244, 214, 188], dark: [150, 108, 82], spark: [255, 240, 226] }, { rough: 0.38, metal: 0.55, count: 5 }); },
  gold_ore() { return oreTile(23, { mid: [248, 205, 52], light: [255, 242, 140], dark: [186, 130, 18], spark: [255, 255, 214] }, { rough: 0.22, metal: 1, count: 4 }); },
  diamond_ore() { return oreTile(24, { mid: [64, 218, 214], light: [200, 255, 250], dark: [24, 138, 152], spark: [255, 255, 255] }, { rough: 0.08, metal: 0, count: 4, emis: 0.18 }); },
  redstone_ore() { return oreTile(25, { mid: [200, 28, 28], light: [255, 96, 84], dark: [110, 10, 14], spark: [255, 190, 170] }, { rough: 0.42, count: 6, emis: 0.55 }); },

  bricks() {
    const t = new Tile();
    t.normalStrength = 3.0;
    const rowH = 8; const brickW = 16;
    const tint = {};
    t.each((x, y) => {
      const row = (y / rowH) | 0;
      const off = (row % 2) * (brickW / 2);
      const bx = (x + off) % brickW;
      const by = y % rowH;
      const key = row * 8 + Math.floor((x + off) / brickW);
      if (tint[key] === undefined) tint[key] = lat(key, 1, 14);
      const n = fbm(x, y, 8, 3, 15);
      if (by >= rowH - 1 || bx >= brickW - 1) { // mortar
        t.set(x, y, pick(R_MORTAR, 0.3 + n * 0.6, x, y, 0.3));
        t.height(x, y, 0.1);
        t.mat(x, y, 0.92, 0, 0, 0);
        return;
      }
      let v = 0.22 + tint[key] * 0.45 + (n - 0.5) * 0.45;
      if (lat(x, y, 16) < 0.05) v -= 0.18;
      if (by === 0) v += 0.2; else if (bx === 0) v += 0.12;
      if (by === rowH - 2) v -= 0.16; else if (bx === brickW - 2) v -= 0.12;
      t.set(x, y, pick(R_BRICK, v, x, y, 0.15));
      t.height(x, y, 0.7 + (by === 0 || bx === 0 ? 0.12 : 0) - (by === rowH - 2 || bx === brickW - 2 ? 0.08 : 0));
      t.mat(x, y, 0.8, 0, 0, 0);
    });
    return t;
  },

  planks() {
    const t = new Tile();
    t.normalStrength = 2.4;
    const boardH = 8;
    t.each((x, y) => {
      const board = (y / boardH) | 0;
      const by = y % boardH;
      const joint = Math.floor(lat(board, 3, 22) * 26) + 3;
      const tone = lat(board * 2 + (x < joint ? 0 : 1), 4, 22);
      const grain = fbm(x + board * 11, y, 4, 3, 23, 16);
      const streak = vnoise((x / N) * 4, (y / N) * 32, 4, 32, 24);
      let v = 0.2 + tone * 0.45 + (grain - 0.5) * 0.4 + (streak - 0.5) * 0.25;
      if (by === 0) v += 0.2;
      if (by === boardH - 1) v = 0.0;
      if (x === joint) v = by === boardH - 1 ? 0 : 0.02;
      t.set(x, y, pick(R_PLANK, v, x, y, 0.18));
      t.height(x, y, by === boardH - 1 ? 0.1 : (x === joint ? 0.15 : 0.55 + (grain - 0.5) * 0.15 + (by === 0 ? 0.08 : 0)));
      t.mat(x, y, 0.62 + (streak - 0.5) * 0.18, 0, 0, 0);
    });
    for (let b = 0; b < 4; b++) { // nails at the board ends
      const joint = Math.floor(lat(b, 3, 22) * 26) + 3;
      for (const nx of [(joint + 3) % N, (joint - 3 + N) % N]) {
        t.set(nx, b * 8 + 3, [58, 54, 52]); t.set(nx + 1, b * 8 + 3, [150, 148, 150]);
        t.mat(nx, b * 8 + 3, 0.4, 1, 0, 0); t.mat(nx + 1, b * 8 + 3, 0.3, 1, 0, 0);
      }
    }
    return t;
  },

  bedrock() {
    const t = new Tile();
    const vor = makeVoronoi(5, 16, 1.0);
    t.normalStrength = 3.2;
    t.each((x, y) => {
      const c = vor(x, y);
      const n = fbm(x, y, 8, 2, 17);
      const ridge = c.edge < 1.2;
      t.set(x, y, pick(R_BEDROCK, ridge ? 0.04 : 0.12 + c.r * 0.55 + (n - 0.5) * 0.3, x, y, 0.25));
      t.height(x, y, ridge ? 0.1 : 0.45 + c.r * 0.4);
      t.mat(x, y, 0.95, 0, 0, 0);
    });
    t.bevelByHeight(30);
    return t;
  },

  snow() {
    const t = new Tile();
    t.normalStrength = 1.2;
    t.each((x, y) => {
      const n = fbm(x, y, 4, 3, 17);
      const dimple = fbm(x, y, 8, 2, 71);
      t.set(x, y, pick(R_SNOW, 0.62 + (n - 0.5) * 0.7 - (dimple < 0.28 ? 0.22 : 0), x, y, 0.3));
      t.height(x, y, 0.5 + (n - 0.5) * 0.45);
      t.mat(x, y, 0.5, 0, 0, 0.35);
    });
    for (let i = 0; i < 14; i++) { // sparkles
      const x = (lat(i, 1, 17) * N) | 0; const y = (lat(i, 2, 17) * N) | 0;
      t.set(x, y, [255, 255, 255]); t.mat(x, y, 0.08, 0, 0, 0.35);
    }
    return t;
  },

  gravel() {
    const t = new Tile();
    const vor = makeVoronoi(7, 18, 0.95);
    t.normalStrength = 3.0;
    t.each((x, y) => {
      const c = vor(x, y);
      const dome = clamp01(1 - c.d1 / 5.5);
      let col = pick(R_STONE, 0.2 + lat(c.id, 2, 18) * 0.62 + dome * 0.15 + (lat(x, y, 19) - 0.5) * 0.12, x, y, 0.2);
      if (c.r < 0.33) col = [col[0] + 12, col[1] + 2, col[2] - 12];
      if (c.r > 0.72) col = [col[0] - 6, col[1] - 2, col[2] + 8];
      const gap = c.edge < 1.2;
      t.set(x, y, gap ? [44, 42, 44] : col);
      t.height(x, y, gap ? 0.08 : 0.4 + dome * 0.6);
      t.mat(x, y, gap ? 0.95 : 0.78, 0, 0, 0);
    });
    t.bevelByHeight(28);
    return t;
  },

  sandstone_side() {
    const t = new Tile();
    t.normalStrength = 2.0;
    t.each((x, y) => {
      const wob = (fbm(x, y, 4, 2, 19, 2) - 0.5) * 3.5;
      const band = Math.floor((y + wob + 32) / 5.3);
      const bt = lat(band, 1, 20);
      const into = ((y + wob + 32) / 5.3) - band;
      let v = 0.2 + bt * 0.55 + (fbm(x, y, 16, 2, 21) - 0.5) * 0.3;
      if (into < 0.16) v -= 0.4; else if (into > 0.84) v += 0.16;
      t.set(x, y, pick(R_SANDSTONE, v, x, y, 0.25));
      t.height(x, y, into < 0.14 ? 0.2 : 0.55 + bt * 0.2);
      t.mat(x, y, 0.88, 0, 0, 0);
    });
    return t;
  },

  sandstone_top() {
    const t = new Tile();
    t.normalStrength = 1.5;
    t.each((x, y) => {
      const n = fbm(x, y, 4, 3, 20);
      t.set(x, y, pick(R_SANDSTONE, 0.3 + n * 0.55 + (lat(x, y, 28) - 0.5) * 0.15, x, y, 0.25));
      t.height(x, y, 0.45 + n * 0.3);
      t.mat(x, y, 0.88, 0, 0, 0);
    });
    for (let i = 0; i < 10; i++) {
      const x = (lat(i, 1, 29) * N) | 0; const y = (lat(i, 2, 29) * N) | 0;
      t.shade(x, y, -18); t.shade(x + 1, y, -10);
    }
    return t;
  },

  lumen() {
    const t = new Tile();
    t.normalStrength = 2.0;
    const R_FRAME = ramp(['#6e4a14', '#8f6420', '#b4822c', '#d6a53f', '#f1c95e']);
    const R_PANE = ramp(['#ffb347', '#ffc762', '#ffd980', '#ffe8a3', '#fff4cc', '#ffffff']);
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      const cross = Math.abs(x - 15.5) < 1.6 || Math.abs(y - 15.5) < 1.6;
      if (e < 2) { // brass frame, bevelled
        const lit = x === 0 || y === 0 ? 0.85 : (x === N - 1 || y === N - 1) ? 0.1 : e === 0 ? 0.3 : 0.5;
        t.set(x, y, pick(R_FRAME, lit, x, y));
        t.height(x, y, 0.95); t.mat(x, y, 0.32, 0.9, 0.25, 0);
      } else if (cross) {
        t.set(x, y, [196, 142, 56]); t.height(x, y, 0.9); t.mat(x, y, 0.35, 0.8, 0.45, 0);
      } else { // glowing panes, hottest in the centre of each
        const qx = (x < 16 ? x - 9 : x - 23) + 0.5; const qy = (y < 16 ? y - 9 : y - 23) + 0.5;
        const glow = clamp01(1 - (Math.hypot(qx, qy) / 8) * 0.95);
        t.set(x, y, pick(R_PANE, glow, x, y, 0.2));
        t.height(x, y, 0.45); t.mat(x, y, 0.3, 0, 1.0, 0);
      }
    });
    return t;
  },

  crafting_table() {
    const t = GEN.planks();
    t.normalStrength = 2.6;
    const dark = [70, 46, 22]; const mid = [96, 66, 34];
    t.each((x, y) => { // frame
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      if (e < 3) { t.set(x, y, e === 0 ? [56, 38, 18] : e === 1 ? dark : mid); t.height(x, y, e < 2 ? 0.9 : 0.75); t.mat(x, y, 0.7, 0, 0, 0); }
    });
    for (let i = 3; i < N - 3; i++) { // 3x3 work grid
      for (const k of [10, 21]) {
        t.set(i, k, dark); t.set(k, i, dark); t.height(i, k, 0.2); t.height(k, i, 0.2);
        t.set(i, k + 1, [150, 112, 62]); t.set(k + 1, i, [150, 112, 62]);
      }
    }
    for (let k = 0; k < 6; k++) { // saw (top-left cell)
      t.set(4 + k, 5, [196, 202, 210]); t.mat(4 + k, 5, 0.3, 1, 0, 0); t.height(4 + k, 5, 0.95);
      if (k % 2 === 0) t.set(4 + k, 6, [150, 156, 164]);
    }
    t.set(3, 5, [92, 60, 28]); t.set(3, 6, [92, 60, 28]);
    for (let k = 0; k < 6; k++) { t.set(25, 23 + k, [112, 74, 36]); t.height(25, 23 + k, 0.9); } // hammer (bottom-right cell)
    for (let k = 0; k < 4; k++) {
      t.set(23 + k, 22, [140, 146, 156]); t.set(23 + k, 23, [96, 102, 112]);
      t.mat(23 + k, 22, 0.35, 1, 0, 0); t.height(23 + k, 22, 0.95);
    }
    return t;
  },

  crafting_table_side() {
    const t = GEN.planks();
    t.normalStrength = 2.6;
    for (let y = 0; y < 5; y++) for (let x = 0; x < N; x++) {
      t.set(x, y, y === 0 ? [58, 38, 18] : y < 4 ? [84, 56, 26] : [118, 82, 42]);
      t.height(x, y, y < 4 ? 0.85 : 0.65);
    }
    for (let k = 0; k < 9; k++) { // hanging saw blade
      t.set(6, 7 + k, [188, 196, 204]); t.mat(6, 7 + k, 0.3, 1, 0, 0); t.height(6, 7 + k, 0.95);
      if (k % 2 === 0) t.set(7, 7 + k, [140, 148, 158]);
    }
    for (let k = 0; k < 4; k++) { t.set(5 + (k >> 1), 5 + (k & 1), [122, 74, 34]); t.height(5 + (k >> 1), 5 + (k & 1), 0.98); }
    for (let k = 0; k < 7; k++) { t.set(22, 7 + k, [110, 72, 34]); t.height(22, 7 + k, 0.9); } // pliers/hammer handle
    for (let k = 0; k < 5; k++) { t.set(20 + k, 6, [152, 158, 168]); t.mat(20 + k, 6, 0.3, 1, 0, 0); t.height(20 + k, 6, 0.96); }
    return t;
  },

  crafting_table_front() {
    const t = GEN.planks();
    t.normalStrength = 2.6;
    for (let y = 0; y < 5; y++) for (let x = 0; x < N; x++) {
      t.set(x, y, y === 0 ? [58, 38, 18] : y < 4 ? [82, 54, 24] : [114, 78, 38]);
      t.height(x, y, y < 4 ? 0.85 : 0.65);
    }
    for (const bx of [5, 18]) {
      for (let y = 8; y < 22; y++) for (let x = bx; x < bx + 9; x++) {
        const edge = x === bx || x === bx + 8 || y === 8 || y === 21;
        t.set(x, y, edge ? [66, 44, 20] : [144, 106, 58]);
        t.height(x, y, edge ? 0.3 : 0.72);
      }
      t.set(bx + 4, 14, [186, 192, 200]); t.mat(bx + 4, 14, 0.35, 1, 0, 0); t.height(bx + 4, 14, 0.95);
    }
    return t;
  },

  furnace_top() {
    const t = stoneBase(31);
    t.normalStrength = 2.6;
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      if (e <= 1) { t.shade(x, y, e === 0 ? -24 : 14); t.height(x, y, e === 0 ? 0.25 : 0.82); }
      else if (e === 3) { t.shade(x, y, -20); t.height(x, y, 0.32); }
    });
    return t;
  },

  furnace_side() {
    const t = stoneBase(32);
    t.normalStrength = 2.8;
    t.each((x, y) => {
      const row = y >> 4;
      const by = y & 15;
      const bx = (x + row * 8) & 15;
      if (by === 0 || bx === 0) { t.shade(x, y, -32); t.height(x, y, 0.16); }
      else if (by === 1 || bx === 1) { t.shade(x, y, 16); t.height(x, y, 0.78); }
    });
    return t;
  },

  furnace_front() {
    const t = GEN.furnace_side();
    t.normalStrength = 3.0;
    for (let y = 5; y < 16; y++) for (let x = 7; x < 25; x++) {
      const border = x === 7 || x === 24 || y === 5 || y === 15;
      if (border) { t.set(x, y, [52, 54, 60]); t.height(x, y, 0.45); continue; }
      const n = fbm(x, y, 8, 2, 41);
      const ember = y > 10 || Math.abs(x - 15.5) < 5.5 - (y - 5) * 0.4;
      if (ember) {
        const hot = clamp01((y - 6) / 9 + (n - 0.5) * 0.45);
        t.set(x, y, pick(R_LAVA_GLOW, hot, x, y, 0.15));
        t.height(x, y, 0.12);
        t.mat(x, y, 0.45, 0, 0.75 + hot * 0.25, 0);
      } else {
        t.set(x, y, [26, 24, 28]); t.height(x, y, 0.08); t.mat(x, y, 0.9, 0, 0, 0);
      }
    }
    for (let y = 20; y < 27; y++) for (let x = 9; x < 23; x++) {
      const edge = x === 9 || x === 22 || y === 20 || y === 26;
      t.set(x, y, edge ? [40, 42, 48] : [68, 70, 76]);
      t.height(x, y, edge ? 0.15 : 0.48);
    }
    return t;
  },

  stone_bricks() {
    const t = new Tile();
    t.normalStrength = 3.0;
    const rowH = 16; const brickW = 16;
    t.each((x, y) => {
      const row = (y / rowH) | 0;
      const off = (row % 2) * 8;
      const bx = (x + off) % brickW;
      const by = y % rowH;
      const id = row * 4 + (((x + off) / brickW) | 0);
      const n = fbm(x, y, 8, 3, 44);
      if (by >= rowH - 1 || bx >= brickW - 1) {
        t.set(x, y, pick(R_STONE, 0.06 + n * 0.15, x, y, 0.2));
        t.height(x, y, 0.12); t.mat(x, y, 0.9, 0, 0, 0); return;
      }
      let v = 0.28 + lat(id, 3, 44) * 0.3 + (n - 0.5) * 0.35;
      if (by === 0 || bx === 0) v += 0.18;
      if (by === rowH - 2 || bx === brickW - 2) v -= 0.16;
      t.set(x, y, pick(R_STONE, v, x, y, 0.18));
      t.height(x, y, 0.65 + (by === 0 || bx === 0 ? 0.12 : 0));
      t.mat(x, y, 0.78, 0, 0, 0);
    });
    return t;
  },

  mossy_cobble() {
    const t = GEN.cobblestone();
    t.each((x, y) => {
      const m = fbm(x, y, 4, 3, 56);
      const d = fbm(x, y, 8, 2, 57);
      if (m + (d - 0.5) * 0.35 > 0.54) {
        const mc = pick(R_GRASS, 0.2 + m * 0.55, x, y, 0.2);
        t.set(x, y, mix3(t.get(x, y), mc, 0.82));
        t.mat(x, y, 0.88, 0, 0, 0.14);
      }
    });
    return t;
  },

  coal_block() {
    const t = new Tile();
    const vor = makeVoronoi(4, 61, 0.9);
    const R_COAL = ramp(['#101014', '#18181e', '#22222a', '#2c2e38', '#383b46']);
    t.normalStrength = 2.8;
    t.each((x, y) => {
      const c = vor(x, y);
      const n = fbm(x, y, 8, 2, 62);
      const gap = c.edge < 1.1;
      t.set(x, y, pick(R_COAL, gap ? 0.02 : 0.2 + c.r * 0.55 + (n - 0.5) * 0.3, x, y, 0.2));
      t.height(x, y, gap ? 0.15 : 0.5 + c.r * 0.4);
      t.mat(x, y, 0.48, 0.08, 0, 0);
    });
    t.bevelByHeight(24);
    return t;
  },

  iron_block() {
    const t = new Tile();
    t.normalStrength = 2.2;
    const R_IRON = ramp(['#8e949c', '#acb2ba', '#c8ced6', '#dce2ea', '#eef2f8', '#ffffff']);
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      const n = fbm(x, y, 8, 2, 63);
      let v = 0.55 + (n - 0.5) * 0.18;
      if (e === 0) v = 0.15; else if (e === 1) v = x <= 1 || y <= 1 ? 0.9 : 0.32;
      else if (e === 2 || e === 3) v += 0.12;
      t.set(x, y, pick(R_IRON, v, x, y, 0.12));
      t.height(x, y, e === 0 ? 0.35 : e === 1 ? 0.92 : 0.72 + (n - 0.5) * 0.1);
      t.mat(x, y, 0.18, 0.96, 0, 0);
    });
    return t;
  },

  gold_block() {
    const t = new Tile();
    t.normalStrength = 2.2;
    const R_GOLD = ramp(['#96640a', '#c68a14', '#e8b024', '#f7cf40', '#ffea70', '#fff7b2']);
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      const n = fbm(x, y, 8, 2, 64);
      let v = 0.55 + (n - 0.5) * 0.2;
      if (e === 0) v = 0.14; else if (e === 1) v = x <= 1 || y <= 1 ? 0.92 : 0.3;
      else if (e === 2 || e === 3) v += 0.14;
      t.set(x, y, pick(R_GOLD, v, x, y, 0.12));
      t.height(x, y, e === 0 ? 0.35 : e === 1 ? 0.92 : 0.74 + (n - 0.5) * 0.1);
      t.mat(x, y, 0.14, 1.0, 0, 0);
    });
    return t;
  },

  diamond_block() {
    const t = new Tile();
    t.normalStrength = 2.0;
    const R_DIA = ramp(['#1b7888', '#2aa4b2', '#42ced6', '#72ebe8', '#aef9f4', '#e6fffe']);
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      const n = fbm(x, y, 8, 2, 65);
      let v = 0.52 + (n - 0.5) * 0.25;
      if (e === 0) v = 0.16; else if (e === 1) v = x <= 1 || y <= 1 ? 0.9 : 0.3;
      else if (Math.abs(x - y) < 2 && x > 5 && x < 18) v += 0.28;
      t.set(x, y, pick(R_DIA, v, x, y, 0.15));
      t.height(x, y, e === 0 ? 0.38 : e === 1 ? 0.92 : 0.76 + (n - 0.5) * 0.1);
      t.mat(x, y, 0.08, 0.12, 0.12, 0.18);
    });
    return t;
  },

  redstone_block() {
    const t = new Tile();
    t.normalStrength = 2.6;
    const R_RED = ramp(['#420608', '#680c10', '#961218', '#c61c22', '#ec322c', '#ff6e54']);
    t.each((x, y) => {
      const e = Math.min(x, y, N - 1 - x, N - 1 - y);
      const n = fbm(x, y, 6, 3, 66);
      let v = 0.45 + (n - 0.5) * 0.45;
      if (e <= 1) v -= 0.22;
      t.set(x, y, pick(R_RED, v, x, y, 0.18));
      t.height(x, y, e <= 1 ? 0.32 : 0.58 + (n - 0.5) * 0.3);
      t.mat(x, y, 0.28, 0.05, 0.52, 0);
    });
    return t;
  },
};

let cache = null;

/** Generates every tile as { albedo, normal, pbr } arrays of 32x32 RGBA images, in TILE_NAMES order. */
export function generateTileSet() {
  if (cache) return cache;
  const set = { albedo: [], normal: [], pbr: [] };
  for (const name of TILE_NAMES) {
    const gen = GEN[name];
    if (!gen) throw new Error('No generator for tile: ' + name);
    const out = gen().finish();
    set.albedo.push(out.albedo); set.normal.push(out.normal); set.pbr.push(out.pbr);
  }
  cache = set;
  return set;
}

/** Albedo images only (used by the legacy renderer and tests). */
export function generateTiles() {
  return generateTileSet().albedo;
}
