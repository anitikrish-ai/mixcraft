// Dependency-free static file server for local play:  node server/server.js [port]
// Stage 8 will extend this file with the multiplayer WebSocket server (rooms, room codes, sync, chat).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    // Never serve anything outside the project folder, and keep dev-only folders private.
    const inside = file === ROOT || file.startsWith(ROOT + path.sep);
    const top = path.relative(ROOT, file).split(path.sep)[0];
    if (!inside || top === 'tests' || top === 'tools' || top === 'server' || top.startsWith('.')) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end('Not found');
        return;
      }
      const isImmutableAsset = rel.startsWith('/assets/mcb/');
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': isImmutableAsset ? 'public, max-age=3600' : 'no-cache',
      });
      res.end(data);
    });
  } catch (e) {
    res.writeHead(400).end('Bad request');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MIXCRAFT running at http://${HOST}:${PORT}`);
});
