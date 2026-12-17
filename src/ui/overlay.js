// 2D overlay: wireframe outline of the targeted block, Vanilla mining crack overlay, and progress bar.

import { resourcePack } from '../world/resourcepack.js';

const EDGES = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];

let cachedCtx = null;
let wasEmpty = false;
const pts = Array.from({ length: 8 }, () => [0, 0, false]);

function projectPoint(cam, px, py, pz, f, r, u, th, asp, w, h, out) {
  const dx = px - cam.x;
  const dy = py - cam.y;
  const dz = pz - cam.z;
  const z = dx * f[0] + dy * f[1] + dz * f[2];
  if (z < 0.05) { out[2] = false; return false; }
  const x = dx * r[0] + dy * r[1] + dz * r[2];
  const y = dx * u[0] + dy * u[1] + dz * u[2];
  out[0] = (0.5 + (x / z) / (2 * th * asp)) * w;
  out[1] = (0.5 - (y / z) / (2 * th)) * h;
  out[2] = true;
  return true;
}

export function drawOverlay(canvas, cam, target, progress) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(window.innerWidth * dpr);
  const h = Math.round(window.innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    wasEmpty = false;
  }
  const ctx = cachedCtx || (cachedCtx = canvas.getContext('2d'));
  if (!target) {
    if (!wasEmpty) {
      ctx.clearRect(0, 0, w, h);
      wasEmpty = true;
    }
    return;
  }
  wasEmpty = false;
  ctx.clearRect(0, 0, w, h);

  const cy = Math.cos(cam.yaw); const sy = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch); const sp = Math.sin(cam.pitch);
  const f = [-sy * cp, sp, -cy * cp];
  const r = [cy, 0, -sy];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const th = Math.tan((cam.fov * Math.PI) / 360);
  const asp = w / h;

  for (let i = 0; i < 8; i++) {
    projectPoint(
      cam,
      target.x + (i & 1),
      target.y + ((i >> 1) & 1),
      target.z + ((i >> 2) & 1),
      f, r, u, th, asp, w, h, pts[i],
    );
  }

  // Draw real MCB destroy stage crack texture over the targeted block center when mining
  if (progress > 0) {
    const stageIdx = Math.min(9, Math.max(0, Math.floor(progress * 10)));
    const crack = resourcePack.getDestroyStage(stageIdx);
    if (crack) {
      let minX = w; let maxX = 0; let minY = h; let maxY = 0; let valid = 0;
      for (let i = 0; i < 8; i++) {
        if (!pts[i][2]) continue;
        valid++;
        if (pts[i][0] < minX) minX = pts[i][0];
        if (pts[i][0] > maxX) maxX = pts[i][0];
        if (pts[i][1] < minY) minY = pts[i][1];
        if (pts[i][1] > maxY) maxY = pts[i][1];
      }
      if (valid >= 4) {
        const size = Math.max(16 * dpr, Math.min(maxX - minX, maxY - minY) * 0.65);
        const cx = (minX + maxX) * 0.5;
        const cy2 = (minY + maxY) * 0.5;
        ctx.save();
        ctx.globalAlpha = 0.78;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(crack, cx - size * 0.5, cy2 - size * 0.5, size, size);
        ctx.restore();
      }
    }
  }

  ctx.lineWidth = Math.max(1.5, 2 * dpr);
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  ctx.beginPath();
  for (let i = 0; i < EDGES.length; i++) {
    const a = pts[EDGES[i][0]];
    const b = pts[EDGES[i][1]];
    if (a[2] && b[2]) {
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
  }
  ctx.stroke();

  if (progress > 0) {
    const bw = 90 * dpr;
    const bx = w / 2 - bw / 2;
    const by = h / 2 + 26 * dpr;
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(bx, by, bw, 6 * dpr);
    ctx.fillStyle = '#fff';
    ctx.fillRect(bx, by, bw * Math.min(1, progress), 6 * dpr);
  }
}
