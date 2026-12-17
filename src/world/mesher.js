// Turns a chunk's block data into GPU-ready vertex/index arrays.
//
// - Only faces that can actually be seen are emitted (hidden faces between solid blocks are culled).
// - Per-vertex ambient occlusion gives soft corner shading, and quads are flipped to avoid AO artifacts.
// - Water and glass go into their own meshes so they can be drawn in separate transparent passes.
// - Glass faces carry a 4-bit mask telling which in-plane neighbours are also glass (connected glass).
//
// Vertex layout (8 floats = 32 bytes): x, y, z (chunk-local), u, v, texture layer, light (face shade x AO),
// meta (face index 0-5 + 8 * connected-glass edge mask).

import { CHUNK_SIZE as CS, WORLD_HEIGHT as H } from '../config.js';
import { B, RENDER, IS_OPAQUE, RENDER_KIND, EMISSIVE, TRANSLUCENT, FACE_LAYER } from './blocks.js';

export const VERTEX_FLOATS = 8;

const PW = CS + 2; // padded width: one block of neighbour data on every side
const PH = H + 2;
const SX = 1;
const SZ = PW;
const SY = PW * PW;
const padded = new Uint8Array(PW * PW * PH);
const pidx = (x, y, z) => ((y + 1) * PW + (z + 1)) * PW + (x + 1);

// Face order: +x, -x, +y, -y, +z, -z. u x v = normal, so (0,0),(1,0),(1,1),(0,1) is counter-clockwise from outside.
const FACE_N = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const FACE_U = [[0, 1, 0], [0, 0, 1], [0, 0, 1], [1, 0, 0], [1, 0, 0], [0, 1, 0]];
const FACE_V = [[0, 0, 1], [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], [1, 0, 0]];
const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
// Texture coordinates per face and corner, oriented so side textures are upright.
const FACE_UV = [
  [[1, 1], [1, 0], [0, 0], [0, 1]],
  [[0, 1], [1, 1], [1, 0], [0, 0]],
  [[0, 0], [0, 1], [1, 1], [1, 0]],
  [[0, 0], [1, 0], [1, 1], [0, 1]],
  [[0, 1], [1, 1], [1, 0], [0, 0]],
  [[1, 1], [1, 0], [0, 0], [0, 1]],
];
const FACE_SHADE = [0.7, 0.7, 1.0, 0.5, 0.86, 0.86];
const AO_LEVEL = [0.5, 0.68, 0.84, 1.0];
const STRIDE = [SX, SY, SZ];
const FACE_OFF = FACE_N.map((n) => n[0] * SX + n[1] * SY + n[2] * SZ);
const FACE_US = FACE_U.map((u) => u[0] * SX + u[1] * SY + u[2] * SZ);
const FACE_VS = FACE_V.map((v) => v[0] * SX + v[1] * SY + v[2] * SZ);
// For connected glass: the neighbour offsets, per face, that lie on the texture's left/right/top/bottom sides
// (bit 1 = u- side, 2 = u+ side, 4 = v- side, 8 = v+ side), derived from FACE_UV so they follow the texture orientation.
const FACE_CONNECT = FACE_UV.map((uvs, f) => {
  const dua = uvs[1][0] - uvs[0][0]; const dva = uvs[1][1] - uvs[0][1];
  const dub = uvs[3][0] - uvs[0][0]; const dvb = uvs[3][1] - uvs[0][1];
  const us = FACE_US[f]; const vs = FACE_VS[f];
  let uStep; let vStep;
  if (dua !== 0) { uStep = dua > 0 ? us : -us; vStep = dvb > 0 ? vs : -vs; } else { uStep = dub > 0 ? vs : -vs; vStep = dva > 0 ? us : -us; }
  return [-uStep, uStep, -vStep, vStep];
});
const WATER_TOP = 0.875; // water surface sits slightly below the block top
void STRIDE;

/** Growable output buffers, reused between chunks to avoid allocation churn. */
class MeshBuffer {
  constructor(floats, indices) {
    this.f = new Float32Array(floats);
    this.i = new Uint32Array(indices);
    this.fl = 0;
    this.il = 0;
  }

  reset() { this.fl = 0; this.il = 0; }

  reserveQuad() {
    if (this.fl + 4 * VERTEX_FLOATS > this.f.length) {
      const nf = new Float32Array(this.f.length * 2);
      nf.set(this.f);
      this.f = nf;
    }
    if (this.il + 6 > this.i.length) {
      const ni = new Uint32Array(this.i.length * 2);
      ni.set(this.i);
      this.i = ni;
    }
  }

  finish() {
    if (this.il === 0) return null;
    return { verts: this.f.slice(0, this.fl), indices: this.i.slice(0, this.il) };
  }
}

const solidBuf = new MeshBuffer(1 << 16, 1 << 14);
const waterBuf = new MeshBuffer(1 << 14, 1 << 12);
const glassBuf = new MeshBuffer(1 << 12, 1 << 10);
const aoTmp = new Float32Array(4);

function fillPadded(world, chunk) {
  padded.fill(B.AIR);
  padded.fill(B.BEDROCK, 0, PW * PW); // y = -1: nothing is drawn below the world floor

  const cx = chunk.cx;
  const cz = chunk.cz;
  let top = chunk.maxY;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const n = world.getChunk(cx + dx, cz + dz);
      if (n && n.generated && n.maxY > top) top = n.maxY;
    }
  }
  const limit = Math.min(H, top + 2);

  for (let pz = -1; pz <= CS; pz++) {
    const ncz = pz < 0 ? cz - 1 : pz >= CS ? cz + 1 : cz;
    const lz = pz < 0 ? CS - 1 : pz >= CS ? 0 : pz;
    for (let px = -1; px <= CS; px++) {
      const ncx = px < 0 ? cx - 1 : px >= CS ? cx + 1 : cx;
      const lx = px < 0 ? CS - 1 : px >= CS ? 0 : px;
      const src = ncx === cx && ncz === cz ? chunk : world.getChunk(ncx, ncz);
      if (!src || !src.generated) {
        for (let y = 0; y < H; y++) padded[pidx(px, y, pz)] = B.UNLOADED;
        continue;
      }
      const blocks = src.blocks;
      for (let y = 0; y < limit; y++) padded[pidx(px, y, pz)] = blocks[(y * CS + lz) * CS + lx];
    }
  }
}

/**
 * Builds the mesh for one chunk. All 8 neighbouring chunks should be generated first
 * (missing ones are treated as solid rock, which only hides border faces).
 * Returns { solid, water, glass, quads } where solid/water/glass are { verts, indices } or null.
 */
export function meshChunk(world, chunk) {
  fillPadded(world, chunk);
  solidBuf.reset();
  waterBuf.reset();
  glassBuf.reset();
  let quads = 0;
  const maxY = Math.min(H - 1, chunk.maxY + 1);

  for (let y = 0; y <= maxY; y++) {
    for (let z = 0; z < CS; z++) {
      for (let x = 0; x < CS; x++) {
        const base = pidx(x, y, z);
        const id = padded[base];
        if (id === B.AIR) continue;
        const kind = RENDER_KIND[id];
        if (kind === RENDER.NONE) continue;
        const isWater = kind === RENDER.WATER;
        const isGlass = TRANSLUCENT[id] === 1;
        const buf = isWater ? waterBuf : isGlass ? glassBuf : solidBuf;
        const emissive = EMISSIVE[id] === 1;
        const lowerTop = isWater && padded[base + SY] !== B.WATER;

        for (let f = 0; f < 6; f++) {
          const nb = padded[base + FACE_OFF[f]];
          if (IS_OPAQUE[nb] === 1 || nb === id) continue;

          const n = FACE_N[f];
          const U = FACE_U[f];
          const V = FACE_V[f];
          const uvs = FACE_UV[f];
          const layer = FACE_LAYER[id * 6 + f];
          const shadeBase = FACE_SHADE[f];
          let meta = f;
          if (isGlass) {
            const co = FACE_CONNECT[f];
            for (let k = 0; k < 4; k++) if (padded[base + co[k]] === id) meta += 8 << k;
          }

          // Ambient occlusion per corner (skipped for water and emissive blocks).
          if (isWater || emissive) {
            aoTmp[0] = aoTmp[1] = aoTmp[2] = aoTmp[3] = 1;
          } else {
            const nbase = base + FACE_OFF[f];
            const us = FACE_US[f];
            const vs = FACE_VS[f];
            for (let c = 0; c < 4; c++) {
              const su = CORNERS[c][0] ? us : -us;
              const sv = CORNERS[c][1] ? vs : -vs;
              const s1 = IS_OPAQUE[padded[nbase + su]];
              const s2 = IS_OPAQUE[padded[nbase + sv]];
              const cr = IS_OPAQUE[padded[nbase + su + sv]];
              aoTmp[c] = AO_LEVEL[s1 && s2 ? 0 : 3 - (s1 + s2 + cr)];
            }
          }

          buf.reserveQuad();
          const vBase = buf.fl / VERTEX_FLOATS;
          for (let c = 0; c < 4; c++) {
            const a = CORNERS[c][0];
            const b = CORNERS[c][1];
            const px = x + (n[0] > 0 ? 1 : 0) + a * U[0] + b * V[0];
            let py = y + (n[1] > 0 ? 1 : 0) + a * U[1] + b * V[1];
            const pz = z + (n[2] > 0 ? 1 : 0) + a * U[2] + b * V[2];
            if (lowerTop && py === y + 1) py = y + WATER_TOP;
            const light = emissive ? 1 : shadeBase * aoTmp[c];
            const o = buf.fl;
            buf.f[o] = px;
            buf.f[o + 1] = py;
            buf.f[o + 2] = pz;
            buf.f[o + 3] = uvs[c][0];
            buf.f[o + 4] = uvs[c][1];
            buf.f[o + 5] = layer;
            buf.f[o + 6] = light;
            buf.f[o + 7] = meta;
            buf.fl += VERTEX_FLOATS;
          }

          const I = buf.i;
          let o = buf.il;
          if (aoTmp[0] + aoTmp[2] > aoTmp[1] + aoTmp[3]) {
            I[o++] = vBase; I[o++] = vBase + 1; I[o++] = vBase + 3;
            I[o++] = vBase + 1; I[o++] = vBase + 2; I[o++] = vBase + 3;
          } else {
            I[o++] = vBase; I[o++] = vBase + 1; I[o++] = vBase + 2;
            I[o++] = vBase; I[o++] = vBase + 2; I[o++] = vBase + 3;
          }
          buf.il = o;
          quads++;
        }
      }
    }
  }

  return { solid: solidBuf.finish(), water: waterBuf.finish(), glass: glassBuf.finish(), quads };
}
