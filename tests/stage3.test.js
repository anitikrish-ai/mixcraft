import test from 'node:test';
import assert from 'node:assert/strict';
import { B } from '../src/world/blocks.js';
import { I, ITEMS, matchRecipe, makeStack } from '../src/items.js';
import { clickSlot, takeOutput } from '../src/player/inventory.js';
import { breakTime, canHarvest, Interaction } from '../src/player/interact.js';

const g = (n, cells) => Array.from({ length: n * n }, (_, i) => cells[i] || 0);

test('log makes 4 planks, planks make sticks and a crafting table (2x2)', () => {
  assert.deepEqual(matchRecipe(g(2, [B.LOG]), 2), { id: B.PLANKS, count: 4 });
  assert.deepEqual(matchRecipe(g(2, [0, B.PLANKS, 0, B.PLANKS]), 2), { id: I.STICK, count: 4 });
  assert.deepEqual(matchRecipe(g(2, [B.PLANKS, B.PLANKS, B.PLANKS, B.PLANKS]), 2), { id: B.CRAFTING_TABLE, count: 1 });
});

test('shaped tool recipes work anywhere in the 3x3 grid, wrong shapes fail', () => {
  const P = B.PLANKS, S = I.STICK;
  assert.equal(matchRecipe(g(3, [P, P, P, 0, S, 0, 0, S, 0]), 3).id, 110); // wooden pickaxe
  assert.equal(matchRecipe(g(3, [0, 0, 0, P, P, P, 0, S, 0]), 3), null);
  assert.equal(matchRecipe(g(3, [B.COBBLESTONE, 0, 0, S, 0, 0, S, 0, 0]), 3).id, 115); // stone shovel
});

test('tools: speed, harvest tiers and durability', () => {
  assert.equal(canHarvest(B.STONE, 0), false);
  assert.equal(canHarvest(B.STONE, 110), true);
  assert.equal(canHarvest(B.IRON_ORE, 110), false); // needs stone tier
  assert.equal(canHarvest(B.DIAMOND_ORE, 113), false); // stone pickaxe is too weak
  assert.ok(breakTime(B.STONE, 110) < breakTime(B.STONE, 0) / 5);
  assert.equal(ITEMS[110].dur, 59);
  const it = new Interaction();
  it.inv[0] = makeStack(110, 1);
  it.inv[0].dur = 1;
  const w = { getBlock: () => B.AIR, setBlock: () => true };
  it._break(w, { x: 0, y: 0, z: 0, id: B.DIRT });
  assert.equal(it.inv[0], null); // broke the tool
});

test('slot clicks pick up, merge and swap; crafting output consumes ingredients', () => {
  const arr = [{ id: B.DIRT, count: 5 }, { id: B.DIRT, count: 3 }, { id: B.STONE, count: 1 }];
  let held = clickSlot(arr, 0, null);
  assert.equal(arr[0], null);
  held = clickSlot(arr, 1, held);
  assert.equal(arr[1].count, 8);
  held = clickSlot(arr, 2, makeStack(B.DIRT, 1));
  assert.equal(held.id, B.STONE);
  const grid = [{ id: B.LOG, count: 2 }, null, null, null];
  const out = takeOutput(grid, 2, null);
  assert.deepEqual([out.id, out.count, grid[0].count], [B.PLANKS, 4, 1]);
});

test('unharvestable blocks drop nothing; ores drop items', () => {
  const it = new Interaction();
  const w = { setBlock: () => true };
  it._break(w, { x: 0, y: 0, z: 0, id: B.STONE });
  assert.ok(it.inv.every((s) => s === null));
  it.inv[0] = makeStack(110, 1);
  it._break(w, { x: 0, y: 0, z: 0, id: B.COAL_ORE });
  assert.equal(it.inv[1].id, I.COAL);
});
