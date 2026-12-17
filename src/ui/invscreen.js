// Inventory / crafting / furnace / creative screen with interactive Recipe Book,
// Shift-click quick move, right-click split/single placement, and Vanilla MCB icons.

import { ITEMS, RECIPES, itemName, itemColor, makeStack, maxStack, recipeGrid, recipeInputs } from '../items.js';
import { BLOCK_DEFS } from '../world/blocks.js';
import { clickSlot, rightClickSlot, moveToRange, shiftClickSlot, craftOutput, takeOutput, takeAllOutput } from '../player/inventory.js';
import { resourcePack } from '../world/resourcepack.js';

const CREATIVE_BLOCKS = BLOCK_DEFS.filter((d) => d && ![0, 9, 10, 18, 255].includes(d.id)).map((d) => d.id);
const CREATIVE_ITEMS = Object.keys(ITEMS).map(Number).sort((a, b) => a - b);
const CREATIVE_LIST = [...CREATIVE_BLOCKS, ...CREATIVE_ITEMS];

const RB_TABS = [
  ['all', 'All'],
  ['ready', 'Ready'],
  ['tools', 'Tools'],
  ['building', 'Build'],
  ['smelt', 'Smelt'],
];

export class InvScreen {
  constructor(root, inter) {
    this.root = root;
    this.inter = inter;
    this.held = null;
    this.grid = [];
    this.n = 2;
    this.mode = 'craft';
    this.rbTab = 'all';

    root.addEventListener('click', (e) => {
      const r = e.target.closest('[data-r]');
      if (r) { this.onPickRecipe(Number(r.dataset.r)); return; }
      const tab = e.target.closest('[data-rbtab]');
      if (tab) { this.rbTab = tab.dataset.rbtab; this.render(); return; }
      const el = e.target.closest('[data-a]');
      if (el) this.onClick(el.dataset.a, Number(el.dataset.i), e.shiftKey);
    });

    root.addEventListener('contextmenu', (e) => {
      const el = e.target.closest('[data-a]');
      if (!el) return;
      e.preventDefault();
      this.onRightClick(el.dataset.a, Number(el.dataset.i));
    });
  }

  open(n, mode = 'craft') {
    this.n = n;
    this.mode = mode;
    this.grid = Array(n * n).fill(null);
    this.held = null;
    this.rbTab = mode === 'furnace' ? 'smelt' : 'all';
    this.render();
  }

  close() {
    for (const s of [...this.grid, this.held]) if (s) this.inter.addStack(s);
    this.grid = [];
    this.held = null;
  }

  _clearGrid() {
    for (let i = 0; i < this.grid.length; i++) {
      if (this.grid[i]) {
        this.inter.addStack(this.grid[i]);
        this.grid[i] = null;
      }
    }
  }

  _invCounts(includeGrid = false) {
    const counts = new Map();
    const add = (s) => { if (s) counts.set(s.id, (counts.get(s.id) || 0) + s.count); };
    for (const s of this.inter.inv) add(s);
    if (includeGrid) for (const s of this.grid) add(s);
    return counts;
  }

  _fitsGrid(r) {
    const rg = recipeGrid(r);
    return rg.w <= this.n && rg.h <= this.n;
  }

  _canCraft(r, counts) {
    if (!this._fitsGrid(r)) return false;
    for (const req of recipeInputs(r)) {
      if ((counts.get(req.id) || 0) < req.count) return false;
    }
    return true;
  }

  _takeOneFromInv(id) {
    for (let i = 0; i < this.inter.inv.length; i++) {
      const s = this.inter.inv[i];
      if (s && s.id === id && s.count > 0) {
        const dur = s.dur;
        if (--s.count <= 0) this.inter.inv[i] = null;
        const one = makeStack(id, 1);
        if (dur !== undefined) one.dur = dur;
        return one;
      }
    }
    return null;
  }

  onPickRecipe(recipeIdx) {
    const r = RECIPES[recipeIdx];
    if (!r || this.inter.creative || !this._fitsGrid(r)) return;
    if (this.held) { this.inter.addStack(this.held); this.held = null; }

    const currentOut = craftOutput(this.grid, this.n);
    const sameRecipeActive = currentOut && currentOut.id === r.out.id && currentOut.count === r.out.count;
    const rg = recipeGrid(r);

    if (sameRecipeActive) {
      // Increment existing recipe grid by 1 batch if inventory has ingredients
      const invCounts = this._invCounts(false);
      for (const req of recipeInputs(r)) {
        if ((invCounts.get(req.id) || 0) < req.count) return;
      }
      for (let gy = 0; gy < rg.h; gy++) {
        for (let gx = 0; gx < rg.w; gx++) {
          const reqId = rg.cells[gy * rg.w + gx];
          if (!reqId) continue;
          const cell = this.grid[gy * this.n + gx];
          if (cell && cell.id === reqId && cell.count < maxStack(reqId)) {
            const pulled = this._takeOneFromInv(reqId);
            if (pulled) cell.count += 1;
          }
        }
      }
      this.render();
      return;
    }

    this._clearGrid();
    const counts = this._invCounts(false);
    if (!this._canCraft(r, counts)) { this.render(); return; }

    for (let gy = 0; gy < rg.h; gy++) {
      for (let gx = 0; gx < rg.w; gx++) {
        const reqId = rg.cells[gy * rg.w + gx];
        if (!reqId) continue;
        this.grid[gy * this.n + gx] = this._takeOneFromInv(reqId);
      }
    }
    this.render();
  }

  onClick(a, i, shift = false) {
    const inv = this.inter.inv;
    if (a === 'clear') {
      if (this.held) { this.inter.addStack(this.held); this.held = null; }
      this._clearGrid();
      this.render();
      return;
    }
    if (a === 'close') { this.root.dispatchEvent(new CustomEvent('close-inv')); return; }

    if (this.inter.creative) {
      if (a === 'pal') this.inter.pal[this.inter.selected] = makeStack(CREATIVE_LIST[i], 1);
      else if (a === 'hot') this.inter.selected = i;
      this.render();
      return;
    }

    if (shift) {
      if (a === 'main') moveToRange(inv, i + 9, inv, 0, 9);
      else if (a === 'hot') moveToRange(inv, i, inv, 9, inv.length);
      else if (a === 'craft') shiftClickSlot(this.grid, i, inv);
      else if (a === 'out') takeAllOutput(this.grid, this.n, this.inter);
      this.render();
      return;
    }

    if (a === 'main') this.held = clickSlot(inv, i + 9, this.held);
    else if (a === 'hot') this.held = clickSlot(inv, i, this.held);
    else if (a === 'craft') this.held = clickSlot(this.grid, i, this.held);
    else if (a === 'out') this.held = takeOutput(this.grid, this.n, this.held);
    this.render();
  }

  onRightClick(a, i) {
    if (this.inter.creative) return;
    const inv = this.inter.inv;
    if (a === 'main') this.held = rightClickSlot(inv, i + 9, this.held);
    else if (a === 'hot') this.held = rightClickSlot(inv, i, this.held);
    else if (a === 'craft') this.held = rightClickSlot(this.grid, i, this.held);
    this.render();
  }

  _iconTag(id) {
    const iconUrl = resourcePack.getIconUrl(id);
    const name = itemName(id);
    if (iconUrl) {
      return `<div class="ricon" style="background-image:url(${iconUrl})"></div>`;
    }
    return `<div class="ricon fallback" style="background:${itemColor(id)}">${name.slice(0, 3)}</div>`;
  }

  _renderRecipeBook(counts) {
    const tabBtns = RB_TABS.map(([id, label]) =>
      `<button class="btn mini ${this.rbTab === id ? 'primary' : ''}" data-rbtab="${id}">${label}</button>`,
    ).join('');

    const cards = [];
    RECIPES.forEach((r, idx) => {
      const fits = this._fitsGrid(r);
      const ready = this._canCraft(r, counts);
      const cat = r.cat || 'misc';
      if (this.rbTab === 'ready' && !ready) return;
      if (this.rbTab !== 'all' && this.rbTab !== 'ready' && cat !== this.rbTab) return;

      const reqs = recipeInputs(r).map((q) => {
        const have = counts.get(q.id) || 0;
        const ok = have >= q.count;
        return `<span class="${ok ? 'ok' : 'miss'}">${q.count}x ${itemName(q.id)}</span>`;
      }).join(' · ');

      const cls = ['rcard', ready ? 'ready' : '', !fits ? 'need3' : ''].filter(Boolean).join(' ');
      const title = !fits ? `${itemName(r.out.id)} (Needs 3x3 Crafting Table)` : `${itemName(r.out.id)} — Click to fill`;
      cards.push(
        `<button class="${cls}" data-r="${idx}" title="${title}" ${!fits ? 'disabled' : ''}>` +
        `${this._iconTag(r.out.id)}` +
        `<div class="rmeta"><strong>${itemName(r.out.id)}${r.out.count > 1 ? ` x${r.out.count}` : ''}</strong><div class="ringr">${reqs}</div></div>` +
        `</button>`,
      );
    });

    return (
      `<div class="rbook">` +
      `<div class="rtabs">${tabBtns}</div>` +
      `<div class="rlist">${cards.length ? cards.join('') : '<div class="rempty">No matching recipes</div>'}</div>` +
      `</div>`
    );
  }

  render() {
    const cell = (s, a, i, sel = false) => {
      const cls = 'islot' + (sel ? ' sel' : '');
      if (!s) return `<div class="${cls}" data-a="${a}" data-i="${i}"></div>`;
      const iconUrl = resourcePack.getIconUrl(s.id);
      const name = itemName(s.id);
      const bgStyle = iconUrl
        ? `style="background-image:url(${iconUrl});background-size:82%;background-position:center;background-repeat:no-repeat;image-rendering:pixelated;background-color:rgba(0,0,0,0.42)"`
        : `style="background:${itemColor(s.id)}"`;
      let durBar = '';
      if (s.dur !== undefined && ITEMS[s.id]) {
        const pct = Math.max(0, Math.min(1, s.dur / ITEMS[s.id].dur));
        const col = pct > 0.5 ? '#5fd44b' : pct > 0.2 ? '#f5b82e' : '#f24848';
        durBar = `<div class="dur"><em style="width:${Math.round(pct * 100)}%;background:${col}"></em></div>`;
      }
      return `<div class="${cls}" title="${name}" data-a="${a}" data-i="${i}" ${bgStyle}>${iconUrl ? '' : `<i>${name}</i>`}${durBar}${s.count > 1 ? `<span>${s.count}</span>` : ''}</div>`;
    };

    const row = (arr, a, off, selIdx = -1) => arr.map((s, i) => cell(s, a, i + off, i === selIdx)).join('');
    const inv = this.inter.inv;
    const c = this.inter.creative;
    const out = c ? null : craftOutput(this.grid, this.n);
    const title = c
      ? 'Creative Items'
      : this.mode === 'furnace'
        ? 'Furnace & Smelting'
        : this.n === 3
          ? 'Crafting Table'
          : 'Inventory & Crafting';

    const left = c
      ? `<div class="grid pal-grid" style="--c:8">${CREATIVE_LIST.map((id, i) => cell({ id, count: 1 }, 'pal', i)).join('')}</div>`
      : `<div class="craft-wrap">` +
        `<div class="craft"><div class="grid" style="--c:${this.n}">${row(this.grid, 'craft', 0)}</div><b>&rarr;</b>${cell(out ? { id: out.id, count: out.count } : null, 'out', 0)}</div>` +
        `<div class="craft-acts"><button class="btn mini" data-a="clear" data-i="0">Clear Grid</button></div>` +
        `<div class="grid" style="--c:9">${row(inv.slice(9), 'main', 0)}</div>` +
        `<div class="grid hot" style="--c:9">${row(inv.slice(0, 9), 'hot', 0, this.inter.selected)}</div>` +
        `</div>`;

    const right = c
      ? `<div><div class="grid hot" style="--c:9">${row(this.inter.pal, 'hot', 0, this.inter.selected)}</div></div>`
      : this._renderRecipeBook(this._invCounts(true));

    this.root.classList.toggle('wide', !c);
    this.root.innerHTML =
      `<h2>${title}</h2>` +
      `<div class="invcols">${left}${right}</div>` +
      `<p class="hint">${this.held ? 'Holding: ' + itemName(this.held.id) + ' x' + this.held.count + ' (Right-click drops 1)' : c ? 'Click an item to put it in the selected hotbar slot' : 'Click pick/place · Right-click split/1 · Shift-click quick move · Click recipe to auto-fill'}</p>` +
      `<button class="btn primary" data-a="close" data-i="0">Close</button>`;
  }
}
