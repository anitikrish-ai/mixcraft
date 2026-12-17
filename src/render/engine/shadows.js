// Cascaded shadow maps.
//  - Cascades are fitted to bounding spheres of the camera frustum slices and snapped to whole shadow texels,
//    so shadows do not shimmer when the camera turns or moves.
//  - Matrices are kept in world space (Float64) and converted to camera-relative on use, so a cascade that was
//    rendered a few frames ago is still sampled correctly. Far cascades are only re-rendered when the camera has
//    left their margin, the light has rotated by more than a texel, or the world changed.
//  - A second, smaller map stores the tint of translucent casters (glass) for coloured shadows.

import { mat4LookDir, mat4Ortho, mat4Mul, frustumPlanes, boxInFrustum } from '../../util/math.js';
import { createFramebuffer } from '../gfx.js';

const MAX_CASCADES = 4;
const Z_EXTRA = 220; // how far toward the light casters are still collected
const MARGIN = 1.1;

function translate(out, t) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  out[12] = t[0]; out[13] = t[1]; out[14] = t[2];
  return out;
}

export class ShadowSystem {
  constructor(gl) {
    this.gl = gl;
    this.cfg = { res: 0, cascades: 0, colored: false };
    this.cascades = [];
    for (let i = 0; i < MAX_CASCADES; i++) {
      this.cascades.push({
        vpWorld: new Float64Array(16), vpRel: new Float32Array(16), planes: new Float32Array(24),
        center: [0, 0, 0], radius: 0, dir: [0, 1, 0], texel: 1, range: 1, valid: false, last: -99,
        res: 0, version: -1, stale: false, hasNext: false,
        pendingCtr: [0, 0, 0], pendingR: 0,
        nextVpWorld: new Float64Array(16), nextCenter: [0, 0, 0], nextRadius: 0, nextDir: [0, 1, 0],
        nextTexel: 1, nextRange: 1, nextRes: 0, nextVersion: -1,
      });
    }
    this.splits = [0, 0, 0, 0];
    this._edges = [[0, 0], [0, 0], [0, 0], [0, 0]];
    this._corners = Array.from({ length: 8 }, () => [0, 0, 0]);
    this._ctr = [0, 0, 0];
    this._center = [0, 0, 0];
    this._eye0 = [0, 0, 0];
    this._eye = [0, 0, 0];
    this._dirDown = [0, -1, 0];
    this._upX = [1, 0, 0];
    this._upY = [0, 1, 0];
    this._viewTmp = new Float64Array(16);
    this._projTmp = new Float64Array(16);
    this._vpTmp = new Float64Array(16);
    this.version = 0; // bumped when geometry changes
    this.lastVersion = -1;
    this.cmpSampler = gl.createSampler();
    gl.samplerParameteri(this.cmpSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.cmpSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.cmpSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.cmpSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.cmpSampler, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.samplerParameteri(this.cmpSampler, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this.rawSampler = gl.createSampler();
    gl.samplerParameteri(this.rawSampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.samplerParameteri(this.rawSampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.samplerParameteri(this.rawSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.rawSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.stats = { rendered: 0, drawCalls: 0 };
  }

  /** (Re)allocates the shadow textures for a configuration. res = 0 disables shadows (1x1 dummies stay bound). */
  configure(cfg) {
    const gl = this.gl;
    if (this.cfg.res === cfg.res && this.cfg.cascades === cfg.cascades && this.cfg.colored === cfg.colored && this.depth) return;
    this.release();
    this.cfg = { ...cfg };
    const res = cfg.res || 4;
    const layers = cfg.cascades || 1;
    this.depth = this._depthArray(res, layers);
    this.fbos = [];
    if (cfg.res) for (let i = 0; i < layers; i++) this.fbos.push(createFramebuffer(gl, [], { tex: this.depth, layer: i }, 'shadow' + i));
    const tl = cfg.res && cfg.colored ? Math.min(2, layers) : 1;
    const tres = cfg.res && cfg.colored ? res >> 1 : 4;
    this.tLayers = cfg.res && cfg.colored ? tl : 0;
    this.tDepth = this._depthArray(tres, tl);
    this.tColor = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tColor);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, tres, tres, tl);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(this.gl ? gl.TEXTURE_2D_ARRAY : 0, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.tFbos = [];
    if (this.tLayers) for (let i = 0; i < tl; i++) this.tFbos.push(createFramebuffer(gl, [{ tex: this.tColor, layer: i }], { tex: this.tDepth, layer: i }, 'tshadow' + i));
    for (const c of this.cascades) c.valid = false;
    this.lastVersion = -1;
  }

  _depthArray(res, layers) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, res, res, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  release() {
    const gl = this.gl;
    for (const t of [this.depth, this.tDepth, this.tColor]) if (t) gl.deleteTexture(t);
    for (const f of [...(this.fbos || []), ...(this.tFbos || [])]) gl.deleteFramebuffer(f.fbo);
    this.depth = this.tDepth = this.tColor = null;
    this.fbos = []; this.tFbos = [];
  }

  /** Binds the textures + samplers on the shared units 8..11. */
  bindSampling() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.depth); gl.bindSampler(8, this.cmpSampler);
    gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.depth); gl.bindSampler(9, this.rawSampler);
    gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tColor); gl.bindSampler(10, null);
    gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tDepth); gl.bindSampler(11, this.cmpSampler);
  }

  /**
   * Computes cascade splits and (when needed) new cascade fits.
   * Zero per-frame heap allocations.
   */
  fit(cam, light, farDist, frameNo) {
    const n = this.cfg.cascades;
    if (!n) return;
    void frameNo;
    const near = cam.near;
    const far = Math.max(near + 8, farDist);
    const lambda = 0.78;
    this.splits[0] = this.splits[1] = this.splits[2] = this.splits[3] = 0;
    let prev = near;
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      const log = near * Math.pow(far / near, f);
      const uni = near + (far - near) * f;
      const s = lambda * log + (1 - lambda) * uni;
      this._edges[i - 1][0] = prev;
      this._edges[i - 1][1] = s;
      this.splits[i - 1] = s;
      prev = s;
    }
    this.splits[n - 1] = far;
    const tanY = cam.tanY; const tanX = tanY * cam.aspect;
    const ctr = this._ctr;
    const corners = this._corners;
    for (let i = 0; i < n; i++) {
      const zn = this._edges[i][0];
      const zf = this._edges[i][1];
      const c = this.cascades[i];
      let ci = 0;
      for (let zi = 0; zi < 2; zi++) {
        const z = zi === 0 ? zn : zf;
        for (let sy = -1; sy <= 1; sy += 2) {
          for (let sx = -1; sx <= 1; sx += 2) {
            const p = corners[ci++];
            p[0] = cam.pos[0] + cam.fwd[0] * z + cam.right[0] * sx * tanX * z + cam.up[0] * sy * tanY * z;
            p[1] = cam.pos[1] + cam.fwd[1] * z + cam.right[1] * sx * tanX * z + cam.up[1] * sy * tanY * z;
            p[2] = cam.pos[2] + cam.fwd[2] * z + cam.right[2] * sx * tanX * z + cam.up[2] * sy * tanY * z;
          }
        }
      }
      ctr[0] = ctr[1] = ctr[2] = 0;
      for (let k = 0; k < 8; k++) { ctr[0] += corners[k][0]; ctr[1] += corners[k][1]; ctr[2] += corners[k][2]; }
      ctr[0] *= 0.125; ctr[1] *= 0.125; ctr[2] *= 0.125;
      let r = 0;
      for (let k = 0; k < 8; k++) {
        const d = Math.hypot(corners[k][0] - ctr[0], corners[k][1] - ctr[1], corners[k][2] - ctr[2]);
        if (d > r) r = d;
      }
      r = Math.ceil(r * 8) / 8;

      let keep = c.valid && c.res === this.cfg.res;
      if (keep) {
        const d = Math.hypot(ctr[0] - c.center[0], ctr[1] - c.center[1], ctr[2] - c.center[2]);
        const ang = Math.acos(Math.min(1, light[0] * c.dir[0] + light[1] * c.dir[1] + light[2] * c.dir[2]));
        if (d + r > c.radius || r > c.radius || ang * c.radius > c.texel * 0.75 || this.version !== c.version) keep = false;
      }
      if (keep) { c.stale = false; continue; }
      c.stale = true;
      c.pendingCtr[0] = ctr[0]; c.pendingCtr[1] = ctr[1]; c.pendingCtr[2] = ctr[2];
      c.pendingR = r;
    }

    const dirDown = this._dirDown;
    dirDown[0] = -light[0]; dirDown[1] = -light[1]; dirDown[2] = -light[2];
    const up = Math.abs(light[1]) > 0.99 ? this._upX : this._upY;
    const view = this._viewTmp;
    const proj = this._projTmp;
    const vp = this._vpTmp;
    const center = this._center;
    const eye0 = this._eye0;
    const eye = this._eye;

    for (let i = 0; i < n; i++) {
      const c = this.cascades[i];
      if (!c.stale) { c.hasNext = false; continue; }
      const R = c.pendingR * MARGIN;
      const res = this.cfg.res;
      const texel = (2 * R) / res;
      center[0] = c.pendingCtr[0]; center[1] = c.pendingCtr[1]; center[2] = c.pendingCtr[2];
      const distOff = R + Z_EXTRA;
      eye0[0] = center[0] + light[0] * distOff; eye0[1] = center[1] + light[1] * distOff; eye0[2] = center[2] + light[2] * distOff;
      mat4LookDir(view, eye0, dirDown, up);
      const lx = view[0] * center[0] + view[4] * center[1] + view[8] * center[2] + view[12];
      const ly = view[1] * center[0] + view[5] * center[1] + view[9] * center[2] + view[13];
      const sx = Math.round(lx / texel) * texel - lx;
      const sy = Math.round(ly / texel) * texel - ly;
      center[0] += view[0] * sx + view[1] * sy;
      center[1] += view[4] * sx + view[5] * sy;
      center[2] += view[8] * sx + view[9] * sy;
      eye[0] = center[0] + light[0] * distOff; eye[1] = center[1] + light[1] * distOff; eye[2] = center[2] + light[2] * distOff;
      mat4LookDir(view, eye, dirDown, up);
      const range = 2 * R + Z_EXTRA;
      mat4Ortho(proj, -R, R, -R, R, 0, range);
      mat4Mul(vp, proj, view);

      c.nextVpWorld.set(vp);
      c.nextCenter[0] = c.pendingCtr[0]; c.nextCenter[1] = c.pendingCtr[1]; c.nextCenter[2] = c.pendingCtr[2];
      c.nextRadius = R;
      c.nextDir[0] = light[0]; c.nextDir[1] = light[1]; c.nextDir[2] = light[2];
      c.nextTexel = texel;
      c.nextRange = range;
      c.nextRes = res;
      c.nextVersion = this.version;
      c.hasNext = true;
    }
  }

  /** Camera-relative matrices for sampling (valid even for cascades rendered earlier). */
  updateRelative(camPos) {
    const t = this._t = this._t || new Float64Array(16);
    translate(t, camPos);
    const tmp = this._tmp = this._tmp || new Float64Array(16);
    for (let i = 0; i < this.cfg.cascades; i++) {
      const c = this.cascades[i];
      mat4Mul(tmp, c.vpWorld, t);
      for (let k = 0; k < 16; k++) c.vpRel[k] = tmp[k];
      frustumPlanes(c.vpRel, c.planes);
    }
  }

  /** Renders the cascades that are stale, within a per-frame budget. */
  render(loaded, camY, programs, frameNo, setupChunk, bindAlbedo, cadence = null, maxBudget = 2) {
    const gl = this.gl;
    this.stats.rendered = 0; this.stats.drawCalls = 0;
    const n = this.cfg.cascades;
    if (!n) return;
    const cad = cadence || [1, 2, 4, 6];
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.colorMask(false, false, false, false);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2.0);
    const res = this.cfg.res;
    let did = 0;
    for (let i = 0; i < n; i++) {
      const c = this.cascades[i];
      const due = !c.valid || frameNo - c.last >= cad[i];
      if (!c.stale && c.valid) continue;
      if (c.valid && !due) continue;
      if (did >= maxBudget && c.valid) continue;
      if (c.hasNext) {
        c.vpWorld.set(c.nextVpWorld);
        c.center[0] = c.nextCenter[0]; c.center[1] = c.nextCenter[1]; c.center[2] = c.nextCenter[2];
        c.radius = c.nextRadius;
        c.dir[0] = c.nextDir[0]; c.dir[1] = c.nextDir[1]; c.dir[2] = c.nextDir[2];
        c.texel = c.nextTexel;
        c.range = c.nextRange; c.res = c.nextRes; c.version = c.nextVersion;
        c.hasNext = false;
        mat4Mul(this._tmp, c.vpWorld, this._t);
        for (let k = 0; k < 16; k++) c.vpRel[k] = this._tmp[k];
        frustumPlanes(c.vpRel, c.planes);
      }
      c.valid = true; c.last = frameNo; c.stale = false; did++;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[i].fbo);
      gl.viewport(0, 0, res, res);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      programs.opaque.use();
      programs.opaque.m4('uLightVP', c.vpRel);
      bindAlbedo();
      for (let li = 0; li < loaded.length; li++) {
        const e = loaded[li];
        const gpu = e.chunk.gpu;
        if (!gpu || !gpu.solid) continue;
        if (!boxInFrustum(c.planes, e.ox, -camY, e.oz, e.ox + 16, e.top - camY, e.oz + 16)) continue;
        setupChunk(programs.opaque, e);
        gl.bindVertexArray(gpu.solid.vao);
        gl.drawElements(gl.TRIANGLES, gpu.solid.count, gl.UNSIGNED_INT, 0);
        this.stats.drawCalls++;
      }
      this.stats.rendered++;
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.colorMask(true, true, true, true);

    if (this.tLayers) {
      gl.disable(gl.CULL_FACE);
      for (let i = 0; i < this.tLayers; i++) {
        const c = this.cascades[i];
        if (c.tVersion === c.version && c.tFrame === c.last) continue;
        c.tVersion = c.version; c.tFrame = c.last;
        const tres = res >> 1;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.tFbos[i].fbo);
        gl.viewport(0, 0, tres, tres);
        gl.clearBufferfv(gl.COLOR, 0, [1, 1, 1, 1]);
        gl.clearBufferfv(gl.DEPTH, 0, [1]);
        programs.tint.use();
        programs.tint.m4('uLightVP', c.vpRel);
        for (let li = 0; li < loaded.length; li++) {
          const e = loaded[li];
          const gpu = e.chunk.gpu;
          if (!gpu || !gpu.glass) continue;
          if (!boxInFrustum(c.planes, e.ox, -camY, e.oz, e.ox + 16, e.top - camY, e.oz + 16)) continue;
          setupChunk(programs.tint, e);
          gl.bindVertexArray(gpu.glass.vao);
          gl.drawElements(gl.TRIANGLES, gpu.glass.count, gl.UNSIGNED_INT, 0);
          this.stats.drawCalls++;
        }
      }
    }
    gl.cullFace(gl.BACK);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Writes cascade uniforms into the frame block. */
  writeUniforms(F) {
    const n = this.cfg.cascades;
    const c = this.cascades;
    for (let i = 0; i < MAX_CASCADES; i++) F.mat('uShadowVP', c[i].vpRel, i);
    F.vec('uCascade', this.splits[0], this.splits[1], this.splits[2], this.splits[3]);
    F.vec('uCascadeTexel', c[0].texel, c[1].texel, c[2].texel, c[3].texel);
    F.vec('uCascadeRange', c[0].range, c[1].range, c[2].range, c[3].range);
    F.vec('uShadowP', 1.2, 0.8, 1.0, n);
  }
}
