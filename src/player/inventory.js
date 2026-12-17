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

export function takeOutput(grid, n, held) {
  const out = craftOutput(grid, n);
  if (!out) return held;
  if (held && (held.id !== out.id || held.count + out.count > maxStack(out.id))) return held;
  for (let i = 0; i < grid.length; i++) if (grid[i] && --grid[i].count <= 0) grid[i] = null;
  if (held) { held.count += out.count; return held; }
  return makeStack(out.id, out.count);
}

/** Right-click slot i: empty hand picks up half (ceil), holding drops 1 item into matching/empty slot. Returns new held stack. */
export function rightClickSlot(arr, i, held) {
  const s = arr[i];
  if (!held) {
    if (!s) return null;
    if (s.count <= 1) { arr[i] = null; return s; }
    const take = Math.ceil(s.count / 2);
    s.count -= take;
    return makeStack(s.id, take);
  }
  if (!s) {
    arr[i] = makeStack(held.id, 1);
    if (held.dur !== undefined) arr[i].dur = held.dur;
    held.count -= 1;
    return held.count > 0 ? held : null;
  }
  if (s.id === held.id && maxStack(s.id) > 1 && s.count < maxStack(s.id)) {
    s.count += 1;
    held.count -= 1;
    return held.count > 0 ? held : null;
  }
  return held;
}

/** Moves stack at srcArr[i] into dstArr[start..end), merging into matching stacks first then empty slots. */
export function moveToRange(srcArr, i, dstArr, start = 0, end = dstArr.length) {
  const s = srcArr[i];
  if (!s) return false;
  const max = maxStack(s.id);
  let moved = false;
  if (max > 1) {
    for (let j = start; j < end && s.count > 0; j++) {
      const d = dstArr[j];
      if (d && d.id === s.id && d.count < max) {
        const t = Math.min(s.count, max - d.count);
        d.count += t;
        s.count -= t;
        moved = true;
      }
    }
  }
  for (let j = start; j < end && s.count > 0; j++) {
    if (!dstArr[j]) {
      dstArr[j] = s;
      srcArr[i] = null;
      return true;
    }
  }
  if (s.count <= 0) { srcArr[i] = null; return true; }
  return moved;
}

/** Moves stack at srcArr[i] into dstArr (merging into matching stacks first, then empty slots). */
export function shiftClickSlot(srcArr, i, dstArr) {
  return moveToRange(srcArr, i, dstArr, 0, dstArr.length);
}

function canFit(inv, id, count) {
  const max = maxStack(id);
  let cap = 0;
  for (const s of inv) {
    if (!s) cap += max;
    else if (s.id === id && s.count < max) cap += max - s.count;
    if (cap >= count) return true;
  }
  return false;
}

/** Shift-click crafting output: crafts repeatedly while ingredients & inventory space allow. */
export function takeAllOutput(grid, n, inter) {
  let guard = 64;
  let crafted = 0;
  while (guard-- > 0) {
    const out = craftOutput(grid, n);
    if (!out || !canFit(inter.inv, out.id, out.count)) break;
    for (let i = 0; i < grid.length; i++) if (grid[i] && --grid[i].count <= 0) grid[i] = null;
    if (maxStack(out.id) === 1) inter.addStack(makeStack(out.id, 1));
    else inter.add(out.id, out.count);
    crafted += out.count;
  }
  return crafted;
}
