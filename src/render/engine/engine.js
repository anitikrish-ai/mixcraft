// The shader engine: owns render targets, programs and the frame graph.
//
//  shadows -> G-buffer -> linear depth -> SSAO -> light volume -> sky probe/LUT -> deferred lighting -> sky
//  -> clouds -> reflections -> volumetrics -> composite (fog/underwater) -> water + glass -> particles
//  -> velocity -> TAA -> exposure -> bloom -> final (tonemap/grade/flare/sharpen/dither) -> [FXAA]

import { CHUNK_SIZE as CS, WORLD_HEIGHT as WH } from '../../config.js';
import { tileLayer, generateTileSet, TILE_SIZE } from '../../world/textures.js';
import {
  mat4Perspective, mat4ViewDir, mat4Mul, lookDirection, frustumPlanes, boxInFrustum, mat4Invert,
} from '../../util/math.js';
import {
  ProgramCache, UniformBlock, Fullscreen, FULLSCREEN_VS, createTexture2D, createFramebuffer, halton,
} from '../gfx.js';
import { resolve } from '../quality.js';
import { FRAME_FIELDS, FRAME_BINDING, glslCommon } from './frame.js';
import { Environment, WATER_LEVEL } from './env.js';
import { ShadowSystem } from './shadows.js';
import { LightVolume } from './lightvol.js';
import {
  GBUFFER_VS, GBUFFER_FS, SHADOW_VS, SHADOW_FS, TSHADOW_FS, LINEARIZE_FS,
} from './shaders/gbuffer.js';
import { LIGHTCORE } from './shaders/lightcore.js';
import {
  ATMOS_CORE, TRANSMITTANCE_FS, SKYVIEW_FS, PROBE_FS, SKY_VS, SKY_FS, CLOUD_FS,
} from './shaders/atmosphere.js';
import {
  LIGHTING_FS, SSAO_FS, SSAO_BLUR_FS, VELOCITY_FS, SSR_FS, SSR_TEMPORAL_FS, VOLUMETRIC_FS, COMPOSITE_FS, TAA_FS,
} from './shaders/screen.js';
import { TRANSPARENT_VS, WATER_FS, GLASS_FS } from './shaders/water.js';
import {
  LUM_FS, ADAPT_FS, BLOOM_DOWN_FS, BLOOM_UP_FS, FINAL_FS, FXAA_FS, PARTICLE_VS, PARTICLE_FS,
} from './shaders/post.js';

const LC_SAMPLERS = {
  uShadowCmp: 8, uShadowRaw: 9, uTShadowColor: 10, uTShadowCmp: 11, uLvA: 12, uLvB: 13, uProbe: 14, uSkyView: 15,
};
const SKY_W = 192; const SKY_H = 108;
const BLOOM_LEVELS = 6;

export class Engine {
  static supported(gl) {
    return !!gl.getExtension('EXT_color_buffer_float') && gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) >= 16
      && gl.getParameter(gl.MAX_DRAW_BUFFERS) >= 3;
  }

  /** @param {WebGL2RenderingContext} gl @param {{albedo:WebGLTexture, normal:WebGLTexture, pbr:WebGLTexture}} tex */
  constructor(gl, tex) {
    this.gl = gl;
    this.tex = tex;
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    this.hdr = { internal: gl.RGBA16F };
    this.cache = new ProgramCache(gl);
    this.fs = new Fullscreen(gl);
    this.ubo = new UniformBlock(gl, 'Frame', FRAME_BINDING, FRAME_FIELDS);
    this.common = glslCommon(this.ubo.glsl);
    this.env = new Environment();
    this.shadows = new ShadowSystem(gl);
    this.lv = new LightVolume(gl, this.cache, this.hdr, this.common);
    this.lv.fs = this.fs;
    this.frameNo = 0;
    this.cfg = null;
    this.settings = null;
    this.size = { w: 0, h: 0 };
    this.targets = null;
    this.proj = new Float32Array(16); this.view = new Float32Array(16);
    this.viewProj = new Float32Array(16); this.viewProjU = new Float32Array(16);
    this.prevViewProjU = new Float32Array(16); this.invVP = new Float32Array(16);
    this.projU = new Float32Array(16);
    this.prevCam = null;
    this.camPos = [0, 0, 0];
    this.first = true;
    this.stats = { drawCalls: 0, triangles: 0, visibleChunks: 0, gpuPasses: 0, shaderCompiles: 0 };
    this.scale = 1;
    this.dynLod = 0;
    this.targetFps = 120;
    this.frameMs = 8.3;
    this.lastTime = performance.now();
    this._chunkList = [];
    this._visible = [];
    this._loaded = [];
    this._entryPool = [];
    this._glassList = [];
    this._right = [0, 0, 0];
    this._up = [0, 0, 0];
    this._sunQ = [0, 0, 0];
    this._atmLastSun = [9, 9, 9];
    this._atmLastCover = -1;
    this._atmCooldown = 0;
    this._makeDummies();
    this._makeNoise();
    this._staticLuts = false;
  }

  // ---------- helpers ----------
  _src(src, extra) { return src.replace('#version 300 es\n', '#version 300 es\n' + this.common + extra); }

  /** Compiles (once) a program from a fragment body. opts: { vs, atm, lc, defs, samplers } */
  _p(label, fs, opts = {}) {
    const extra = (opts.atm ? ATMOS_CORE : '') + (opts.lc ? LIGHTCORE : '');
    const vs = opts.vs ? this._src(opts.vs, opts.vsExtra || '') : FULLSCREEN_VS;
    const defs = { ...(opts.lc ? this._lcDefs() : {}), ...(opts.defs || {}) };
    return this.cache.get(label, vs, this._src(fs, extra), defs, (p) => {
      p.bindBlock('Frame', FRAME_BINDING);
      p.samplers({ ...(opts.lc ? LC_SAMPLERS : {}), ...(opts.samplers || {}) });
    });
  }

  _lcDefs() {
    const c = this.cfg; const s = this.settings;
    return {
      PCF_TAPS: c.pcfTaps, PCSS_TAPS: c.pcssTaps, TSHADOW_LAYERS: this.shadows.tLayers || 0,
      CAUSTICS: s.water >= 2 ? 1 : false, DIR_AMBIENT: s.directionalAmbient ? 1 : false, GI: s.gi > 0 ? 1 : false,
    };
  }

  _makeDummies() {
    const gl = this.gl;
    this.dummy2D = createTexture2D(gl, 1, 1, { internal: gl.RGBA16F, filter: 'nearest' });
    gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 0, 1]));
    this.white1 = createTexture2D(gl, 1, 1, { internal: gl.R8, filter: 'nearest' });
    gl.bindTexture(gl.TEXTURE_2D, this.white1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
    this.dummyU = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.dummyU);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8UI, 1, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.dummy3D = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.dummy3D);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8UI, 1, 1, 1);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  /** 64^3 tileable cloud noise: R = Perlin-Worley, G/B/A = Worley at increasing frequency. */
  _makeNoise() {
    const gl = this.gl;
    const N = 48;
    const data = new Uint8Array(N * N * N * 4);
    const h3 = (x, y, z, s) => { let h = (x * 374761393 + y * 668265263 + z * 2147483647 + s * 1274126177) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
    const worley = (px, py, pz, f, s) => {
      const x = px * f; const y = py * f; const z = pz * f;
      const ix = Math.floor(x); const iy = Math.floor(y); const iz = Math.floor(z);
      let best = 9;
      for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const cx = ((ix + i) % f + f) % f; const cy = ((iy + j) % f + f) % f; const cz = ((iz + k) % f + f) % f;
        const dx = ix + i + h3(cx, cy, cz, s) - x; const dy = iy + j + h3(cx, cy, cz, s + 1) - y; const dz = iz + k + h3(cx, cy, cz, s + 2) - z;
        best = Math.min(best, dx * dx + dy * dy + dz * dz);
      }
      return 1 - Math.min(1, Math.sqrt(best));
    };
    const vn = (px, py, pz, f, s) => {
      const x = px * f; const y = py * f; const z = pz * f;
      const ix = Math.floor(x); const iy = Math.floor(y); const iz = Math.floor(z);
      const fx = x - ix; const fy = y - iy; const fz = z - iz;
      const sm = (t) => t * t * (3 - 2 * t);
      const g = (a, b, c) => h3(((a % f) + f) % f, ((b % f) + f) % f, ((c % f) + f) % f, s);
      let r = 0;
      for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        r += g(ix + i, iy + j, iz + k) * (i ? sm(fx) : 1 - sm(fx)) * (j ? sm(fy) : 1 - sm(fy)) * (k ? sm(fz) : 1 - sm(fz));
      }
      return r;
    };
    for (let z = 0; z < N; z++) {
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const px = (x + 0.5) / N; const py = (y + 0.5) / N; const pz = (z + 0.5) / N;
          const pn = vn(px, py, pz, 4, 3) * 0.55 + vn(px, py, pz, 8, 5) * 0.3 + vn(px, py, pz, 16, 7) * 0.15;
          const w1 = worley(px, py, pz, 4, 11);
          const o = ((z * N + y) * N + x) * 4;
          data[o] = Math.min(255, (pn * 0.6 + w1 * 0.55) * 255);
          data[o + 1] = worley(px, py, pz, 6, 21) * 255;
          data[o + 2] = worley(px, py, pz, 12, 31) * 255;
          data[o + 3] = worley(px, py, pz, 24, 41) * 255;
        }
      }
    }
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, N, N, N);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, N, N, N, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.REPEAT);
    this.noise3D = t;
  }

  // ---------- configuration ----------
  setSettings(s) {
    const prev = this.settings;
    this.settings = s;
    this.cfg = resolve(s);
    const gl = this.gl;
    this.shadows.configure({ res: this.cfg.shadowRes, cascades: this.cfg.cascades, colored: !!s.coloredShadows && this.cfg.cascades > 0 });
    if (!prev || prev.giRange !== s.giRange || this.lv.size !== this.cfg.volSize) this.lv.allocate(this.cfg.volSize);
    this._applyAniso();
    this.skyDirty = true;
    this.first = true;
    if (this.size.w) this._allocTargets(this.size.w, this.size.h);
    void gl;
  }

  _applyAniso() {
    const gl = this.gl;
    const ext = gl.getExtension('EXT_texture_filter_anisotropic');
    for (const t of [this.tex.albedo, this.tex.normal, this.tex.pbr]) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      if (ext) gl.texParameterf(gl.TEXTURE_2D_ARRAY, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(this.cfg.anisotropy, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    }
  }

  // ---------- render targets ----------
  _freeTargets() {
    const gl = this.gl;
    const t = this.targets;
    if (!t) return;
    for (const k of Object.keys(t)) {
      const v = t[k];
      if (v instanceof WebGLTexture) gl.deleteTexture(v);
      else if (v && v.fbo) gl.deleteFramebuffer(v.fbo);
      else if (Array.isArray(v)) for (const e of v) { if (e instanceof WebGLTexture) gl.deleteTexture(e); else if (e && e.fbo) gl.deleteFramebuffer(e.fbo); }
    }
    this.targets = null;
  }

  _allocTargets(cw, ch) {
    const gl = this.gl;
    this._freeTargets();
    const w = Math.max(16, Math.round(cw * this.scale)); const h = Math.max(16, Math.round(ch * this.scale));
    this.size = { w: cw, h: ch, rw: w, rh: h };
    const T = {};
    const tex = (ww, hh, internal, filter = 'nearest', levels = 1) => createTexture2D(gl, ww, hh, { internal, filter, levels });
    T.gAlbedo = tex(w, h, gl.SRGB8_ALPHA8);
    T.gNormal = tex(w, h, gl.RGB10_A2);
    T.gMat = tex(w, h, gl.RGBA8);
    T.depth = tex(w, h, gl.DEPTH_COMPONENT24);
    T.gFbo = createFramebuffer(gl, [T.gAlbedo, T.gNormal, T.gMat], T.depth, 'gbuffer');
    T.depthLin = tex(w, h, gl.R32F);
    T.depthLinFbo = createFramebuffer(gl, [T.depthLin], null, 'depthLin');
    T.vel = tex(w, h, gl.RG16F, 'linear');
    T.velFbo = createFramebuffer(gl, [T.vel], null, 'vel');
    T.sceneA = tex(w, h, gl.RGBA16F, 'linear');
    T.sceneB = tex(w, h, gl.RGBA16F, 'linear');
    T.sceneAFbo = createFramebuffer(gl, [T.sceneA], T.depth, 'sceneA');
    T.sceneBFbo = createFramebuffer(gl, [T.sceneB], T.depth, 'sceneB');
    T.sceneBVelFbo = createFramebuffer(gl, [T.sceneB, T.vel], T.depth, 'sceneB+vel');
    T.sceneBGlassFbo = createFramebuffer(gl, [T.sceneB], T.depth, 'sceneB-glass');
    T.refr = tex(w, h, gl.RGBA16F, 'linear');
    T.refrFbo = createFramebuffer(gl, [T.refr], null, 'refr');
    const aoS = 0.5;
    T.aoScale = aoS;
    const aw = Math.max(8, Math.round(w * aoS)); const ah = Math.max(8, Math.round(h * aoS));
    T.ao = [tex(aw, ah, gl.R8, 'linear'), tex(aw, ah, gl.R8, 'linear')];
    T.aoFbo = T.ao.map((a, i) => createFramebuffer(gl, [a], null, 'ao' + i));
    const rs = this.cfg.reflectionScale;
    T.reflScale = rs;
    const rw = Math.max(8, Math.round(w * rs)); const rh = Math.max(8, Math.round(h * rs));
    T.reflRaw = tex(rw, rh, gl.RGBA16F, 'linear');
    T.reflRawFbo = createFramebuffer(gl, [T.reflRaw], null, 'reflRaw');
    T.refl = [tex(rw, rh, gl.RGBA16F, 'linear'), tex(rw, rh, gl.RGBA16F, 'linear')];
    T.reflFbo = T.refl.map((a, i) => createFramebuffer(gl, [a], null, 'refl' + i));
    const hw = Math.max(8, Math.round(w / 2)); const hh = Math.max(8, Math.round(h / 2));
    T.vol = [tex(hw, hh, gl.RGBA16F, 'linear'), tex(hw, hh, gl.RGBA16F, 'linear')];
    T.volFbo = T.vol.map((a, i) => createFramebuffer(gl, [a], null, 'vol' + i));
    T.cloud = [tex(hw, hh, gl.RGBA16F, 'linear'), tex(hw, hh, gl.RGBA16F, 'linear')];
    T.cloudFbo = T.cloud.map((a, i) => createFramebuffer(gl, [a], null, 'cloud' + i));
    T.taa = [tex(w, h, gl.RGBA16F, 'linear'), tex(w, h, gl.RGBA16F, 'linear')];
    T.taaFbo = T.taa.map((a, i) => createFramebuffer(gl, [a], null, 'taa' + i));
    T.bloom = []; T.bloomFbo = []; T.bloomUp = []; T.bloomUpFbo = [];
    let bw = Math.max(4, w >> 1); let bh = Math.max(4, h >> 1);
    T.bloomSizes = [];
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      T.bloom.push(tex(bw, bh, gl.RGBA16F, 'linear'));
      T.bloomFbo.push(createFramebuffer(gl, [T.bloom[i]], null, 'bloom' + i));
      T.bloomUp.push(tex(bw, bh, gl.RGBA16F, 'linear'));
      T.bloomUpFbo.push(createFramebuffer(gl, [T.bloomUp[i]], null, 'bloomUp' + i));
      T.bloomSizes.push([bw, bh]);
      bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1);
    }
    T.lum = createTexture2D(gl, 128, 128, { internal: gl.RGBA16F, filter: 'linear', levels: 8 });
    T.lumFbo = createFramebuffer(gl, [T.lum], null, 'lum');
    T.expo = [tex(1, 1, gl.RGBA16F), tex(1, 1, gl.RGBA16F)];
    T.expoFbo = T.expo.map((a, i) => createFramebuffer(gl, [a], null, 'expo' + i));
    T.ldr = tex(cw, ch, gl.RGBA8, 'linear');
    T.ldrFbo = createFramebuffer(gl, [T.ldr], null, 'ldr');
    // static LUTs
    if (!this.luts) {
      const L = {};
      L.trans = tex(256, 64, gl.RGBA16F, 'linear');
      L.transFbo = createFramebuffer(gl, [L.trans], null, 'trans');
      L.sky = createTexture2D(gl, SKY_W, SKY_H, { internal: gl.RGBA16F, filter: 'linear', wrap: 'clamp' });
      gl.bindTexture(gl.TEXTURE_2D, L.sky);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      L.skyFbo = createFramebuffer(gl, [L.sky], null, 'skyview');
      L.probe = tex(12, 1, gl.RGBA16F);
      L.probeFbo = createFramebuffer(gl, [L.probe], null, 'probe');
      this.luts = L;
      this.lutsDone = false;
    }
    this.targets = T;
    this.first = true;
    this.history = { taa: 0, refl: 0, vol: 0, cloud: 0, expo: 0 };
  }

  resize(cw, ch) {
    if (cw === this.size.w && ch === this.size.h && this.targets) return;
    this._allocTargets(cw, ch);
  }

  setScale(s) {
    const ns = Math.round(s * 20) / 20;
    if (Math.abs(ns - this.scale) < 0.01) return;
    this.scale = ns;
    if (this.size.w) this._allocTargets(this.size.w, this.size.h);
  }

  // ---------- state helpers ----------
  _bind(unit, tex, target = this.gl.TEXTURE_2D) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, tex);
  }

  _target(fbo, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo ? fbo.fbo : null);
    gl.viewport(0, 0, w, h);
  }

  _bindShared() {
    const sh = this.shadows;
    sh.bindSampling();
    this._bind(12, this.lv.dispA); this._bind(13, this.lv.dispB);
    this._bind(14, this.luts.probe); this._bind(15, this.luts.sky);
  }

  _pass() { this.stats.gpuPasses++; }

  // ---------- frame ----------
  /**
   * cam: { x, y, z, yaw, pitch, fov }, chunks: iterable of chunks with .gpu, opts: { renderDistance, underwater }
   */
  render(cam, chunks, opts, canvasW, canvasH) {
    const gl = this.gl;
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;
    const dtMs = dt * 1000;
    const alpha = dtMs > this.frameMs ? 0.18 : 0.08;
    this.frameMs += (dtMs - this.frameMs) * alpha;
    this.resize(canvasW, canvasH);
    const S = this.settings; const C = this.cfg; const T = this.targets;
    this.stats.drawCalls = 0; this.stats.triangles = 0; this.stats.gpuPasses = 0;
    const chunkList = this._chunkList;
    chunkList.length = 0;
    for (const c of chunks) chunkList.push(c);
    this._adaptiveResolution(dt);
    const w = this.size.rw; const h = this.size.rh;

    // --- environment ---
    const groundY = Math.floor(cam.y);
    this.env.update(dt, S, { underwater: opts.underwater, camY: cam.y, groundY: opts.groundY ?? groundY });
    const env = this.env;

    // --- camera matrices ---
    const fogFar = Math.max(32, opts.renderDistance * CS - 6);
    const far = fogFar + CS * 3; const near = 0.08;
    const fwd = lookDirection(cam.yaw, cam.pitch);
    const aspect = w / h;
    const tanY = Math.tan((cam.fov * Math.PI) / 360);
    mat4Perspective(this.projU, (cam.fov * Math.PI) / 180, aspect, near, far);
    mat4ViewDir(this.view, fwd, [0, 1, 0]);
    const taaOn = C.taa;
    const idx = this.frameNo % 8;
    const jx = taaOn ? (halton(idx + 1, 2) - 0.5) : 0;
    const jy = taaOn ? (halton(idx + 1, 3) - 0.5) : 0;
    this.proj.set(this.projU);
    this.proj[8] += (jx * 2) / w; this.proj[9] += (jy * 2) / h; // sub-pixel jitter in clip space
    mat4Mul(this.viewProj, this.proj, this.view);
    mat4Mul(this.viewProjU, this.projU, this.view);
    mat4Invert(this.invVP, this.viewProj);
    if (!this.prevCam) { this.prevCam = { x: cam.x, y: cam.y, z: cam.z }; this.prevViewProjU.set(this.viewProjU); }
    const camPos = this.camPos;
    camPos[0] = cam.x; camPos[1] = cam.y; camPos[2] = cam.z;
    const planes = this.planes || (this.planes = new Float32Array(24));
    frustumPlanes(this.viewProj, planes);
    const right = this._right;
    right[0] = -fwd[2]; right[1] = 0; right[2] = fwd[0];
    const rl = Math.hypot(right[0], right[2]) || 1;
    right[0] /= rl; right[2] /= rl;
    const up = this._up;
    up[0] = right[1] * fwd[2] - right[2] * fwd[1];
    up[1] = right[2] * fwd[0] - right[0] * fwd[2];
    up[2] = right[0] * fwd[1] - right[1] * fwd[0];
    if (up[1] < 0) { up[0] = -up[0]; up[1] = -up[1]; up[2] = -up[2]; }

    // --- visible + loaded chunk lists (pooled) ---
    const visible = this._visible; const loaded = this._loaded; const pool = this._entryPool;
    visible.length = 0; loaded.length = 0;
    let pi = 0;
    for (let i = 0; i < chunkList.length; i++) {
      const c = chunkList[i];
      if (!c.gpu) continue;
      const ox = c.cx * CS - cam.x; const oz = c.cz * CS - cam.z;
      const top = Math.min(WH, c.maxY + 2);
      let e = pool[pi];
      if (!e) { e = { chunk: null, ox: 0, oy: 0, oz: 0, top: 0, d2: 0 }; pool[pi] = e; }
      pi++;
      e.chunk = c; e.ox = ox; e.oy = -cam.y; e.oz = oz; e.top = top;
      e.d2 = (ox + 8) * (ox + 8) + (oz + 8) * (oz + 8);
      loaded.push(e);
      if (boxInFrustum(planes, ox, -cam.y, oz, ox + CS, top - cam.y, oz + CS)) visible.push(e);
    }
    // Sort front-to-back for early-Z rejection in G-buffer pass
    visible.sort((a, b) => a.d2 - b.d2);
    this.stats.visibleChunks = visible.length;

    // --- light volume window + chunk data ---
    const lv = this.lv;
    lv.moveWindow(cam.x, cam.z);
    lv.syncChunks(chunkList, 8);

    this._writeFrame(cam, fwd, tanY, aspect, near, far, jx, jy, w, h, opts, fogFar);
    const light = env.light.dir;
    this.shadows.fit({ pos: camPos, fwd, right, up, tanY, aspect, near }, light, Math.min(C.shadowDistance, fogFar), this.frameNo);
    this.shadows.updateRelative(camPos);

    // 1) sky LUTs + probe (tiny, cached when steady)
    this._atmosphere();

    // 2) shadows
    this._shadowPass(loaded, cam);
    this.shadows.writeUniforms(this.ubo);
    this.ubo.upload();

    // 3) light volume propagation
    gl.disable(gl.DEPTH_TEST);
    this._bind(0, this.dummy2D); // keep the feedback-loop guard simple: lightvol binds its own
    this.lv.step(C.passesPerFrame, S.gi, { PCF_TAPS: 1, PCSS_TAPS: 0, TSHADOW_LAYERS: 0, CAUSTICS: false, DIR_AMBIENT: false, GI: S.gi > 0 ? 1 : false },
      () => { this._bindShared(); });
    this._stateReset();

    // 4) G-buffer
    this._gbuffer(visible, cam);
    // 5) linear depth
    this._linearDepth();
    // 6) SSAO
    if (C.ssaoTaps) this._ssao();
    // 7) lighting + sky
    this._lighting();
    this._skyPass();
    // 8) clouds
    if (C.cloudSteps) this._clouds(); else this.cloudOn = false;
    // 9) velocity
    this._velocity();
    // 10) reflections (bypass expensive SSR raymarch only when dynLod === 2 to guarantee 120 FPS floor)
    if (S.reflections > 0 && this.dynLod < 2) this._reflections();
    // 11) volumetrics
    if (C.volSteps && this.dynLod < 2) this._volumetric();
    // 12) composite -> sceneB
    this._composite();
    // 13) refraction copy + water/glass
    this._transparents(visible, cam, loaded);
    // 14) particles
    this._particles();
    // 15) post
    this._post(opts);

    this.prevViewProjU.set(this.viewProjU);
    if (!this.prevCam) this.prevCam = { x: cam.x, y: cam.y, z: cam.z };
    else { this.prevCam.x = cam.x; this.prevCam.y = cam.y; this.prevCam.z = cam.z; }
    this.first = false;
    this.frameNo++;
    this.stats.shaderCompiles = this.cache.compiles;
    this.stats.shadowCascades = this.shadows.stats.rendered;
    this.stats.lightBuilds = this.lv.stats.builds;
    this.stats.scale = this.scale;
  }

  _stateReset() {
    const gl = this.gl;
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true); gl.colorMask(true, true, true, true);
  }

  _adaptiveResolution(dt) {
    const S = this.settings;
    if (!S.adaptiveRes) {
      this.dynLod = 0;
      this.setScale(S.renderScale);
      return;
    }
    this.adaptT = (this.adaptT || 0) + dt;
    if (this.adaptT < 0.28) return;
    this.adaptT = 0;
    const goal = Math.max(60, this.targetFps || 120);
    // Keep target frame time below 1000/(goal+4) so goal FPS acts as a true minimum floor
    const budget = 1000 / (goal + 4);
    let s = this.scale;
    if (this.frameMs > budget * 1.05) {
      if (s > 0.65) s -= 0.05;
      else if (this.dynLod < 2) this.dynLod++;
      else if (s > 0.5) s -= 0.05;
    } else if (this.frameMs < budget * 0.84) {
      if (s < S.renderScale - 0.01) s += 0.05;
      else if (this.dynLod > 0) this.dynLod--;
    }
    s = Math.min(S.renderScale, Math.max(0.5, s));
    this.setScale(s);
  }

  // ---------- uniform block ----------
  _writeFrame(cam, fwd, tanY, aspect, near, far, jx, jy, w, h, opts, fogFar) {
    const F = this.ubo; const env = this.env; const S = this.settings; const C = this.cfg;
    F.mat('uViewProj', this.viewProj); F.mat('uInvViewProj', this.invVP);
    F.mat('uViewProjU', this.viewProjU); F.mat('uPrevViewProjU', this.prevViewProjU);
    // the previous matrix is relative to the previous camera position; uCamDelta carries the difference
    const pc = this.prevCam || cam;
    F.vec('uCamPos', cam.x, cam.y, cam.z, env.clock);
    F.vec('uCamDelta', cam.x - pc.x, cam.y - pc.y, cam.z - pc.z, this.frameNo);
    F.vec('uScreen', w, h, 1 / w, 1 / h);
    F.vec('uNearFar', near, far, tanY, aspect);
    F.vec('uJitter', (jx * 2) / w, (jy * 2) / h, 0, 0);
    const sun = env.sun; const moon = env.moon; const ld = env.light.dir;
    F.vec('uSunDir', sun[0], sun[1], sun[2], env.sunVisible);
    F.vec('uMoonDir', moon[0], moon[1], moon[2], env.moonIllum);
    F.vec('uLightDir', ld[0], ld[1], ld[2], env.light.isSun);
    const cur = env.cur;
    F.vec('uWeather', env.precip.rain * 0 + env.precip.rain, env.precip.snow, env.wetness, env.snowCover);
    F.vec('uWeather2', env.flash, cur.cover, cur.overcast, env.wind.strength);
    F.vec('uWater', WATER_LEVEL, env.underwater, env.camDepth, 1.0);
    const fogS = S.fogDensity;
    const dens = (0.0026 + 0.0042 * cur.overcast + 0.004 * Math.max(cur.rain, cur.snow) + 0.01 * env.dawnMist()) * fogS;
    F.vec('uFog', dens, 0.032, WATER_LEVEL - 4, (0.4 + env.dawnMist() * 2 + cur.overcast) * fogS);
    F.vec('uClouds', 150, 205, cur.cover, 1 + cur.overcast * 0.6);
    F.vec('uWind', env.wind.dx, env.wind.dz, env.wind.strength, env.clock);
    const lv = this.lv;
    F.vec('uVol', lv.ox, 0, lv.oz, lv.size);
    F.vec('uVol2', lv.cols, 4, 1, 1);
    const ev = Math.pow(2, S.exposure);
    F.vec('uGrade', ev, S.brightness, S.contrast, S.saturation);
    const sunY = sun[1];
    const stars = (1 - smoothstep(-0.2, -0.03, sunY)) * (1 - 0.92 * cur.overcast);
    const aurora = S.aurora && env.day % 3 === 1 ? (1 - smoothstep(-0.3, -0.1, sunY)) * (1 - cur.overcast) * (1 - env.cold * 0 ) : 0;
    F.vec('uSky', Math.max(0.0001, (cam.y - 28) / 1000 * 0 + 0.0002), stars, aurora, env.moonPhase);
    F.vec('uFeat', C.pomSteps, S.normalMaps ? 1 : 0, C.ssaoTaps ? 1 : 0, S.gi > 0 ? S.gi : 0);
    F.vec('uFeat2', S.contactShadows ? 1 : 0, this.shadows.tLayers ? 1 : 0, S.directionalAmbient ? 1 : 0, S.reflections);
    F.vec('uDims', WH, S.lensFlare ? 1 : 0, S.bloom, S.sharpen);
    this.shadows.writeUniforms(F);
    F.upload();
  }

  // ---------- atmosphere ----------
  _atmosphere() {
    const gl = this.gl; const L = this.luts;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    if (!this.lutsDone) {
      const p = this._p('transmittance', TRANSMITTANCE_FS, { atm: true });
      p.use(); this._target(L.transFbo, 256, 64); this.fs.draw();
      this.lutsDone = true;
      this.skyDirty = true;
    }
    const sun = this.env.sun;
    const cov = this.env.cur.cover;
    const sunDelta = Math.abs(sun[0] - this._atmLastSun[0]) + Math.abs(sun[1] - this._atmLastSun[1]) + Math.abs(sun[2] - this._atmLastSun[2]);
    const covDelta = Math.abs(cov - this._atmLastCover);
    if (!this.skyDirty && !this.first && ++this._atmCooldown < 4 && sunDelta < 0.002 && covDelta < 0.004) return;
    this._atmCooldown = 0;
    this.skyDirty = false;
    this._atmLastSun[0] = sun[0]; this._atmLastSun[1] = sun[1]; this._atmLastSun[2] = sun[2];
    this._atmLastCover = cov;

    const sv = this._p('skyview', SKYVIEW_FS, { atm: true, samplers: { uTrans: 0 } });
    sv.use(); this._bind(0, L.trans); this._target(L.skyFbo, SKY_W, SKY_H); this.fs.draw();
    const pr = this._p('probe', PROBE_FS, { atm: true, lc: true, samplers: { uTrans: 0 } });
    pr.use();
    this._bind(0, L.trans);
    this.shadows.bindSampling();
    this._bind(12, this.lv.dispA); this._bind(13, this.lv.dispB);
    this._bind(14, this.dummy2D); this._bind(15, L.sky);
    this._target(L.probeFbo, 12, 1); this.fs.draw();
    this._pass();
  }

  _shadowPass(loaded, cam) {
    const gl = this.gl;
    const C = this.cfg;
    if (!C.cascades) return;
    const defs = { LAYER_LEAVES: tileLayer('leaves').toFixed(1), WIND: this.settings.wind > 0.01 ? 1 : false };
    const opaque = this._p('shadow', SHADOW_FS, { vs: SHADOW_VS, defs, samplers: { uAlbedoA: 0 } });
    const tint = this._p('tshadow', TSHADOW_FS, { vs: SHADOW_VS, defs, samplers: { uAlbedoA: 0 } });
    const cadence = this.dynLod > 0 ? [1, 3, 5, 8] : [1, 2, 4, 6];
    const maxBudget = this.dynLod > 0 ? 1 : 2;
    this.shadows.render(loaded, cam.y, { opaque, tint }, this.frameNo, (prog, e) => {
      prog.v3('uOffset', e.ox, e.oy, e.oz);
      prog.v3('uChunkWorld', e.chunk.cx * CS, 0, e.chunk.cz * CS);
    }, () => this._bind(0, this.tex.albedo, gl.TEXTURE_2D_ARRAY), cadence, maxBudget);
    this._stateReset();
  }

  // ---------- G-buffer ----------
  _gbuffer(visible, cam) {
    const gl = this.gl; const T = this.targets; const C = this.cfg;
    const defs = {
      LAYER_LEAVES: tileLayer('leaves').toFixed(1), LAYER_LAVA: tileLayer('lava').toFixed(1),
      WIND: this.settings.wind > 0.01 ? 1 : false, POM: C.pomSteps || false,
    };
    const p = this._p('gbuffer', GBUFFER_FS, { vs: GBUFFER_VS, defs, samplers: { uAlbedoA: 0, uNormalA: 1, uPbrA: 2, uHeight: 3 } });
    p.use();
    this._target(T.gFbo, this.size.rw, this.size.rh);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); gl.clearBufferfv(gl.COLOR, 1, [0.5, 0.5, 0.5, 0]); gl.clearBufferfv(gl.COLOR, 2, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    this._bind(0, this.tex.albedo, gl.TEXTURE_2D_ARRAY);
    this._bind(1, this.tex.normal, gl.TEXTURE_2D_ARRAY);
    this._bind(2, this.tex.pbr, gl.TEXTURE_2D_ARRAY);
    this._bind(3, this.lv.height);
    for (const v of visible) {
      const part = v.chunk.gpu.solid;
      if (!part) continue;
      p.v3('uOffset', v.ox, v.oy, v.oz);
      p.v3('uChunkWorld', v.chunk.cx * CS, 0, v.chunk.cz * CS);
      gl.bindVertexArray(part.vao);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
      this.stats.drawCalls++; this.stats.triangles += part.count / 3;
    }
    gl.bindVertexArray(null);
    this._stateReset();
  }

  _linearDepth() {
    const gl = this.gl; const T = this.targets;
    const p = this._p('lindepth', LINEARIZE_FS, { samplers: { uDepth: 0 } });
    p.use(); this._bind(0, T.depth); this._target(T.depthLinFbo, this.size.rw, this.size.rh); this.fs.draw();
    this._pass(); void gl;
  }

  _ssao() {
    const gl = this.gl; const T = this.targets; const C = this.cfg;
    const p = this._p('ssao', SSAO_FS, { defs: { SSAO_TAPS: C.ssaoTaps }, samplers: { uGNormal: 0, uDepthLin: 1 } });
    p.use(); p.f('uScale', T.aoScale);
    this._bind(0, T.gNormal); this._bind(1, T.depthLin);
    const aw = Math.max(8, Math.round(this.size.rw * T.aoScale)); const ah = Math.max(8, Math.round(this.size.rh * T.aoScale));
    this._target(T.aoFbo[0], aw, ah); this.fs.draw();
    const b = this._p('ssaoblur', SSAO_BLUR_FS, { samplers: { uAOIn: 0, uDepthLin: 1 } });
    b.use(); b.f('uScale', T.aoScale);
    this._bind(0, T.ao[0]); this._bind(1, T.depthLin);
    this._target(T.aoFbo[1], aw, ah); this.fs.draw();
    this._pass(); void gl;
  }

  _lighting() {
    const gl = this.gl; const T = this.targets; const S = this.settings;
    const defs = { SSAO: this.cfg.ssaoTaps ? 1 : false, CONTACT: S.contactShadows && this.cfg.cascades ? 1 : false, SSR_ON: S.reflections > 0 ? 1 : 0 };
    const p = this._p('lighting', LIGHTING_FS, { lc: true, defs, samplers: { uGAlbedo: 0, uGNormal: 1, uGMat: 2, uDepthLin: 3, uAO: 4 } });
    p.use();
    this._bindShared();
    this._bind(0, T.gAlbedo); this._bind(1, T.gNormal); this._bind(2, T.gMat); this._bind(3, T.depthLin);
    this._bind(4, this.cfg.ssaoTaps ? T.ao[1] : this.white1);
    this._target(T.sceneAFbo, this.size.rw, this.size.rh);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    this.fs.draw();
    this._pass();
  }

  _skyPass() {
    const gl = this.gl; const T = this.targets;
    const p = this._p('sky', SKY_FS, { vs: SKY_VS, lc: true, atm: true });
    p.use();
    this._bindShared();
    this._target(T.sceneAFbo, this.size.rw, this.size.rh);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
    this.fs.draw();
    this._stateReset();
    this._pass();
  }

  _clouds() {
    const gl = this.gl; const T = this.targets; const C = this.cfg;
    const steps = this.dynLod > 0 ? Math.max(8, Math.round(C.cloudSteps * 0.65)) : C.cloudSteps;
    const defs = { CLOUD_STEPS: steps, CLOUD_LIGHT_STEPS: C.cloudLightSteps, CLOUD_DETAIL: this.settings.clouds >= 2 && this.dynLod === 0 ? 1 : false };
    const p = this._p('clouds', CLOUD_FS, { lc: true, atm: true, defs, samplers: { uNoise: 0, uDepthLin: 1, uHist: 2 } });
    p.use();
    this._bindShared();
    this._bind(0, this.noise3D, gl.TEXTURE_3D); this._bind(1, T.depthLin);
    const hs = this.history.cloud; const w = Math.max(8, Math.round(this.size.rw / 2)); const h = Math.max(8, Math.round(this.size.rh / 2));
    this._bind(2, T.cloud[1 - hs]);
    p.f('uFirst', this.first ? 1 : 0);
    this._target(T.cloudFbo[hs], w, h); this.fs.draw();
    this.history.cloud = 1 - hs; this.cloudOn = true;
    this._pass();
  }

  _velocity() {
    const T = this.targets;
    const p = this._p('velocity', VELOCITY_FS, { samplers: { uDepthLin: 0 } });
    p.use(); this._bind(0, T.depthLin); this._target(T.velFbo, this.size.rw, this.size.rh); this.fs.draw();
    this._pass();
  }

  _reflections() {
    const gl = this.gl; const T = this.targets; const S = this.settings;
    const ssrSteps = this.dynLod > 0 ? 20 : (S.reflections >= 2 ? 32 : 24);
    const voxSteps = this.dynLod > 0 ? 32 : 48;
    const defs = { SSR_STEPS: ssrSteps, VOXEL_TRACE: S.reflections >= 2 ? 1 : false, VOX_STEPS: voxSteps };
    const p = this._p('ssr', SSR_FS, { lc: true, defs, samplers: { uGAlbedo: 0, uGNormal: 1, uGMat: 2, uDepthLin: 3, uScene: 4, uVoxels: 5, uLut: 6 } });
    p.use(); p.f('uScale', T.reflScale);
    this._bindShared();
    this._bind(0, T.gAlbedo); this._bind(1, T.gNormal); this._bind(2, T.gMat); this._bind(3, T.depthLin); this._bind(4, T.sceneA);
    this._bind(5, this.lv.voxels || this.dummy3D, gl.TEXTURE_3D); this._bind(6, this.lv.lutTex);
    const rw = Math.max(8, Math.round(this.size.rw * T.reflScale)); const rh = Math.max(8, Math.round(this.size.rh * T.reflScale));
    this._target(T.reflRawFbo, rw, rh); this.fs.draw();
    const hs = this.history.refl;
    const tp = this._p('ssr-temporal', SSR_TEMPORAL_FS, { samplers: { uRaw: 0, uHist: 1, uVel: 2 } });
    tp.use(); tp.f('uFirst', this.first ? 1 : 0);
    this._bind(0, T.reflRaw); this._bind(1, T.refl[1 - hs]); this._bind(2, T.vel);
    this._target(T.reflFbo[hs], rw, rh); this.fs.draw();
    this.reflTex = T.refl[hs];
    this.history.refl = 1 - hs;
    this._pass();
  }

  _volumetric() {
    const gl = this.gl; const T = this.targets; const C = this.cfg;
    const steps = this.dynLod > 0 ? Math.max(6, Math.round(C.volSteps * 0.65)) : C.volSteps;
    const p = this._p('volumetric', VOLUMETRIC_FS, { lc: true, atm: true, defs: { VOL_STEPS: steps }, samplers: { uDepthLin: 0, uHist: 1, uVel: 2 } });
    p.use(); this._bindShared();
    const hs = this.history.vol; const w = Math.max(8, Math.round(this.size.rw / 2)); const h = Math.max(8, Math.round(this.size.rh / 2));
    this._bind(0, T.depthLin); this._bind(1, T.vol[1 - hs]); this._bind(2, T.vel);
    p.f('uFirst', this.first ? 1 : 0);
    this._target(T.volFbo[hs], w, h); this.fs.draw();
    this.volTex = T.vol[hs]; this.history.vol = 1 - hs;
    this._pass(); void gl;
  }

  _composite() {
    const T = this.targets; const S = this.settings;
    const reflOn = S.reflections > 0 && this.dynLod < 2 && this.reflTex;
    const volOn = this.cfg.volSteps && this.dynLod < 2 && this.volTex;
    const defs = { REFL: reflOn ? 1 : false, CLOUDS: this.cloudOn ? 1 : false, VOLUMETRIC: volOn ? 1 : false };
    const p = this._p('composite', COMPOSITE_FS, { lc: true, defs, samplers: { uScene: 0, uDepthLin: 1, uRefl: 2, uCloud: 3, uVolTex: 4 } });
    p.use(); this._bindShared();
    this._bind(0, T.sceneA); this._bind(1, T.depthLin);
    this._bind(2, reflOn ? this.reflTex : this.dummy2D);
    this._bind(3, this.cloudOn ? T.cloud[1 - this.history.cloud] : this.dummy2D);
    this._bind(4, volOn ? this.volTex : this.dummy2D);
    this._target(T.sceneBFbo, this.size.rw, this.size.rh);
    this.fs.draw();
    this._pass();
  }

  // ---------- water + glass ----------
  _transparents(visible, cam) {
    const gl = this.gl; const T = this.targets; const S = this.settings;
    let hasWater = false;
    const glass = this._glassList;
    glass.length = 0;
    for (let i = 0; i < visible.length; i++) {
      const v = visible[i];
      if (v.chunk.gpu.water) hasWater = true;
      if (v.chunk.gpu.glass) glass.push(v);
    }
    const hasGlass = glass.length > 0;
    if (!hasWater && !hasGlass && !this.env.underwater) return;
    // copy the finished opaque scene so water can refract it
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, T.sceneBFbo.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, T.refrFbo.fbo);
    gl.blitFramebuffer(0, 0, this.size.rw, this.size.rh, 0, 0, this.size.rw, this.size.rh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    const w = this.size.rw; const h = this.size.rh;
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    if (hasWater) {
      const defs = {
        WATER_LAYERS: S.water >= 1 ? 4 : 2, WATER_SSR: S.water >= 1 ? 1 : false,
        WATER_RIPPLES: S.water >= 2 ? 1 : false, WATER_FOAM: S.water >= 2 ? 1 : false,
      };
      const p = this._p('water', WATER_FS, { vs: TRANSPARENT_VS, lc: true, defs, samplers: { uScene: 0, uDepthLin: 1 } });
      p.use(); this._bindShared();
      this._bind(0, T.refr); this._bind(1, T.depthLin);
      this._target(T.sceneBVelFbo, w, h);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      gl.depthMask(false); gl.disable(gl.BLEND);
      for (let i = 0; i < visible.length; i++) {
        const v = visible[i];
        const part = v.chunk.gpu.water;
        if (!part) continue;
        p.v3('uOffset', v.ox, v.oy, v.oz);
        gl.bindVertexArray(part.vao);
        gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
        this.stats.drawCalls++; this.stats.triangles += part.count / 3;
      }
    }
    if (hasGlass) {
      const p = this._p('glass', GLASS_FS, { vs: TRANSPARENT_VS, lc: true, samplers: { uAlbedoA: 0, uNormalA: 1, uPbrA: 2 } });
      p.use(); this._bindShared();
      this._bind(0, this.tex.albedo, gl.TEXTURE_2D_ARRAY); this._bind(1, this.tex.normal, gl.TEXTURE_2D_ARRAY); this._bind(2, this.tex.pbr, gl.TEXTURE_2D_ARRAY);
      this._target(T.sceneBGlassFbo, w, h);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      // visible is already sorted near-to-far, so iterate glass far-to-near in reverse
      for (let i = glass.length - 1; i >= 0; i--) {
        const v = glass[i];
        const part = v.chunk.gpu.glass;
        p.v3('uOffset', v.ox, v.oy, v.oz);
        gl.bindVertexArray(part.vao);
        gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
        this.stats.drawCalls++; this.stats.triangles += part.count / 3;
      }
    }
    gl.bindVertexArray(null);
    this._stateReset();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    void cam;
  }

  _particles() {
    const gl = this.gl; const T = this.targets; const env = this.env;
    const rain = env.precip.rain; const snow = env.precip.snow;
    const amount = Math.max(rain, snow);
    if (amount < 0.03) return;
    const isSnow = snow > rain ? 1 : 0;
    const count = Math.round((isSnow ? 3000 : 4500) * (this.settings.clouds >= 2 ? 1 : 0.6));
    const vsExtra = LIGHTCORE + 'uniform usampler2D uHeightP;\n';
    const p = this.cache.get('particles', this._src(PARTICLE_VS, vsExtra), this._src(PARTICLE_FS, ''), this._lcDefs(), (pp) => {
      pp.bindBlock('Frame', FRAME_BINDING);
      pp.samplers({ ...LC_SAMPLERS, uHeightP: 4 });
    });
    p.use(); this._bindShared();
    this._bind(4, this.lv.height);
    p.f('uSnow', isSnow); p.f('uAmount', amount);
    this._target(T.sceneBFbo, this.size.rw, this.size.rh);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.fs.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    this._stateReset();
    this._pass();
  }

  // ---------- post ----------
  _post(opts) {
    const gl = this.gl; const T = this.targets; const S = this.settings; const C = this.cfg;
    const w = this.size.rw; const h = this.size.rh;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    let src = T.sceneB;
    // temporal anti-aliasing
    if (C.taa) {
      const p = this._p('taa', TAA_FS, { samplers: { uScene: 0, uHist: 1, uVel: 2, uDepthLin: 3 } });
      p.use();
      const hs = this.history.taa;
      this._bind(0, T.sceneB); this._bind(1, T.taa[1 - hs]); this._bind(2, T.vel); this._bind(3, T.depthLin);
      p.f('uFirst', this.first ? 1 : 0);
      this._target(T.taaFbo[hs], w, h); this.fs.draw();
      src = T.taa[hs]; this.history.taa = 1 - hs;
      this._pass();
    }
    // exposure: log luminance -> mips -> adaptation
    {
      const lp = this._p('lum', LUM_FS, { samplers: { uScene: 0 } });
      lp.use(); this._bind(0, src); this._target(T.lumFbo, 128, 128); this.fs.draw();
      gl.bindTexture(gl.TEXTURE_2D, T.lum); gl.generateMipmap(gl.TEXTURE_2D);
      const ap = this._p('adapt', ADAPT_FS, { samplers: { uLum: 0, uPrev: 1 } });
      ap.use();
      const es = this.history.expo;
      this._bind(0, T.lum); this._bind(1, T.expo[1 - es]);
      ap.f('uDt', Math.min(0.1, this.frameMs / 1000)); ap.f('uMaxLevel', 7);
      ap.v4('uExpo', -6, 3.5, 1.6, S.exposure); ap.f('uAuto', S.autoExposure ? 1 : 0);
      this._target(T.expoFbo[es], 1, 1); this.fs.draw();
      this.expoTex = T.expo[es]; this.history.expo = 1 - es;
      this._pass();
    }
    // bloom
    let bloomTex = this.dummy2D;
    if (S.bloom > 0.001 || S.lensFlare) {
      const dp = this._p('bloom-down', BLOOM_DOWN_FS, { samplers: { uSrc: 0 } });
      dp.use();
      let prev = src; let pw = w; let ph = h;
      for (let i = 0; i < BLOOM_LEVELS; i++) {
        const [bw, bh] = T.bloomSizes[i];
        this._bind(0, prev); dp.v2('uTexel', 1 / pw, 1 / ph); dp.f('uFirst', i === 0 ? 1 : 0);
        this._target(T.bloomFbo[i], bw, bh); this.fs.draw();
        prev = T.bloom[i]; pw = bw; ph = bh;
      }
      const up = this._p('bloom-up', BLOOM_UP_FS, { samplers: { uSrc: 0 } });
      up.use();
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      // upsample chain: level i = down[i] + upsampled(level i+1)
      let cur = T.bloom[BLOOM_LEVELS - 1];
      for (let i = BLOOM_LEVELS - 2; i >= 0; i--) {
        const [bw, bh] = T.bloomSizes[i]; const [sw, sh] = T.bloomSizes[i + 1];
        gl.disable(gl.BLEND);
        this._bind(0, T.bloom[i]);
        // copy down level i into the up target, then add the blurred smaller level on top
        const cp = this._p('bloom-copy', `#version 300 es\nin vec2 vUV; uniform sampler2D uSrc; out vec4 o; void main(){ o = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0); }`, { samplers: { uSrc: 0 } });
        cp.use(); this._target(T.bloomUpFbo[i], bw, bh); this.fs.draw();
        up.use(); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        this._bind(0, cur); up.v2('uTexel', 1 / sw, 1 / sh);
        this.fs.draw();
        cur = T.bloomUp[i];
      }
      gl.disable(gl.BLEND);
      bloomTex = cur;
      this._pass();
    }
    // final composite at canvas resolution
    const defs = { SHARPEN: S.sharpen > 0.01 ? 1 : false, FLARE: S.lensFlare && S.bloom > 0 ? 1 : false };
    const fp = this._p('final', FINAL_FS, { defs, samplers: { uScene: 0, uBloom: 1, uExposure: 2 } });
    fp.use();
    this._bind(0, src); this._bind(1, bloomTex); this._bind(2, this.expoTex);
    fp.v4('uPost', S.bloom > 0 ? S.bloom : 0.0001, S.lensFlare ? 0.35 : 0, S.sharpen, S.autoExposure ? 1 : 0);
    // sun on screen for lens flare
    const sd = this.env.sun;
    const q = this._sunQ;
    q[0] = this.viewProjU[0] * sd[0] + this.viewProjU[4] * sd[1] + this.viewProjU[8] * sd[2];
    q[1] = this.viewProjU[1] * sd[0] + this.viewProjU[5] * sd[1] + this.viewProjU[9] * sd[2];
    q[2] = this.viewProjU[3] * sd[0] + this.viewProjU[7] * sd[1] + this.viewProjU[11] * sd[2];
    const onScreen = q[2] > 0.05 ? Math.max(0, 1 - Math.max(Math.abs(q[0] / q[2]), Math.abs(q[1] / q[2])) * 0.8) : 0;
    fp.v4('uSunScr', q[0] / (q[2] || 1) * 0.5 + 0.5, q[1] / (q[2] || 1) * 0.5 + 0.5, onScreen * this.env.sunVisible * (1 - this.env.cur.overcast * 0.8) * (1 - this.env.underwater), 1);
    const cw = this.size.w; const ch = this.size.h;
    if (C.fxaa) {
      this._target(T.ldrFbo, cw, ch); this.fs.draw();
      const fx = this._p('fxaa', FXAA_FS, { samplers: { uImg: 0 } });
      fx.use(); this._bind(0, T.ldr); this._target(null, cw, ch); this.fs.draw();
    } else { this._target(null, cw, ch); this.fs.draw(); }
    this._pass();
    void opts;
  }

  /** Called by the renderer when chunk geometry changes (invalidates cached shadow cascades). */
  geometryChanged() { this.shadows.version++; }

  dispose() {
    this._freeTargets();
    this.cache.dispose();
  }
}

function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

void TILE_SIZE; void generateTileSet;
