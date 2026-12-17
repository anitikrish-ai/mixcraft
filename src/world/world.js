// The world: owns all loaded chunks, streams them around the player and answers block queries.

import { CHUNK_SIZE as CS, WORLD_HEIGHT as H, STREAMING } from '../config.js';
import { B } from './blocks.js';
import { Chunk } from './chunk.js';
import { TerrainGenerator } from './terrain.js';
import { meshChunk } from './mesher.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const chunkKey = (cx, cz) => (((cx + 32768) << 16) | (cz + 32768)) >>> 0;

export class World {
  constructor(seed) {
    this.seed = seed | 0;
    this.terrain = new TerrainGenerator(this.seed);
    this.chunks = new Map();
    /** Called with (chunk, meshData) when a chunk finishes meshing. */
    this.onChunkMeshed = null;
    /** Called with (chunk) just before a chunk is dropped from memory. */
    this.onChunkRemoved = null;
    this._rings = new Map();
    this._last = { cx: NaN, cz: NaN, radius: NaN };
  }

  getChunk(cx, cz) {
    return this.chunks.get(chunkKey(cx, cz)) || null;
  }

  /** Block id at integer world coordinates. Unloaded chunks return B.UNLOADED (treated as solid). */
  getBlock(x, y, z) {
    if (y < 0) return B.BEDROCK;
    if (y >= H) return B.AIR;
    const c = this.chunks.get(chunkKey(x >> 4, z >> 4));
    if (!c || !c.generated) return B.UNLOADED;
    return c.blocks[(y * CS + (z & 15)) * CS + (x & 15)];
  }

  /** Sets a block and flags every chunk mesh that could be affected. Returns false if it could not be set. */
  setBlock(x, y, z, id) {
    if (y < 0 || y >= H) return false;
    const cx = x >> 4;
    const cz = z >> 4;
    const c = this.getChunk(cx, cz);
    if (!c || !c.generated) return false;
    const lx = x & 15;
    const lz = z & 15;
    c.blocks[(y * CS + lz) * CS + lx] = id;
    if (id !== B.AIR && y > c.maxY) c.maxY = y;
    c.needsMesh = true;
    const ex = lx === 0 ? -1 : lx === CS - 1 ? 1 : 0;
    const ez = lz === 0 ? -1 : lz === CS - 1 ? 1 : 0;
    const mark = (dx, dz) => {
      const n = this.getChunk(cx + dx, cz + dz);
      if (n) n.needsMesh = true;
    };
    if (ex) mark(ex, 0);
    if (ez) mark(0, ez);
    if (ex && ez) mark(ex, ez);
    return true;
  }

  /** Flags every chunk for re-meshing (used after a lost WebGL context). */
  invalidateAllMeshes() {
    for (const c of this.chunks.values()) {
      c.needsMesh = true;
      c.gpu = null;
    }
  }

  _ring(radius) {
    let ring = this._rings.get(radius);
    if (!ring) {
      ring = [];
      const lim = radius + 2;
      for (let dz = -lim; dz <= lim; dz++) {
        for (let dx = -lim; dx <= lim; dx++) {
          const d2 = dx * dx + dz * dz;
          if (d2 <= (radius + 1.5) * (radius + 1.5)) ring.push([dx, dz, d2]);
        }
      }
      ring.sort((a, b) => a[2] - b[2]);
      this._rings.set(radius, ring);
    }
    return ring;
  }

  _neighboursReady(c) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const n = this.getChunk(c.cx + dx, c.cz + dz);
        if (!n || !n.generated) return false;
      }
    }
    return true;
  }

  /**
   * Streams chunks around a world position: generates the nearest missing chunks, meshes ready ones
   * and unloads far ones, all within a per-call time budget so frames stay smooth.
   */
  update(px, pz, radius, opts = {}) {
    const genBudget = opts.genBudgetMs ?? STREAMING.genBudgetMs;
    const meshBudget = opts.meshBudgetMs ?? STREAMING.meshBudgetMs;
    const maxMesh = opts.maxMesh ?? STREAMING.maxMeshPerFrame;
    const pcx = Math.floor(px / CS);
    const pcz = Math.floor(pz / CS);
    const ring = this._ring(radius);

    // 1) Generate missing chunks, nearest first.
    const t0 = now();
    for (let i = 0; i < ring.length; i++) {
      const o = ring[i];
      const cx = pcx + o[0];
      const cz = pcz + o[1];
      const key = chunkKey(cx, cz);
      let c = this.chunks.get(key);
      if (!c) {
        c = new Chunk(cx, cz);
        this.chunks.set(key, c);
      }
      if (!c.generated) {
        this.terrain.generate(c);
        c.generated = true;
        if (now() - t0 > genBudget) break;
      }
    }

    // 2) Mesh chunks inside the render radius whose neighbours exist.
    const r2 = radius * radius;
    const t1 = now();
    let meshed = 0;
    for (let i = 0; i < ring.length; i++) {
      const o = ring[i];
      if (o[2] > r2) break;
      const c = this.getChunk(pcx + o[0], pcz + o[1]);
      if (!c || !c.generated || !c.needsMesh || !this._neighboursReady(c)) continue;
      const data = meshChunk(this, c);
      c.needsMesh = false;
      if (this.onChunkMeshed) this.onChunkMeshed(c, data);
      meshed++;
      if (meshed >= maxMesh || now() - t1 > meshBudget) break;
    }

    // 3) Unload far chunks (only when the player moves chunk or the radius changes).
    const l = this._last;
    if (l.cx !== pcx || l.cz !== pcz || l.radius !== radius) {
      l.cx = pcx; l.cz = pcz; l.radius = radius;
      const lim = (radius + 2.5) * (radius + 2.5);
      for (const [key, c] of this.chunks) {
        const dx = c.cx - pcx;
        const dz = c.cz - pcz;
        if (dx * dx + dz * dz > lim) {
          if (this.onChunkRemoved) this.onChunkRemoved(c);
          this.chunks.delete(key);
        }
      }
    }
  }

  /** Loading progress for chunks within `radius` of a position: { done, total }. */
  readiness(px, pz, radius) {
    const pcx = Math.floor(px / CS);
    const pcz = Math.floor(pz / CS);
    let done = 0;
    let total = 0;
    for (const o of this._ring(radius)) {
      if (o[2] > radius * radius) break;
      total++;
      const c = this.getChunk(pcx + o[0], pcz + o[1]);
      if (c && c.generated && !c.needsMesh) done++;
    }
    return { done, total };
  }

  /** Y of the first non-foliage block below the sky in a column, or -1 if the column is not loaded. */
  groundY(x, z) {
    for (let y = H - 1; y >= 0; y--) {
      const id = this.getBlock(x, y, z);
      if (id === B.UNLOADED) return -1;
      if (id !== B.AIR && id !== B.LEAVES && id !== B.LOG) return y;
    }
    return -1;
  }

  /** Finds a standable spot with two blocks of headroom near (x, z). Needs the area to be loaded. */
  findSpawnNear(x, z) {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    for (let r = 0; r <= 8; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const wx = bx + dx;
          const wz = bz + dz;
          const gy = this.groundY(wx, wz);
          if (gy < 0) continue;
          const ground = this.getBlock(wx, gy, wz);
          if (ground === B.WATER || ground === B.LAVA) continue;
          if (this.getBlock(wx, gy + 1, wz) === B.AIR && this.getBlock(wx, gy + 2, wz) === B.AIR) {
            return { x: wx + 0.5, y: gy + 1, z: wz + 0.5 };
          }
        }
      }
    }
    return null;
  }
}
