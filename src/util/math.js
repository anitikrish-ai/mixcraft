// Minimal column-major 4x4 matrix helpers (same layout WebGL expects) and frustum culling.

export function mat4Perspective(out, fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

/** Rotation-only view matrix looking along `fwd` (camera sits at the origin). */
export function mat4ViewDir(out, fwd, up) {
  let fx = fwd[0]; let fy = fwd[1]; let fz = fwd[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl; fy /= fl; fz /= fl;
  // s = f x up
  let sx = fy * up[2] - fz * up[1];
  let sy = fz * up[0] - fx * up[2];
  let sz = fx * up[1] - fy * up[0];
  const sl = Math.hypot(sx, sy, sz) || 1;
  sx /= sl; sy /= sl; sz /= sl;
  // u = s x f
  const ux = sy * fz - sz * fy;
  const uy = sz * fx - sx * fz;
  const uz = sx * fy - sy * fx;
  out[0] = sx; out[1] = ux; out[2] = -fx; out[3] = 0;
  out[4] = sy; out[5] = uy; out[6] = -fy; out[7] = 0;
  out[8] = sz; out[9] = uz; out[10] = -fz; out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
  return out;
}

export function mat4Mul(out, a, b) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** Camera look direction for yaw/pitch. yaw 0 looks down -Z. */
export function lookDirection(yaw, pitch, out = [0, 0, 0]) {
  const cp = Math.cos(pitch);
  out[0] = -Math.sin(yaw) * cp;
  out[1] = Math.sin(pitch);
  out[2] = -Math.cos(yaw) * cp;
  return out;
}

/** Extracts the 6 normalised frustum planes (Gribb-Hartmann) from a view-projection matrix. */
export function frustumPlanes(m, planes = new Float32Array(24)) {
  const set = (i, a, b, c, d) => {
    const l = Math.hypot(a, b, c) || 1;
    planes[i * 4] = a / l; planes[i * 4 + 1] = b / l; planes[i * 4 + 2] = c / l; planes[i * 4 + 3] = d / l;
  };
  set(0, m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]); // left
  set(1, m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]); // right
  set(2, m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]); // bottom
  set(3, m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]); // top
  set(4, m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]); // near
  set(5, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]); // far
  return planes;
}

/** True if the axis-aligned box intersects the frustum. */
export function boxInFrustum(planes, minX, minY, minZ, maxX, maxY, maxZ) {
  for (let i = 0; i < 6; i++) {
    const a = planes[i * 4]; const b = planes[i * 4 + 1]; const c = planes[i * 4 + 2]; const d = planes[i * 4 + 3];
    const x = a >= 0 ? maxX : minX;
    const y = b >= 0 ? maxY : minY;
    const z = c >= 0 ? maxZ : minZ;
    if (a * x + b * y + c * z + d < 0) return false;
  }
  return true;
}
