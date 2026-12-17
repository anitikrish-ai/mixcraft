// Imports and converts the complete MCBVanillaResourcePack repository into /assets/mcb/
// and builds GPU-optimized core sheets + compact catalog atlases in /assets/mcb/core/.
// Usage: node tools/import-mcb-pack.mjs [sourceDir]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { encodePNG } from './png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(process.argv[2] || '/tmp/mcb-pack');
const DST = path.join(ROOT, 'assets', 'mcb');

if (!fs.existsSync(SRC)) {
  console.error('Source repository not found at:', SRC);
  process.exit(1);
}

// ---------- Decoders: PNG, TGA, HDR ----------

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePNG(buf) {
  if (buf.length < 8 || buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) {
    throw new Error('Not a PNG file');
  }
  let pos = 8;
  let width = 0; let height = 0; let bitDepth = 8; let colorType = 6; let interlace = 0;
  const idatChunks = [];
  let plte = null;
  let trns = null;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (interlace !== 0) throw new Error('Interlaced PNG unsupported');
  if (bitDepth !== 8 && bitDepth !== 16 && !(colorType === 3 && (bitDepth === 1 || bitDepth === 2 || bitDepth === 4))) {
    throw new Error(`Unsupported PNG bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = bitDepth < 8 ? 1 : chans * bytesPerSample;
  const stride = bitDepth < 8 ? Math.ceil((width * bitDepth) / 8) : width * bpp;
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const ft = raw[rowStart];
    const rOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + 1 + x];
      const a = x >= bpp ? recon[rOff + x - bpp] : 0;
      const b = y > 0 ? recon[rOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rOff - stride + x - bpp] : 0;
      let out = val;
      if (ft === 1) out = (val + a) & 0xff;
      else if (ft === 2) out = (val + b) & 0xff;
      else if (ft === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (ft === 4) out = (val + paeth(a, b, c)) & 0xff;
      recon[rOff + x] = out;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 6) {
        const s = (y * width + x) * 4 * bytesPerSample;
        rgba[o] = recon[s];
        rgba[o + 1] = recon[s + bytesPerSample];
        rgba[o + 2] = recon[s + 2 * bytesPerSample];
        rgba[o + 3] = recon[s + 3 * bytesPerSample];
      } else if (colorType === 2) {
        const s = (y * width + x) * 3 * bytesPerSample;
        rgba[o] = recon[s];
        rgba[o + 1] = recon[s + bytesPerSample];
        rgba[o + 2] = recon[s + 2 * bytesPerSample];
        rgba[o + 3] = 255;
      } else if (colorType === 0) {
        const s = (y * width + x) * bytesPerSample;
        const v = recon[s];
        rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
      } else if (colorType === 4) {
        const s = (y * width + x) * 2 * bytesPerSample;
        const v = recon[s];
        rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = recon[s + bytesPerSample];
      } else if (colorType === 3) {
        let idx = 0;
        if (bitDepth === 8) idx = recon[y * stride + x];
        else {
          const ppb = 8 / bitDepth;
          const b = recon[y * stride + Math.floor(x / ppb)];
          const shift = (ppb - 1 - (x % ppb)) * bitDepth;
          idx = (b >> shift) & ((1 << bitDepth) - 1);
        }
        rgba[o] = plte ? plte[idx * 3] : 0;
        rgba[o + 1] = plte ? plte[idx * 3 + 1] : 0;
        rgba[o + 2] = plte ? plte[idx * 3 + 2] : 0;
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { width, height, rgba };
}

function decodeTGA(buf) {
  if (buf.length < 18) throw new Error('Truncated TGA');
  const idLen = buf[0];
  const cmapType = buf[1];
  const imgType = buf[2];
  const cmapStart = buf.readUInt16LE(3);
  const cmapLen = buf.readUInt16LE(5);
  const cmapBpp = buf[7];
  const width = buf.readUInt16LE(12);
  const height = buf.readUInt16LE(14);
  const bpp = buf[16];
  const desc = buf[17];
  const topOrigin = (desc & 0x20) !== 0;
  const rightOrigin = (desc & 0x10) !== 0;
  let pos = 18 + idLen;
  let cmap = null;
  const cmapStep = Math.ceil(cmapBpp / 8);
  if (cmapType === 1) {
    cmap = buf.subarray(pos, pos + cmapLen * cmapStep);
    pos += cmapLen * cmapStep;
  }
  const rgba = new Uint8Array(width * height * 4);
  const step = bpp >> 3;
  const readPixel = (pOff, outOff) => {
    if (imgType === 1 || imgType === 9) {
      const idx = buf[pOff] - cmapStart;
      const co = idx * cmapStep;
      rgba[outOff] = cmap[co + 2];
      rgba[outOff + 1] = cmap[co + 1];
      rgba[outOff + 2] = cmap[co];
      rgba[outOff + 3] = cmapStep === 4 ? cmap[co + 3] : 255;
    } else if (imgType === 3 || imgType === 11) {
      const v = buf[pOff];
      rgba[outOff] = v; rgba[outOff + 1] = v; rgba[outOff + 2] = v;
      rgba[outOff + 3] = step === 2 ? buf[pOff + 1] : 255;
    } else {
      rgba[outOff] = buf[pOff + 2];
      rgba[outOff + 1] = buf[pOff + 1];
      rgba[outOff + 2] = buf[pOff];
      rgba[outOff + 3] = step === 4 ? buf[pOff + 3] : 255;
    }
  };

  if (imgType === 1 || imgType === 2 || imgType === 3) {
    for (let i = 0; i < width * height; i++) {
      readPixel(pos + i * step, i * 4);
    }
  } else if (imgType === 9 || imgType === 10 || imgType === 11) {
    let px = 0;
    const total = width * height;
    while (px < total && pos < buf.length) {
      const hdr = buf[pos++];
      const count = (hdr & 0x7f) + 1;
      if (hdr & 0x80) {
        for (let k = 0; k < count && px < total; k++, px++) readPixel(pos, px * 4);
        pos += step;
      } else {
        for (let k = 0; k < count && px < total; k++, px++) {
          readPixel(pos, px * 4);
          pos += step;
        }
      }
    }
  } else {
    throw new Error(`Unsupported TGA type=${imgType} bpp=${bpp}`);
  }

  if (!topOrigin || rightOrigin) {
    const out = new Uint8Array(rgba.length);
    for (let y = 0; y < height; y++) {
      const sy = topOrigin ? y : height - 1 - y;
      for (let x = 0; x < width; x++) {
        const sx = rightOrigin ? width - 1 - x : x;
        const s = (sy * width + sx) * 4;
        const d = (y * width + x) * 4;
        out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3];
      }
    }
    return { width, height, rgba: out };
  }
  return { width, height, rgba };
}

function decodeHDR(buf) {
  let pos = 0;
  const readLine = () => {
    const start = pos;
    while (pos < buf.length && buf[pos] !== 10) pos++;
    const line = buf.toString('ascii', start, pos).replace(/\r$/, '');
    if (pos < buf.length && buf[pos] === 10) pos++;
    return line;
  };
  let line = readLine();
  if (!line.startsWith('#?')) throw new Error('Invalid HDR header');
  while (pos < buf.length) {
    line = readLine();
    if (line === '') break;
  }
  const res = readLine();
  const m = /-Y\s+(\d+)\s+\+X\s+(\d+)/.exec(res);
  if (!m) throw new Error('Unsupported HDR resolution line: ' + res);
  const height = Number(m[1]);
  const width = Number(m[2]);
  const rgba = new Uint8Array(width * height * 4);
  const scanline = new Uint8Array(width * 4);
  for (let y = 0; y < height; y++) {
    const b0 = buf[pos++]; const b1 = buf[pos++]; const b2 = buf[pos++]; const b3 = buf[pos++];
    if (b0 === 2 && b1 === 2 && ((b2 << 8) | b3) === width) {
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          const code = buf[pos++];
          if (code > 128) {
            const count = code - 128;
            const val = buf[pos++];
            for (let k = 0; k < count && x < width; k++, x++) scanline[x * 4 + ch] = val;
          } else {
            const count = code;
            for (let k = 0; k < count && x < width; k++, x++) scanline[x * 4 + ch] = buf[pos++];
          }
        }
      }
    } else {
      scanline[0] = b0; scanline[1] = b1; scanline[2] = b2; scanline[3] = b3;
      buf.copy(scanline, 4, pos, pos + (width - 1) * 4);
      pos += (width - 1) * 4;
    }
    for (let x = 0; x < width; x++) {
      const r = scanline[x * 4]; const g = scanline[x * 4 + 1]; const b = scanline[x * 4 + 2]; const e = scanline[x * 4 + 3];
      const o = (y * width + x) * 4;
      if (e === 0) {
        rgba[o] = 0; rgba[o + 1] = 0; rgba[o + 2] = 0; rgba[o + 3] = 255;
      } else {
        const f = Math.pow(2, e - 128 - 8);
        const rr = r * f; const gg = g * f; const bb = b * f;
        const tm = (v) => Math.min(255, Math.max(0, Math.round(Math.pow(v / (1 + v), 1 / 2.2) * 255)));
        rgba[o] = tm(rr); rgba[o + 1] = tm(gg); rgba[o + 2] = tm(bb); rgba[o + 3] = 255;
      }
    }
  }
  return { width, height, rgba };
}

// ---------- Helpers ----------

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

function cleanJsonc(text) {
  const s = text.replace(/^\uFEFF/, '');
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') { inStr = true; out += ch; }
      else if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; }
      else if (ch === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; }
      else out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

// Remove loose texture folders from prior imports so total repo file count stays compact
// while keeping textures/environment & textures/colormap on disk and blocks/items in packed atlases.
for (const sub of ['textures/blocks', 'textures/items', 'textures/gui', 'textures/ui', 'textures/persona_thumbnails', 'textures/particles']) {
  const p = path.join(DST, sub);
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

const report = {
  sourceRepo: 'https://github.com/YozakuraStudios/MCBVanillaResourcePack.git',
  generatedAt: new Date().toISOString(),
  counts: {
    copiedPng: 0,
    copiedJpg: 0,
    convertedTgaToPng: 0,
    convertedHdrToPng: 0,
    copiedJson: 0,
    skippedNonVisual: 0,
    incompatible: 0,
  },
  categories: {},
  incompatibleFiles: [],
  skippedSummary: {},
};

const assetIndex = {
  packName: 'MCBVanillaResourcePack',
  categories: {},
  catalogs: {},
  textureSets: {},
  flipbooks: [],
  terrainTextures: {},
  itemTextures: {},
  blocksJson: {},
};

function addCat(cat, relPath) {
  if (!assetIndex.categories[cat]) assetIndex.categories[cat] = [];
  assetIndex.categories[cat].push(relPath);
  report.categories[cat] = (report.categories[cat] || 0) + 1;
}

const VISUAL_TOP_DIRS = new Set([
  'textures', 'atmospherics', 'biomes', 'color_grading', 'entity', 'fogs',
  'lighting', 'models', 'particles', 'render_controllers', 'animations',
  'animation_controllers', 'attachables', 'ui', 'water',
]);
const ROOT_FILES = new Set([
  'manifest.json', 'blocks.json', 'biomes_client.json', 'splashes.json',
  'pack_icon.png', 'bug_pack_icon.png', 'README.md',
]);

ensureDir(DST);

const packedBlockImages = [];
const packedItemImages = [];

function shouldWriteLooseFile(rel) {
  if (!rel.startsWith('textures/')) return true;
  if (rel.startsWith('textures/environment/')) return true;
  if (rel.startsWith('textures/colormap/')) return true;
  if (!rel.slice('textures/'.length).includes('/')) return true; // textures/*.json, textures/*.png
  return false;
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (ent.name === '.git' || ent.name === '.github' || ent.name === '.gitignore') continue;
    const full = path.join(dir, ent.name);
    const rel = path.relative(SRC, full).split(path.sep).join('/');
    if (ent.isDirectory()) {
      const top = rel.split('/')[0];
      if (!VISUAL_TOP_DIRS.has(top)) {
        const countFiles = (d) => {
          for (const e2 of fs.readdirSync(d, { withFileTypes: true })) {
            if (e2.isDirectory()) countFiles(path.join(d, e2.name));
            else {
              report.counts.skippedNonVisual++;
              report.skippedSummary[top] = (report.skippedSummary[top] || 0) + 1;
            }
          }
        };
        countFiles(full);
        continue;
      }
      walk(full);
      continue;
    }
    const top = rel.split('/')[0];
    if (top === rel && !ROOT_FILES.has(rel)) {
      report.counts.skippedNonVisual++;
      report.skippedSummary.root = (report.skippedSummary.root || 0) + 1;
      continue;
    }

    const ext = path.extname(ent.name).toLowerCase();
    const parts = rel.split('/');
    const cat = parts[0] === 'textures' ? (parts.length > 2 ? `textures/${parts[1]}` : 'textures/root') : (parts.length > 1 ? parts[0] : 'root');
    const writeLoose = shouldWriteLooseFile(rel);

    if (ext === '.png' || ext === '.jpg' || ext === '.md') {
      if (writeLoose) {
        const outPath = path.join(DST, rel);
        ensureDir(path.dirname(outPath));
        fs.copyFileSync(full, outPath);
      }
      if (ext === '.png') {
        report.counts.copiedPng++;
        if (rel.startsWith('textures/blocks/')) packedBlockImages.push({ rel, full, type: 'png' });
        else if (rel.startsWith('textures/items/')) packedItemImages.push({ rel, full, type: 'png' });
      } else if (ext === '.jpg') {
        report.counts.copiedJpg++;
      }
      if (writeLoose || rel.startsWith('textures/blocks/') || rel.startsWith('textures/items/')) {
        addCat(cat, rel);
      }
    } else if (ext === '.json') {
      const raw = fs.readFileSync(full, 'utf8');
      if (rel.endsWith('.texture_set.json')) {
        try {
          const parsed = JSON.parse(cleanJsonc(raw));
          const ts = parsed['minecraft:texture_set'];
          if (ts) {
            const key = rel.slice(0, -'.texture_set.json'.length);
            assetIndex.textureSets[key] = ts;
          }
        } catch (_) { /* ignore */ }
      }
      if (writeLoose) {
        const outPath = path.join(DST, rel);
        ensureDir(path.dirname(outPath));
        fs.writeFileSync(outPath, raw);
        addCat(cat, rel);
      }
      report.counts.copiedJson++;
    } else if (ext === '.tga') {
      const pngRel = rel.slice(0, -4) + '.png';
      try {
        const decoded = decodeTGA(fs.readFileSync(full));
        if (writeLoose) {
          const outPath = path.join(DST, pngRel);
          ensureDir(path.dirname(outPath));
          fs.writeFileSync(outPath, encodePNG(decoded.width, decoded.height, decoded.rgba));
          addCat(cat, pngRel);
        } else if (rel.startsWith('textures/blocks/')) {
          packedBlockImages.push({ rel: pngRel, full, type: 'tga', decoded });
          addCat(cat, pngRel);
        } else if (rel.startsWith('textures/items/')) {
          packedItemImages.push({ rel: pngRel, full, type: 'tga', decoded });
          addCat(cat, pngRel);
        }
        report.counts.convertedTgaToPng++;
      } catch (e) {
        report.counts.incompatible++;
        report.incompatibleFiles.push({ file: rel, reason: String(e.message || e) });
      }
    } else if (ext === '.hdr') {
      const pngRel = rel.slice(0, -4) + '.png';
      try {
        const { width, height, rgba } = decodeHDR(fs.readFileSync(full));
        if (writeLoose) {
          const outPath = path.join(DST, pngRel);
          ensureDir(path.dirname(outPath));
          fs.writeFileSync(outPath, encodePNG(width, height, rgba));
          addCat(cat, pngRel);
        }
        report.counts.convertedHdrToPng++;
      } catch (e) {
        report.counts.incompatible++;
        report.incompatibleFiles.push({ file: rel, reason: String(e.message || e) });
      }
    } else {
      report.counts.incompatible++;
      report.incompatibleFiles.push({ file: rel, reason: `Unsupported editor/binary asset extension (${ext})` });
    }
  }
}

console.log('Importing MCBVanillaResourcePack from', SRC, 'to', DST, '...');
walk(SRC);

try {
  const tt = JSON.parse(cleanJsonc(fs.readFileSync(path.join(SRC, 'textures/terrain_texture.json'), 'utf8')));
  assetIndex.terrainTextures = tt.texture_data || {};
} catch (e) { console.warn('terrain_texture.json parse warning:', e.message); }
try {
  const it = JSON.parse(cleanJsonc(fs.readFileSync(path.join(SRC, 'textures/item_texture.json'), 'utf8')));
  assetIndex.itemTextures = it.texture_data || {};
} catch (e) { console.warn('item_texture.json parse warning:', e.message); }
try {
  assetIndex.flipbooks = JSON.parse(cleanJsonc(fs.readFileSync(path.join(SRC, 'textures/flipbook_textures.json'), 'utf8')));
} catch (e) { console.warn('flipbook_textures.json parse warning:', e.message); }
try {
  const bj = JSON.parse(cleanJsonc(fs.readFileSync(path.join(SRC, 'blocks.json'), 'utf8')));
  assetIndex.blocksJson = bj;
} catch (e) { console.warn('blocks.json parse warning:', e.message); }

// ---------- Build Core Runtime Bundle (/assets/mcb/core/) ----------

const CORE = path.join(DST, 'core');
ensureDir(CORE);

function loadSourceRGBA(relNoExt) {
  const pngPath = path.join(SRC, relNoExt + '.png');
  if (fs.existsSync(pngPath)) return decodePNG(fs.readFileSync(pngPath));
  const tgaPath = path.join(SRC, relNoExt + '.tga');
  if (fs.existsSync(tgaPath)) return decodeTGA(fs.readFileSync(tgaPath));
  return null;
}

function cropFrame(img, frameIdx = 0) {
  if (!img) return null;
  const size = img.width;
  if (img.height <= size) return img;
  const out = new Uint8Array(size * size * 4);
  const offset = frameIdx * size * size * 4;
  out.set(img.rgba.subarray(offset, offset + size * size * 4));
  return { width: size, height: size, rgba: out };
}

function scaleNearest(img, targetSize) {
  const out = new Uint8Array(targetSize * targetSize * 4);
  for (let y = 0; y < targetSize; y++) {
    const sy = Math.floor((y * img.height) / targetSize);
    for (let x = 0; x < targetSize; x++) {
      const sx = Math.floor((x * img.width) / targetSize);
      const s = (sy * img.width + sx) * 4;
      const d = (y * targetSize + x) * 4;
      out[d] = img.rgba[s]; out[d + 1] = img.rgba[s + 1]; out[d + 2] = img.rgba[s + 2]; out[d + 3] = img.rgba[s + 3];
    }
  }
  return out;
}

function dilateTransparentRGB(rgba, size) {
  const out = new Uint8Array(rgba);
  for (let pass = 0; pass < 2; pass++) {
    const src = out.slice();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        if (src[i + 3] > 16) continue;
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = (x + dx + size) % size;
            const ny = (y + dy + size) % size;
            const ni = (ny * size + nx) * 4;
            if (src[ni + 3] > 16) { r += src[ni]; g += src[ni + 1]; b += src[ni + 2]; n++; }
          }
        }
        if (n > 0) { out[i] = (r / n) | 0; out[i + 1] = (g / n) | 0; out[i + 2] = (b / n) | 0; }
      }
    }
  }
  return out;
}

function scaleBilinearHeight(srcH, sw, sh, dstSize) {
  if (sw === dstSize && sh === dstSize) return srcH;
  const out = new Float32Array(dstSize * dstSize);
  const at = (x, y) => srcH[(((y % sh) + sh) % sh) * sw + (((x % sw) + sw) % sw)];
  for (let y = 0; y < dstSize; y++) {
    const fy = (y + 0.5) * (sh / dstSize) - 0.5;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    for (let x = 0; x < dstSize; x++) {
      const fx = (x + 0.5) * (sw / dstSize) - 0.5;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const a = at(x0, y0);
      const b = at(x0 + 1, y0);
      const c = at(x0, y0 + 1);
      const d = at(x0 + 1, y0 + 1);
      out[y * dstSize + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return out;
}

function buildNormalFromNative(nativeImg, targetRgba, TILE, normalStrength = 2.0) {
  // Compute height at native sprite resolution, smoothly bilinear-upsample height to 32x32,
  // then run Sobel gradient so 16x16 tiles have crisp nearest-neighbor albedo WITHOUT 2x2 staircase POM ridges!
  const sw = nativeImg.width;
  const sh = nativeImg.height;
  const hNative = new Float32Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    const o = i * 4;
    const lum = (0.299 * nativeImg.rgba[o] + 0.587 * nativeImg.rgba[o + 1] + 0.114 * nativeImg.rgba[o + 2]) / 255;
    hNative[i] = nativeImg.rgba[o + 3] < 16 ? 0.05 : 0.25 + lum * 0.7;
  }
  const h = scaleBilinearHeight(hNative, sw, sh, TILE);
  // Subtle blend with final tinted height where grass/dirt masks exist
  for (let i = 0; i < TILE * TILE; i++) {
    const o = i * 4;
    if (targetRgba[o + 3] < 16) h[i] = 0.05;
  }

  const normal = new Uint8Array(TILE * TILE * 4);
  const at = (x, y) => h[(((y % TILE) + TILE) % TILE) * TILE + (((x % TILE) + TILE) % TILE)];
  const byte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const i = y * TILE + x;
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let nx = -dx * normalStrength * 0.25;
      let ny = -dy * normalStrength * 0.25;
      const m = Math.hypot(nx, ny, 1);
      nx /= m; ny /= m;
      let avg = 0;
      for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) avg += at(x + k, y + j);
      avg /= 25;
      const cav = Math.max(0, Math.min(1, 1 - Math.max(0, avg - h[i]) * 2.8));
      const o = i * 4;
      normal[o] = byte(nx * 127.5 + 127.5);
      normal[o + 1] = byte(ny * 127.5 + 127.5);
      normal[o + 2] = byte(Math.max(0, Math.min(1, h[i])) * 255);
      normal[o + 3] = byte(cav * 255);
    }
  }
  return normal;
}

function buildPbrFromMers(mersRel, size, albedo, spec) {
  const rule = spec.pbrRule || 'dielectric';
  const fb = spec.pbrFallback || { rough: 215, metal: 0, emis: 0, sss: 0 };
  const img = loadSourceRGBA(mersRel);
  const out = new Uint8Array(size * size * 4);
  const scaled = img ? scaleNearest(cropFrame(img, 0), size) : null;

  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    let rough = scaled ? scaled[o + 2] : fb.rough;
    let metal = scaled ? scaled[o] : fb.metal;
    let emis = scaled ? scaled[o + 1] : fb.emis;
    let sss = scaled ? scaled[o + 3] : fb.sss;

    if (rule === 'glass') {
      rough = 10; metal = 0; emis = 0; sss = 0;
    } else if (rule === 'water') {
      rough = 8; metal = 0; emis = 0; sss = 60;
    } else if (rule === 'lava') {
      metal = 0;
      const ar = albedo[o], ag = albedo[o + 1], ab = albedo[o + 2];
      const hot = ar > 155 && ar > ab * 1.8;
      emis = hot ? Math.max(195, Math.min(255, Math.round(ar * 0.96))) : 36;
      rough = hot ? 120 : 210;
    } else if (rule === 'lumen') {
      metal = 0;
      emis = Math.max(195, Math.min(255, Math.round((emis || 40) * (fb.boostEmis || 5))));
      sss = 255;
    } else if (rule === 'redstone') {
      metal = 0;
      const ar = albedo[o], ag = albedo[o + 1], ab = albedo[o + 2];
      if (ar > ag * 1.45 && ar > ab * 1.45 && ar > 85) {
        emis = Math.max(emis, 145);
        rough = Math.min(rough, 110);
      }
    } else if (rule === 'furnace_front') {
      metal = 0;
      const ar = albedo[o], ag = albedo[o + 1], ab = albedo[o + 2];
      if (ar > 175 && ag > 65 && ar > ab * 1.5) {
        emis = 225;
        rough = 95;
      }
    } else if (rule === 'ore_metal') {
      const ar = albedo[o], ag = albedo[o + 1], ab = albedo[o + 2];
      const isGoldNugget = ar > 180 && ag > 135 && ab < 95;
      const isIronNugget = ar > 155 && ag > 130 && ab > 110 && (ar - ab) > 15;
      if (metal > 20 || isGoldNugget || isIronNugget) {
        metal = isGoldNugget ? Math.max(220, Math.min(255, Math.round(metal * 1.85))) : Math.min(255, Math.round(metal * 1.65));
        rough = Math.min(rough, 95);
      } else {
        metal = 0;
      }
    } else if (rule === 'metal_block') {
      metal = metal > 40 ? Math.min(255, Math.round(metal * 1.25)) : 210;
      rough = Math.max(32, Math.min(110, rough));
      emis = 0;
    } else if (rule === 'gem_block') {
      metal = 0;
      rough = Math.max(18, Math.min(80, rough));
      emis = Math.max(emis, 32);
    } else if (rule === 'foliage') {
      metal = 0;
      emis = 0;
      sss = Math.max(sss, 185);
      rough = Math.max(165, rough);
    } else if (rule === 'grass') {
      metal = 0;
      emis = 0;
      sss = Math.max(sss, 38);
      rough = Math.max(180, rough);
    } else {
      // Pure dielectric (stone, dirt, cobble, wood, sand, brick, wool, crafting_table, etc.)
      metal = 0;
    }

    out[o] = rough;
    out[o + 1] = metal;
    out[o + 2] = emis;
    out[o + 3] = sss;
  }
  return out;
}

// Calibrated bright Plains greens compensating for sRGB->linear shader pipeline
const grassTint = [164, 224, 98];
const foliageTint = [132, 208, 76];

function tintGrayscale(rgba, tint, gain = 1.22) {
  const out = new Uint8Array(rgba.length);
  const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = clampByte(((rgba[i] * tint[0]) / 255) * gain);
    out[i + 1] = clampByte(((rgba[i + 1] * tint[1]) / 255) * gain);
    out[i + 2] = clampByte(((rgba[i + 2] * tint[2]) / 255) * gain);
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

function makeBlockTile(spec, TILE = 32) {
  const nativeImg = cropFrame(loadSourceRGBA('textures/blocks/' + spec.src), spec.frame || 0);
  if (!nativeImg) throw new Error('Missing block texture: ' + spec.src);
  let rgba = scaleNearest(nativeImg, TILE);

  if (spec.mode === 'tint') {
    rgba = tintGrayscale(rgba, spec.tint, spec.gain ?? 1.22);
  } else if (spec.mode === 'grass_side') {
    const dirt = scaleNearest(loadSourceRGBA('textures/blocks/dirt'), TILE);
    const gain = spec.gain ?? 1.22;
    const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] >= 128) {
        rgba[i] = clampByte(((rgba[i] * spec.tint[0]) / 255) * gain);
        rgba[i + 1] = clampByte(((rgba[i + 1] * spec.tint[1]) / 255) * gain);
        rgba[i + 2] = clampByte(((rgba[i + 2] * spec.tint[2]) / 255) * gain);
        rgba[i + 3] = 255;
      } else {
        rgba[i] = dirt[i]; rgba[i + 1] = dirt[i + 1]; rgba[i + 2] = dirt[i + 2]; rgba[i + 3] = 255;
      }
    }
  } else if (spec.mode === 'cutout_tint') {
    rgba = tintGrayscale(rgba, spec.tint, spec.gain ?? 1.24);
    for (let i = 0; i < rgba.length; i += 4) rgba[i + 3] = rgba[i + 3] >= 128 ? 255 : 0;
    rgba = dilateTransparentRGB(rgba, TILE);
  } else if (spec.mode === 'glass') {
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] < 64) {
        rgba[i] = 198; rgba[i + 1] = 232; rgba[i + 2] = 244; rgba[i + 3] = 34;
      }
    }
  } else if (spec.mode === 'water') {
    for (let i = 0; i < rgba.length; i += 4) rgba[i + 3] = 190;
  } else if (spec.mode === 'opaque') {
    for (let i = 0; i < rgba.length; i += 4) rgba[i + 3] = 255;
  }

  const normal = buildNormalFromNative(nativeImg, rgba, TILE, spec.norm ?? 2.0);
  const pbr = buildPbrFromMers('textures/blocks/' + (spec.mers || spec.src + '_mers'), TILE, rgba, spec);
  return { albedo: rgba, normal, pbr };
}

// Exact 38 TILE_NAMES matching src/world/textures.js
const CORE_TILES = [
  { key: 'grass_top', src: 'grass_top', mode: 'tint', tint: grassTint, norm: 1.5, pbrRule: 'grass' },
  { key: 'grass_side', src: 'grass_side', mode: 'grass_side', tint: grassTint, norm: 2.0, pbrRule: 'grass' },
  { key: 'dirt', src: 'dirt', mode: 'opaque', norm: 2.1, pbrRule: 'dielectric' },
  { key: 'stone', src: 'stone', mode: 'opaque', norm: 1.9, pbrRule: 'dielectric' },
  { key: 'cobblestone', src: 'cobblestone', mode: 'opaque', norm: 2.6, pbrRule: 'dielectric' },
  { key: 'log_side', src: 'log_oak', mode: 'opaque', norm: 2.5, pbrRule: 'dielectric' },
  { key: 'log_top', src: 'log_oak_top', mode: 'opaque', norm: 2.0, pbrRule: 'dielectric' },
  { key: 'leaves', src: 'leaves_oak', mode: 'cutout_tint', tint: foliageTint, norm: 2.1, pbrRule: 'foliage' },
  { key: 'sand', src: 'sand', mode: 'opaque', norm: 1.3, pbrRule: 'dielectric' },
  { key: 'glass', src: 'glass', mode: 'glass', norm: 0.9, pbrRule: 'glass' },
  { key: 'water', src: 'water_still', mode: 'water', norm: 1.0, pbrRule: 'water' },
  { key: 'lava', src: 'lava_still', mode: 'opaque', norm: 2.4, pbrRule: 'lava', mers: 'lava_still_mers' },
  { key: 'coal_ore', src: 'coal_ore', mode: 'opaque', norm: 2.3, pbrRule: 'dielectric' },
  { key: 'iron_ore', src: 'iron_ore', mode: 'opaque', norm: 2.3, pbrRule: 'ore_metal' },
  { key: 'gold_ore', src: 'gold_ore', mode: 'opaque', norm: 2.3, pbrRule: 'ore_metal' },
  { key: 'diamond_ore', src: 'diamond_ore', mode: 'opaque', norm: 2.3, pbrRule: 'gem_block' },
  { key: 'redstone_ore', src: 'redstone_ore', mode: 'opaque', norm: 2.3, pbrRule: 'redstone' },
  { key: 'bricks', src: 'brick', mode: 'opaque', norm: 2.5, pbrRule: 'dielectric' },
  { key: 'planks', src: 'planks_oak', mode: 'opaque', norm: 2.1, pbrRule: 'dielectric' },
  { key: 'bedrock', src: 'bedrock', mode: 'opaque', norm: 2.7, pbrRule: 'dielectric' },
  { key: 'snow', src: 'snow', mode: 'opaque', norm: 1.2, pbrRule: 'dielectric' },
  { key: 'gravel', src: 'gravel', mode: 'opaque', norm: 2.5, pbrRule: 'dielectric' },
  { key: 'sandstone_side', src: 'sandstone_normal', mode: 'opaque', norm: 1.9, pbrRule: 'dielectric' },
  { key: 'sandstone_top', src: 'sandstone_top', mode: 'opaque', norm: 1.5, pbrRule: 'dielectric' },
  { key: 'lumen', src: 'glowstone', mode: 'opaque', norm: 2.0, pbrRule: 'lumen', pbrFallback: { rough: 120, metal: 0, emis: 230, sss: 255, boostEmis: 5 } },
  { key: 'crafting_table', src: 'crafting_table_top', mode: 'opaque', norm: 2.1, pbrRule: 'dielectric' },
  { key: 'crafting_table_side', src: 'crafting_table_side', mode: 'opaque', norm: 2.1, pbrRule: 'dielectric' },
  { key: 'crafting_table_front', src: 'crafting_table_front', mode: 'opaque', norm: 2.1, pbrRule: 'dielectric' },
  { key: 'furnace_top', src: 'furnace_top', mode: 'opaque', norm: 2.2, pbrRule: 'dielectric' },
  { key: 'furnace_side', src: 'furnace_side', mode: 'opaque', norm: 2.2, pbrRule: 'dielectric' },
  { key: 'furnace_front', src: 'furnace_front_on', mode: 'opaque', norm: 2.4, pbrRule: 'furnace_front' },
  { key: 'stone_bricks', src: 'stonebrick', mode: 'opaque', norm: 2.4, pbrRule: 'dielectric' },
  { key: 'mossy_cobble', src: 'cobblestone_mossy', mode: 'opaque', norm: 2.6, pbrRule: 'dielectric' },
  { key: 'coal_block', src: 'coal_block', mode: 'opaque', norm: 2.3, pbrRule: 'dielectric' },
  { key: 'iron_block', src: 'iron_block', mode: 'opaque', norm: 1.7, pbrRule: 'metal_block' },
  { key: 'gold_block', src: 'gold_block', mode: 'opaque', norm: 1.7, pbrRule: 'metal_block' },
  { key: 'diamond_block', src: 'diamond_block', mode: 'opaque', norm: 1.7, pbrRule: 'gem_block' },
  { key: 'redstone_block', src: 'redstone_block', mode: 'opaque', norm: 2.0, pbrRule: 'redstone' },
];

const TILE = 32;
const blocksAlb = new Uint8Array(TILE * TILE * CORE_TILES.length * 4);
const blocksNrm = new Uint8Array(TILE * TILE * CORE_TILES.length * 4);
const blocksPbr = new Uint8Array(TILE * TILE * CORE_TILES.length * 4);

CORE_TILES.forEach((spec, idx) => {
  const { albedo, normal, pbr } = makeBlockTile(spec, TILE);
  const off = idx * TILE * TILE * 4;
  blocksAlb.set(albedo, off);
  blocksNrm.set(normal, off);
  blocksPbr.set(pbr, off);
});

fs.writeFileSync(path.join(CORE, 'blocks_albedo.png'), encodePNG(TILE, TILE * CORE_TILES.length, blocksAlb));
fs.writeFileSync(path.join(CORE, 'blocks_normal.png'), encodePNG(TILE, TILE * CORE_TILES.length, blocksNrm));
fs.writeFileSync(path.join(CORE, 'blocks_pbr.png'), encodePNG(TILE, TILE * CORE_TILES.length, blocksPbr));

// Selectable biome/material variant tiles for live customization
const VARIANT_SPECS = [
  { id: 'log_spruce', target: 'log_side', src: 'log_spruce', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'log_spruce_top', target: 'log_top', src: 'log_spruce_top', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'planks_spruce', target: 'planks', src: 'planks_spruce', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'leaves_spruce', target: 'leaves', src: 'leaves_spruce', mode: 'cutout_tint', tint: [118, 178, 118], pbrRule: 'foliage' },
  { id: 'log_birch', target: 'log_side', src: 'log_birch', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'log_birch_top', target: 'log_top', src: 'log_birch_top', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'planks_birch', target: 'planks', src: 'planks_birch', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'leaves_birch', target: 'leaves', src: 'leaves_birch', mode: 'cutout_tint', tint: [152, 198, 98], pbrRule: 'foliage' },
  { id: 'log_cherry', target: 'log_side', src: 'cherry_log_side', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'log_cherry_top', target: 'log_top', src: 'cherry_log_top', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'planks_cherry', target: 'planks', src: 'cherry_planks', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'leaves_cherry', target: 'leaves', src: 'cherry_leaves', mode: 'cutout_tint', tint: [255, 194, 222], gain: 1.04, pbrRule: 'foliage' },
  { id: 'sea_lantern', target: 'lumen', src: 'sea_lantern', mode: 'opaque', pbrRule: 'lumen', pbrFallback: { rough: 90, metal: 0, emis: 230, sss: 255, boostEmis: 6 } },
  { id: 'redstone_lamp', target: 'lumen', src: 'redstone_lamp_on', mode: 'opaque', pbrRule: 'lumen', pbrFallback: { rough: 110, metal: 0, emis: 230, sss: 255, boostEmis: 6 } },
  { id: 'cobble_mossy', target: 'cobblestone', src: 'cobblestone_mossy', mode: 'opaque', pbrRule: 'dielectric' },
  { id: 'stonebrick', target: 'bricks', src: 'stonebrick', mode: 'opaque', pbrRule: 'dielectric' },
];

const varAlb = new Uint8Array(TILE * TILE * VARIANT_SPECS.length * 4);
const varNrm = new Uint8Array(TILE * TILE * VARIANT_SPECS.length * 4);
const varPbr = new Uint8Array(TILE * TILE * VARIANT_SPECS.length * 4);
const variantIndex = {};
VARIANT_SPECS.forEach((spec, idx) => {
  const { albedo, normal, pbr } = makeBlockTile(spec, TILE);
  const off = idx * TILE * TILE * 4;
  varAlb.set(albedo, off); varNrm.set(normal, off); varPbr.set(pbr, off);
  variantIndex[spec.id] = { index: idx, target: spec.target };
});
fs.writeFileSync(path.join(CORE, 'variants_albedo.png'), encodePNG(TILE, TILE * VARIANT_SPECS.length, varAlb));
fs.writeFileSync(path.join(CORE, 'variants_normal.png'), encodePNG(TILE, TILE * VARIANT_SPECS.length, varNrm));
fs.writeFileSync(path.join(CORE, 'variants_pbr.png'), encodePNG(TILE, TILE * VARIANT_SPECS.length, varPbr));

// Build all 37 Mixcraft item sprites sheet (32x32 per item, stacked vertically)
const ITEM_SPRITES = [
  [100, 'stick'],
  [101, 'coal'],
  [102, 'diamond'],
  [103, 'raw_iron'],
  [104, 'iron_ingot'],
  [105, 'raw_gold'],
  [106, 'gold_ingot'],
  [107, 'redstone_dust'],
  [108, 'brick'],
  [109, 'charcoal'],
  [110, 'wood_pickaxe'],
  [111, 'wood_axe'],
  [112, 'wood_shovel'],
  [113, 'stone_pickaxe'],
  [114, 'stone_axe'],
  [115, 'stone_shovel'],
  [116, 'iron_pickaxe'],
  [117, 'iron_axe'],
  [118, 'iron_shovel'],
  [119, 'diamond_pickaxe'],
  [120, 'diamond_axe'],
  [121, 'diamond_shovel'],
  [122, 'flint'],
  [123, 'shears'],
  [124, 'wood_sword'],
  [125, 'stone_sword'],
  [126, 'iron_sword'],
  [127, 'diamond_sword'],
  [128, 'wood_hoe'],
  [129, 'stone_hoe'],
  [130, 'iron_hoe'],
  [131, 'diamond_hoe'],
  [132, 'gold_pickaxe'],
  [133, 'gold_axe'],
  [134, 'gold_shovel'],
  [135, 'gold_sword'],
  [136, 'gold_hoe'],
];
const itemSheet = new Uint8Array(TILE * TILE * ITEM_SPRITES.length * 4);
const itemMap = {};
ITEM_SPRITES.forEach(([id, name], idx) => {
  const img = cropFrame(loadSourceRGBA('textures/items/' + name), 0);
  if (!img) throw new Error('Missing item texture: ' + name);
  const scaled = scaleNearest(img, TILE);
  itemSheet.set(scaled, idx * TILE * TILE * 4);
  itemMap[id] = { idx, name };
});
fs.writeFileSync(path.join(CORE, 'items.png'), encodePNG(TILE, TILE * ITEM_SPRITES.length, itemSheet));

// Build destroy_stages.png (10 stages x 32x32)
const destroySheet = new Uint8Array(TILE * TILE * 10 * 4);
for (let i = 0; i < 10; i++) {
  const img = loadSourceRGBA(`textures/environment/destroy_stage_${i}`);
  if (img) destroySheet.set(scaleNearest(img, TILE), i * TILE * TILE * 4);
}
fs.writeFileSync(path.join(CORE, 'destroy_stages.png'), encodePNG(TILE, TILE * 10, destroySheet));

// Pack compact catalog atlases (16x16 thumbnails) so all block & item previews load with ZERO 404s
function buildCatalogAtlas(list, outPngName, outJsonName) {
  const CELL = 16;
  const COLS = 48;
  const entries = {};
  const tiles = [];
  for (const it of list) {
    try {
      const img = it.decoded ? it.decoded : decodePNG(fs.readFileSync(it.full));
      const frame = cropFrame(img, 0);
      if (!frame || !frame.width || !frame.height) continue;
      entries[it.rel] = tiles.length;
      tiles.push(scaleNearest(frame, CELL));
    } catch (_) { /* ignore unreadable */ }
  }
  const rows = Math.max(1, Math.ceil(tiles.length / COLS));
  const w = COLS * CELL;
  const h = rows * CELL;
  const buf = new Uint8Array(w * h * 4);
  for (let i = 0; i < tiles.length; i++) {
    const col = i % COLS;
    const row = (i / COLS) | 0;
    const tile = tiles[i];
    for (let y = 0; y < CELL; y++) {
      const srcOff = y * CELL * 4;
      const dstOff = ((row * CELL + y) * w + col * CELL) * 4;
      buf.set(tile.subarray(srcOff, srcOff + CELL * 4), dstOff);
    }
  }
  fs.writeFileSync(path.join(CORE, outPngName), encodePNG(w, h, buf));
  const meta = { cellSize: CELL, cols: COLS, rows, count: tiles.length, sheet: `core/${outPngName}`, entries };
  fs.writeFileSync(path.join(CORE, outJsonName), JSON.stringify(meta));
  return meta;
}

const catBlocksMeta = buildCatalogAtlas(packedBlockImages, 'catalog_blocks.png', 'catalog_blocks.json');
const catItemsMeta = buildCatalogAtlas(packedItemImages, 'catalog_items.png', 'catalog_items.json');
assetIndex.catalogs = {
  'textures/blocks': { sheet: catBlocksMeta.sheet, json: 'core/catalog_blocks.json', count: catBlocksMeta.count },
  'textures/items': { sheet: catItemsMeta.sheet, json: 'core/catalog_items.json', count: catItemsMeta.count },
};

const coreManifest = {
  tileSize: TILE,
  tiles: CORE_TILES.map((t) => t.key),
  variants: variantIndex,
  items: itemMap,
  destroyStages: 10,
  catalogs: assetIndex.catalogs,
  environment: {
    sun: 'textures/environment/sun.png',
    moonPhases: 'textures/environment/moon_phases.png',
    clouds: 'textures/environment/clouds.png',
    weather: 'textures/environment/weather.png',
  },
};

fs.writeFileSync(path.join(CORE, 'core_manifest.json'), JSON.stringify(coreManifest, null, 2));
fs.writeFileSync(path.join(DST, 'asset_index.json'), JSON.stringify(assetIndex));
fs.writeFileSync(path.join(DST, 'import_report.json'), JSON.stringify(report, null, 2));

console.log('Import complete!');
console.log('Counts:', report.counts);
console.log('Catalogs:', catBlocksMeta.count, 'blocks,', catItemsMeta.count, 'items');
if (report.incompatibleFiles.length) console.log('Incompatible:', report.incompatibleFiles);
