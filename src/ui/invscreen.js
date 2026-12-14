// Inventory / crafting screen. Tap a slot to pick up a stack, tap another slot to drop it. Creative shows a block palette.

import { itemName, itemColor, makeStack } from '../items.js';
import { BLOCK_DEFS } from '../world/blocks.js';
import { clickSlot, craftOutput, takeOutput } from '../player/inventory.js';

const CREATIVE_LIST = BLOCK_DEFS.filter((d) => d && ![0, 9, 10, 18].includes(d.id)).map((d) => d.id);

export class InvScreen {
  constructor(root, inter) {
    this.root = root; this.inter = inter; this.held = null; this.grid = []; this.n = 2;
    root.addEventListener('click', (e) => {
      const el = e.target.closest('[data-a]');
      if (el) this.onClick(el.dataset.a, Number(el.dataset.i));
    });
  }

  open(n) { this.n = n; this.grid = Array(n * n).fill(null); this.held = null; this.render(); }

  close() {
    for (const s of [...this.grid, this.held]) if (s) this.inter.addStack(s);
    this.grid = []; this.held = null;
  }

  onClick(a, i) {
    const inv = this.inter.inv;
    if (a === 'main') this.held = clickSlot(inv, i + 9, this.held);
    else if (a === 'hot') this.held = clickSlot(inv, i, this.held);
    else if (a === 'craft') this.held = clickSlot(this.grid, i, this.held);
    else if (a === 'out') this.held = takeOutput(this.grid, this.n, this.held);
    else if (a === 'pal') this.inter.pal[this.inter.selected] = makeStack(CREATIVE_LIST[i], 1);
    else if (a === 'close') { this.root.dispatchEvent(new CustomEvent('close-inv')); return; }
    this.render();
  }

  render() {
    const cell = (s, a, i) => `<div class="islot" data-a="${a}" data-i="${i}" ${s ? `style="background:${itemColor(s.id)}"` : ''}>${s ? `<i>${itemName(s.id)}</i>${s.count > 1 ? `<span>${s.count}</span>` : ''}` : ''}</div>`;
    const row = (arr, a, off) => arr.map((s, i) => cell(s, a, i + off)).join('');
    const inv = this.inter.inv;
    const c = this.inter.creative;
    const out = c ? null : craftOutput(this.grid, this.n);
    const left = c
      ? `<div class="grid" style="--c:6">${CREATIVE_LIST.map((id, i) => cell({ id, count: 1 }, 'pal', i)).join('')}</div>`
      : `<div class="craft"><div class="grid" style="--c:${this.n}">${row(this.grid, 'craft', 0)}</div><b>&rarr;</b>${cell(out ? { id: out.id, count: out.count } : null, 'out', 0)}</div>`;
    this.root.innerHTML =
      `<h2>${c ? 'Creative Items' : this.n === 3 ? 'Crafting Table' : 'Inventory'}</h2><div class="invcols"><div>${left}</div>` +
      `<div>${c ? '' : `<div class="grid" style="--c:9">${row(inv.slice(9), 'main', 0)}</div>`}<div class="grid hot" style="--c:9">${row(c ? this.inter.pal : inv.slice(0, 9), 'hot', 0)}</div></div></div>` +
      `<p class="hint">${this.held ? 'Holding: ' + itemName(this.held.id) + ' x' + this.held.count : c ? 'Tap an item to put it in the selected hotbar slot' : 'Tap a slot to pick up / drop'}</p>` +
      `<button class="btn primary" data-a="close" data-i="0">Close</button>`;
  }
}
