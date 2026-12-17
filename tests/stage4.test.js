import test from 'node:test';
import assert from 'node:assert/strict';
import { TILE_SIZE, TILE_NAMES, generateTileSet } from '../src/world/textures.js';
import { SCHEMA, PRESETS, sanitize, resolve, matchPreset } from '../src/render/quality.js';
import { Environment, sunDirection, WATER_LEVEL } from '../src/render/engine/env.js';
import { FRAME_FIELDS, glslCommon } from '../src/render/engine/frame.js';
import { meshChunk, VERTEX_FLOATS } from '../src/world/mesher.js';
import { Chunk } from '../src/world/chunk.js';
import { World } from '../src/world/world.js';
import { CHUNK_SIZE as CS } from '../src/config.js';
import { buildBlockLut } from '../src/render/engine/lightvol.js';
import { B } from '../src/world/blocks.js';

test('tile set has albedo, normal and pbr images for every tile', () => {
  const s = generateTileSet();
  for (const k of ['albedo', 'normal', 'pbr']) {
    assert.equal(s[k].length, TILE_NAMES.length);
    for (const t of s[k]) assert.equal(t.length, TILE_SIZE * TILE_SIZE * 4);
  }
});

test('textures tile seamlessly (edge pixels continue across the border)', () => {
  const s = generateTileSet();
  const N = TILE_SIZE;
  for (const name of ['stone', 'dirt', 'sand', 'bricks', 'planks']) {
    const t = s.albedo[TILE_NAMES.indexOf(name)];
    let jump = 0;
    for (let y = 0; y < N; y++) {
      const a = (y * N) * 4; const b = (y * N + N - 1) * 4;
      jump += Math.abs(t[a] - t[b]);
    }
    assert.ok(jump / N < 90, name + ' wraps with a bounded seam');
  }
});

test('emissive and metal materials carry PBR data', () => {
  const s = generateTileSet();
  const pbr = (n) => s.pbr[TILE_NAMES.indexOf(n)];
  let lamp = 0; let gold = 0;
  for (let i = 0; i < TILE_SIZE * TILE_SIZE; i++) { if (pbr('lumen')[i * 4 + 2] > 200) lamp++; if (pbr('gold_ore')[i * 4 + 1] > 200) gold++; }
  assert.ok(lamp > 100); assert.ok(gold > 10);
});

test('every preset is a valid complete settings object and presets differ', () => {
  for (const p of PRESETS) { const s = sanitize(p); for (const g of SCHEMA) for (const it of g.items) assert.ok(it.key in s); }
  assert.notDeepEqual(PRESETS[0], PRESETS[2]);
  assert.equal(matchPreset(sanitize(PRESETS[1])), 1);
});

test('sanitize clamps and resolve maps quality to engine config', () => {
  const s = sanitize({ shadows: 99, bloom: -5, renderScale: 9 });
  assert.equal(s.shadows, 3); assert.equal(s.bloom, 0); assert.equal(s.renderScale, 1.5);
  const hi = resolve(sanitize(PRESETS[2])); const lo = resolve(sanitize(PRESETS[0]));
  assert.ok(hi.shadowRes >= lo.shadowRes); assert.ok(hi.cascades > lo.cascades); assert.ok(hi.volSize > lo.volSize);
  assert.equal(lo.taa, false); assert.equal(hi.taa, true);
});

test('environment: day cycle, moon phases, weather transitions', () => {
  const env = new Environment(() => 0.3);
  const s = sanitize(PRESETS[1]);
  assert.ok(sunDirection(0.5)[1] > 0.9); assert.ok(sunDirection(0)[1] < -0.9);
  s.timeLock = 0; s.dayLength = 1; env.time = 0.99;
  env.update(2, s, { camY: 40 });
  assert.equal(env.day, 1);
  s.weather = 3; s.timeLock = 1; s.timeOfDay = 12;
  for (let i = 0; i < 400; i++) env.update(0.1, s, { camY: 40, groundY: 30 });
  assert.ok(env.cur.rain > 0.9 && env.wetness > 0.5 && env.precip.snow < 0.1);
  for (let i = 0; i < 400; i++) env.update(0.1, s, { camY: 90, groundY: 80 });
  assert.ok(env.precip.snow > 0.9, 'rain becomes snow high up');
  const full = new Set();
  for (let d = 0; d < 8; d++) { env.day = d; env.update(0.01, s, { camY: 40 }); full.add(env.moonIllum.toFixed(2)); }
  assert.ok(full.size >= 4, 'moon goes through phases');
  assert.ok(WATER_LEVEL > 28);
});

test('underwater factor eases in instead of snapping', () => {
  const env = new Environment(); const s = sanitize(PRESETS[1]);
  env.update(0.016, s, { underwater: true, camY: 20 });
  assert.ok(env.underwater > 0 && env.underwater < 1);
});

test('frame uniform block uses only std140-safe types and generates GLSL', () => {
  for (const [t] of FRAME_FIELDS) assert.match(t, /^(vec4|mat4)(\[\d+\])?$/);
  const names = new Set(FRAME_FIELDS.map((f) => f[1]));
  assert.equal(names.size, FRAME_FIELDS.length);
  assert.ok(glslCommon('uniform Frame { vec4 x; };').includes('relFromDepth'));
});

test('mesher: glass goes to its own mesh; neighbouring panes are marked connected', () => {
  const w = new World(1);
  const c = new Chunk(0, 0);
  const at = (x, y, z) => (y * CS + z) * CS + x;
  c.blocks[at(4, 10, 4)] = B.GLASS; c.blocks[at(5, 10, 4)] = B.GLASS;
  c.maxY = 10; c.generated = true;
  w.chunks.set(((((0 + 32768) << 16) | (0 + 32768)) >>> 0), c);
  const m = meshChunk(w, c);
  assert.ok(!m.solid, 'glass is not in the opaque mesh');
  assert.ok(m.glass && m.glass.indices.length > 0);
  const masks = new Set();
  for (let i = 0; i < m.glass.verts.length; i += VERTEX_FLOATS) {
    const meta = m.glass.verts[i + 7];
    assert.ok(Number.isInteger(meta) && (meta & 7) < 6);
    masks.add(meta >> 3);
  }
  assert.ok([...masks].some((k) => k !== 0), 'some face edges are connected');
  assert.equal(VERTEX_FLOATS, 8);
});

test('block LUT: lava and lumen emit, stone is opaque, glass filters', () => {
  const l = buildBlockLut();
  const at = (row, id, c) => l[(row * 256 + id) * 4 + c];
  assert.ok(at(0, B.LUMEN, 0) > 100); assert.ok(at(0, B.LAVA, 0) > 200);
  assert.equal(at(0, B.STONE, 3), 255); assert.equal(at(0, B.AIR, 3), 0);
  assert.ok(at(1, B.GLASS, 0) < 255);
});
