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
      });
    }
    this.splits = [0, 0, 0, 0];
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
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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
    // an empty dummy must still read as "fully lit" (depth 1.0)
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
   * cam: { pos:[x,y,z], fwd, right, up, tanY, aspect, near }, light: unit vector toward the light.
   * Returns nothing; use `needsRender(i)` afterwards.
   */
  fit(cam, light, farDist, frameNo) {
    const n = this.cfg.cascades;
    if (!n) return;
    const near = cam.near;
    const far = Math.max(near + 8, farDist);
    const lambda = 0.78;
    this.splits = [0, 0, 0, 0];
    let prev = near;
    const edges = [];
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      const log = near * Math.pow(far / near, f);
      const uni = near + (far - near) * f;
      const s = lambda * log + (1 - lambda) * uni;
      edges.push([prev, s]);
      this.splits[i - 1] = s;
      prev = s;
    }
    this.splits[n - 1] = far;
    const tanY = cam.tanY; const tanX = tanY * cam.aspect;
    for (let i = 0; i < n; i++) {
      const [zn, zf] = edges[i];
      const c = this.cascades[i];
      // frustum slice corners in world space
      const corners = [];
      for (const z of [zn, zf]) {
        for (const sy of [-1, 1]) {
          for (const sx of [-1, 1]) {
            corners.push([
              cam.pos[0] + cam.fwd[0] * z + cam.right[0] * sx * tanX * z + cam.up[0] * sy * tanY * z,
              cam.pos[1] + cam.fwd[1] * z + cam.right[1] * sx * tanX * z + cam.up[1] * sy * tanY * z,
              cam.pos[2] + cam.fwd[2] * z + cam.right[2] * sx * tanX * z + cam.up[2] * sy * tanY * z,
            ]);
          }
        }
      }
      const ctr = [0, 0, 0];
      for (const p of corners) { ctr[0] += p[0] / 8; ctr[1] += p[1] / 8; ctr[2] += p[2] / 8; }
      let r = 0;
      for (const p of corners) r = Math.max(r, Math.hypot(p[0] - ctr[0], p[1] - ctr[1], p[2] - ctr[2]));
      r = Math.ceil(r * 8) / 8;

      // can the previously rendered cascade still serve this slice?
      let keep = c.valid && c.res === this.cfg.res;
      if (keep) {
        const d = Math.hypot(ctr[0] - c.center[0], ctr[1] - c.center[1], ctr[2] - c.center[2]);
        const ang = Math.acos(Math.min(1, light[0] * c.dir[0] + light[1] * c.dir[1] + light[2] * c.dir[2]));
        if (d + r > c.radius || r > c.radius || ang * c.radius > c.texel * 0.75 || this.version !== c.version) keep = false;
      }
      if (keep) { c.stale = false; continue; }
      c.stale = true;
      c.pending = { ctr, r };
    }
    // build matrices for cascades that need re-rendering
    for (let i = 0; i < n; i++) {
      const c = this.cascades[i];
      if (!c.stale) { c.next = null; continue; }
      const R = c.pending.r * MARGIN;
      const res = this.cfg.res;
      const texel = (2 * R) / res;
      const up = Math.abs(light[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
      const dirDown = [-light[0], -light[1], -light[2]];
      const view = new Float64Array(16);
      const center = c.pending.ctr.slice();
      // snap the centre to the texel grid in light space
      const eye0 = [center[0] + light[0] * (R + Z_EXTRA), center[1] + light[1] * (R + Z_EXTRA), center[2] + light[2] * (R + Z_EXTRA)];
      mat4LookDir(view, eye0, dirDown, up);
      const lx = view[0] * center[0] + view[4] * center[1] + view[8] * center[2] + view[12];
      const ly = view[1] * center[0] + view[5] * center[1] + view[9] * center[2] + view[13];
      const sx = Math.round(lx / texel) * texel - lx;
      const sy = Math.round(ly / texel) * texel - ly;
      // light-space right/up in world space = rows 0/1 of the view matrix
      center[0] += view[0] * sx + view[1] * sy;
      center[1] += view[4] * sx + view[5] * sy;
      center[2] += view[8] * sx + view[9] * sy;
      const eye = [center[0] + light[0] * (R + Z_EXTRA), center[1] + light[1] * (R + Z_EXTRA), center[2] + light[2] * (R + Z_EXTRA)];
      mat4LookDir(view, eye, dirDown, up);
      const proj = new Float64Array(16);
      const range = 2 * R + Z_EXTRA;
      mat4Ortho(proj, -R, R, -R, R, 0, range);
      const vp = new Float64Array(16);
      mat4Mul(vp, proj, view);
      c.next = { vpWorld: vp, center: c.pending.ctr, radius: R, dir: light.slice(), texel, range, res, version: this.version };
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

  /**
   * Renders the cascades that are stale, within a per-frame budget.
   * loaded: [{chunk, ox, oz}] camera-relative origins of every uploaded chunk. draw(part) issues the draw call.
   */
  render(loaded, camY, programs, frameNo, setupChunk, bindAlbedo) {
    const gl = this.gl;
    this.stats.rendered = 0; this.stats.drawCalls = 0;
    const n = this.cfg.cascades;
    if (!n) return;
    const cadence = [1, 2, 3, 4];
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.colorMask(false, false, false, false);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT); // render back faces: pushes acne to the unlit side of every block
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2.0);
    const res = this.cfg.res;
    let did = 0;
    for (let i = 0; i < n; i++) {
      const c = this.cascades[i];
      const due = !c.valid || frameNo - c.last >= cadence[i];
      if (!c.stale && c.valid) continue;
      if (c.valid && !due) continue;
      if (did >= 2 && c.valid) continue; // spread the work across frames
      if (c.next) { // swap the staged fit in only now that the texture is being redrawn with it
        c.vpWorld.set(c.next.vpWorld);
        c.center = c.next.center; c.radius = c.next.radius; c.dir = c.next.dir; c.texel = c.next.texel;
        c.range = c.next.range; c.res = c.next.res; c.version = c.next.version; c.next = null;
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
      for (const e of loaded) {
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

    // coloured translucent casters (glass) for the nearest cascades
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
        for (const e of loaded) {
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
    for (let i = 0; i < MAX_CASCADES; i++) F.mat('uShadowVP', this.cascades[i].vpRel, i);
    F.vec('uCascade', this.splits[0], this.splits[1], this.splits[2], this.splits[3]);
    const g = (k) => this.cascades.map((c) => c[k]);
    const t = g('texel'); const r = g('range');
    F.vec('uCascadeTexel', t[0], t[1], t[2], t[3]);
    F.vec('uCascadeRange', r[0], r[1], r[2], r[3]);
    F.vec('uShadowP', 1.2, 0.8, 1.0, n);
  }
}
