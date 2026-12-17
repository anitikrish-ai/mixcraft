// Block registry. Every block has its own texture(s) and properties.
// Hot-path lookups (meshing, physics) use flat typed-array tables indexed by block id.

import { tileLayer } from './textures.js';

export const B = Object.freeze({
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  COBBLESTONE: 4,
  LOG: 5,
  LEAVES: 6,
  SAND: 7,
  GLASS: 8,
  WATER: 9,
  LAVA: 10,
  COAL_ORE: 11,
  IRON_ORE: 12,
  GOLD_ORE: 13,
  DIAMOND_ORE: 14,
  REDSTONE_ORE: 15,
  BRICKS: 16,
  PLANKS: 17,
  BEDROCK: 18,
  SNOW: 19,
  GRAVEL: 20,
  SANDSTONE: 21,
  LUMEN: 22,
  CRAFTING_TABLE: 23,
  FURNACE: 24,
  STONE_BRICKS: 25,
  MOSSY_COBBLE: 26,
  COAL_BLOCK: 27,
  IRON_BLOCK: 28,
  GOLD_BLOCK: 29,
  DIAMOND_BLOCK: 30,
  REDSTONE_BLOCK: 31,
  // Never stored in a chunk: returned by World.getBlock for chunks that are not loaded.
  UNLOADED: 255,
});

/** How a block is drawn. */
export const RENDER = Object.freeze({ NONE: 0, SOLID: 1, WATER: 2, LAVA: 3 });

// Face order used everywhere: +x, -x, +y, -y, +z, -z
export const FACE_PX = 0;
export const FACE_NX = 1;
export const FACE_PY = 2;
export const FACE_NY = 3;
export const FACE_PZ = 4;
export const FACE_NZ = 5;

export const BLOCK_DEFS = [];

function def(id, name, o) {
  const tiles = typeof o.tiles === 'string'
    ? { top: o.tiles, side: o.tiles, bottom: o.tiles, front: o.tiles }
    : { ...o.tiles, front: o.tiles.front || o.tiles.side };
  BLOCK_DEFS[id] = {
    id,
    name,
    tiles,
    solid: o.solid !== false, // blocks player movement
    opaque: o.opaque !== false, // hides faces of neighbouring blocks
    render: o.render ?? RENDER.SOLID,
    hardness: o.hardness ?? 1, // -1 = unbreakable
    tool: o.tool ?? null, // preferred tool: 'pickaxe' | 'axe' | 'shovel'
    light: o.light ?? 0, // emitted light level 0-15 (used by later lighting work)
    translucent: o.translucent === true, // drawn in the blended glass pass instead of the opaque pass
  };
}

def(B.AIR, 'Air', { tiles: 'stone', solid: false, opaque: false, render: RENDER.NONE, hardness: -1 });
def(B.GRASS, 'Grass', { tiles: { top: 'grass_top', side: 'grass_side', bottom: 'dirt' }, hardness: 0.6, tool: 'shovel' });
def(B.DIRT, 'Dirt', { tiles: 'dirt', hardness: 0.5, tool: 'shovel' });
def(B.STONE, 'Stone', { tiles: 'stone', hardness: 1.5, tool: 'pickaxe' });
def(B.COBBLESTONE, 'Cobblestone', { tiles: 'cobblestone', hardness: 2, tool: 'pickaxe' });
def(B.LOG, 'Wood', { tiles: { top: 'log_top', side: 'log_side', bottom: 'log_top' }, hardness: 2, tool: 'axe' });
def(B.LEAVES, 'Leaves', { tiles: 'leaves', opaque: false, hardness: 0.2 });
def(B.SAND, 'Sand', { tiles: 'sand', hardness: 0.5, tool: 'shovel' });
def(B.GLASS, 'Glass', { tiles: 'glass', opaque: false, hardness: 0.3, translucent: true });
def(B.WATER, 'Water', { tiles: 'water', solid: false, opaque: false, render: RENDER.WATER, hardness: -1 });
def(B.LAVA, 'Lava', { tiles: 'lava', solid: false, opaque: false, render: RENDER.LAVA, hardness: -1, light: 15 });
def(B.COAL_ORE, 'Coal Ore', { tiles: 'coal_ore', hardness: 3, tool: 'pickaxe' });
def(B.IRON_ORE, 'Iron Ore', { tiles: 'iron_ore', hardness: 3, tool: 'pickaxe' });
def(B.GOLD_ORE, 'Gold Ore', { tiles: 'gold_ore', hardness: 3, tool: 'pickaxe' });
def(B.DIAMOND_ORE, 'Diamond Ore', { tiles: 'diamond_ore', hardness: 3.5, tool: 'pickaxe' });
def(B.REDSTONE_ORE, 'Redstone Ore', { tiles: 'redstone_ore', hardness: 3, tool: 'pickaxe', light: 4 });
def(B.BRICKS, 'Bricks', { tiles: 'bricks', hardness: 2, tool: 'pickaxe' });
def(B.PLANKS, 'Planks', { tiles: 'planks', hardness: 2, tool: 'axe' });
def(B.BEDROCK, 'Bedrock', { tiles: 'bedrock', hardness: -1 });
def(B.SNOW, 'Snow', { tiles: 'snow', hardness: 0.2, tool: 'shovel' });
def(B.GRAVEL, 'Gravel', { tiles: 'gravel', hardness: 0.6, tool: 'shovel' });
def(B.SANDSTONE, 'Sandstone', { tiles: { top: 'sandstone_top', side: 'sandstone_side', bottom: 'sandstone_top' }, hardness: 0.8, tool: 'pickaxe' });
def(B.CRAFTING_TABLE, 'Crafting Table', { tiles: { top: 'crafting_table', side: 'crafting_table_side', front: 'crafting_table_front', bottom: 'planks' }, hardness: 2.5, tool: 'axe' });
def(B.LUMEN, 'Lumen Block', { tiles: 'lumen', hardness: 0.3, light: 15 });
def(B.FURNACE, 'Furnace', { tiles: { top: 'furnace_top', side: 'furnace_side', front: 'furnace_front', bottom: 'furnace_top' }, hardness: 3.5, tool: 'pickaxe', light: 13 });
def(B.STONE_BRICKS, 'Stone Bricks', { tiles: 'stone_bricks', hardness: 1.5, tool: 'pickaxe' });
def(B.MOSSY_COBBLE, 'Mossy Cobble', { tiles: 'mossy_cobble', hardness: 2, tool: 'pickaxe' });
def(B.COAL_BLOCK, 'Coal Block', { tiles: 'coal_block', hardness: 5, tool: 'pickaxe' });
def(B.IRON_BLOCK, 'Iron Block', { tiles: 'iron_block', hardness: 5, tool: 'pickaxe' });
def(B.GOLD_BLOCK, 'Gold Block', { tiles: 'gold_block', hardness: 3, tool: 'pickaxe' });
def(B.DIAMOND_BLOCK, 'Diamond Block', { tiles: 'diamond_block', hardness: 5, tool: 'pickaxe' });
def(B.REDSTONE_BLOCK, 'Redstone Block', { tiles: 'redstone_block', hardness: 5, tool: 'pickaxe', light: 7 });

// ---------- flat lookup tables ----------

export const IS_SOLID = new Uint8Array(256);
export const IS_OPAQUE = new Uint8Array(256);
export const RENDER_KIND = new Uint8Array(256);
export const EMISSIVE = new Uint8Array(256);
export const TRANSLUCENT = new Uint8Array(256);
/** Emitted light colour (0-1 rgb) per block id, used by the voxel light engine. */
export const LIGHT_COLOR = new Float32Array(256 * 3);
/** Light level (0-15) per block id. */
export const LIGHT_LEVEL = new Uint8Array(256);
/** Texture layer per (block id, face): FACE_LAYER[id * 6 + face]. */
export const FACE_LAYER = new Uint8Array(256 * 6);

for (const d of BLOCK_DEFS) {
  if (!d) continue;
  IS_SOLID[d.id] = d.solid ? 1 : 0;
  IS_OPAQUE[d.id] = d.opaque ? 1 : 0;
  RENDER_KIND[d.id] = d.render;
  EMISSIVE[d.id] = d.render === RENDER.LAVA || d.id === B.LUMEN || d.id === B.FURNACE || d.id === B.REDSTONE_BLOCK ? 1 : 0;
  TRANSLUCENT[d.id] = d.translucent ? 1 : 0;
  LIGHT_LEVEL[d.id] = d.light;
  const top = tileLayer(d.tiles.top);
  const side = tileLayer(d.tiles.side);
  const bottom = tileLayer(d.tiles.bottom);
  const front = tileLayer(d.tiles.front || d.tiles.side);
  FACE_LAYER[d.id * 6 + FACE_PX] = side;
  FACE_LAYER[d.id * 6 + FACE_NX] = side;
  FACE_LAYER[d.id * 6 + FACE_PY] = top;
  FACE_LAYER[d.id * 6 + FACE_NY] = bottom;
  FACE_LAYER[d.id * 6 + FACE_PZ] = front;
  FACE_LAYER[d.id * 6 + FACE_NZ] = side;
}

// Unloaded terrain behaves like solid rock: the player cannot fall into the void and no faces are drawn towards it.
IS_SOLID[B.UNLOADED] = 1;
IS_OPAQUE[B.UNLOADED] = 1;

export function getBlockDef(id) {
  return BLOCK_DEFS[id] || null;
}

// Emitted light colours: warm lamps, orange lava, furnace fire, deep red redstone.
function setLightColor(id, r, g, b) { LIGHT_COLOR[id * 3] = r; LIGHT_COLOR[id * 3 + 1] = g; LIGHT_COLOR[id * 3 + 2] = b; }
setLightColor(B.LUMEN, 1.0, 0.82, 0.5);
setLightColor(B.LAVA, 1.0, 0.45, 0.12);
setLightColor(B.REDSTONE_ORE, 1.0, 0.12, 0.08);
setLightColor(B.FURNACE, 1.0, 0.58, 0.2);
setLightColor(B.REDSTONE_BLOCK, 1.0, 0.12, 0.08);
