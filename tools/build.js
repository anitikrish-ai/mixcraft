// Bundles the game into ONE self-contained HTML file (no server, no external requests):
//   node tools/build.js            ->  dist/mixcraft.html
//
// Modules are wrapped in function scopes in dependency order. This relies on the project's module
// conventions: named exports only (export const/let/function/class), single `import { ... } from './x.js'` statements.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = 'src/main.js';

const IMPORT_RE = /import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/g;
const EXPORT_RE = /^export\s+(?:async\s+)?(const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;

const order = [];
const seen = new Set();
const sources = new Map();

function visit(rel, stack = []) {
  if (stack.includes(rel)) throw new Error('Circular import: ' + [...stack, rel].join(' -> '));
  if (seen.has(rel)) return;
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  if (/^\s*export\s+default/m.test(src)) throw new Error(rel + ': default exports are not supported by the bundler');
  if (/^\s*export\s*\{/m.test(src)) throw new Error(rel + ': use `export const/function/class`, not `export { }`');
  for (const m of src.matchAll(IMPORT_RE)) {
    const dep = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[2]));
    visit(dep, [...stack, rel]);
  }
  seen.add(rel);
  sources.set(rel, src);
  order.push(rel);
}

visit(ENTRY);

let js = '(function () {\n"use strict";\nconst __mods = {};\n';
for (const rel of order) {
  const src = sources.get(rel);
  const names = [];
  let body = src.replace(IMPORT_RE, (_, list, spec) => {
    const dep = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    // `import { A as B }` becomes destructuring `{ A: B }`.
    const bindings = list.replace(/([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)/g, '$1: $2');
    return `const {${bindings}} = __mods[${JSON.stringify(dep)}];`;
  });
  body = body.replace(EXPORT_RE, (_, kind, name) => {
    names.push(name);
    return `${kind} ${name}`;
  });
  js += `__mods[${JSON.stringify(rel)}] = (function () {\n${body}\nreturn { ${names.join(', ')} };\n})();\n`;
}
js += '})();\n';

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
html = html.replace('<link rel="stylesheet" href="css/style.css">', () => `<style>\n${css}\n</style>`);
html = html.replace('<script type="module" src="src/main.js"></script>', () => `<script>\n${js.replace(/<\/script>/gi, '<\\/script>')}</script>`);

fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
const out = path.join(ROOT, 'dist/mixcraft.html');
fs.writeFileSync(out, html);
console.log(`Built ${path.relative(ROOT, out)} (${(html.length / 1024).toFixed(0)} KB, ${order.length} modules)`);
