// Procedural terrain: continents, hills, ridged mountains, beaches, snow caps and trees.
// Everything is a pure function of (seed, x, z), so chunks can be generated in any order
// and trees that cross chunk borders line up perfectly.

import { CHUNK_SIZE as CS, WORLD_HEIGHT as H, SEA_LEVEL } from '../config.js';
import { B } from './blocks.js';
import { blockIndex } from './chunk.js';
import { Noise } from '../util/noise.js';
import { hash2, hash01 } from '../util/random.js';

const TREE_CELL = 5;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class TerrainGenerator {
  constructor(seed) {
    this.seed = seed | 0;
    this.nContinent = new Noise(this.seed ^ 0x51ed27);
    this.nHills = new Noise(this.seed ^ 0x2f9be6);
    this.nMountain = new Noise(this.seed ^ 0x7a3c19);
    this.nRidge = new Noise(this.seed ^ 0x13d5a1);
    this.nSurface = new Noise(this.seed ^ 0x6b43a9);
    this.nForest = new Noise(this.seed ^ 0x4c1f77);
  }

  /** Y of the highest solid terrain block in column (x, z). */
  height(x, z) {
    const cont = this.nContinent.fbm2(x * 0.0022, z * 0.0022, 3);
    const hills = this.nHills.fbm2(x * 0.013, z * 0.013, 4);
    const mask = smoothstep(0.02, 0.45, this.nMountain.fbm2(x * 0.0035 + 311, z * 0.0035 - 97, 2));
    const ridge = 1 - Math.abs(this.nRidge.fbm2(x * 0.009, z * 0.009, 4));
    const h = SEA_LEVEL + 3 + cont * 18 + hills * 5 + mask * (6 + ridge * ridge * 46);
    return clamp(Math.floor(h), 3, H - 7);
  }

  /** Surface block for a column of height h. */
  topBlock(x, z, h) {
    if (h <= SEA_LEVEL + 1) return h < SEA_LEVEL - 10 ? B.GRAVEL : B.SAND;
    const j = this.nSurface.noise2(x * 0.08, z * 0.08);
    if (h >= 70 + j * 4) return B.SNOW;
    if (h >= 58 + j * 4) return B.STONE;
    return B.GRASS;
  }

  /** Fills a chunk with terrain, water and trees. */
  generate(chunk) {
    const blocks = chunk.blocks;
    blocks.fill(B.AIR);
    const x0 = chunk.cx * CS;
    const z0 = chunk.cz * CS;
    let maxY = 0;

    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        const wx = x0 + lx;
        const wz = z0 + lz;
        const h = this.height(wx, wz);
        const top = this.topBlock(wx, wz, h);
        let filler = B.STONE;
        let depth = 0;
        if (top === B.GRASS) { filler = B.DIRT; depth = 3; }
        else if (top === B.SAND) { filler = B.SAND; depth = 4; }
        else if (top === B.GRAVEL) { filler = B.GRAVEL; depth = 2; }

        blocks[blockIndex(lx, 0, lz)] = B.BEDROCK;
        for (let y = 1; y < h; y++) {
          let id = y >= h - depth ? filler : B.STONE;
          if (y === 1 && hash01(wx, wz, 7) < 0.5) id = B.BEDROCK;
          blocks[blockIndex(lx, y, lz)] = id;
        }
        blocks[blockIndex(lx, h, lz)] = top;
        for (let y = h + 1; y <= SEA_LEVEL; y++) blocks[blockIndex(lx, y, lz)] = B.WATER;

        const colTop = h > SEA_LEVEL ? h : SEA_LEVEL;
        if (colTop > maxY) maxY = colTop;
      }
    }

    chunk.maxY = maxY;
    this.placeTrees(chunk);
  }

  /** Describes the tree owned by jittered-grid cell (gx, gz), or null. */
  treeAt(gx, gz) {
    const px = gx * TREE_CELL + (hash2(gx, gz, 11) % TREE_CELL);
    const pz = gz * TREE_CELL + (hash2(gx, gz, 12) % TREE_CELL);
    const forest = this.nForest.fbm2(px * 0.02, pz * 0.02, 2);
    const chance = clamp(0.3 + forest * 1.5, 0.04, 0.85);
    if (hash01(gx, gz, 13) >= chance) return null;
    const h = this.height(px, pz);
    if (h <= SEA_LEVEL + 1) return null;
    if (this.topBlock(px, pz, h) !== B.GRASS) return null;
    const trunk = 4 + (hash2(gx, gz, 14) % 3);
    if (h + trunk + 2 >= H) return null;
    return { x: px, z: pz, y: h, trunk };
  }

  placeTrees(chunk) {
    const x0 = chunk.cx * CS;
    const z0 = chunk.cz * CS;
    const gx0 = Math.floor((x0 - 3) / TREE_CELL);
    const gx1 = Math.floor((x0 + CS + 2) / TREE_CELL);
    const gz0 = Math.floor((z0 - 3) / TREE_CELL);
    const gz1 = Math.floor((z0 + CS + 2) / TREE_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const t = this.treeAt(gx, gz);
        if (t && t.x >= x0 - 2 && t.x < x0 + CS + 2 && t.z >= z0 - 2 && t.z < z0 + CS + 2) {
          this.growTree(chunk, t);
        }
      }
    }
  }

  growTree(chunk, t) {
    const x0 = chunk.cx * CS;
    const z0 = chunk.cz * CS;
    const blocks = chunk.blocks;
    const put = (wx, wy, wz, id) => {
      const lx = wx - x0;
      const lz = wz - z0;
      if (lx < 0 || lz < 0 || lx >= CS || lz >= CS || wy < 0 || wy >= H) return;
      const i = blockIndex(lx, wy, lz);
      if (id === B.LOG || blocks[i] === B.AIR) {
        blocks[i] = id;
        if (wy > chunk.maxY) chunk.maxY = wy;
      }
    };

    const top = t.y + t.trunk;
    for (let y = t.y + 1; y <= top; y++) put(t.x, y, t.z, B.LOG);

    for (let dy = -2; dy <= 1; dy++) {
      const r = dy <= -1 ? 2 : 1;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dy === 1 && Math.abs(dx) + Math.abs(dz) > 1) continue;
          const corner = Math.abs(dx) === r && Math.abs(dz) === r;
          if (dy < 1 && corner && hash01(t.x + dx + dy * 31, t.z + dz, 21) < (r === 2 ? 0.55 : 0.25)) continue;
          put(t.x + dx, top + dy, t.z + dz, B.LEAVES);
        }
      }
    }
  }

  /** Finds a grassy, dry column near the origin to start the player on. */
  findSpawn() {
    let best = null;
    for (let r = 0; r <= 600; r += 6) {
      const steps = Math.max(1, Math.floor((r * 6.2832) / 6));
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * 6.2832;
        const x = Math.round(Math.cos(a) * r);
        const z = Math.round(Math.sin(a) * r);
        const h = this.height(x, z);
        if (h >= SEA_LEVEL + 3 && this.topBlock(x, z, h) === B.GRASS) return { x: x + 0.5, y: h + 1, z: z + 0.5 };
        if (!best || h > best.y - 1) best = { x: x + 0.5, y: h + 1, z: z + 0.5 };
      }
    }
    return best || { x: 0.5, y: SEA_LEVEL + 3, z: 0.5 };
  }
}
