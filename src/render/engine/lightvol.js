// Voxel light volume. A toroidal window of the world around the camera is kept on the GPU:
//   - a 3D texture of block ids (uploaded per chunk, never rebuilt from scratch),
//   - a per-column "sky blocker" map,
// and from them, entirely in fragment shaders (WebGL2 has no compute), the light is flood-filled:
//   A.rgb = coloured block light, A.a = sky light         (max-propagation with per-block filtering)
//   B.rgb = bounced indirect light                        (diffusion seeded by sunlit surface colour)
// Results are laid out as an atlas of Y slices (one fullscreen draw per pass) and cross-faded
// into a display copy, so edits and the moving sun change the light smoothly instead of popping.

import { CHUNK_SIZE as CS, WORLD_HEIGHT as H } from '../../config.js';
import {
  B, IS_OPAQUE, RENDER_KIND, RENDER, LIGHT_COLOR, LIGHT_LEVEL, FACE_LAYER,
} from '../../world/blocks.js';
import { TILE_NAMES, generateTiles } from '../../world/textures.js';
import { LIGHTCORE } from './shaders/lightcore.js';
import { FRAME_BINDING } from './frame.js';
import { createFramebuffer, createTexture2D } from '../gfx.js';

const BUILD_ITERATIONS = 18;
const BLEND_FRAMES = 9;

const ITERATE_FS = `#version 300 es
uniform usampler3D uVoxels;
uniform usampler2D uHeight;
uniform sampler2D uLut;
uniform sampler2D uPrevA;
uniform sampler2D uPrevB;
uniform sampler2D uGiSeed;
uniform int uFinal;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;

ivec2 atlas(ivec2 cell, int y) {
  int vx = int(uVol.w); int cols = int(uVol2.x);
  return ivec2(y % cols, y / cols) * vx + cell;
}

void main() {
  int vx = int(uVol.w); int cols = int(uVol2.x); int hh = int(uDims.x);
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 tile = px / vx;
  ivec2 t = px - tile * vx;
  int y = tile.x + tile.y * cols;
  if (y >= hh) { oA = vec4(0.0); oB = vec4(0.0); return; }
  ivec2 o = ivec2(int(uVol.x), int(uVol.z));
  ivec2 lc = ivec2(((t.x - o.x) % vx + vx) % vx, ((t.y - o.y) % vx + vx) % vx);

  uint id = texelFetch(uVoxels, ivec3(t, y), 0).r;
  vec4 row0 = texelFetch(uLut, ivec2(int(id), 0), 0);
  bool opaque = row0.a > 0.5;
  vec3 emit = row0.rgb;

  const ivec3 DIRS[6] = ivec3[6](ivec3(1,0,0), ivec3(-1,0,0), ivec3(0,1,0), ivec3(0,-1,0), ivec3(0,0,1), ivec3(0,0,-1));

  if (opaque) {
    if (uFinal == 0) { oA = vec4(emit, 0.0); oB = vec4(0.0); return; }
    // finalise: a solid voxel shows the best light of its open neighbours, so trilinear sampling at a surface never darkens at the edge
    vec4 best = vec4(emit, 0.0);
    for (int i = 0; i < 6; i++) {
      ivec3 d = DIRS[i];
      ivec2 ln = lc + d.xz; int ny = y + d.y;
      if (ln.x < 0 || ln.y < 0 || ln.x >= vx || ln.y >= vx || ny < 0 || ny >= hh) continue;
      ivec2 tn = ivec2(((t.x + d.x) % vx + vx) % vx, ((t.y + d.z) % vx + vx) % vx);
      uint nid = texelFetch(uVoxels, ivec3(tn, ny), 0).r;
      if (texelFetch(uLut, ivec2(int(nid), 0), 0).a > 0.5) continue;
      vec4 a = texelFetch(uPrevA, atlas(tn, ny), 0);
      best = max(best, vec4(a.rgb * 0.93, a.a * 0.93));
    }
    oA = best;
    oB = vec4(0.0);
    return;
  }

  vec4 row1 = texelFetch(uLut, ivec2(int(id), 1), 0);
  vec3 filt = row1.rgb;
  float skyFilt = row1.a;

  vec3 bl = emit;
  float sky = 0.0;
  uvec4 h = texelFetch(uHeight, t, 0);
  int topOp = int(h.r); int topAny = int(h.g);
  if (y >= topAny) sky = 1.0;
  else if (y >= topOp) {
    int kind = int(h.b);
    float depth = float(topAny - y);
    sky = kind == 1 ? 0.62 : kind == 2 ? pow(0.84, depth) : 0.9;
  }

  vec3 acc = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    ivec3 d = DIRS[i];
    ivec2 ln = lc + d.xz; int ny = y + d.y;
    if (ny >= hh) { continue; }
    if (ln.x < 0 || ln.y < 0 || ln.x >= vx || ln.y >= vx || ny < 0) continue;
    ivec2 tn = ivec2(((t.x + d.x) % vx + vx) % vx, ((t.y + d.z) % vx + vx) % vx);
    ivec2 ap = atlas(tn, ny);
    vec4 a = texelFetch(uPrevA, ap, 0);
    bl = max(bl, max(a.rgb * 0.885 - 0.012, 0.0) * filt);
    float dec = d.y == 1 ? 0.975 : 0.9; // the neighbour above is the sky column: light falls with little loss
    sky = max(sky, max(a.a * dec - 0.01, 0.0) * skyFilt);
    acc += texelFetch(uPrevB, ap, 0).rgb;
  }
  vec3 gi = texelFetch(uGiSeed, atlas(t, y), 0).rgb + (acc / 6.0) * 0.985 * mix(vec3(1.0), filt, 0.5);
  oA = vec4(bl, sky);
  oB = vec4(gi, 0.0);
}`;

const SEED_FS = `#version 300 es
uniform usampler3D uVoxels;
uniform usampler2D uHeight;
uniform sampler2D uLut;
uniform sampler2D uDispA;
uniform sampler2D uDispB;
out vec4 oSeed;

void main() {
  int vx = int(uVol.w); int cols = int(uVol2.x); int hh = int(uDims.x);
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 tile = px / vx;
  ivec2 t = px - tile * vx;
  int y = tile.x + tile.y * cols;
  oSeed = vec4(0.0);
  if (y >= hh || uFeat.w < 0.5) return;
  ivec2 o = ivec2(int(uVol.x), int(uVol.z));
  ivec2 lc = ivec2(((t.x - o.x) % vx + vx) % vx, ((t.y - o.y) % vx + vx) % vx);
  uint id = texelFetch(uVoxels, ivec3(t, y), 0).r;
  if (texelFetch(uLut, ivec2(int(id), 0), 0).a > 0.5) return;

  vec3 world = vec3(float(o.x + lc.x) + 0.5, float(y) + 0.5, float(o.y + lc.y) + 0.5);
  vec3 rel = world - uCamPos.xyz;
  uvec4 h = texelFetch(uHeight, t, 0);
  float skyOpen = y >= int(h.g) ? 1.0 : 0.0;

  vec3 L = uLightDir.xyz;
  vec3 Lc = uLightDir.w > 0.5 ? sunLightColor() : moonLightColor();
  float depthV = length(rel);
  float last = uCascade[max(int(uShadowP.w) - 1, 0)];
  bool covered = int(uShadowP.w) > 0 && depthV < last * 0.85;
  vec3 dispBlock = texelFetch(uDispA, ivec2(tile * vx + t), 0).rgb;
  vec3 dispGI = texelFetch(uDispB, ivec2(tile * vx + t), 0).rgb * uVol2.y;
  float cl = cloudShadow(world, L);

  const ivec3 DIRS[6] = ivec3[6](ivec3(1,0,0), ivec3(-1,0,0), ivec3(0,1,0), ivec3(0,-1,0), ivec3(0,0,1), ivec3(0,0,-1));
  vec3 seed = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    ivec3 d = DIRS[i];
    ivec2 ln = lc + d.xz; int ny = y + d.y;
    if (ny < 0 || ny >= hh || ln.x < 0 || ln.y < 0 || ln.x >= vx || ln.y >= vx) continue;
    ivec2 tn = ivec2(((t.x + d.x) % vx + vx) % vx, ((t.y + d.z) % vx + vx) % vx);
    uint nid = texelFetch(uVoxels, ivec3(tn, ny), 0).r;
    vec4 r0 = texelFetch(uLut, ivec2(int(nid), 0), 0);
    if (r0.a < 0.5) continue; // only opaque neighbours bounce light
    vec3 alb = texelFetch(uLut, ivec2(int(nid), 2), 0).rgb;
    vec3 n = -vec3(d); // surface normal pointing into this voxel
    float NoL = max(dot(n, L), 0.0);
    vec3 e = vec3(0.0);
    if (NoL > 0.0 && luma(Lc) > 1e-4) {
      vec3 tint;
      float vis = covered ? sunVisibility(rel, n, max(NoL, 0.05), depthV, vec2(px), tint) : skyOpen;
      e += Lc * NoL * vis * cl;
    }
    e += skyAmbient(n) * 0.5 * skyOpen;                       // sky light bouncing off the surface
    e += pow(dispBlock, vec3(1.45)) * BLOCK_LIGHT_GAIN * 0.6; // lamp-lit surfaces tint their surroundings
    if (uFeat.w > 1.5) e += dispGI * 0.5;                     // second and later bounces come from the previous result
    seed += alb * e;
  }
  oSeed = vec4(seed * 0.026, 0.0);
}`;

const BLEND_FS = `#version 300 es
uniform sampler2D uSrcA;
uniform sampler2D uSrcB;
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  oA = texelFetch(uSrcA, p, 0);
  oB = texelFetch(uSrcB, p, 0);
}`;

function averageColor(tile) {
  let r = 0; let g = 0; let b = 0; let n = 0;
  for (let i = 0; i < tile.length; i += 4) {
    if (tile[i + 3] < 128) continue;
    r += (tile[i] / 255) ** 2.2; g += (tile[i + 1] / 255) ** 2.2; b += (tile[i + 2] / 255) ** 2.2; n++;
  }
  n = Math.max(n, 1);
  return [r / n, g / n, b / n];
}

/** Block property table (256 x 4 RGBA8): emission/opaque, light filter, average albedo, reserved. Also used by voxel tracing. */
export function buildBlockLut(albedoTiles = null) {
  const data = new Uint8Array(256 * 4 * 4);
  const tiles = albedoTiles || generateTiles();
  const put = (row, id, r, g, b, a) => {
    const o = (row * 256 + id) * 4;
    data[o] = Math.round(Math.min(1, Math.max(0, r)) * 255); data[o + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255);
    data[o + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255); data[o + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255);
  };
  for (let id = 0; id < 256; id++) {
    const level = LIGHT_LEVEL[id] / 15;
    const opaque = IS_OPAQUE[id] === 1;
    put(0, id, LIGHT_COLOR[id * 3] * level, LIGHT_COLOR[id * 3 + 1] * level, LIGHT_COLOR[id * 3 + 2] * level, opaque ? 1 : 0);
    let f = [1, 1, 1]; let sf = 1;
    if (id === B.WATER) { f = [0.8, 0.9, 0.97]; sf = 0.9; } else if (id === B.LEAVES) { f = [0.82, 0.88, 0.8]; sf = 0.86; } else if (id === B.GLASS) { f = [0.93, 0.97, 1]; sf = 0.97; }
    put(1, id, f[0], f[1], f[2], sf);
    const layer = FACE_LAYER[id * 6 + 2];
    const avg = layer < tiles.length && id !== 0 ? averageColor(tiles[layer]) : [0.5, 0.5, 0.5];
    put(2, id, avg[0], avg[1], avg[2], 1);
    put(3, id, 0, 0, 0, RENDER_KIND[id] === RENDER.WATER ? 1 : 0);
  }
  return data;
}

export class LightVolume {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {{get: Function}} cache ProgramCache
   * @param {{internal:number,type:number}} hdr float render-target format
   */
  constructor(gl, cache, hdr, frameGlsl) {
    this.gl = gl;
    this.cache = cache;
    this.hdr = hdr;
    this.frameGlsl = frameGlsl;
    this.size = 0;
    this.ox = 0; this.oz = 0;
    this.state = 'idle';
    this.iter = 0;
    this.blend = 0;
    this.cur = 0;
    this.dirty = true;
    this.first = true;
    this.stats = { builds: 0, uploads: 0 };
    this.lut = null;
    this._colBuf = new Uint8Array(CS * CS * 4);
    this._idleFrames = 0;
  }

  updateLut(albedoTiles) {
    if (!this.lutTex || !albedoTiles) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 4, gl.RGBA, gl.UNSIGNED_BYTE, buildBlockLut(albedoTiles));
    this.dirty = true;
  }

  /** (Re)allocates every texture for a window of `size` x size columns. */
  allocate(size) {
    const gl = this.gl;
    this.release();
    this.size = size;
    this.K = size / CS;
    this.cols = 8;
    this.rows = Math.ceil(H / this.cols);
    this.atlasW = this.cols * size;
    this.atlasH = this.rows * size;
    this.owner = new Array(this.K * this.K).fill(null);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    this.voxels = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.voxels);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8UI, size, size, H);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

    this.height = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.height);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8UI, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 4, gl.RGBA, gl.UNSIGNED_BYTE, buildBlockLut());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    const mk = () => createTexture2D(gl, this.atlasW, this.atlasH, { internal: this.hdr.internal, filter: 'nearest' });
    this.workA = [mk(), mk()];
    this.workB = [mk(), mk()];
    this.seed = mk();
    this.dispA = mk();
    this.dispB = mk();
    this.workFbo = [0, 1].map((i) => createFramebuffer(gl, [this.workA[i], this.workB[i]], null, 'lv-work' + i));
    this.seedFbo = createFramebuffer(gl, [this.seed], null, 'lv-seed');
    this.dispFbo = createFramebuffer(gl, [this.dispA, this.dispB], null, 'lv-disp');
    // start with "open sky, no light" everywhere so unbuilt areas are not black
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dispFbo.fbo);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 1]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.state = 'idle';
    this.dirty = true;
    this.first = true;
    this.programs = null;
  }

  release() {
    const gl = this.gl;
    for (const t of [this.voxels, this.height, this.lutTex, this.seed, this.dispA, this.dispB, ...(this.workA || []), ...(this.workB || [])]) if (t) gl.deleteTexture(t);
    for (const f of [...(this.workFbo || []), this.seedFbo, this.dispFbo]) if (f) gl.deleteFramebuffer(f.fbo);
    this.workA = this.workB = this.workFbo = null;
    this.voxels = null;
  }

  _programs(giLevel, shadowDefs) {
    const key = giLevel + JSON.stringify(shadowDefs);
    if (this.programs && this.programsKey === key) return this.programs;
    const gl = this.gl;
    const common = this.frameGlsl;
    const wrap = (fs, extra = '') => fs.replace('#version 300 es\n', '#version 300 es\n' + common + extra);
    const vs = `#version 300 es\n${common}\nvoid main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
    const defs = { PCSS_TAPS: 0, PCF_TAPS: 1, TSHADOW_LAYERS: 0, ...shadowDefs };
    const bind = (p) => p.bindBlock('Frame', FRAME_BINDING);
    const iterate = this.cache.get('lv-iterate', vs, wrap(ITERATE_FS), null, (p) => {
      bind(p).samplers({ uVoxels: 0, uHeight: 1, uLut: 2, uPrevA: 3, uPrevB: 4, uGiSeed: 5 });
    });
    const seed = this.cache.get('lv-seed', vs, wrap(SEED_FS, LIGHTCORE), defs, (p) => {
      bind(p).samplers({
        uVoxels: 0, uHeight: 1, uLut: 2, uDispA: 3, uDispB: 4,
        uShadowCmp: 8, uShadowRaw: 9, uTShadowColor: 10, uTShadowCmp: 11, uLvA: 12, uLvB: 13, uProbe: 14, uSkyView: 15,
      });
    });
    const blend = this.cache.get('lv-blend', vs, wrap(BLEND_FS), null, (p) => { bind(p).samplers({ uSrcA: 0, uSrcB: 1 }); });
    this.programs = { iterate, seed, blend };
    this.programsKey = key;
    return this.programs;
  }

  /** Window origin follows the camera in whole chunks. Returns true if it moved. */
  moveWindow(camX, camZ) {
    const nx = (Math.floor(camX / CS) - this.K / 2) * CS;
    const nz = (Math.floor(camZ / CS) - this.K / 2) * CS;
    if (nx === this.ox && nz === this.oz && !this.first) return false;
    this.ox = nx; this.oz = nz;
    this.dirty = true;
    return true;
  }

  /** Uploads block data for chunks that entered the window or changed. Returns how many were uploaded. */
  syncChunks(chunks, maxUploads = 6) {
    const gl = this.gl;
    let n = 0;
    const cx0 = this.ox / CS; const cz0 = this.oz / CS;
    const col = this._colBuf || (this._colBuf = new Uint8Array(CS * CS * 4));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const c of chunks) {
      if (!c.generated) continue;
      const lx = c.cx - cx0; const lz = c.cz - cz0;
      if (lx < 0 || lz < 0 || lx >= this.K || lz >= this.K) continue;
      const cell = (((c.cx % this.K) + this.K) % this.K) * this.K + (((c.cz % this.K) + this.K) % this.K);
      if (this.owner[cell] === c && !c.vxDirty) continue;
      if (n >= maxUploads) { this.dirty = true; break; }
      const xo = (((c.cx * CS) % this.size) + this.size) % this.size;
      const zo = (((c.cz * CS) % this.size) + this.size) % this.size;
      gl.bindTexture(gl.TEXTURE_3D, this.voxels);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, xo, zo, 0, CS, CS, H, gl.RED_INTEGER, gl.UNSIGNED_BYTE, c.blocks);
      computeColumns(c, col);
      gl.bindTexture(gl.TEXTURE_2D, this.height);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, xo, zo, CS, CS, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, col);
      this.owner[cell] = c;
      c.vxDirty = false;
      n++;
    }
    if (n) { this.dirty = true; this.stats.uploads += n; }
    return n;
  }

  /** Advances the flood fill by `passes` fullscreen passes. */
  step(passes, giLevel, shadowDefs, bindShared, force = false) {
    const gl = this.gl;
    if (this.state === 'idle') {
      const wantPeriodicGi = giLevel > 0 && ++this._idleFrames >= 30;
      if (this.dirty || force || wantPeriodicGi) {
        this.state = 'build';
        this.iter = -1; // -1 = needs seed
        this.dirty = false;
        this._idleFrames = 0;
      }
    }
    if (this.state === 'idle') return;
    const P = this._programs(giLevel, shadowDefs);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    gl.viewport(0, 0, this.atlasW, this.atlasH);

    const bindData = (unitVox = 0) => {
      gl.activeTexture(gl.TEXTURE0 + unitVox); gl.bindTexture(gl.TEXTURE_3D, this.voxels);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.height);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    };

    if (this.state === 'build') {
      let guard = passes + 2;
      while (guard-- > 0 && this.state === 'build') {
        if (this.iter === -1) {
          // 1) GI seed: sunlit surface colour at every open voxel next to a solid face
          P.seed.use();
          bindShared();
          bindData();
          gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.dispA);
          gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.dispB);
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.seedFbo.fbo);
          this.fs.draw();
          this.iter = 0; this.cur = 0;
          // iteration 0 reads an empty "previous": clear work[1]
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.workFbo[1].fbo);
          gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
          gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
          continue;
        }
        const final = this.iter >= BUILD_ITERATIONS;
        P.iterate.use();
        P.iterate.i('uFinal', final ? 1 : 0);
        bindData();
        const src = 1 - this.cur; // previous result lives in work[src]
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.workA[src]);
        gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.workB[src]);
        gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.seed);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.workFbo[this.cur].fbo);
        this.fs.draw();
        this.iter++;
        if (final) { this.result = this.cur; this.state = 'publish'; this.blend = this.first ? 1 : BLEND_FRAMES; this.stats.builds++; }
        this.cur = 1 - this.cur;
      }
    }

    if (this.state === 'publish') {
      P.blend.use();
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.workA[this.result]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.workB[this.result]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.dispFbo.fbo);
      gl.enable(gl.BLEND);
      const k = this.first ? 1 : 0.3;
      gl.blendColor(0, 0, 0, k);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      this.fs.draw();
      gl.disable(gl.BLEND);
      if (--this.blend <= 0) { this.state = 'idle'; this.first = false; }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Sampler textures for shaders. */
  get textureA() { return this.dispA; }
  get textureB() { return this.dispB; }
}

// Per-column data: R = highest opaque block + 1, G = highest non-air block + 1, B = what that top block is (1 leaves, 2 water, 3 glass).
function computeColumns(c, out) {
  const blocks = c.blocks;
  const top = Math.min(H - 1, c.maxY + 1);
  for (let z = 0; z < CS; z++) {
    for (let x = 0; x < CS; x++) {
      let topOp = 0; let topAny = 0; let kind = 0;
      for (let y = top; y >= 0; y--) {
        const id = blocks[(y * CS + z) * CS + x];
        if (id === B.AIR) continue;
        if (topAny === 0) {
          topAny = y + 1;
          kind = id === B.LEAVES ? 1 : id === B.WATER ? 2 : id === B.GLASS ? 3 : 0;
        }
        if (IS_OPAQUE[id] === 1) { topOp = y + 1; break; }
      }
      const o = (z * CS + x) * 4;
      out[o] = topOp; out[o + 1] = topAny; out[o + 2] = topAny > topOp ? kind : 0; out[o + 3] = 0;
    }
  }
}

void TILE_NAMES;
