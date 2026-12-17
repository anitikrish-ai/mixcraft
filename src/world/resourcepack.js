// MCB Vanilla Resource Pack runtime loader, variant switcher, icon renderer & lazy asset cache.
// Preserves pixel-art fidelity (nearest-neighbor sprites, alpha-edge dilation for mipmaps) while falling
// back cleanly to procedural textures when offline or when packMode === 'procedural'.

import { TILE_SIZE, TILE_NAMES, generateTileSet } from './textures.js';
import { B, BLOCK_DEFS } from './blocks.js';

export const BIOME_TINTS = {
  plains: [1.0, 1.0, 1.0],
  forest: [0.85, 1.02, 0.78],
  taiga: [0.74, 0.94, 0.88],
  savanna: [1.26, 1.06, 0.72],
  swamp: [0.76, 0.82, 0.60],
};

const BASE_PATH = 'assets/mcb';

function tileBufferToCanvas(rgba, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Prevents dark mipmap fringes on cutout tiles (e.g. leaves) by copying nearest opaque pixel RGB into transparent pixels. */
function dilateTransparentRgb(rgba, w, h) {
  const out = new Uint8Array(rgba);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (out[i + 3] >= 128) continue;
      let r = 0; let g = 0; let b = 0; let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = (x + dx + w) % w;
          const ny = (y + dy + h) % h;
          const ni = (ny * w + nx) * 4;
          if (rgba[ni + 3] >= 128) {
            r += rgba[ni];
            g += rgba[ni + 1];
            b += rgba[ni + 2];
            n++;
          }
        }
      }
      if (n > 0) {
        out[i] = Math.round(r / n);
        out[i + 1] = Math.round(g / n);
        out[i + 2] = Math.round(b / n);
      } else {
        out[i] = 36; out[i + 1] = 88; out[i + 2] = 32;
      }
    }
  }
  return out;
}

function applyBiomeTint(tile, factor, isGrassSide = false) {
  if (factor[0] === 1 && factor[1] === 1 && factor[2] === 1) return tile;
  const out = new Uint8Array(tile);
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i]; const g = out[i + 1]; const b = out[i + 2];
    if (isGrassSide && !(g > r * 1.04 && g > b * 1.12)) continue;
    out[i] = clamp(r * factor[0]);
    out[i + 1] = clamp(g * factor[1]);
    out[i + 2] = clamp(b * factor[2]);
  }
  return out;
}

async function fetchImageData(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => createImageBitmap(blob));
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bmp, 0, 0);
  if (bmp.close) bmp.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function sliceVerticalStrip(imgData, count, size = TILE_SIZE) {
  const frames = [];
  const rowBytes = size * 4;
  for (let f = 0; f < count; f++) {
    const out = new Uint8Array(size * size * 4);
    const yOff = f * size;
    for (let y = 0; y < size; y++) {
      const srcStart = (yOff + y) * imgData.width * 4;
      out.set(imgData.data.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
    }
    frames.push(out);
  }
  return frames;
}

export class ResourcePackManager {
  constructor() {
    this.ready = false;
    this.loading = false;
    this.error = null;
    this.manifest = null;
    this.blocks = null; // { albedo, normal, pbr }
    this.variants = null; // { albedo, normal, pbr }
    this.items = null; // Uint8Array[] (17 frames)
    this.destroyCanvases = null; // HTMLCanvasElement[] (10 frames)
    this.iconCache = new Map();
    this.activeStyleKey = '';
    this.assetIndex = null;
    this.importReport = null;
    this.catalogs = { blocks: null, items: null };
    this.assetCache = new Map(); // relPath -> dataUrl/url
    this.maxAssetCache = 128;
  }

  async loadCore() {
    if (this.ready) return true;
    if (this.loading) return this._corePromise;
    this.loading = true;
    this._corePromise = (async () => {
      try {
        const manRes = await fetch(`${BASE_PATH}/core/core_manifest.json`);
        if (!manRes.ok) throw new Error('Missing core_manifest.json');
        this.manifest = await manRes.json();

        const numTiles = this.manifest.tiles.length;
        const numVars = Object.keys(this.manifest.variants).length;
        const numItems = Object.keys(this.manifest.items).length;
        const numDestroy = this.manifest.destroyStages || 10;

        const [
          bAlb, bNrm, bPbr,
          vAlb, vNrm, vPbr,
          itmImg, dstImg,
        ] = await Promise.all([
          fetchImageData(`${BASE_PATH}/core/blocks_albedo.png`),
          fetchImageData(`${BASE_PATH}/core/blocks_normal.png`),
          fetchImageData(`${BASE_PATH}/core/blocks_pbr.png`),
          fetchImageData(`${BASE_PATH}/core/variants_albedo.png`),
          fetchImageData(`${BASE_PATH}/core/variants_normal.png`),
          fetchImageData(`${BASE_PATH}/core/variants_pbr.png`),
          fetchImageData(`${BASE_PATH}/core/items.png`),
          fetchImageData(`${BASE_PATH}/core/destroy_stages.png`),
        ]);

        const leavesIdx = TILE_NAMES.indexOf('leaves');
        const bAlbedo = sliceVerticalStrip(bAlb, numTiles);
        if (leavesIdx >= 0) bAlbedo[leavesIdx] = dilateTransparentRgb(bAlbedo[leavesIdx], TILE_SIZE, TILE_SIZE);

        const vAlbedo = sliceVerticalStrip(vAlb, numVars);
        for (const [k, info] of Object.entries(this.manifest.variants)) {
          if (k.startsWith('leaves_')) vAlbedo[info.index] = dilateTransparentRgb(vAlbedo[info.index], TILE_SIZE, TILE_SIZE);
        }

        this.blocks = {
          albedo: bAlbedo,
          normal: sliceVerticalStrip(bNrm, numTiles),
          pbr: sliceVerticalStrip(bPbr, numTiles),
        };
        this.variants = {
          albedo: vAlbedo,
          normal: sliceVerticalStrip(vNrm, numVars),
          pbr: sliceVerticalStrip(vPbr, numVars),
        };
        this.items = sliceVerticalStrip(itmImg, numItems);

        const dstFrames = sliceVerticalStrip(dstImg, numDestroy);
        this.destroyCanvases = dstFrames.map((f) => tileBufferToCanvas(f, TILE_SIZE, TILE_SIZE));

        this.ready = true;
        this.error = null;
        return true;
      } catch (e) {
        this.error = String(e && e.message ? e.message : e);
        this.ready = false;
        return false;
      } finally {
        this.loading = false;
      }
    })();
    return this._corePromise;
  }

  /** Builds the active 26-tile { albedo, normal, pbr } set combining base Vanilla tiles + chosen style variants & biome tint. */
  getTileSet(opts = {}) {
    const mode = opts.packMode || 'mcb';
    if (mode !== 'mcb' || !this.ready || !this.blocks) {
      return generateTileSet();
    }

    const albedo = this.blocks.albedo.slice();
    const normal = this.blocks.normal.slice();
    const pbr = this.blocks.pbr.slice();
    const vars = this.manifest.variants;

    const swap = (targetName, variantName) => {
      const v = vars[variantName];
      const ti = TILE_NAMES.indexOf(targetName);
      if (!v || ti < 0) return;
      albedo[ti] = this.variants.albedo[v.index];
      normal[ti] = this.variants.normal[v.index];
      pbr[ti] = this.variants.pbr[v.index];
    };

    const wood = opts.woodStyle || 'oak';
    if (wood === 'spruce' || wood === 'birch' || wood === 'cherry') {
      swap('log_side', `log_${wood}`);
      swap('log_top', `log_${wood}_top`);
      swap('planks', `planks_${wood}`);
      swap('leaves', `leaves_${wood}`);
    }

    const lumen = opts.lumenStyle || 'glowstone';
    if (lumen === 'sea_lantern' || lumen === 'redstone_lamp') {
      swap('lumen', lumen);
    }

    const stone = opts.stoneStyle || 'classic';
    if (stone === 'mossy_bricks') {
      swap('cobblestone', 'cobble_mossy');
      swap('bricks', 'stonebrick');
    }

    const tint = BIOME_TINTS[opts.biomeTint || 'plains'] || BIOME_TINTS.plains;
    const iTop = TILE_NAMES.indexOf('grass_top');
    const iSide = TILE_NAMES.indexOf('grass_side');
    const iLeaf = TILE_NAMES.indexOf('leaves');
    if (iTop >= 0) albedo[iTop] = applyBiomeTint(albedo[iTop], tint, false);
    if (iSide >= 0) albedo[iSide] = applyBiomeTint(albedo[iSide], tint, true);
    if (iLeaf >= 0 && wood !== 'cherry') albedo[iLeaf] = applyBiomeTint(albedo[iLeaf], tint, false);

    return { albedo, normal, pbr };
  }

  /** Renders & caches crisp pixel-art data URL icons for hotbar/inventory/crafting slots. */
  buildIcons(opts = {}) {
    if (typeof document === 'undefined') return;
    const key = [opts.packMode || 'mcb', opts.woodStyle || 'oak', opts.lumenStyle || 'glowstone', opts.stoneStyle || 'classic', opts.biomeTint || 'plains'].join(':');
    if (this.activeStyleKey === key && this.iconCache.size > 0) return;
    this.activeStyleKey = key;
    this.iconCache.clear();

    const set = this.getTileSet(opts);

    // 1) Item sprites (IDs 100..121) from MCB items.png
    if (this.ready && this.manifest && this.items) {
      for (const [idStr, info] of Object.entries(this.manifest.items)) {
        const id = Number(idStr);
        const frame = this.items[info.idx];
        if (!frame) continue;
        const c = tileBufferToCanvas(frame, TILE_SIZE, TILE_SIZE);
        this.iconCache.set(id, c.toDataURL('image/png'));
      }
    }

    // 2) Block icons (IDs 1..31): miniature isometric/textured cube previews from the active tileset
    const tileCanvases = set.albedo.map((t) => tileBufferToCanvas(t, TILE_SIZE, TILE_SIZE));
    for (const def of BLOCK_DEFS) {
      if (!def || def.id === B.AIR) continue;
      const topC = tileCanvases[TILE_NAMES.indexOf(def.tiles.top)];
      const sideC = tileCanvases[TILE_NAMES.indexOf(def.tiles.side)];
      const frontC = tileCanvases[TILE_NAMES.indexOf(def.tiles.front || def.tiles.side)] || sideC;
      if (!topC || !sideC) continue;
      const c = document.createElement('canvas');
      c.width = 32;
      c.height = 32;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;

      // Top diamond
      ctx.save();
      ctx.translate(16, 2);
      ctx.transform(0.43, 0.22, -0.43, 0.22, 0, 0);
      ctx.drawImage(topC, 0, 0);
      ctx.restore();

      // Left face (side)
      ctx.save();
      ctx.translate(2.24, 9.04);
      ctx.transform(0.43, 0.22, 0, 0.48, 0, 0);
      ctx.drawImage(sideC, 0, 0);
      if (def.opaque !== false) {
        ctx.fillStyle = 'rgba(0,0,0,0.12)';
        ctx.fillRect(0, 0, 32, 32);
      }
      ctx.restore();

      // Right face (front)
      ctx.save();
      ctx.translate(16, 16.08);
      ctx.transform(0.43, -0.22, 0, 0.48, 0, 0);
      ctx.drawImage(frontC, 0, 0);
      if (def.opaque !== false) {
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fillRect(0, 0, 32, 32);
      }
      ctx.restore();

      this.iconCache.set(def.id, c.toDataURL('image/png'));
    }
  }

  getIconUrl(id) {
    return this.iconCache.get(id) || null;
  }

  getDestroyStage(stage0to9) {
    if (!this.destroyCanvases) return null;
    const idx = Math.max(0, Math.min(this.destroyCanvases.length - 1, stage0to9 | 0));
    return this.destroyCanvases[idx] || null;
  }

  /** Lazy-loads the complete MCB asset index + import report + catalog metadata for the Resource Pack Inspector. */
  async loadCatalog() {
    if (!this.importReport) {
      const r = await fetch(`${BASE_PATH}/import_report.json`);
      if (r.ok) this.importReport = await r.json();
    }
    if (!this.assetIndex) {
      const r = await fetch(`${BASE_PATH}/asset_index.json`);
      if (r.ok) this.assetIndex = await r.json();
    }
    return { report: this.importReport, index: this.assetIndex };
  }

  /** Lazy-loads the packed catalog sprite sheet ('blocks' or 'items') so 4,400+ sprites slice locally with zero extra HTTP requests. */
  async ensureCatalogSheet(kind) {
    if (this.catalogs[kind] && this.catalogs[kind].canvas) return this.catalogs[kind];
    const jsonName = kind === 'blocks' ? 'core/catalog_blocks.json' : 'core/catalog_items.json';
    const r = await fetch(`${BASE_PATH}/${jsonName}`);
    if (!r.ok) return null;
    const meta = await r.json();
    const imgRes = await fetch(`${BASE_PATH}/${meta.sheet}`);
    if (!imgRes.ok) return null;
    const blob = await imgRes.blob();
    const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => createImageBitmap(blob));
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    this.catalogs[kind] = { meta, canvas };
    return this.catalogs[kind];
  }

  _sliceCatalogSprite(kind, relPath) {
    const cat = this.catalogs[kind];
    if (!cat || !cat.meta || !cat.meta.entries) return null;
    const idx = cat.meta.entries[relPath];
    if (idx === undefined) return null;
    const cs = cat.meta.cellSize || 16;
    const cols = cat.meta.cols || 48;
    const sx = (idx % cols) * cs;
    const sy = Math.floor(idx / cols) * cs;
    const c = document.createElement('canvas');
    c.width = cs;
    c.height = cs;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(cat.canvas, sx, sy, cs, cs, 0, 0, cs, cs);
    return c.toDataURL('image/png');
  }

  /** Bounded LRU lazy loader for previewing any asset from the complete MCB Vanilla pack (packed catalogs or loose files). */
  getAssetUrl(relPath) {
    if (!relPath) return '';
    if (this.assetCache.has(relPath)) {
      const v = this.assetCache.get(relPath);
      this.assetCache.delete(relPath);
      this.assetCache.set(relPath, v);
      return v;
    }
    const clean = relPath.replace(/^\/+/, '');
    let url = null;
    if (clean.startsWith('textures/blocks/')) url = this._sliceCatalogSprite('blocks', clean);
    else if (clean.startsWith('textures/items/')) url = this._sliceCatalogSprite('items', clean);
    if (!url) url = `${BASE_PATH}/${clean}`;
    if (this.assetCache.size >= this.maxAssetCache) {
      const oldest = this.assetCache.keys().next().value;
      this.assetCache.delete(oldest);
    }
    this.assetCache.set(relPath, url);
    return url;
  }
}

export const resourcePack = new ResourcePackManager();
