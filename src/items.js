// Item registry (ids >= 100; block ids are < 100) and crafting recipes. Java rules, simulated subset.

import { B, BLOCK_DEFS } from './world/blocks.js';

export const I = { STICK: 100, COAL: 101, DIAMOND: 102, RAW_IRON: 103, IRON_INGOT: 104 };
export const ITEMS = {};
function item(id, name, o = {}) { ITEMS[id] = { id, name, ...o }; }
item(I.STICK, 'Stick');
item(I.COAL, 'Coal');
item(I.DIAMOND, 'Diamond');
item(I.RAW_IRON, 'Raw Iron');
item(I.IRON_INGOT, 'Iron Ingot'); // needs a furnace (later stage), so iron tools are not obtainable yet

// [name, material, durability, mining speed] per tier: wood, stone, iron, diamond (Java values)
const TIERS = [['Wooden', B.PLANKS, 59, 2], ['Stone', B.COBBLESTONE, 131, 4], ['Iron', I.IRON_INGOT, 250, 6], ['Diamond', I.DIAMOND, 1561, 8]];
const KINDS = [['pickaxe', 'Pickaxe', ['XXX', ' S ', ' S ']], ['axe', 'Axe', ['XX', 'XS', ' S']], ['shovel', 'Shovel', ['X', 'S', 'S']]];

export const RECIPES = [];
TIERS.forEach(([tn, mat, dur, speed], tier) => KINDS.forEach(([kind, kn, rows], k) => {
  const id = 110 + tier * 3 + k;
  item(id, `${tn} ${kn}`, { tool: kind, tier, dur, speed });
  RECIPES.push({ rows, key: { X: mat, S: I.STICK }, out: { id, count: 1 } });
}));
RECIPES.push(
  { shapeless: [B.LOG], out: { id: B.PLANKS, count: 4 } },
  { rows: ['P', 'P'], key: { P: B.PLANKS }, out: { id: I.STICK, count: 4 } },
  { rows: ['PP', 'PP'], key: { P: B.PLANKS }, out: { id: B.CRAFTING_TABLE, count: 1 } },
);

export function itemName(id) { return ITEMS[id] ? ITEMS[id].name : BLOCK_DEFS[id] ? BLOCK_DEFS[id].name : '?'; }
export function itemColor(id) { return `hsl(${(id * 47) % 360} 40% 38%)`; }
export function maxStack(id) { return ITEMS[id] && ITEMS[id].tool ? 1 : 64; }
export function makeStack(id, count = 1) {
  const s = { id, count };
  if (ITEMS[id] && ITEMS[id].tool) s.dur = ITEMS[id].dur;
  return s;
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
  for (const r of RECIPES) {
    if (r.shapeless) {
      if (r.shapeless.length === ids.length && [...r.shapeless].sort().join() === [...ids].sort().join()) return r.out;
      continue;
    }
    if (r.rows.length !== h || r.rows[0].length !== w) continue;
    let ok = true;
    for (let y = 0; y < h && ok; y++) for (let x = 0; x < w; x++) {
      const c = r.rows[y][x];
      if ((cells[(y0 + y) * n + x0 + x] || 0) !== (c === ' ' ? 0 : r.key[c])) { ok = false; break; }
    }
    if (ok) return r.out;
  }
  return null;
}
