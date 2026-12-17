// usage: node shot.mjs out.png [preset 0-2] [timeHours] [weather 0-5] [frames] [scene]
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const root = '/home/claude/mixcraft/mixcraft';
const [,, out='/home/claude/out/shot.png', preset='1', hours='10', weather='1', frames='8', scene='default', extra='{}'] = process.argv;
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  const ext = path.extname(f);
  res.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[ext] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(0);
const port = srv.address().port;
const browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), headless: 'shell',
  args: [...chromium.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 450 });
const logs = [];
page.on('console', (m) => { const t = m.text(); if (!/GPU stall|ReadPixels/.test(t)) logs.push(m.type() + ': ' + t); });
page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message));
await page.goto(`http://127.0.0.1:${port}/dist/mixcraft.html?autostart=1&creative=1`, { waitUntil: 'load' });
await page.waitForFunction(() => window.mixcraft && window.mixcraft.world && window.mixcraft.renderer, { timeout: 60000 });
const result = await page.evaluate(async (preset, hours, weather, frames, scene, extra) => {
  const g = window.mixcraft;
  const Q = await import('/src/render/quality.js');
  const s = { ...Q.PRESETS[+preset], timeLock: 1, timeOfDay: +hours, weather: +weather, ...(JSON.parse(extra).s || {}) };
  g.settings.shaders = 1;
  g.renderer.setShaders({ enabled: true, bloom: true });
  g.renderer.setShaderSettings(s);
  g.settings.renderDistance = 4;
  const ex = JSON.parse(extra);
  if (ex.cam) { const c = ex.cam; if (c.pos) g.player.teleport(...c.pos); g.player.flying = true; if (c.yaw !== undefined) g.player.yaw = c.yaw; if (c.pitch !== undefined) g.player.pitch = c.pitch; }
  return 'ok';
}, preset, hours, weather, frames, scene, extra);
// let the world generate and render some frames
await page.waitForFunction(() => window.mixcraft.state === 'playing' || window.mixcraft.state === 'title' || true);
await new Promise((r) => setTimeout(r, 6000));
const ex2 = JSON.parse(extra);
if (ex2.setup) await page.evaluate((code) => { try { new Function('g', code)(window.mixcraft); } catch (e) { console.error('setup', e); } }, ex2.setup);
await new Promise((r) => setTimeout(r, 2500));
const info = await page.evaluate(async (frames) => {
  const g = window.mixcraft;
  await new Promise((r) => { let n = 0; const f = () => { if (++n >= frames) r(); else requestAnimationFrame(f); }; requestAnimationFrame(f); });
  const r = g.renderer;
  return { state: g.state, engine: !!r.engine, err: r.engineErrorFull, frames: r.engineFrames, stats: r.stats, chunks: g.world.chunks.size, cam: g.cam, compiles: r.engine && r.engine.stats.shaderCompiles };
}, +frames);
console.log(JSON.stringify(info).replace(/\\n/g, '\n'));
await page.screenshot({ path: out });
console.log(logs.slice(0, 12).join('\n'));
await browser.close(); srv.close();
