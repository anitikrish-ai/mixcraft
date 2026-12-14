import test from 'node:test';
import assert from 'node:assert/strict';
import { B } from '../src/world/blocks.js';
import { raycast, breakTime, Interaction, STACK_MAX } from '../src/player/interact.js';
import { makeStack } from '../src/items.js';

// Minimal world: stone floor at y=0..9, air above.
function flatWorld() {
  const m = new Map();
  const k = (x, y, z) => x + ',' + y + ',' + z;
  return {
    getBlock: (x, y, z) => (m.has(k(x, y, z)) ? m.get(k(x, y, z)) : y < 10 ? B.STONE : B.AIR),
    setBlock: (x, y, z, id) => { m.set(k(x, y, z), id); return true; },
  };
}
const player = (extra = {}) => ({ yaw: 0, pitch: -Math.PI / 2 + 0.001, pos: { x: 50.5, y: 10, z: 50.5 }, ...extra });
const eye = { x: 50.5, y: 11.62, z: 50.5 };
const inp = (o = {}) => ({ attack: false, use: 0, wheel: 0, slot: -1, ...o });

test('raycast hits the floor below and reports the top face normal', () => {
  const w = flatWorld();
  const hit = raycast(w, [50.5, 11.62, 50.5], [0, -1, 0], 4.5);
  assert.deepEqual([hit.x, hit.y, hit.z, hit.ny], [50, 9, 50, 1]);
});

test('raycast respects reach', () => {
  assert.equal(raycast(flatWorld(), [50.5, 20, 50.5], [0, -1, 0], 4.5), null);
});

test('break times follow Java hardness rules', () => {
  assert.ok(Math.abs(breakTime(B.DIRT) - 0.75) < 1e-9);
  assert.ok(Math.abs(breakTime(B.STONE) - 7.5) < 1e-9);
  assert.equal(breakTime(B.BEDROCK), Infinity);
});

test('survival: breaking stone with a wooden pickaxe takes time and drops cobblestone', () => {
  const w = flatWorld(), it = new Interaction(), p = player();
  it.inv[0] = makeStack(110, 1);
  it.update(0.1, inp({ attack: true }), w, p, eye);
  assert.equal(w.getBlock(50, 9, 50), B.STONE);
  for (let i = 0; i < 80 && w.getBlock(50, 9, 50) !== B.AIR; i++) it.update(0.1, inp({ attack: true }), w, p, eye);
  assert.equal(w.getBlock(50, 9, 50), B.AIR);
  assert.deepEqual(it.inv[1], { id: B.COBBLESTONE, count: 1 });
  assert.equal(it.inv[0].dur, 58);
});

test('inventory stacks to 64 and overflows into a new slot', () => {
  const it = new Interaction();
  assert.equal(it.add(B.DIRT, 70), 0);
  assert.equal(it.inv[0].count, STACK_MAX);
  assert.equal(it.inv[1].count, 6);
  assert.equal(STACK_MAX, 64);
});

test('placing consumes an item and never places inside the player', () => {
  const w = flatWorld(), it = new Interaction(), p = player();
  it.add(B.DIRT, 2);
  it.update(0, inp(), w, p, eye);
  it.update(0, inp({ use: 1 }), w, p, eye); // target block is directly under the player's feet; the cell above it holds the player
  assert.equal(w.getBlock(50, 10, 50), B.AIR);
  assert.equal(it.inv[0].count, 2);
  const far = player({ pos: { x: 55.5, y: 10, z: 55.5 } });
  it.update(0, inp({ use: 1 }), w, far, eye);
  assert.equal(w.getBlock(50, 10, 50), B.DIRT);
  assert.equal(it.inv[0].count, 1);
});

test('creative: instant break (with cooldown), nothing collected, hotbar palette is infinite', () => {
  const w = flatWorld(), it = new Interaction(), p = player();
  it.setCreative(true);
  it.update(0.016, inp({ attack: true }), w, p, eye);
  assert.equal(w.getBlock(50, 9, 50), B.AIR);
  assert.equal(it.inv.every((s) => s === null), true);
  assert.equal(it.slots.length, 9);
});

test('hotbar selection: number keys and wheel wrap around', () => {
  const w = flatWorld(), it = new Interaction(), p = player();
  it.update(0, inp({ slot: 4 }), w, p, eye);
  assert.equal(it.selected, 4);
  it.update(0, inp({ wheel: -5 }), w, p, eye);
  assert.equal(it.selected, 8);
});
