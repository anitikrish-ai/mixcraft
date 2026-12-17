// Graphics abstraction layer: thin helpers over WebGL2 used by every render module.
//   - Program: compiled + linked shader with cached uniform locations and optional #define permutations
//   - UniformBlock: std140 block built from a field list, so GLSL and JS can never disagree on offsets
//   - Render-target helpers for 2D, 2D-array and 3D textures, framebuffers and fullscreen draws

export const FULLSCREEN_VS = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function withDefines(src, defines) {
  if (!defines) return src;
  let text = '';
  for (const k of Object.keys(defines)) {
    const v = defines[k];
    if (v === false || v === undefined || v === null) continue;
    text += `#define ${k} ${v === true ? 1 : v}\n`;
  }
  return src.replace('#version 300 es', '#version 300 es\n' + text);
}

function numbered(src, log) {
  // Annotate the failing lines so a compile error in a 400-line shader is findable.
  const lines = src.split('\n');
  const bad = new Set();
  for (const m of log.matchAll(/ERROR:\s*\d+:(\d+)/g)) bad.add(Number(m[1]));
  const out = [];
  for (const n of bad) {
    for (let i = Math.max(1, n - 1); i <= Math.min(lines.length, n + 1); i++) out.push(`${i}: ${lines[i - 1]}`);
    out.push('---');
  }
  return out.join('\n');
}

export function compileShader(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || '';
    gl.deleteShader(sh);
    throw new Error(`Shader compile failed (${label}):\n${log}\n${numbered(src, log)}`);
  }
  return sh;
}

export class Program {
  constructor(gl, label, vs, fs, defines) {
    this.gl = gl;
    this.label = label;
    const v = compileShader(gl, gl.VERTEX_SHADER, withDefines(vs, defines), label + ' (vertex)');
    const f = compileShader(gl, gl.FRAGMENT_SHADER, withDefines(fs, defines), label + ' (fragment)');
    const p = gl.createProgram();
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`Program link failed (${label}): ${gl.getProgramInfoLog(p)}`);
    }
    gl.deleteShader(v);
    gl.deleteShader(f);
    this.prog = p;
    this.locs = new Map();
  }

  use() { this.gl.useProgram(this.prog); return this; }

  loc(name) {
    let l = this.locs.get(name);
    if (l === undefined) { l = this.gl.getUniformLocation(this.prog, name); this.locs.set(name, l); }
    return l;
  }

  /** Assigns texture units to sampler uniforms once: { uAlbedo: 0, uNormal: 1, ... }. */
  samplers(map) {
    const gl = this.gl;
    gl.useProgram(this.prog);
    for (const k of Object.keys(map)) {
      const l = this.loc(k);
      if (l !== null) gl.uniform1i(l, map[k]);
    }
    return this;
  }

  bindBlock(name, binding) {
    const gl = this.gl;
    const idx = gl.getUniformBlockIndex(this.prog, name);
    if (idx !== gl.INVALID_INDEX) gl.uniformBlockBinding(this.prog, idx, binding);
    return this;
  }

  i(name, v) { const l = this.loc(name); if (l !== null) this.gl.uniform1i(l, v); return this; }
  f(name, v) { const l = this.loc(name); if (l !== null) this.gl.uniform1f(l, v); return this; }
  v2(name, a, b) { const l = this.loc(name); if (l !== null) this.gl.uniform2f(l, a, b); return this; }
  v3(name, a, b, c) { const l = this.loc(name); if (l !== null) this.gl.uniform3f(l, a, b, c); return this; }
  v4(name, a, b, c, d) { const l = this.loc(name); if (l !== null) this.gl.uniform4f(l, a, b, c, d); return this; }
  m4(name, m) { const l = this.loc(name); if (l !== null) this.gl.uniformMatrix4fv(l, false, m); return this; }

  dispose() { this.gl.deleteProgram(this.prog); }
}

/** Caches programs by label + defines, so a settings change only compiles permutations it has not used before. */
export class ProgramCache {
  constructor(gl) {
    this.gl = gl;
    this.map = new Map();
    this.compiles = 0;
  }

  get(label, vs, fs, defines = null, setup = null) {
    const key = label + '|' + (defines ? JSON.stringify(defines) : '');
    let p = this.map.get(key);
    if (!p) {
      p = new Program(this.gl, label, vs, fs, defines);
      this.compiles++;
      if (setup) setup(p);
      this.map.set(key, p);
    }
    return p;
  }

  dispose() {
    for (const p of this.map.values()) p.dispose();
    this.map.clear();
  }
}

// ---------- std140 uniform block built from a field list ----------

const FIELD_SIZE = { vec4: 4, mat4: 16 };

/**
 * fields: [['mat4', 'uViewProj'], ['vec4', 'uCamPos'], ['vec4[4]', 'uCascade']] ...
 * Only vec4 / mat4 (and arrays of them) are allowed: those have no std140 padding surprises.
 */
export class UniformBlock {
  constructor(gl, name, binding, fields) {
    this.gl = gl;
    this.name = name;
    this.binding = binding;
    this.offsets = {};
    let off = 0;
    let glsl = `layout(std140) uniform ${name} {\n`;
    for (const [type, fname] of fields) {
      const m = /^(vec4|mat4)(?:\[(\d+)\])?$/.exec(type);
      if (!m) throw new Error('UniformBlock: unsupported field type ' + type);
      const count = m[2] ? Number(m[2]) : 1;
      this.offsets[fname] = off;
      off += FIELD_SIZE[m[1]] * count;
      glsl += `  ${m[1]} ${fname}${m[2] ? `[${m[2]}]` : ''};\n`;
    }
    glsl += '};\n';
    this.glsl = glsl;
    this.data = new Float32Array(off);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.buffer);
    gl.bufferData(gl.UNIFORM_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, binding, this.buffer);
  }

  vec(name, x, y = 0, z = 0, w = 0, index = 0) {
    const o = this.offsets[name] + index * 4;
    this.data[o] = x; this.data[o + 1] = y; this.data[o + 2] = z; this.data[o + 3] = w;
  }

  mat(name, m, index = 0) {
    this.data.set(m, this.offsets[name] + index * 16);
  }

  upload() {
    const gl = this.gl;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.buffer);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.data);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, this.binding, this.buffer);
  }

  dispose() { this.gl.deleteBuffer(this.buffer); }
}

// ---------- textures and framebuffers ----------

export function bindTex(gl, unit, target, tex) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, tex);
}

/**
 * Creates a 2D texture. opts: { internal, format, type, filter: 'nearest'|'linear', wrap: 'clamp'|'repeat', levels }
 * Uses immutable storage so formats are validated up front.
 */
export function createTexture2D(gl, w, h, opts) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, opts.levels || 1, opts.internal, w, h);
  const lin = opts.filter !== 'nearest';
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opts.levels > 1 ? (lin ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_NEAREST) : (lin ? gl.LINEAR : gl.NEAREST));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, lin ? gl.LINEAR : gl.NEAREST);
  const wrap = opts.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return t;
}

/** Framebuffer with colour attachments (textures) and an optional depth texture. */
export function createFramebuffer(gl, colors, depth = null, label = 'fbo') {
  const f = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  const bufs = [];
  colors.forEach((c, i) => {
    if (c && c.layer !== undefined) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, c.tex, 0, c.layer);
    else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, c, 0);
    bufs.push(gl.COLOR_ATTACHMENT0 + i);
  });
  if (depth) {
    if (depth.layer !== undefined) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, depth.tex, 0, depth.layer);
    else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  }
  gl.drawBuffers(bufs.length ? bufs : [gl.NONE]);
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`Framebuffer "${label}" incomplete (0x${st.toString(16)})`);
  return { fbo: f, bufs, count: bufs.length };
}

export function deleteFramebuffer(gl, f) { if (f) gl.deleteFramebuffer(f.fbo); }

/** Fullscreen-triangle drawer. Keep one VAO per context. */
export class Fullscreen {
  constructor(gl) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
  }

  draw() {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}

/** Halton low-discrepancy sequence, used for TAA jitter. */
export function halton(index, base) {
  let f = 1; let r = 0; let i = index;
  while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); }
  return r;
}
