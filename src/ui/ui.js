// DOM-side UI: screens (title / loading / pause / error), settings sliders, HUD text and toasts.

import { SETTING_LIMITS } from '../config.js';
import { ITEMS, itemName, itemColor } from '../items.js';

const SCREENS = ['shaders', 'title', 'loading', 'pause', 'inventory', 'error'];

export class UI {
  constructor() {
    this.el = (id) => document.getElementById(id);
    this.toastTimer = 0;
    this.debugVisible = false;
  }

  showScreen(name) {
    for (const s of SCREENS) {
      this.el('screen-' + s).classList.toggle('hidden', s !== name);
    }
  }

  hideScreens() {
    this.showScreen(null);
  }

  showHud(visible) {
    this.el('hud').classList.toggle('hidden', !visible);
  }

  showTouchControls(visible) {
    this.el('touch').classList.toggle('hidden', !visible);
  }

  setUnderwater(on) {
    this.el('underwater').classList.toggle('on', on);
  }

  setLoading(done, total) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    this.el('load-bar').style.width = pct + '%';
    this.el('load-text').textContent = `Generating world... ${pct}%`;
  }

  toast(text) {
    const t = this.el('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
  }

  /** Builds the 9 hotbar slots. onSelect(i) fires on tap/click. */
  buildHotbar(onSelect) {
    const bar = this.el('hotbar');
    bar.textContent = '';
    this.slotEls = [];
    for (let i = 0; i < 9; i++) {
      const d = document.createElement('div');
      d.className = 'slot';
      d.innerHTML = '<b></b><i></i><span></span>';
      d.addEventListener('touchstart', (e) => { onSelect(i); e.preventDefault(); e.stopPropagation(); }, { passive: false });
      d.addEventListener('click', () => onSelect(i));
      bar.appendChild(d);
      this.slotEls.push(d);
    }
  }

  renderHotbar(slots, selected) {
    this.slotEls.forEach((d, i) => {
      const s = slots[i];
      d.classList.toggle('sel', i === selected);
      d.firstChild.style.background = s ? itemColor(s.id) : 'transparent';
      d.children[1].textContent = s ? itemName(s.id) : '';
      d.children[2].textContent = s && s.count > 1 ? s.count : '';
    });
    const sel = slots[selected];
    this.el('held-name').textContent = sel ? itemName(sel.id) + (sel.dur !== undefined ? ` (${sel.dur}/${ITEMS[sel.id].dur})` : '') : '';
  }

  setDebugVisible(v) {
    this.debugVisible = v;
    this.el('debug').classList.toggle('hidden', !v);
  }

  setDebugText(text) {
    if (this.debugVisible) this.el('debug').textContent = text;
  }

  showError(message) {
    this.el('error-text').textContent = message;
    this.showScreen('error');
    this.showHud(false);
    this.showTouchControls(false);
  }

  /** Wires a range slider to a setting. */
  bindSlider(id, outId, key, settings, format, onChange) {
    const input = this.el(id);
    const out = this.el(outId);
    const [lo, hi] = SETTING_LIMITS[key];
    input.min = String(lo);
    input.max = String(hi);
    const sync = () => {
      input.value = String(settings[key]);
      out.textContent = format(settings[key]);
    };
    sync();
    input.addEventListener('input', () => {
      settings[key] = Number(input.value);
      out.textContent = format(settings[key]);
      onChange(key, settings[key]);
    });
    return sync;
  }
}
