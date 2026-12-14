// WebGL2 renderer: texture-array atlas, per-chunk VAOs, sky, fog, frustum culling and a water pass.
// Rendering is camera-relative (chunk offsets are computed in double precision on the CPU),
// so there is no jitter far from the origin.

import { CHUNK_SIZE as CS, WORLD_HEIGHT as H } from '../config.js';
import { TILE_SIZE } from '../world/textures.js';
import { VERTEX_FLOATS } from '../world/mesher.js';
import {
  mat4Perspective, mat4ViewDir, mat4Mul, lookDirection, frustumPlanes, boxInFrustum,
} from '../util/math.js';

const STRIDE = VERTEX_FLOATS * 4;

const WORLD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in float aLayer;
layout(location = 3) in float aLight;
uniform mat4 uViewProj;
uniform vec3 uOffset;
out vec2 vUV;
flat out float vLayer;
out float vLight;
out float vDist;
void main() {
  vec3 p = aPos + uOffset;
  gl_Position = uViewProj * vec4(p, 1.0);
  vUV = aUV;
  vLayer = aLayer;
  vLight = aLight;
  vDist = length(p);
}`;

const WORLD_FS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uTex;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uCutout;
in vec2 vUV;
flat in float vLayer;
in float vLight;
in float vDist;
out vec4 outColor;
void main() {
  vec4 c = texture(uTex, vec3(vUV, vLayer));
  if (uCutout > 0.5 && c.a < 0.5) discard;
  vec3 rgb = c.rgb * vLight;
  float f = clamp((vDist - uFogNear) / max(uFogFar - uFogNear, 0.001), 0.0, 1.0);
  rgb = mix(rgb, uFogColor, f * f * (3.0 - 2.0 * f));
  outColor = vec4(rgb, uCutout > 0.5 ? 1.0 : c.a);
}`;

const SKY_VS = `#version 300 es
precision highp float;
out vec2 vNdc;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vNdc = p * 2.0 - 1.0;
  gl_Position = vec4(vNdc, 0.9999, 1.0);
}`;

const SKY_FS = `#version 300 es
precision highp float;
uniform vec3 uFwd;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uSunDir;
uniform float uUnderwater;
in vec2 vNdc;
out vec4 outColor;
void main() {
  vec3 d = normalize(uFwd + vNdc.x * uRight + vNdc.y * uUp);
  float h = d.y;
  vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
  col = mix(col, uHorizon, clamp(-h * 5.0, 0.0, 1.0));
  float sd = max(dot(d, uSunDir), 0.0);
  col += vec3(1.0, 0.93, 0.7) * smoothstep(0.9993, 0.9997, sd);
  col += vec3(1.0, 0.85, 0.55) * pow(sd, 48.0) * 0.28;
  outColor = vec4(mix(col, uHorizon, uUnderwater), 1.0);
}`;

const SKY_HORIZON = [0.7, 0.84, 0.94];
const SKY_ZENITH = [0.36, 0.58, 0.92];
const WATER_FOG = [0.08, 0.22, 0.5];
const SUN_DIR = (() => {
  const v = [0.45, 0.62, 0.35];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
  return p;
}

function uniforms(gl, prog, names) {
  const out = {};
  for (const n of names) out[n] = gl.getUniformLocation(prog, n);
  return out;
}

// ---------- optional post-processing ("shaders"): original Mixcraft effects, off by default path costs nothing ----------

const POST_VS = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// Separable 9-tap gaussian blur; with uThresh > 0 it also keeps only the bright parts of the image (for bloom).
const BLUR_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uDir;
uniform float uThresh;
in vec2 vUV;
out vec4 o;
vec3 tap(vec2 uv) {
  vec3 c = texture(uTex, uv).rgb;
  if (uThresh > 0.0) c *= smoothstep(uThresh, uThresh + 0.35, dot(c, vec3(0.299, 0.587, 0.114)));
  return c;
}
void main() {
  vec3 c = tap(vUV) * 0.227027;
  c += (tap(vUV + uDir) + tap(vUV - uDir)) * 0.1945946;
  c += (tap(vUV + uDir * 2.0) + tap(vUV - uDir * 2.0)) * 0.1216216;
  c += (tap(vUV + uDir * 3.0) + tap(vUV - uDir * 3.0)) * 0.054054;
  c += (tap(vUV + uDir * 4.0) + tap(vUV - uDir * 4.0)) * 0.016216;
  o = vec4(c, 1.0);
}`;

// Final composite: bloom, saturation + contrast, filmic tone curve (Narkowicz ACES fit), warm tint, vignette.
const COMP_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomOn;
in vec2 vUV;
out vec4 o;
void main() {
  vec3 c = texture(uScene, vUV).rgb;
  c += texture(uBloom, vUV).rgb * 0.9 * uBloomOn;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, 1.22);
  c *= vec3(1.04, 1.0, 0.94);
  c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
  c = pow(c, vec3(0.96));
  vec2 d = vUV - 0.5;
  c *= 1.0 - smoothstep(0.35, 0.85, length(d * vec2(1.0, 0.85))) * 0.45;
  o = vec4(c, 1.0);
}`;

export class Renderer {
  /** @param {HTMLCanvasElement} canvas @param {Uint8Array[]} tiles 16x16 RGBA tiles, one per texture layer */
  constructor(canvas, tiles) {
    this.canvas = canvas;
    this.tiles = tiles;
    this.contextLost = false;
    this.onContextRestored = null;
    this.pixelRatioCap = 2;
    this.stats = { drawCalls: 0, triangles: 0, visibleChunks: 0 };
    this.shaders = { enabled: false, bloom: true };
    this.post = null;
    this.proj = new Float32Array(16);
    this.view = new Float32Array(16);
    this.viewProj = new Float32Array(16);
    this.planes = new Float32Array(24);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      try {
        this._initGL();
        this.contextLost = false;
        if (this.onContextRestored) this.onContextRestored();
      } catch (err) {
        console.error('Failed to restore WebGL context', err);
      }
    });

    this._initGL();
    this.resize();
  }

  _initGL() {
    const gl = this.canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: true, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not supported by this browser or device.');
    this.gl = gl;

    this.worldProg = program(gl, WORLD_VS, WORLD_FS);
    this.worldU = uniforms(gl, this.worldProg, [
      'uViewProj', 'uOffset', 'uTex', 'uFogColor', 'uFogNear', 'uFogFar', 'uCutout',
    ]);
    this.skyProg = program(gl, SKY_VS, SKY_FS);
    this.skyU = uniforms(gl, this.skyProg, [
      'uFwd', 'uRight', 'uUp', 'uHorizon', 'uZenith', 'uSunDir', 'uUnderwater',
    ]);
    this.emptyVao = gl.createVertexArray();
    this.blurProg = program(gl, POST_VS, BLUR_FS);
    this.blurU = uniforms(gl, this.blurProg, ['uTex', 'uDir', 'uThresh']);
    this.compProg = program(gl, POST_VS, COMP_FS);
    this.compU = uniforms(gl, this.compProg, ['uScene', 'uBloom', 'uBloomOn']);
    this.post = null; // framebuffers are (re)created lazily for the current size

    // Texture array: one 16x16 layer per tile, with mipmaps and no bleeding between tiles.
    const layers = this.tiles.length;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    const levels = Math.floor(Math.log2(TILE_SIZE)) + 1;
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, TILE_SIZE, TILE_SIZE, layers);
    for (let i = 0; i < layers; i++) {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TILE_SIZE, TILE_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.tiles[i]);
    }
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.texture = tex;

    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.pixelRatioCap);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** Turns the post-processing shaders on/off. opts: { enabled, bloom } */
  setShaders(opts) {
    Object.assign(this.shaders, opts);
    if (!this.shaders.enabled) this._freePost();
  }

  _freePost() {
    const p = this.post;
    if (!p || !this.gl) return;
    const gl = this.gl;
    for (const t of p.tex) gl.deleteTexture(t);
    for (const f of p.fbo) gl.deleteFramebuffer(f);
    gl.deleteRenderbuffer(p.depth);
    this.post = null;
  }

  _ensurePost(w, h) {
    const gl = this.gl;
    if (this.post && this.post.w === w && this.post.h === h) return this.post;
    this._freePost();
    const bw = Math.max(1, w >> 1), bh = Math.max(1, h >> 1);
    const mk = (tw, th) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const fb = (t, depth) => {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      if (depth) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      return f;
    };
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    const tex = [mk(w, h), mk(bw, bh), mk(bw, bh)]; // scene, bloom A, bloom B
    const fbo = [fb(tex[0], depth), fb(tex[1], null), fb(tex[2], null)];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.post = { w, h, bw, bh, tex, fbo, depth };
    return this.post;
  }

  _runPost(w, h) {
    const gl = this.gl, p = this.post, b = this.blurU;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    const bloom = this.shaders.bloom;
    if (bloom) {
      gl.useProgram(this.blurProg);
      gl.uniform1i(b.uTex, 0);
      gl.viewport(0, 0, p.bw, p.bh);
      gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo[1]); // bright pass + horizontal blur
      gl.bindTexture(gl.TEXTURE_2D, p.tex[0]);
      gl.uniform2f(b.uDir, 1.5 / p.bw, 0);
      gl.uniform1f(b.uThresh, 0.62);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo[2]); // vertical blur
      gl.bindTexture(gl.TEXTURE_2D, p.tex[1]);
      gl.uniform2f(b.uDir, 0, 1.5 / p.bh);
      gl.uniform1f(b.uThresh, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.compProg);
    gl.bindTexture(gl.TEXTURE_2D, p.tex[0]);
    gl.uniform1i(this.compU.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, p.tex[2]);
    gl.uniform1i(this.compU.uBloom, 1);
    gl.uniform1f(this.compU.uBloomOn, bloom ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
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
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, STRIDE, 20);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, STRIDE, 24);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, count: part.indices.length };
  }

  _freePart(p) {
    if (!p) return;
    const gl = this.gl;
    gl.deleteVertexArray(p.vao);
    gl.deleteBuffer(p.vbo);
    gl.deleteBuffer(p.ibo);
  }

  /** Uploads (or replaces) the GPU mesh of a chunk. */
  setChunkMesh(chunk, data) {
    if (this.contextLost) return;
    this.freeChunk(chunk);
    if (!data.solid && !data.water) return;
    chunk.gpu = {
      solid: data.solid ? this._makePart(data.solid) : null,
      water: data.water ? this._makePart(data.water) : null,
    };
  }

  freeChunk(chunk) {
    if (!chunk.gpu) return;
    if (!this.contextLost) {
      this._freePart(chunk.gpu.solid);
      this._freePart(chunk.gpu.water);
    }
    chunk.gpu = null;
  }

  /**
   * Draws one frame.
   * @param {{x:number,y:number,z:number,yaw:number,pitch:number,fov:number}} cam
   * @param {Iterable<import('../world/chunk.js').Chunk>} chunks
   * @param {{renderDistance:number, underwater:boolean}} opts
   */
  render(cam, chunks, opts) {
    if (this.contextLost) return;
    const gl = this.gl;
    this.resize();
    const w = this.canvas.width;
    const h = this.canvas.height;
    gl.viewport(0, 0, w, h);
    const post = this.shaders.enabled;
    if (post) {
      this._ensurePost(w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.post.fbo[0]);
      gl.viewport(0, 0, w, h);
    }

    const underwater = !!opts.underwater;
    const fogColor = underwater ? WATER_FOG : SKY_HORIZON;
    const fogFar = underwater ? 22 : Math.max(32, opts.renderDistance * CS - 6);
    const fogNear = underwater ? 0 : fogFar * 0.55;

    const fwd = lookDirection(cam.yaw, cam.pitch);
    mat4Perspective(this.proj, (cam.fov * Math.PI) / 180, w / h, 0.08, fogFar + CS * 3);
    mat4ViewDir(this.view, fwd, [0, 1, 0]);
    mat4Mul(this.viewProj, this.proj, this.view);
    frustumPlanes(this.viewProj, this.planes);

    gl.clearColor(fogColor[0], fogColor[1], fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // --- sky ---
    const tanY = Math.tan((cam.fov * Math.PI) / 360);
    const tanX = tanY * (w / h);
    const right = [-fwd[2], 0, fwd[0]];
    const rl = Math.hypot(right[0], right[2]) || 1;
    right[0] /= rl; right[2] /= rl;
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];
    // up = right x fwd, so flip sign if needed to point upwards.
    const upSign = up[1] >= 0 ? 1 : -1;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.skyProg);
    const s = this.skyU;
    gl.uniform3f(s.uFwd, fwd[0], fwd[1], fwd[2]);
    gl.uniform3f(s.uRight, right[0] * tanX, right[1] * tanX, right[2] * tanX);
    gl.uniform3f(s.uUp, up[0] * tanY * upSign, up[1] * tanY * upSign, up[2] * tanY * upSign);
    gl.uniform3fv(s.uHorizon, SKY_HORIZON);
    gl.uniform3fv(s.uZenith, SKY_ZENITH);
    gl.uniform3fv(s.uSunDir, SUN_DIR);
    gl.uniform1f(s.uUnderwater, underwater ? 1 : 0);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // --- collect visible chunks ---
    const visible = [];
    for (const c of chunks) {
      if (!c.gpu) continue;
      const ox = c.cx * CS - cam.x;
      const oz = c.cz * CS - cam.z;
      const top = Math.min(H, c.maxY + 2);
      if (!boxInFrustum(this.planes, ox, -cam.y, oz, ox + CS, top - cam.y, oz + CS)) continue;
      visible.push({ c, ox, oy: -cam.y, oz, d2: (ox + 8) * (ox + 8) + (oz + 8) * (oz + 8) });
    }

    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.worldProg);
    const u = this.worldU;
    gl.uniformMatrix4fv(u.uViewProj, false, this.viewProj);
    gl.uniform3fv(u.uFogColor, fogColor);
    gl.uniform1f(u.uFogNear, fogNear);
    gl.uniform1f(u.uFogFar, fogFar);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.uniform1i(u.uTex, 0);

    let draws = 0;
    let tris = 0;

    // --- opaque + cutout pass ---
    gl.enable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.uniform1f(u.uCutout, 1);
    for (const v of visible) {
      const part = v.c.gpu.solid;
      if (!part) continue;
      gl.uniform3f(u.uOffset, v.ox, v.oy, v.oz);
      gl.bindVertexArray(part.vao);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
      draws++;
      tris += part.count / 3;
    }

    // --- water pass: far to near, blended, no depth writes, both faces ---
    visible.sort((a, b) => b.d2 - a.d2);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniform1f(u.uCutout, 0);
    for (const v of visible) {
      const part = v.c.gpu.water;
      if (!part) continue;
      gl.uniform3f(u.uOffset, v.ox, v.oy, v.oz);
      gl.bindVertexArray(part.vao);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
      draws++;
      tris += part.count / 3;
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);

    if (post) this._runPost(w, h);

    this.stats.drawCalls = draws;
    this.stats.triangles = tris;
    this.stats.visibleChunks = visible.length;
  }
}
