// 2D overlay: wireframe outline of the targeted block and the mining progress bar.

const EDGES = [[0,1],[1,3],[3,2],[2,0],[4,5],[5,7],[7,6],[6,4],[0,4],[1,5],[2,6],[3,7]];

export function drawOverlay(canvas, cam, target, progress) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(window.innerWidth * dpr), h = Math.round(window.innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  if (!target) return;
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const f = [-sy * cp, sp, -cy * cp], r = [cy, 0, -sy];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const th = Math.tan((cam.fov * Math.PI) / 360), asp = w / h;
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const dx = target.x + (i & 1) - cam.x, dy = target.y + ((i >> 1) & 1) - cam.y, dz = target.z + ((i >> 2) & 1) - cam.z;
    const z = dx * f[0] + dy * f[1] + dz * f[2];
    if (z < 0.05) { pts.push(null); continue; }
    const x = dx * r[0] + dy * r[1] + dz * r[2], y = dx * u[0] + dy * u[1] + dz * u[2];
    pts.push([(0.5 + (x / z) / (2 * th * asp)) * w, (0.5 - (y / z) / (2 * th)) * h]);
  }
  ctx.lineWidth = 2 * dpr;
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  ctx.beginPath();
  for (const [a, b] of EDGES) if (pts[a] && pts[b]) { ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[b][0], pts[b][1]); }
  ctx.stroke();
  if (progress > 0) {
    const bw = 90 * dpr, bx = w / 2 - bw / 2, by = h / 2 + 26 * dpr;
    ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(bx, by, bw, 6 * dpr);
    ctx.fillStyle = '#fff'; ctx.fillRect(bx, by, bw * Math.min(1, progress), 6 * dpr);
  }
}
