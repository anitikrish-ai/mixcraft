// Stage 1 tests: run with `node --test tests/`
import test from 'node:test';
import assert from 'node:assert/strict';

import { CHUNK_SIZE as CS, WORLD_HEIGHT as H, SEA_LEVEL, PLAYER } from '../src/config.js';
import { Noise } from '../src/util/noise.js';
import { hash01 } from '../src/util/random.js';
import { generateTiles, TILE_NAMES, TILE_SIZE } from '../src/world/textures.js';
import { B, BLOCK_DEFS, FACE_LAYER, IS_SOLID, IS_OPAQUE } from '../src/world/blocks.js';
import { Chunk } from '../src/world/chunk.js';
import { World } from '../src/world/world.js';
import { meshChunk, VERTEX_FLOATS } from '../src/world/mesher.js';
import { Player } from '../src/player/player.js';
import { mat4Perspective, mat4ViewDir, mat4Mul, frustumPlanes, boxInFrustum } from '../src/util/math.js';

// ---------- helpers ----------

/** A world made of generated, hand-filled chunks (cx, cz in -1..1) so mesher tests are exact. */
function flatWorld(fill = (x, y, z) => (y < 10 ? B.STONE : B.AIR)) {
  const w = new World(1);
  for (let cz = -1; cz <= 1; cz++) {
    for (let cx = -1; cx <= 1; cx++) {
      const c = new Chunk(cx, cz);
      for (let y = 0; y < H; y++) {
        for (let z = 0; z < CS; z++) {
          for (let x = 0; x < CS; x++) {
            const id = fill(cx * CS + x, y, cz * CS + z);
            c.blocks[(y * CS + z) * CS + x] = id;
            if (id !== B.AIR && y > c.maxY) c.maxY = y;
          }
        }
      }
      c.generated = true;
      w.chunks.set(((((cx + 32768) << 16) | (cz + 32768)) >>> 0), c);
    }
  }
  return w;
}

function quadsOf(mesh) {
  return (mesh.solid ? mesh.solid.indices.length / 6 : 0) + (mesh.glass ? mesh.glass.indices.length / 6 : 0);
}

// ---------- noise & randomness ----------

test('noise is deterministic per seed and stays in range', () => {
  const a = new Noise(42);
  const b = new Noise(42);
  const c = new Noise(43);
  let diff = 0;
  for (let i = 0; i < 500; i++) {
    const x = i * 0.37 - 80;
    const y = i * 0.11 + 5;
    assert.equal(a.fbm2(x, y, 4), b.fbm2(x, y, 4));
    if (a.fbm2(x, y, 4) !== c.fbm2(x, y, 4)) diff++;
    const v = a.fbm2(x, y, 4);
    assert.ok(v >= -1.01 && v <= 1.01, 'fbm out of range: ' + v);
  }
  assert.ok(diff > 400, 'different seeds should give different noise');
});

test('hash01 is in [0,1) and well spread', () => {
  let sum = 0;
  for (let i = 0; i < 2000; i++) {
    const h = hash01(i, i * 7, 5);
    assert.ok(h >= 0 && h < 1);
    sum += h;
  }
  assert.ok(Math.abs(sum / 2000 - 0.5) < 0.05);
});

// ---------- textures & blocks ----------

test('every tile is a 32x32 RGBA image and every block face has a texture', () => {
  const tiles = generateTiles();
  assert.equal(tiles.length, TILE_NAMES.length);
  for (const t of tiles) assert.equal(t.length, TILE_SIZE * TILE_SIZE * 4);
  for (const d of BLOCK_DEFS) {
    if (!d || d.id === B.AIR) continue;
    for (let f = 0; f < 6; f++) assert.ok(FACE_LAYER[d.id * 6 + f] < tiles.length, d.name + ' face ' + f);
  }
  // every tile is used by at least one block
  const used = new Set();
  for (const d of BLOCK_DEFS) if (d && d.id !== B.AIR) for (let f = 0; f < 6; f++) used.add(FACE_LAYER[d.id * 6 + f]);
  assert.equal(used.size, tiles.length);
});

test('textures are visually distinct and cutout tiles have transparency', () => {
  const tiles = generateTiles();
  const hashes = new Set(tiles.map((t) => Buffer.from(t).toString('base64')));
  assert.equal(hashes.size, tiles.length, 'two tiles are identical');
  const alphaCount = (name) => {
    const t = tiles[TILE_NAMES.indexOf(name)];
    let n = 0;
    for (let i = 3; i < t.length; i += 4) if (t[i] < 128) n++;
    return n;
  };
  assert.ok(alphaCount('leaves') > 10, 'leaves need holes');
  assert.ok(alphaCount('glass') > 100, 'glass should be mostly clear');
  assert.equal(alphaCount('stone'), 0);
});

test('block tables: solidity and opacity', () => {
  assert.equal(IS_SOLID[B.STONE], 1);
  assert.equal(IS_SOLID[B.WATER], 0);
  assert.equal(IS_SOLID[B.AIR], 0);
  assert.equal(IS_SOLID[B.UNLOADED], 1);
  assert.equal(IS_OPAQUE[B.STONE], 1);
  assert.equal(IS_OPAQUE[B.LEAVES], 0);
  assert.equal(IS_OPAQUE[B.GLASS], 0);
});

// ---------- terrain ----------

test('terrain generation is deterministic and structurally sound', () => {
  const seed = 1234;
  const g1 = new World(seed).terrain;
  const g2 = new World(seed).terrain;
  const a = new Chunk(3, -2);
  const b = new Chunk(3, -2);
  g1.generate(a);
  g2.generate(b);
  assert.deepEqual(a.blocks, b.blocks);

  for (let z = 0; z < CS; z++) {
    for (let x = 0; x < CS; x++) {
      assert.equal(a.blocks[(0 * CS + z) * CS + x], B.BEDROCK, 'bedrock floor');
      // a column is solid from the bottom up to its terrain height
      const h = g1.height(3 * CS + x, -2 * CS + z);
      for (let y = 1; y < h; y++) assert.notEqual(a.blocks[(y * CS + z) * CS + x], B.AIR, `hole at ${x},${y},${z}`);
      // above terrain: water up to sea level, then air or foliage only
      for (let y = h + 1; y <= SEA_LEVEL; y++) {
        const id = a.blocks[(y * CS + z) * CS + x];
        assert.ok(id === B.WATER || id === B.LOG || id === B.LEAVES, `expected water at ${y}`);
      }
    }
  }
  assert.ok(a.maxY > 0 && a.maxY < H);
});

test('terrain shape: oceans, land and mountains all exist and stay inside the world', () => {
  for (const seed of [1, 7, 99, 2024, 31337]) {
    const t = new World(seed).terrain;
    let ocean = 0; let high = 0; let max = 0; let n = 0;
    for (let z = -1500; z <= 1500; z += 30) {
      for (let x = -1500; x <= 1500; x += 30) {
        const h = t.height(x, z);
        n++;
        if (h < SEA_LEVEL) ocean++;
        if (h > 60) high++;
        if (h > max) max = h;
        assert.ok(h >= 3 && h <= H - 7);
      }
    }
    const oceanPct = ocean / n;
    assert.ok(oceanPct > 0.08 && oceanPct < 0.6, `seed ${seed}: ocean ${(oceanPct * 100).toFixed(0)}%`);
    assert.ok(high / n < 0.25, `seed ${seed}: too mountainous`);
    assert.ok(max > 45, `seed ${seed}: no hills at all (max ${max})`);
  }
});

test('trees that cross chunk borders are consistent on both sides', () => {
  const w = new World(555);
  // find a tree whose canopy spans the x = 0 chunk border
  let found = null;
  for (let gz = -40; gz < 40 && !found; gz++) {
    for (let gx = -2; gx <= 1 && !found; gx++) {
      const t = w.terrain.treeAt(gx, gz);
      if (t && (t.x === -1 || t.x === 0 || t.x === 1)) found = t;
    }
  }
  assert.ok(found, 'no border tree found for this seed');
  for (let cz = Math.floor(found.z / CS) - 1; cz <= Math.floor(found.z / CS) + 1; cz++) {
    for (let cx = -1; cx <= 0; cx++) {
      const c = new Chunk(cx, cz);
      w.terrain.generate(c);
      c.generated = true;
      w.chunks.set(((((cx + 32768) << 16) | (cz + 32768)) >>> 0), c);
    }
  }
  const top = found.y + found.trunk;
  assert.equal(w.getBlock(found.x, found.y + 1, found.z), B.LOG);
  assert.equal(w.getBlock(found.x, top, found.z), B.LOG);
  assert.equal(w.getBlock(found.x, top + 1, found.z), B.LEAVES);
  // leaves at the same height on both sides of the border (canopy is symmetric about the trunk)
  assert.equal(w.getBlock(found.x - 1, top - 1, found.z), B.LEAVES);
  assert.equal(w.getBlock(found.x + 1, top - 1, found.z), B.LEAVES);
});

test('findSpawn returns dry land for many seeds', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const t = new World(seed * 977).terrain;
    const s = t.findSpawn();
    const h = t.height(Math.floor(s.x), Math.floor(s.z));
    assert.ok(h >= SEA_LEVEL + 1, `seed ${seed}: spawn column underwater (h=${h})`);
    assert.equal(s.y, h + 1);
  }
});

// ---------- mesher ----------

test('a single block produces exactly 6 quads', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(5, 20, 5, B.STONE);
  const m = meshChunk(w, w.getChunk(0, 0));
  assert.equal(quadsOf(m), 6);
  assert.equal(m.solid.verts.length, 24 * VERTEX_FLOATS);
});

test('hidden faces are culled: two adjacent blocks = 10 quads, a 2x2x2 cube = 24', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(5, 20, 5, B.STONE);
  w.setBlock(6, 20, 5, B.STONE);
  assert.equal(quadsOf(meshChunk(w, w.getChunk(0, 0))), 10);
  const w2 = flatWorld(() => B.AIR);
  for (const dx of [0, 1]) for (const dy of [0, 1]) for (const dz of [0, 1]) w2.setBlock(4 + dx, 20 + dy, 4 + dz, B.DIRT);
  assert.equal(quadsOf(meshChunk(w2, w2.getChunk(0, 0))), 24);
});

test('flat ground: only the top surface is drawn (no sides, no bottom)', () => {
  const w = flatWorld();
  const m = meshChunk(w, w.getChunk(0, 0));
  assert.equal(quadsOf(m), CS * CS);
});

test('faces on chunk borders are culled against the neighbouring chunk', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(15, 20, 5, B.STONE); // last column of chunk (0,0)
  w.setBlock(16, 20, 5, B.STONE); // first column of chunk (1,0)
  assert.equal(quadsOf(meshChunk(w, w.getChunk(0, 0))), 5);
  assert.equal(quadsOf(meshChunk(w, w.getChunk(1, 0))), 5);
});

test('every quad winds counter-clockwise when seen from outside (matches its face normal)', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(7, 20, 7, B.STONE);
  const m = meshChunk(w, w.getChunk(0, 0));
  const v = m.solid.verts;
  const idx = m.solid.indices;
  const center = [7.5, 20.5, 7.5];
  for (let t = 0; t < idx.length; t += 3) {
    const p = [0, 1, 2].map((k) => [v[idx[t + k] * VERTEX_FLOATS], v[idx[t + k] * VERTEX_FLOATS + 1], v[idx[t + k] * VERTEX_FLOATS + 2]]);
    const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const mid = [(p[0][0] + p[1][0] + p[2][0]) / 3 - center[0], (p[0][1] + p[1][1] + p[2][1]) / 3 - center[1], (p[0][2] + p[1][2] + p[2][2]) / 3 - center[2]];
    const dot = n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2];
    assert.ok(dot > 0, 'triangle faces inward (wrong winding)');
  }
});

test('texture coordinates keep side textures upright and use the right layers', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(7, 20, 7, B.GRASS);
  const m = meshChunk(w, w.getChunk(0, 0));
  const v = m.solid.verts;
  const layers = new Set();
  for (let i = 0; i < v.length; i += VERTEX_FLOATS) {
    layers.add(v[i + 5]);
    const uu = v[i + 3]; const vv = v[i + 4];
    assert.ok(uu === 0 || uu === 1);
    assert.ok(vv === 0 || vv === 1);
  }
  assert.equal(layers.size, 3, 'grass uses top, side and bottom (dirt) textures');
  // side face check: any vertex with y == 21 (top edge) on a side quad has v == 0; y == 20 has v == 1
  for (let i = 0; i < v.length; i += VERTEX_FLOATS) {
    const layer = v[i + 5];
    const grassSide = FACE_LAYER[B.GRASS * 6 + 0];
    if (layer === grassSide) {
      if (v[i + 1] === 21) assert.equal(v[i + 4], 0);
      if (v[i + 1] === 20) assert.equal(v[i + 4], 1);
    }
  }
});

test('ambient occlusion darkens inside corners and not open faces', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(5, 20, 5, B.STONE);
  w.setBlock(6, 21, 5, B.STONE); // sits on the +x side of the top face of the first block
  const m = meshChunk(w, w.getChunk(0, 0));
  const v = m.solid.verts;
  let min = 1; let max = 0;
  for (let i = 0; i < v.length; i += VERTEX_FLOATS) {
    const l = v[i + 6];
    if (l < min) min = l;
    if (l > max) max = l;
  }
  assert.ok(max === 1, 'open top faces are fully lit');
  assert.ok(min < 0.6, 'some vertex should be darkened by occlusion');
});

test('water: separate mesh, surface sits below the block top, hidden against solid and other water', () => {
  const w = flatWorld(() => B.AIR);
  for (let x = 4; x < 7; x++) for (let z = 4; z < 7; z++) w.setBlock(x, 20, z, B.STONE);
  for (let x = 4; x < 7; x++) for (let z = 4; z < 7; z++) w.setBlock(x, 21, z, B.WATER);
  const m = meshChunk(w, w.getChunk(0, 0));
  assert.ok(m.water, 'water mesh exists');
  let maxY = -1;
  for (let i = 0; i < m.water.verts.length; i += VERTEX_FLOATS) maxY = Math.max(maxY, m.water.verts[i + 1]);
  assert.ok(Math.abs(maxY - 21.875) < 1e-6, 'water top at 0.875 of the block, got ' + maxY);
  // 3x3 pool on stone: 9 top faces + 12 side faces; no bottom (stone below)
  assert.equal(m.water.indices.length / 6, 9 + 12);
});

test('glass and leaves: transparent blocks do not hide their neighbours', () => {
  const w = flatWorld(() => B.AIR);
  w.setBlock(5, 20, 5, B.STONE);
  w.setBlock(6, 20, 5, B.GLASS);
  const m = meshChunk(w, w.getChunk(0, 0));
  // stone shows all 6 faces (glass does not hide it); glass shows 5 (its face against stone is hidden by the opaque stone)
  assert.equal(quadsOf(m), 6 + 5);
});

// ---------- world streaming ----------

test('streaming loads, meshes and unloads chunks as the player moves', () => {
  const w = new World(77);
  const meshed = [];
  const removed = [];
  w.onChunkMeshed = (c) => meshed.push(c);
  w.onChunkRemoved = (c) => removed.push(c);
  const R = 3;
  for (let i = 0; i < 400; i++) w.update(0, 0, R, { genBudgetMs: 50, meshBudgetMs: 50, maxMesh: 20 });
  const ready = w.readiness(0, 0, R);
  assert.equal(ready.done, ready.total);
  assert.ok(meshed.length >= ready.total);
  // wherever the player stands, the surrounding chunks are loaded
  for (let i = 0; i < 400; i++) w.update(CS * 40, 0, R, { genBudgetMs: 50, meshBudgetMs: 50, maxMesh: 20 });
  assert.ok(removed.length > 0, 'old chunks should be unloaded');
  assert.ok(w.getChunk(0, 0) === null, 'origin chunk unloaded after moving away');
  assert.ok(w.chunks.size < 120, 'memory stays bounded: ' + w.chunks.size);
});

test('setBlock updates data and flags neighbouring chunks for re-meshing', () => {
  const w = flatWorld();
  for (const c of w.chunks.values()) c.needsMesh = false;
  assert.equal(w.getBlock(15, 5, 3), B.STONE);
  assert.ok(w.setBlock(15, 5, 3, B.AIR));
  assert.equal(w.getBlock(15, 5, 3), B.AIR);
  assert.ok(w.getChunk(0, 0).needsMesh);
  assert.ok(w.getChunk(1, 0).needsMesh, 'east neighbour must be re-meshed');
  assert.ok(!w.getChunk(-1, 0).needsMesh);
  assert.equal(w.setBlock(0, -1, 0, B.AIR), false);
  assert.equal(w.setBlock(0, H, 0, B.AIR), false);
  assert.equal(w.getBlock(1000, 5, 1000), B.UNLOADED);
});

test('findSpawnNear gives a standable spot with headroom in a real generated world', () => {
  for (const seed of [3, 21, 808]) {
    const w = new World(seed);
    const s = w.terrain.findSpawn();
    for (let i = 0; i < 200; i++) w.update(s.x, s.z, 3, { genBudgetMs: 50, meshBudgetMs: 1, maxMesh: 1 });
    const spot = w.findSpawnNear(s.x, s.z);
    assert.ok(spot, 'no spawn spot found');
    const bx = Math.floor(spot.x); const bz = Math.floor(spot.z);
    assert.equal(IS_SOLID[w.getBlock(bx, spot.y - 1, bz)], 1);
    assert.equal(w.getBlock(bx, spot.y, bz), B.AIR);
    assert.equal(w.getBlock(bx, spot.y + 1, bz), B.AIR);
  }
});

// ---------- player physics ----------

const IDLE = { moveX: 0, moveZ: 0, jump: false, sprint: false, crouch: false };
const stub = (fn) => ({ getBlock: fn });
const flat = stub((x, y) => (y < 10 ? B.STONE : B.AIR));

function run(p, world, seconds, input, dt = 1 / 60) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) p.update(dt, typeof input === 'function' ? input(i) : input, world);
}

test('player falls, lands on the ground and stands still', () => {
  const p = new Player();
  p.teleport(0.5, 25, 0.5);
  run(p, flat, 2, IDLE);
  assert.ok(p.onGround);
  assert.ok(Math.abs(p.pos.y - 10) < 0.001, 'rests on the surface, y=' + p.pos.y);
  assert.equal(p.vel.y, 0);
});

test('jump reaches about 1.25 blocks and comes back down', () => {
  const p = new Player();
  p.teleport(0.5, 10.01, 0.5);
  run(p, flat, 0.5, IDLE);
  let peak = 0;
  for (let i = 0; i < 90; i++) {
    p.update(1 / 60, { ...IDLE, jump: i === 0 }, flat);
    peak = Math.max(peak, p.pos.y - 10);
  }
  assert.ok(peak > 1.1 && peak < 1.45, 'jump height ' + peak);
  assert.ok(p.onGround);
});

test('walking and sprinting reach the configured speeds', () => {
  const p = new Player();
  p.teleport(0.5, 10.01, 0.5);
  p.yaw = 0; // facing -Z
  run(p, flat, 1.5, { ...IDLE, moveZ: 1 });
  assert.ok(Math.abs(Math.hypot(p.vel.x, p.vel.z) - PLAYER.walkSpeed) < 0.1);
  assert.ok(p.pos.z < -3, 'moved forward (-Z)');
  assert.ok(Math.abs(p.pos.x - 0.5) < 1e-6);
  run(p, flat, 1.5, { ...IDLE, moveZ: 1, sprint: true });
  assert.ok(Math.abs(Math.hypot(p.vel.x, p.vel.z) - PLAYER.sprintSpeed) < 0.1);
  // strafing right while facing -Z moves +X
  const q = new Player();
  q.teleport(0.5, 10.01, 0.5);
  run(q, flat, 1, { ...IDLE, moveX: 1 });
  assert.ok(q.pos.x > 2.5 && Math.abs(q.pos.z - 0.5) < 1e-6);
});

test('diagonal movement is not faster than straight movement', () => {
  const p = new Player();
  p.teleport(0.5, 10.01, 0.5);
  run(p, flat, 1.5, { ...IDLE, moveX: 1, moveZ: 1 });
  assert.ok(Math.hypot(p.vel.x, p.vel.z) <= PLAYER.walkSpeed + 0.1);
});

test('walls stop the player (no clipping, no tunnelling even with huge frame times)', () => {
  const wall = stub((x, y) => (y < 10 ? B.STONE : x >= 5 && y < 14 ? B.STONE : B.AIR));
  for (const dt of [1 / 60, 1 / 20, 0.1]) {
    const p = new Player();
    p.teleport(0.5, 10.01, 0.5);
    p.yaw = -Math.PI / 2; // facing +X
    run(p, wall, 3, { ...IDLE, moveZ: 1, sprint: true }, dt);
    assert.ok(p.pos.x + 0.3 <= 5.0001, `dt ${dt}: player inside wall at x=${p.pos.x}`);
    assert.ok(p.pos.x > 4.5, `dt ${dt}: should have reached the wall, x=${p.pos.x}`);
  }
});

test('high-speed falls do not tunnel through the floor', () => {
  const p = new Player();
  p.teleport(0.5, 90, 0.5);
  run(p, flat, 4, IDLE, 0.1);
  assert.ok(p.pos.y >= 10 - 1e-6 && p.pos.y < 10.01, 'y=' + p.pos.y);
});

test('ceiling stops a jump and unloaded chunks act as solid ground', () => {
  const low = stub((x, y) => (y < 10 ? B.STONE : y === 12 ? B.STONE : B.AIR));
  const p = new Player();
  p.teleport(0.5, 10.01, 0.5);
  run(p, low, 0.4, (i) => ({ ...IDLE, jump: i === 0 }));
  assert.ok(p.pos.y + p.height <= 12.0001, 'head inside ceiling: ' + (p.pos.y + p.height));

  const void_ = stub(() => B.UNLOADED);
  const q = new Player();
  q.teleport(0.5, 30, 0.5);
  run(q, void_, 1, IDLE);
  assert.ok(q.pos.y >= 29.9, 'must not fall into unloaded terrain');
});

test('crouching lowers the eye and slows movement', () => {
  const p = new Player();
  p.teleport(0.5, 10.01, 0.5);
  run(p, flat, 0.5, { ...IDLE, crouch: true });
  assert.ok(p.crouching);
  assert.ok(Math.abs(p.eye - PLAYER.crouchEye) < 0.02, 'eye height ' + p.eye);
  run(p, flat, 1.5, { ...IDLE, crouch: true, moveZ: 1 });
  assert.ok(Math.abs(Math.hypot(p.vel.x, p.vel.z) - PLAYER.crouchSpeed) < 0.1);
  run(p, flat, 0.5, IDLE);
  assert.ok(!p.crouching, 'stands up again when there is room');
  assert.ok(Math.abs(p.eye - PLAYER.eyeHeight) < 0.02);
});

test('headroom check: standing needs 1.8 blocks of air, crouching needs 1.5', () => {
  const p = new Player();
  const oneGap = stub((x, y) => (y < 10 ? B.STONE : y === 11 ? B.STONE : B.AIR)); // 1 block of air
  const twoGap = stub((x, y) => (y < 10 ? B.STONE : y === 12 ? B.STONE : B.AIR)); // 2 blocks of air
  assert.equal(p._collides(oneGap, 0.5, 10.01, 0.5, PLAYER.height), true);
  assert.equal(p._collides(oneGap, 0.5, 10.01, 0.5, PLAYER.crouchHeight), true);
  assert.equal(p._collides(twoGap, 0.5, 10.01, 0.5, PLAYER.height), false);
  assert.equal(p._collides(twoGap, 0.5, 10.01, 0.5, PLAYER.crouchHeight), false);
});

test('crouching prevents walking off a ledge; walking normally does fall', () => {
  const ledge = stub((x, y) => (y < 10 && x < 3 ? B.STONE : B.AIR));
  const a = new Player();
  a.teleport(0.5, 10.01, 0.5);
  a.yaw = -Math.PI / 2; // +X
  run(a, ledge, 0.3, IDLE);
  run(a, ledge, 3, { ...IDLE, moveZ: 1, crouch: true });
  assert.ok(a.onGround && a.pos.y > 9.9, 'crouched player stays on the ledge, y=' + a.pos.y);
  assert.ok(a.pos.x < 3.4, 'x=' + a.pos.x);

  const b = new Player();
  b.teleport(0.5, 10.01, 0.5);
  b.yaw = -Math.PI / 2;
  run(b, ledge, 0.3, IDLE);
  run(b, ledge, 3, { ...IDLE, moveZ: 1 });
  assert.ok(b.pos.y < 5, 'walking player falls off, y=' + b.pos.y);
});

test('swimming: slower fall, can rise with jump, headInWater flag', () => {
  const pool = stub((x, y) => (y < 10 ? B.STONE : y < 16 ? B.WATER : B.AIR));
  const p = new Player();
  p.teleport(0.5, 14, 0.5);
  run(p, pool, 1, IDLE);
  assert.ok(p.inWater);
  assert.ok(p.vel.y > -2.6, 'sinks slowly, vy=' + p.vel.y);
  run(p, pool, 3, { ...IDLE, jump: true });
  assert.ok(p.pos.y > 14.5, 'swims upward, y=' + p.pos.y);
  assert.ok(p.pos.y < 20);
});

test('fly mode ignores gravity and moves vertically on request', () => {
  const p = new Player();
  p.flying = true;
  p.teleport(0.5, 30, 0.5);
  run(p, flat, 1, IDLE);
  assert.ok(Math.abs(p.pos.y - 30) < 0.01);
  run(p, flat, 1, { ...IDLE, jump: true });
  assert.ok(p.pos.y > 36);
});

test('looking clamps pitch and wraps yaw', () => {
  const p = new Player();
  p.look(0, -100);
  assert.ok(p.pitch <= Math.PI / 2);
  p.look(0, 100);
  assert.ok(p.pitch >= -Math.PI / 2);
  for (let i = 0; i < 100; i++) p.look(1, 0);
  assert.ok(Math.abs(p.yaw) <= Math.PI * 2 + 1);
});

// ---------- math ----------

test('frustum culling keeps boxes in front and rejects boxes behind or far to the side', () => {
  const proj = mat4Perspective(new Float32Array(16), (75 * Math.PI) / 180, 16 / 9, 0.1, 200);
  const view = mat4ViewDir(new Float32Array(16), [0, 0, -1], [0, 1, 0]);
  const vp = mat4Mul(new Float32Array(16), proj, view);
  const planes = frustumPlanes(vp);
  assert.ok(boxInFrustum(planes, -1, -1, -20, 1, 1, -18), 'box ahead is visible');
  assert.ok(!boxInFrustum(planes, -1, -1, 18, 1, 1, 20), 'box behind is culled');
  assert.ok(!boxInFrustum(planes, 80, -1, -10, 82, 1, -8), 'box far to the side is culled');
  assert.ok(!boxInFrustum(planes, -1, -1, -400, 1, 1, -300), 'box beyond far plane is culled');
});
