// Block interaction: voxel raycast, Java-style break timing, 36-slot stacking inventory, placing, Survival/Creative.
// Pure logic (no DOM) so it can be tested in Node. SIMULATED: no tools exist yet, so every block drops without a tool.

import { B, BLOCK_DEFS } from '../world/blocks.js';
import { PLAYER } from '../config.js';
import { lookDirection } from '../util/math.js';
import { ITEMS, I, makeStack, maxStack } from '../items.js';

export const STACK_MAX = 64;
export const REACH = { survival: 4.5, creative: 5 }; // Java Edition reach distances
const NONE = -1;
const DROPS = {
  [B.GRASS]: B.DIRT,
  [B.STONE]: B.COBBLESTONE,
  [B.LEAVES]: NONE,
  [B.GLASS]: NONE,
  [B.SNOW]: NONE,
  [B.COAL_ORE]: I.COAL,
  [B.IRON_ORE]: I.RAW_IRON,
  [B.GOLD_ORE]: I.RAW_GOLD,
  [B.DIAMOND_ORE]: I.DIAMOND,
  [B.REDSTONE_ORE]: I.REDSTONE,
};
const DROP_COUNTS = { [B.REDSTONE_ORE]: 3 };
const MIN_TIER = {
  [B.STONE]: 0,
  [B.COBBLESTONE]: 0,
  [B.COAL_ORE]: 0,
  [B.BRICKS]: 0,
  [B.SANDSTONE]: 0,
  [B.FURNACE]: 0,
  [B.STONE_BRICKS]: 0,
  [B.MOSSY_COBBLE]: 0,
  [B.COAL_BLOCK]: 0,
  [B.IRON_ORE]: 1,
  [B.IRON_BLOCK]: 1,
  [B.GOLD_ORE]: 2,
  [B.GOLD_BLOCK]: 2,
  [B.DIAMOND_ORE]: 2,
  [B.DIAMOND_BLOCK]: 2,
  [B.REDSTONE_ORE]: 2,
  [B.REDSTONE_BLOCK]: 1,
}; // minimum pickaxe tier to get a drop

export const CREATIVE_PALETTE = [B.GRASS, B.DIRT, B.STONE, B.COBBLESTONE, B.LOG, B.PLANKS, B.GLASS, B.CRAFTING_TABLE, B.LUMEN];

const isReplaceable = (id) => id === B.AIR || id === B.WATER || id === B.LAVA;

/** Amanatides-Woo voxel traversal. Returns { x, y, z, nx, ny, nz, id } for the first solid-ish block hit, or null. */
export function raycast(world, o, d, reach) {
  let x = Math.floor(o[0]), y = Math.floor(o[1]), z = Math.floor(o[2]);
  const step = [Math.sign(d[0]), Math.sign(d[1]), Math.sign(d[2])];
  const cell = [x, y, z];
  const tMax = [0, 0, 0];
  const tDelta = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (d[i] === 0) { tMax[i] = Infinity; tDelta[i] = Infinity; continue; }
    tDelta[i] = Math.abs(1 / d[i]);
    tMax[i] = (d[i] > 0 ? cell[i] + 1 - o[i] : o[i] - cell[i]) * tDelta[i];
  }
  const n = [0, 0, 0];
  for (let guard = 0; guard < 64; guard++) {
    const id = world.getBlock(cell[0], cell[1], cell[2]);
    if (id === B.UNLOADED) return null;
    if (!isReplaceable(id)) return { x: cell[0], y: cell[1], z: cell[2], nx: n[0], ny: n[1], nz: n[2], id };
    const a = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
    if (tMax[a] > reach) return null;
    cell[a] += step[a];
    tMax[a] += tDelta[a];
    n[0] = n[1] = n[2] = 0;
    n[a] = -step[a];
  }
  return null;
}

/** Whether breaking `id` with held item `held` gives a drop (Java: stone-type blocks need a pickaxe of enough tier). */
export function canHarvest(id, held = 0) {
  if (!(id in MIN_TIER)) return true;
  const t = ITEMS[held];
  return !!(t && t.tool === 'pickaxe' && t.tier >= MIN_TIER[id]);
}

/** Java break time in seconds: hardness x 1.5 (x 5 when it cannot be harvested) / tool speed. Infinity = unbreakable. */
export function breakTime(id, held = 0) {
  const def = BLOCK_DEFS[id];
  if (!def || def.hardness < 0) return Infinity;
  const tool = ITEMS[held];
  let speed = tool && tool.tool === def.tool ? tool.speed : 1;
  if (id === B.LEAVES && tool && tool.tool === 'shears') speed = tool.speed;
  return (def.hardness * (canHarvest(id, held) ? 1.5 : 5)) / speed;
}

export class Interaction {
  constructor() {
    this.creative = false;
    this.inv = Array.from({ length: 36 }, () => null); // slots 0-8 are the hotbar
    this.pal = CREATIVE_PALETTE.map((id) => ({ id, count: 1 }));
    this.selected = 0;
    this.target = null;
    this.progress = 0;
    this.breakKey = '';
    this.cool = 0;
    this._gravelCount = 0;
  }

  get slots() { return this.creative ? this.pal : this.inv; }
  setCreative(on) { this.creative = !!on; this.progress = 0; }
  selectedId() { const s = this.slots[this.selected]; return s ? s.id : B.AIR; }

  /** Adds items, filling existing stacks first (hotbar first). Returns the leftover count. */
  add(id, count = 1) {
    const max = maxStack(id);
    if (max > 1) for (const s of this.inv) {
      if (count <= 0) break;
      if (s && s.id === id && s.count < max) { const t = Math.min(count, max - s.count); s.count += t; count -= t; }
    }
    for (let i = 0; i < this.inv.length && count > 0; i++) {
      if (!this.inv[i]) { const t = Math.min(count, max); this.inv[i] = makeStack(id, t); count -= t; }
    }
    return count;
  }

  /** Returns a whole stack (keeping tool durability) to the inventory. */
  addStack(st) {
    if (maxStack(st.id) === 1) { const i = this.inv.findIndex((x) => !x); if (i >= 0) this.inv[i] = st; return; }
    this.add(st.id, st.count);
  }

  /** Selects or swaps a targeted block id into the active hotbar slot. Returns true if selection/inventory changed. */
  pickBlock(id) {
    if (!id || id === B.AIR || id === B.UNLOADED || id === B.WATER || id === B.LAVA) return false;
    if (this.creative) {
      if (id === B.BEDROCK) return false;
      this.pal[this.selected] = makeStack(id, 1);
      return true;
    }
    const idx = this.inv.findIndex((s) => s && s.id === id);
    if (idx < 0) return false;
    if (idx < 9) {
      this.selected = idx;
      return true;
    }
    const cur = this.inv[this.selected];
    this.inv[this.selected] = this.inv[idx];
    this.inv[idx] = cur;
    return true;
  }

  /** Per-frame update. Returns true when the inventory or selection changed. */
  update(dt, inp, world, player, eye) {
    let changed = false;
    if (inp.slot >= 0 && inp.slot < 9) { this.selected = inp.slot; changed = true; }
    if (inp.wheel) { this.selected = (((this.selected + inp.wheel) % 9) + 9) % 9; changed = true; }

    const dir = lookDirection(player.yaw, player.pitch);
    const reach = this.creative ? REACH.creative : REACH.survival;
    this.target = raycast(world, [eye.x, eye.y, eye.z], dir, reach);
    this.cool = Math.max(0, this.cool - dt);

    if (inp.pickBlock && this.target) {
      if (this.pickBlock(this.target.id)) changed = true;
    }

    // Breaking
    const held = this.creative ? 0 : this.selectedId();
    const t = this.target;
    if (inp.attack && t && breakTime(t.id, held) !== Infinity) {
      const key = t.x + ',' + t.y + ',' + t.z;
      if (key !== this.breakKey) { this.breakKey = key; this.progress = 0; }
      if (this.creative) {
        if (this.cool === 0) { this._break(world, t); this.cool = 0.25; changed = true; }
      } else {
        this.progress += dt / breakTime(t.id, held);
        if (this.progress >= 1) { this._break(world, t); changed = true; }
      }
    } else {
      this.progress = 0;
      this.breakKey = '';
    }

    // Placing (one placement per click / tap)
    for (let i = 0; i < inp.use; i++) {
      if (this.target && this.target.id === B.CRAFTING_TABLE && this.onOpenTable) { this.onOpenTable(); break; }
      if (this.target && this.target.id === B.FURNACE && this.onOpenFurnace) { this.onOpenFurnace(); break; }
      if (this._place(world, player)) changed = true;
    }
    return changed;
  }

  _break(world, t) {
    world.setBlock(t.x, t.y, t.z, B.AIR);
    this.progress = 0;
    this.breakKey = '';
    if (!this.creative) {
      const heldId = this.selectedId();
      const heldTool = ITEMS[heldId];
      if (t.id === B.LEAVES && heldId === I.SHEARS) {
        this.add(B.LEAVES, 1);
      } else if (canHarvest(t.id, heldId)) {
        let drop = t.id in DROPS ? DROPS[t.id] : t.id;
        if (t.id === B.GRAVEL && heldTool && heldTool.tool === 'shovel') {
          if (++this._gravelCount % 4 === 0) drop = I.FLINT;
        }
        if (drop !== NONE) this.add(drop, DROP_COUNTS[t.id] || 1);
      }
      const s = this.inv[this.selected];
      if (s && s.dur !== undefined && --s.dur <= 0) this.inv[this.selected] = null;
    }
  }

  _place(world, p) {
    const t = this.target;
    const id = this.selectedId();
    if (!t || id === B.AIR || id >= 100) return false;
    const x = t.x + t.nx, y = t.y + t.ny, z = t.z + t.nz;
    if (!isReplaceable(world.getBlock(x, y, z))) return false;
    // Java: cannot place a block inside the player.
    const hw = PLAYER.width / 2;
    const hit = x < p.pos.x + hw && x + 1 > p.pos.x - hw && z < p.pos.z + hw && z + 1 > p.pos.z - hw && y < p.pos.y + PLAYER.height && y + 1 > p.pos.y;
    if (hit) return false;
    if (!world.setBlock(x, y, z, id)) return false;
    if (!this.creative) {
      const s = this.inv[this.selected];
      if (--s.count <= 0) this.inv[this.selected] = null;
    }
    return true;
  }
}
