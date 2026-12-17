// Renderer facade. Owns the WebGL2 context, the texture arrays and the GPU meshes, and picks a pipeline:
//   - Engine (engine/): the full shader engine (deferred PBR, shadows, voxel GI, atmosphere, water, TAA ...)
//   - LegacyPipeline (legacy.js): the original lightweight renderer, used when shaders are off or unsupported.
// If the engine cannot run (missing float render targets, a shader that fails to compile on this GPU) the
// renderer says so via `engineError` and falls back to the legacy pipeline instead of showing a broken image.

import { TILE_SIZE, generateTileSet } from '../world/textures.js';
import { VERTEX_FLOATS } from '../world/mesher.js';
import { LegacyPipeline } from './legacy.js';
import { Engine } from './engine/engine.js';
import { sanitize, PRESETS } from './quality.js';

const STRIDE = VERTEX_FLOATS * 4;

export class Renderer {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.contextLost = false;
    this.onContextRestored = null;
    this.pixelRatioCap = 1;
    this.targetFps = 120;
    this.customTileSet = null;
    this.stats = { drawCalls: 0, triangles: 0, visibleChunks: 0 };
    this.shaders = { enabled: false, bloom: true };
    this.shaderSettings = sanitize(PRESETS[1]);
    this.engine = null;
    this.engineError = null;
    this.engineSupported = false;
    this.engineFrames = 0;

    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.contextLost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
      try {
        this._initGL();
        this.contextLost = false;
        if (this.onContextRestored) this.onContextRestored();
      } catch (err) { console.error('Failed to restore WebGL context', err); }
    });
    this._initGL();
    this.resize();
  }

  _initGL() {
    const gl = this.canvas.getContext('webgl2', { antialias: false, alpha: false, depth: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not supported by this browser or device.');
    this.gl = gl;
    const set = this.customTileSet || generateTileSet();
    const layers = set.albedo.length;
    const levels = Math.floor(Math.log2(TILE_SIZE)) + 1;
    const make = (images, internal, label) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, internal, TILE_SIZE, TILE_SIZE, layers);
      for (let i = 0; i < layers; i++) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TILE_SIZE, TILE_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, images[i]);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
      void label;
      return t;
    };
    this.texLegacy = make(set.albedo, gl.RGBA8, 'albedo');
    this.legacy = new LegacyPipeline(gl, this.texLegacy);
    this.legacy.setShaders(this.shaders);
    this.engine = null;
    this.engineSupported = Engine.supported(gl);
    this.texEngine = null;
    if (this.engineSupported) {
      this.texEngine = {
        albedo: make(set.albedo, gl.SRGB8_ALPHA8, 'albedo-srgb'),
        normal: make(set.normal, gl.RGBA8, 'normal'),
        pbr: make(set.pbr, gl.RGBA8, 'pbr'),
      };
    }
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.pixelRatioCap);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  /** Legacy-path options and the master shaders switch. opts: { enabled, bloom } */
  setShaders(opts) {
    Object.assign(this.shaders, opts);
    if (this.legacy) this.legacy.setShaders({ enabled: this.shaders.legacyPost ?? !!this.shaders.enabled, bloom: this.shaders.bloom });
    if (!this.shaders.enabled && this.engine) { this.engine.dispose(); this.engine = null; }
  }

  /** Shader engine settings (see quality.js). Applies immediately. */
  setShaderSettings(s) {
    this.shaderSettings = sanitize(s);
    if (this.engine) {
      try { this.engine.setSettings(this.shaderSettings); } catch (e) { this._engineFailed(e); }
    }
  }

  setPixelRatioCap(cap) {
    this.pixelRatioCap = Math.max(0.5, Math.min(2, Number(cap) || 1));
    this.resize();
  }

  setTargetFps(fps) {
    this.targetFps = Math.max(30, Number(fps) || 60);
    if (this.engine) this.engine.targetFps = this.targetFps;
  }

  /** Hot-swaps the 26-layer albedo/normal/pbr tile arrays on GPU without recreating shaders or chunk meshes. */
  updateTileSet(set) {
    if (!set || !set.albedo || this.contextLost) return;
    this.customTileSet = set;
    const gl = this.gl;
    const layers = set.albedo.length;
    const upload = (tex, images) => {
      if (!tex || !images) return;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
      for (let i = 0; i < layers; i++) {
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TILE_SIZE, TILE_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, images[i]);
      }
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    };
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    upload(this.texLegacy, set.albedo);
    if (this.texEngine) {
      upload(this.texEngine.albedo, set.albedo);
      upload(this.texEngine.normal, set.normal);
      upload(this.texEngine.pbr, set.pbr);
    }
    if (this.engine && this.engine.lv) {
      this.engine.lv.updateLut(set.albedo);
    }
  }

  get engineActive() { return !!this.shaders.enabled && this.engineSupported && !this.engineError; }

  _ensureEngine() {
    if (this.engine || !this.engineActive) return;
    try {
      this.engine = new Engine(this.gl, this.texEngine);
      this.engine.targetFps = this.targetFps;
      this.engine.setSettings(this.shaderSettings);
      if (this.customTileSet && this.engine.lv) this.engine.lv.updateLut(this.customTileSet.albedo);
    } catch (e) { this._engineFailed(e); }
  }

  _engineFailed(e) {
    console.error('Shader engine disabled:', e);
    this.engineErrorFull = String(e && e.message ? e.message : e);
    this.engineError = this.engineErrorFull.split('\n')[0];
    if (this.engine) { try { this.engine.dispose(); } catch (err) { /* ignore */ } }
    this.engine = null;
    if (this.onEngineError) this.onEngineError(this.engineError);
  }

  _makePart(part) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, part.verts, gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.indices, gl.STATIC_DRAW);
    const attrs = [[3, 0], [2, 12], [1, 20], [1, 24], [1, 28]];
    attrs.forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, STRIDE, off); });
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, count: part.indices.length };
  }

  _freePart(p) {
    if (!p) return;
    const gl = this.gl;
    gl.deleteVertexArray(p.vao); gl.deleteBuffer(p.vbo); gl.deleteBuffer(p.ibo);
  }

  /** Uploads (or replaces) the GPU meshes of a chunk. */
  setChunkMesh(chunk, data) {
    if (this.contextLost) return;
    this.freeChunk(chunk);
    chunk.vxDirty = true; // block data must be re-sent to the light volume
    if (this.engine) this.engine.geometryChanged();
    if (!data.solid && !data.water && !data.glass) return;
    chunk.gpu = {
      solid: data.solid ? this._makePart(data.solid) : null,
      water: data.water ? this._makePart(data.water) : null,
      glass: data.glass ? this._makePart(data.glass) : null,
    };
  }

  freeChunk(chunk) {
    if (!chunk.gpu) return;
    if (!this.contextLost) for (const k of ['solid', 'water', 'glass']) this._freePart(chunk.gpu[k]);
    chunk.gpu = null;
    if (this.engine) this.engine.geometryChanged();
  }

  /**
   * @param {{x:number,y:number,z:number,yaw:number,pitch:number,fov:number}} cam
   * @param {Iterable<object>} chunks
   * @param {{renderDistance:number, underwater:boolean}} opts
   */
  render(cam, chunks, opts) {
    if (this.contextLost) return;
    this.resize();
    const w = this.canvas.width; const h = this.canvas.height;
    this._ensureEngine();
    if (this.engine) {
      try {
        this.engine.render(cam, chunks, opts, w, h);
        this.engineFrames++;
        const e = this.engine.stats;
        this.stats = { drawCalls: e.drawCalls, triangles: e.triangles, visibleChunks: e.visibleChunks, engine: true };
        return;
      } catch (err) { this._engineFailed(err); }
    }
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.gl.viewport(0, 0, w, h);
    this.stats = this.legacy.render(cam, chunks, opts, w, h);
  }
}
