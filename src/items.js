// Item registry (ids >= 100; block ids are < 100) and crafting recipes. Java rules, simulated subset.

import { B, BLOCK_DEFS } from './world/blocks.js';

export const I = {
  STICK: 100,
  COAL: 101,
  DIAMOND: 102,
  RAW_IRON: 103,
  IRON_INGOT: 104,
  RAW_GOLD: 105,
  GOLD_INGOT: 106,
  REDSTONE: 107,
  BRICK: 108,
  CHARCOAL: 109,
  FLINT: 122,
  SHEARS: 123,
};

export const ITEMS = {};
function item(id, name, o = {}) { ITEMS[id] = { id, name, ...o }; }
item(I.STICK, 'Stick');
item(I.COAL, 'Coal');
item(I.DIAMOND, 'Diamond');
item(I.RAW_IRON, 'Raw Iron');
item(I.IRON_INGOT, 'Iron Ingot');
item(I.RAW_GOLD, 'Raw Gold');
item(I.GOLD_INGOT, 'Gold Ingot');
item(I.REDSTONE, 'Redstone Dust');
item(I.BRICK, 'Brick');
item(I.CHARCOAL, 'Charcoal');
item(I.FLINT, 'Flint');
item(I.SHEARS, 'Shears', { tool: 'shears', tier: 0, dur: 238, speed: 5 });

// [name, material, durability, mining speed] per tier: wood, stone, iron, diamond (Java values)
const TIERS = [['Wooden', B.PLANKS, 59, 2], ['Stone', B.COBBLESTONE, 131, 4], ['Iron', I.IRON_INGOT, 250, 6], ['Diamond', I.DIAMOND, 1561, 8]];
const KINDS = [
  ['pickaxe', 'Pickaxe', ['XXX', ' S ', ' S '], false],
  ['axe', 'Axe', ['XX', 'XS', ' S'], true],
  ['shovel', 'Shovel', ['X', 'S', 'S'], false],
];

export const RECIPES = [];

// Classic pickaxes / axes / shovels (IDs 110..121 preserved for stage3 tests)
TIERS.forEach(([tn, mat, dur, speed], tier) => KINDS.forEach(([kind, kn, rows, mirror], k) => {
  const id = 110 + tier * 3 + k;
  item(id, `${tn} ${kn}`, { tool: kind, tier, dur, speed });
  RECIPES.push({ rows, key: { X: mat, S: I.STICK }, out: { id, count: 1 }, cat: 'tools', mirror });
}));

// Swords (IDs 124..127) & Hoes (IDs 128..131)
TIERS.forEach(([tn, mat, dur, speed], tier) => {
  const swordId = 124 + tier;
  item(swordId, `${tn} Sword`, { tool: 'sword', tier, dur, speed: speed * 1.1 });
  RECIPES.push({ rows: ['X', 'X', 'S'], key: { X: mat, S: I.STICK }, out: { id: swordId, count: 1 }, cat: 'tools' });

  const hoeId = 128 + tier;
  item(hoeId, `${tn} Hoe`, { tool: 'hoe', tier, dur, speed });
  RECIPES.push({ rows: ['XX', ' S', ' S'], key: { X: mat, S: I.STICK }, out: { id: hoeId, count: 1 }, cat: 'tools', mirror: true });
});

// Golden tool tier (IDs 132..136): fast speed 12, low durability 32, harvest tier 0
[
  [132, 'pickaxe', 'Golden Pickaxe', ['XXX', ' S ', ' S '], false],
  [133, 'axe', 'Golden Axe', ['XX', 'XS', ' S'], true],
  [134, 'shovel', 'Golden Shovel', ['X', 'S', 'S'], false],
  [135, 'sword', 'Golden Sword', ['X', 'X', 'S'], false],
  [136, 'hoe', 'Golden Hoe', ['XX', ' S', ' S'], true],
].forEach(([id, kind, name, rows, mirror]) => {
  item(id, name, { tool: kind, tier: 0, dur: 32, speed: 12 });
  RECIPES.push({ rows, key: { X: I.GOLD_INGOT, S: I.STICK }, out: { id, count: 1 }, cat: 'tools', mirror });
});

// Basic crafting, utility, building & storage recipes
RECIPES.push(
  { shapeless: [B.LOG], out: { id: B.PLANKS, count: 4 }, cat: 'misc' },
  { rows: ['P', 'P'], key: { P: B.PLANKS }, out: { id: I.STICK, count: 4 }, cat: 'misc' },
  { rows: ['PP', 'PP'], key: { P: B.PLANKS }, out: { id: B.CRAFTING_TABLE, count: 1 }, cat: 'building' },
  { rows: ['CCC', 'C C', 'CCC'], key: { C: B.COBBLESTONE }, out: { id: B.FURNACE, count: 1 }, cat: 'building' },
  { rows: [' I', 'I '], key: { I: I.IRON_INGOT }, out: { id: I.SHEARS, count: 1 }, cat: 'tools', mirror: true },
  { rows: ['SS', 'SS'], key: { S: B.SAND }, out: { id: B.SANDSTONE, count: 4 }, cat: 'building' },
  { rows: ['SS', 'SS'], key: { S: B.STONE }, out: { id: B.STONE_BRICKS, count: 4 }, cat: 'building' },
  { rows: ['BB', 'BB'], key: { B: I.BRICK }, out: { id: B.BRICKS, count: 1 }, cat: 'building' },
  { shapeless: [B.COBBLESTONE, B.LEAVES], out: { id: B.MOSSY_COBBLE, count: 1 }, cat: 'building' },
  { rows: [' R ', 'RGR', ' R '], key: { R: I.REDSTONE, G: B.GLASS }, out: { id: B.LUMEN, count: 1 }, cat: 'building' },
  { rows: [' C ', 'CGC', ' C '], key: { C: I.COAL, G: B.GLASS }, out: { id: B.LUMEN, count: 1 }, cat: 'building' },
  { rows: ['GGG'], key: { G: B.GRAVEL }, out: { id: I.FLINT, count: 2 }, cat: 'misc' },
  // 3x3 mineral storage blocks + uncrafting
  { rows: ['XXX', 'XXX', 'XXX'], key: { X: I.COAL }, out: { id: B.COAL_BLOCK, count: 1 }, cat: 'building' },
  { shapeless: [B.COAL_BLOCK], out: { id: I.COAL, count: 9 }, cat: 'misc' },
  { rows: ['XXX', 'XXX', 'XXX'], key: { X: I.IRON_INGOT }, out: { id: B.IRON_BLOCK, count: 1 }, cat: 'building' },
  { shapeless: [B.IRON_BLOCK], out: { id: I.IRON_INGOT, count: 9 }, cat: 'misc' },
  { rows: ['XXX', 'XXX', 'XXX'], key: { X: I.GOLD_INGOT }, out: { id: B.GOLD_BLOCK, count: 1 }, cat: 'building' },
  { shapeless: [B.GOLD_BLOCK], out: { id: I.GOLD_INGOT, count: 9 }, cat: 'misc' },
  { rows: ['XXX', 'XXX', 'XXX'], key: { X: I.DIAMOND }, out: { id: B.DIAMOND_BLOCK, count: 1 }, cat: 'building' },
  { shapeless: [B.DIAMOND_BLOCK], out: { id: I.DIAMOND, count: 9 }, cat: 'misc' },
  { rows: ['XXX', 'XXX', 'XXX'], key: { X: I.REDSTONE }, out: { id: B.REDSTONE_BLOCK, count: 1 }, cat: 'building' },
  { shapeless: [B.REDSTONE_BLOCK], out: { id: I.REDSTONE, count: 9 }, cat: 'misc' },
  // Smelting recipes (ingredient + Coal or Charcoal -> 2x refined output; works in 2x2/3x3 & Furnace)
  { shapeless: [B.LOG, B.PLANKS], out: { id: I.CHARCOAL, count: 2 }, cat: 'smelt' },
  { shapeless: [I.RAW_IRON, I.COAL], out: { id: I.IRON_INGOT, count: 2 }, cat: 'smelt' },
  { shapeless: [I.RAW_IRON, I.CHARCOAL], out: { id: I.IRON_INGOT, count: 2 }, cat: 'smelt' },
  { shapeless: [I.RAW_GOLD, I.COAL], out: { id: I.GOLD_INGOT, count: 2 }, cat: 'smelt' },
  { shapeless: [I.RAW_GOLD, I.CHARCOAL], out: { id: I.GOLD_INGOT, count: 2 }, cat: 'smelt' },
  { shapeless: [B.SAND, I.COAL], out: { id: B.GLASS, count: 2 }, cat: 'smelt' },
  { shapeless: [B.SAND, I.CHARCOAL], out: { id: B.GLASS, count: 2 }, cat: 'smelt' },
  { shapeless: [B.COBBLESTONE, I.COAL], out: { id: B.STONE, count: 2 }, cat: 'smelt' },
  { shapeless: [B.COBBLESTONE, I.CHARCOAL], out: { id: B.STONE, count: 2 }, cat: 'smelt' },
  { shapeless: [B.DIRT, I.COAL], out: { id: I.BRICK, count: 2 }, cat: 'smelt' },
  { shapeless: [B.DIRT, I.CHARCOAL], out: { id: I.BRICK, count: 2 }, cat: 'smelt' },
);

export function itemName(id) { return ITEMS[id] ? ITEMS[id].name : BLOCK_DEFS[id] ? BLOCK_DEFS[id].name : '?'; }
export function itemColor(id) { return `hsl(${(id * 47) % 360} 40% 38%)`; }
export function maxStack(id) { return ITEMS[id] && ITEMS[id].tool ? 1 : 64; }
export function makeStack(id, count = 1) {
  const s = { id, count };
  if (ITEMS[id] && ITEMS[id].tool) s.dur = ITEMS[id].dur;
  return s;
}

/** Returns grid dimensions & cell ids ({ w, h, cells }) for any recipe. */
export function recipeGrid(r) {
  if (r.shapeless) {
    const w = r.shapeless.length <= 1 ? 1 : 2;
    const h = Math.ceil(r.shapeless.length / w);
    const cells = Array(w * h).fill(0);
    for (let i = 0; i < r.shapeless.length; i++) cells[i] = r.shapeless[i];
    return { w, h, cells };
  }
  const h = r.rows.length;
  const w = r.rows[0].length;
  const cells = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = r.rows[y][x];
      cells.push(ch === ' ' ? 0 : r.key[ch]);
    }
  }
  return { w, h, cells };
}

/** Returns aggregated { id, count } ingredient requirements for a recipe. */
export function recipeInputs(r) {
  const map = new Map();
  const addId = (id) => { if (id) map.set(id, (map.get(id) || 0) + 1); };
  if (r.shapeless) {
    for (const id of r.shapeless) addId(id);
  } else {
    for (const row of r.rows) for (const ch of row) if (ch !== ' ') addId(r.key[ch]);
  }
  return Array.from(map, ([id, count]) => ({ id, count }));
}

function matchShaped(cells, n, x0, y0, w, h, r, flip) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const rx = flip ? w - 1 - x : x;
      const c = r.rows[y][rx];
      if ((cells[(y0 + y) * n + x0 + x] || 0) !== (c === ' ' ? 0 : r.key[c])) return false;
    }
  }
  return true;
}

/** Matches an n x n grid (array of item ids, 0 = empty) against all recipes. Returns {id, count} or null. */
export function matchRecipe(cells, n) {
  let x0 = n, y0 = n, x1 = -1, y1 = -1;
  const ids = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!cells[y * n + x]) continue;
    ids.push(cells[y * n + x]);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (!ids.length) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const sortedIds = [...ids].sort((a, b) => a - b).join(',');
  for (const r of RECIPES) {
    if (r.shapeless) {
      if (r.shapeless.length === ids.length && [...r.shapeless].sort((a, b) => a - b).join(',') === sortedIds) return r.out;
      continue;
    }
    if (r.rows.length !== h || r.rows[0].length !== w) continue;
    if (matchShaped(cells, n, x0, y0, w, h, r, false)) return r.out;
    if (r.mirror && matchShaped(cells, n, x0, y0, w, h, r, true)) return r.out;
  }
  return null;
}
