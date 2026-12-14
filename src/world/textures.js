// Procedural pixel-art textures. Every tile is a 16x16 RGBA Uint8Array generated from fixed seeds,
// so the game ships with no image assets and the output is identical on every device.

import { mulberry32 } from '../util/random.js';

export const TILE_SIZE = 16;
const N = TILE_SIZE;

export const TILE_NAMES = [
  'grass_top', 'grass_side', 'dirt', 'stone', 'cobblestone', 'log_side', 'log_top', 'leaves',
  'sand', 'glass', 'water', 'lava', 'coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore',
  'redstone_ore', 'bricks', 'planks', 'bedrock', 'snow', 'gravel', 'sandstone_side',
  'sandstone_top', 'lumen', 'crafting_table',
];

/** Texture-array layer index for a tile name. */
export function tileLayer(name) {
  const i = TILE_NAMES.indexOf(name);
  if (i < 0) throw new Error('Unknown tile: ' + name);
  return i;
}

// ---------- pixel helpers ----------

const byte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const blank = () => new Uint8Array(N * N * 4);

function put(t, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= N || y >= N) return;
  const i = (y * N + x) * 4;
  t[i] = byte(r); t[i + 1] = byte(g); t[i + 2] = byte(b); t[i + 3] = a;
}

function shade(t, x, y, d) {
  if (x < 0 || y < 0 || x >= N || y >= N) return;
  const i = (y * N + x) * 4;
  t[i] = byte(t[i] + d); t[i + 1] = byte(t[i + 1] + d); t[i + 2] = byte(t[i + 2] + d);
}

function noiseFill(t, rng, c, v) {
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const d = (rng() - 0.5) * 2 * v;
      put(t, x, y, c[0] + d, c[1] + d * 0.9, c[2] + d * 0.8);
    }
  }
}

function speckle(t, rng, count, d) {
  for (let i = 0; i < count; i++) shade(t, (rng() * N) | 0, (rng() * N) | 0, d);
}

/** Tileable Voronoi cells. Returns f(x, y) -> { id, edge } where edge is small near cell borders. */
function voronoi(rng, count) {
  const pts = [];
  for (let i = 0; i < count; i++) pts.push([rng() * N, rng() * N]);
  const offs = [-N, 0, N];
  return (x, y) => {
    let d1 = 1e9; let d2 = 1e9; let id = 0;
    for (let i = 0; i < pts.length; i++) {
      for (const ox of offs) {
        for (const oy of offs) {
          const dx = pts[i][0] + ox - (x + 0.5);
          const dy = pts[i][1] + oy - (y + 0.5);
          const d = dx * dx + dy * dy;
          if (d < d1) { d2 = d1; d1 = d; id = i; } else if (d < d2) d2 = d;
        }
      }
    }
    return { id, edge: Math.sqrt(d2) - Math.sqrt(d1) };
  };
}

// ---------- tile generators ----------

function stoneBase(seed) {
  const rng = mulberry32(seed);
  const t = blank();
  noiseFill(t, rng, [127, 127, 130], 8);
  for (let i = 0; i < 8; i++) {
    const x = (rng() * 15) | 0;
    const y = (rng() * 15) | 0;
    const d = (rng() < 0.5 ? -1 : 1) * (9 + rng() * 8);
    shade(t, x, y, d); shade(t, x + 1, y, d); shade(t, x, y + 1, d); shade(t, x + 1, y + 1, d);
  }
  return t;
}

function oreTile(seed, color, highlight) {
  const t = stoneBase(3);
  const rng = mulberry32(seed);
  for (let k = 0; k < 6; k++) {
    const cx = 2 + ((rng() * 12) | 0);
    const cy = 2 + ((rng() * 12) | 0);
    const cells = [[0, 0]];
    for (let j = 0; j < 3; j++) cells.push([((rng() * 3) | 0) - 1, ((rng() * 3) | 0) - 1]);
    for (const [dx, dy] of cells) {
      const v = (rng() - 0.5) * 14;
      put(t, cx + dx, cy + dy, color[0] + v, color[1] + v, color[2] + v);
    }
    put(t, cx, cy, highlight[0], highlight[1], highlight[2]);
  }
  return t;
}

function dirtBase(seed) {
  const rng = mulberry32(seed);
  const t = blank();
  noiseFill(t, rng, [124, 88, 60], 11);
  speckle(t, rng, 14, -28);
  speckle(t, rng, 8, 18);
  return t;
}

const GENERATORS = {
  grass_top() {
    const rng = mulberry32(11);
    const t = blank();
    noiseFill(t, rng, [92, 150, 60], 14);
    speckle(t, rng, 14, -26);
    speckle(t, rng, 10, 16);
    return t;
  },

  grass_side() {
    const rng = mulberry32(12);
    const t = dirtBase(2);
    for (let x = 0; x < N; x++) {
      const depth = 3 + ((rng() * 2.6) | 0);
      for (let y = 0; y < depth; y++) {
        const d = (rng() - 0.5) * 28;
        const edge = y === depth - 1 ? -14 : 0;
        put(t, x, y, 92 + d + edge, 150 + d * 0.9 + edge, 60 + d * 0.8 + edge);
      }
    }
    return t;
  },

  dirt() { return dirtBase(2); },

  stone() { return stoneBase(3); },

  cobblestone() {
    const rng = mulberry32(5);
    const t = blank();
    const cell = voronoi(rng, 9);
    const tint = [];
    for (let i = 0; i < 9; i++) tint.push(96 + rng() * 52);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const c = cell(x, y);
        const j = (rng() - 0.5) * 10;
        if (c.edge < 1.4) put(t, x, y, 62 + j * 0.5, 62 + j * 0.5, 66 + j * 0.5);
        else put(t, x, y, tint[c.id] + j, tint[c.id] + j, tint[c.id] + 3 + j);
      }
    }
    return t;
  },

  log_side() {
    const rng = mulberry32(6);
    const t = blank();
    for (let x = 0; x < N; x++) {
      const col = (rng() - 0.5) * 18;
      const groove = rng() < 0.3;
      for (let y = 0; y < N; y++) {
        const d = col + (rng() - 0.5) * 10 - (groove && rng() < 0.7 ? 26 : 0);
        put(t, x, y, 103 + d, 78 + d * 0.9, 47 + d * 0.7);
      }
    }
    return t;
  },

  log_top() {
    const rng = mulberry32(7);
    const t = blank();
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = x - 7.5; const dy = y - 7.5;
        const r = Math.sqrt(dx * dx + dy * dy);
        const j = (rng() - 0.5) * 10;
        if (Math.max(Math.abs(dx), Math.abs(dy)) >= 7) put(t, x, y, 95 + j, 70 + j, 42 + j);
        else if (Math.floor(r / 1.7) % 2 === 0) put(t, x, y, 172 + j, 135 + j, 84 + j);
        else put(t, x, y, 148 + j, 112 + j, 66 + j);
      }
    }
    return t;
  },

  leaves() {
    const rng = mulberry32(8);
    const t = blank();
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const d = (rng() - 0.5) * 48;
        // Transparent holes keep a leaf-coloured RGB so mipmaps do not darken the edges.
        const hole = rng() < 0.18;
        put(t, x, y, 56 + d * 0.5, 128 + d, 42 + d * 0.4, hole ? 0 : 255);
      }
    }
    return t;
  },

  sand() {
    const rng = mulberry32(9);
    const t = blank();
    noiseFill(t, rng, [220, 208, 154], 7);
    speckle(t, rng, 10, -16);
    return t;
  },

  glass() {
    const t = blank();
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const frame = x === 0 || y === 0 || x === N - 1 || y === N - 1;
        if (frame) put(t, x, y, 205, 232, 240, 255);
        else put(t, x, y, 210, 235, 245, 0);
      }
    }
    const streak = [[2, 5], [3, 4], [4, 3], [5, 2], [2, 10], [3, 9], [4, 8], [5, 7], [6, 6], [7, 5], [8, 4], [9, 3], [10, 2]];
    for (const [x, y] of streak) put(t, x, y, 238, 249, 252, 255);
    return t;
  },

  water() {
    const rng = mulberry32(10);
    const t = blank();
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const d = (rng() - 0.5) * 20 + (rng() < 0.1 ? 26 : 0);
        put(t, x, y, 38 + d, 92 + d, 205 + d * 0.5, 175);
      }
    }
    return t;
  },

  lava() {
    const rng = mulberry32(13);
    const t = blank();
    const low = [];
    for (let i = 0; i < 16; i++) low.push(rng());
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const v = low[(y >> 2) * 4 + (x >> 2)] + (rng() - 0.5) * 0.35;
        if (v < 0.3) put(t, x, y, 132, 34, 6);
        else if (v < 0.68) put(t, x, y, 214 + (rng() - 0.5) * 24, 84 + (rng() - 0.5) * 20, 12);
        else put(t, x, y, 255, 196 + (rng() - 0.5) * 30, 52);
      }
    }
    return t;
  },

  coal_ore() { return oreTile(21, [28, 28, 30], [60, 60, 64]); },
  iron_ore() { return oreTile(22, [217, 175, 148], [240, 210, 190]); },
  gold_ore() { return oreTile(23, [252, 222, 66], [255, 245, 150]); },
  diamond_ore() { return oreTile(24, [92, 235, 230], [200, 255, 252]); },
  redstone_ore() { return oreTile(25, [205, 24, 24], [255, 80, 70]); },

  bricks() {
    const rng = mulberry32(14);
    const t = blank();
    const tint = {};
    for (let y = 0; y < N; y++) {
      const row = y >> 2;
      const off = (row % 2) * 4;
      for (let x = 0; x < N; x++) {
        const j = (rng() - 0.5) * 10;
        const mortarH = y % 4 === 3;
        const mortarV = (x + off) % 8 === 7;
        if (mortarH || mortarV) {
          put(t, x, y, 186 + j * 0.6, 180 + j * 0.6, 170 + j * 0.6);
        } else {
          const key = row * 4 + Math.floor((x + off) / 8);
          if (tint[key] === undefined) tint[key] = (rng() - 0.5) * 20;
          const d = tint[key] + j;
          put(t, x, y, 158 + d, 74 + d * 0.6, 58 + d * 0.5);
        }
      }
    }
    return t;
  },

  planks() {
    const rng = mulberry32(15);
    const t = blank();
    for (let y = 0; y < N; y++) {
      const board = y >> 2;
      const bt = (((board * 37) % 7) - 3) * 3;
      for (let x = 0; x < N; x++) {
        const j = (rng() - 0.5) * 8;
        if (y % 4 === 3) put(t, x, y, 112 + j, 82 + j, 46 + j);
        else put(t, x, y, 178 + bt + j, 138 + bt + j, 84 + bt * 0.6 + j);
      }
    }
    for (let i = 0; i < 12; i++) {
      const y = (rng() * 16) | 0;
      if (y % 4 === 3) continue;
      const x = (rng() * 12) | 0;
      for (let k = 0; k < 4; k++) shade(t, x + k, y, -16);
    }
    return t;
  },

  bedrock() {
    const rng = mulberry32(16);
    const t = blank();
    const cell = voronoi(rng, 9);
    const tone = [];
    for (let i = 0; i < 9; i++) tone.push(rng() < 0.4 ? 26 : rng() < 0.5 ? 58 : 92);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const c = cell(x, y);
        const j = (rng() - 0.5) * 16;
        const v = tone[c.id] + j - (c.edge < 1 ? 14 : 0);
        put(t, x, y, v, v, v + 3);
      }
    }
    return t;
  },

  snow() {
    const rng = mulberry32(17);
    const t = blank();
    noiseFill(t, rng, [246, 249, 253], 3);
    speckle(t, rng, 12, -22);
    return t;
  },

  gravel() {
    const rng = mulberry32(18);
    const t = blank();
    const cell = voronoi(rng, 18);
    const tone = [];
    for (let i = 0; i < 18; i++) tone.push(88 + rng() * 80);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const c = cell(x, y);
        const j = (rng() - 0.5) * 12;
        const v = tone[c.id] + j - (c.edge < 1.1 ? 30 : 0);
        put(t, x, y, v + 4, v, v - 4);
      }
    }
    return t;
  },

  sandstone_side() {
    const rng = mulberry32(19);
    const t = blank();
    noiseFill(t, rng, [214, 200, 148], 6);
    for (let x = 0; x < N; x++) {
      shade(t, x, 3, -22);
      shade(t, x, 12, -22);
      shade(t, x, 4, 8);
    }
    return t;
  },

  sandstone_top() {
    const rng = mulberry32(20);
    const t = blank();
    noiseFill(t, rng, [222, 210, 158], 5);
    speckle(t, rng, 8, -12);
    return t;
  },

  lumen() {
    const rng = mulberry32(26);
    const t = blank();
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const j = (rng() - 0.5) * 10;
        const grid = x % 8 === 0 || y % 8 === 0;
        const center = (x % 8 === 3 || x % 8 === 4) && (y % 8 === 3 || y % 8 === 4);
        if (grid) put(t, x, y, 222 + j, 170 + j, 80 + j);
        else if (center) put(t, x, y, 255, 248, 200);
        else put(t, x, y, 255 + j * 0.2, 228 + j, 150 + j);
      }
    }
    return t;
  },
};

GENERATORS.crafting_table = () => {
  const t = GENERATORS.planks();
  for (let i = 0; i < N; i++) for (const k of [0, 5, 10, 15]) { put(t, i, k, 64, 44, 22); put(t, k, i, 64, 44, 22); }
  for (const [x, y] of [[2, 2], [3, 2], [7, 7], [8, 7], [12, 12], [12, 3]]) put(t, x, y, 205, 205, 215);
  return t;
};

/** Generates all tiles in TILE_NAMES order. */
export function generateTiles() {
  return TILE_NAMES.map((name) => {
    const gen = GENERATORS[name];
    if (!gen) throw new Error('No generator for tile: ' + name);
    return gen();
  });
}
