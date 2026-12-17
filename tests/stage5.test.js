import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_KEYBINDS, DEFAULT_SETTINGS, SETTING_LIMITS, PLAYER } from '../src/config.js';
import { PRESET_NAMES, PRESETS, sanitize, matchPreset, resolve } from '../src/render/quality.js';
import { BIOME_TINTS } from '../src/world/resourcepack.js';
import { B } from '../src/world/blocks.js';
import { I, RECIPES, matchRecipe, makeStack, recipeGrid, recipeInputs } from '../src/items.js';
import { rightClickSlot, shiftClickSlot, takeAllOutput } from '../src/player/inventory.js';
import { Player } from '../src/player/player.js';
import { Interaction } from '../src/player/interact.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const g = (n, cells) => Array.from({ length: n * n }, (_, i) => cells[i] || 0);

test('MCB Vanilla resource pack core sheets, catalogs, manifest, and index are present and valid', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mcb/core/core_manifest.json'), 'utf8'));
  assert.equal(manifest.tileSize, 32);
  assert.equal(manifest.tiles.length, 38);
  assert.equal(Object.keys(manifest.variants).length, 16);
  assert.equal(Object.keys(manifest.items).length, 37);
  assert.equal(manifest.destroyStages, 10);

  for (const file of [
    'blocks_albedo.png', 'blocks_normal.png', 'blocks_pbr.png',
    'variants_albedo.png', 'variants_normal.png', 'variants_pbr.png',
    'items.png', 'destroy_stages.png',
    'catalog_blocks.png', 'catalog_blocks.json',
    'catalog_items.png', 'catalog_items.json',
  ]) {
    const stat = fs.statSync(path.join(ROOT, 'assets/mcb/core', file));
    assert.ok(stat.size > 1000, file + ' should be non-empty');
  }

  const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mcb/import_report.json'), 'utf8'));
  assert.ok(report.counts.copiedPng >= 4900);
  assert.ok(report.counts.convertedTgaToPng >= 3300);
  assert.equal(report.counts.incompatible, 1);

  const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mcb/asset_index.json'), 'utf8'));
  assert.ok(index.categories['textures/blocks'].length > 2500);
  assert.ok(index.categories['textures/items'].length > 1500);
});

test('Ultra 120 FPS config, 120 FPS preset, custom keybinds, biome tints, and settings schema are valid', () => {
  assert.equal(PRESET_NAMES[3], '120 FPS');
  assert.equal(matchPreset(sanitize(PRESETS[3])), 3);
  assert.equal(PRESETS[2].adaptiveRes, 1);
  assert.equal(PRESETS[2].reflectionRes, 0);
  const ultraCfg = resolve(sanitize(PRESETS[2]));
  assert.ok(ultraCfg.shadowRes >= 1024);
  assert.ok('zoom' in DEFAULT_KEYBINDS && 'pickBlock' in DEFAULT_KEYBINDS);
  assert.ok(Object.keys(BIOME_TINTS).includes('cherry') === false);
  assert.ok(Object.keys(BIOME_TINTS).includes('taiga'));
  for (const [k, [lo, hi]] of Object.entries(SETTING_LIMITS)) {
    assert.ok(DEFAULT_SETTINGS[k] >= lo && DEFAULT_SETTINGS[k] <= hi, `${k} out of range`);
  }
});

test('full crafting, smelting, building, storage, and mirrored tool recipes work accurately', () => {
  // Furnace
  const C = B.COBBLESTONE;
  assert.deepEqual(matchRecipe(g(3, [C, C, C, C, 0, C, C, C, C]), 3), { id: B.FURNACE, count: 1 });
  // Shears both orientations (mirror)
  assert.deepEqual(matchRecipe(g(2, [0, I.IRON_INGOT, I.IRON_INGOT, 0]), 2), { id: I.SHEARS, count: 1 });
  assert.deepEqual(matchRecipe(g(2, [I.IRON_INGOT, 0, 0, I.IRON_INGOT]), 2), { id: I.SHEARS, count: 1 });
  // Building & smelting
  assert.deepEqual(matchRecipe(g(2, [B.STONE, B.STONE, B.STONE, B.STONE]), 2), { id: B.STONE_BRICKS, count: 4 });
  assert.deepEqual(matchRecipe(g(2, [I.RAW_IRON, I.COAL]), 2), { id: I.IRON_INGOT, count: 2 });
  assert.deepEqual(matchRecipe(g(2, [I.RAW_GOLD, I.CHARCOAL]), 2), { id: I.GOLD_INGOT, count: 2 });
  assert.deepEqual(matchRecipe(g(2, [B.SAND, I.COAL]), 2), { id: B.GLASS, count: 2 });
  // Swords, Hoes (mirrored), Gold tools
  assert.deepEqual(matchRecipe(g(3, [I.DIAMOND, 0, 0, I.DIAMOND, 0, 0, I.STICK, 0, 0]), 3), { id: 127, count: 1 });
  assert.deepEqual(matchRecipe(g(3, [I.IRON_INGOT, I.IRON_INGOT, 0, I.STICK, 0, 0, I.STICK, 0, 0]), 3), { id: 130, count: 1 });
  assert.deepEqual(matchRecipe(g(3, [I.GOLD_INGOT, I.GOLD_INGOT, I.GOLD_INGOT, 0, I.STICK, 0, 0, I.STICK, 0]), 3), { id: 132, count: 1 });
  // 3x3 compression & 1->9 decompression
  const D = I.DIAMOND;
  assert.deepEqual(matchRecipe(g(3, [D, D, D, D, D, D, D, D, D]), 3), { id: B.DIAMOND_BLOCK, count: 1 });
  assert.deepEqual(matchRecipe(g(2, [B.DIAMOND_BLOCK]), 2), { id: I.DIAMOND, count: 9 });

  for (const r of RECIPES) {
    const rg = recipeGrid(r);
    const reqs = recipeInputs(r);
    assert.ok(rg.w >= 1 && rg.w <= 3 && rg.h >= 1 && rg.h <= 3);
    assert.ok(reqs.length >= 1);
  }
});

test('rightClickSlot, shiftClickSlot, takeAllOutput, and shears/gold/redstone drops work cleanly', () => {
  const arr = [makeStack(B.PLANKS, 5), null, null];
  let held = rightClickSlot(arr, 0, null);
  assert.equal(held.count, 3);
  assert.equal(arr[0].count, 2);
  held = rightClickSlot(arr, 1, held);
  assert.equal(arr[1].count, 1);
  assert.equal(held.count, 2);
  assert.equal(shiftClickSlot(arr, 0, arr.slice(2)), true);

  const dst = [null, null];
  const src = [makeStack(B.DIRT, 12)];
  assert.equal(shiftClickSlot(src, 0, dst), true);
  assert.equal(src[0], null);
  assert.equal(dst[0].count, 12);

  const inter = new Interaction();
  const grid = [makeStack(B.LOG, 3), null, null, null];
  const crafted = takeAllOutput(grid, 2, inter);
  assert.equal(crafted, 12);
  assert.equal(grid[0], null);
  assert.equal(inter.inv[0].id, B.PLANKS);
  assert.equal(inter.inv[0].count, 12);

  const inter2 = new Interaction();
  const w = { setBlock: () => true };
  inter2.inv[0] = makeStack(I.SHEARS, 1);
  inter2._break(w, { x: 0, y: 0, z: 0, id: B.LEAVES });
  assert.equal(inter2.inv[1].id, B.LEAVES);

  inter2.inv[0] = makeStack(116, 1); // iron pickaxe
  inter2._break(w, { x: 0, y: 0, z: 0, id: B.GOLD_ORE });
  inter2._break(w, { x: 0, y: 0, z: 0, id: B.REDSTONE_ORE });
  assert.equal(inter2.inv[2].id, I.RAW_GOLD);
  assert.equal(inter2.inv[3].id, I.REDSTONE);
  assert.equal(inter2.inv[3].count, 3);
});

test('pickBlock selects hotbar slots or swaps from main inventory / sets creative slot', () => {
  const inter = new Interaction();
  inter.inv[2] = { id: B.STONE, count: 10 };
  inter.inv[15] = { id: B.BRICKS, count: 8 };
  inter.inv[0] = { id: B.DIRT, count: 4 };

  assert.equal(inter.pickBlock(B.STONE), true);
  assert.equal(inter.selected, 2);

  inter.selected = 0;
  assert.equal(inter.pickBlock(B.BRICKS), true);
  assert.equal(inter.inv[0].id, B.BRICKS);
  assert.equal(inter.inv[15].id, B.DIRT);

  inter.setCreative(true);
  inter.selected = 1;
  assert.equal(inter.pickBlock(B.LUMEN), true);
  assert.equal(inter.pal[1].id, B.LUMEN);
  assert.equal(inter.pickBlock(B.BEDROCK), false);
});

test('player autoJump hops 1-block ledges when enabled and leaves bobPhase updated', () => {
  const stepWorld = {
    getBlock: (x, y) => (y < 10 ? B.STONE : (x >= 2 && y === 10 ? B.STONE : B.AIR)),
  };
  const p = new Player();
  p.teleport(0.5, 10.01, 0.5);
  p.yaw = -Math.PI / 2; // facing +X toward the 1-block step at x = 2

  for (let i = 0; i < 60; i++) {
    p.update(1 / 60, { moveX: 0, moveZ: 1, jump: false, sprint: false, crouch: false, autoJump: true }, stepWorld);
  }
  assert.ok(p.pos.y >= 10.9, 'autoJump should step onto y=11, got y=' + p.pos.y);
  assert.ok(p.pos.x > 2.0, 'player should move past the step, got x=' + p.pos.x);
  assert.ok(p.bobPhase > 0 && PLAYER.walkSpeed > 0);
});
