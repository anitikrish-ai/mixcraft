// Slot-click and crafting-output logic for the inventory screen (no DOM).

import { maxStack, makeStack, matchRecipe } from '../items.js';

/** Click slot i of arr while holding `held`. Returns the new held stack. */
export function clickSlot(arr, i, held) {
  const s = arr[i];
  if (!held) { arr[i] = null; return s; }
  if (s && s.id === held.id && maxStack(s.id) > 1) {
    const t = Math.min(held.count, maxStack(s.id) - s.count);
    s.count += t; held.count -= t;
    return held.count > 0 ? held : null;
  }
  arr[i] = held;
  return s;
}

export function craftOutput(grid, n) { return matchRecipe(grid.map((s) => (s ? s.id : 0)), n); }

/** Takes the crafted result: consumes one item from every filled grid cell. Returns the new held stack. */
export function takeOutput(grid, n, held) {
  const out = craftOutput(grid, n);
  if (!out) return held;
  if (held && (held.id !== out.id || held.count + out.count > maxStack(out.id))) return held;
  for (let i = 0; i < grid.length; i++) if (grid[i] && --grid[i].count <= 0) grid[i] = null;
  if (held) { held.count += out.count; return held; }
  return makeStack(out.id, out.count);
}
