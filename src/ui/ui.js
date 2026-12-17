// DOM-side UI: screens (title / loading / pause / options / shaders / inventory / error),
// hotbar pixel-art icons, FPS counter, crosshair customization, and toasts.

import { SETTING_LIMITS } from '../config.js';
import { ITEMS, itemName, itemColor } from '../items.js';
import { resourcePack } from '../world/resourcepack.js';

const SCREENS = ['shaders', 'options', 'title', 'loading', 'pause', 'inventory', 'error'];

export class UI {
  constructor() {
    this.el = (id) => document.getElementById(id);
    this.toastTimer = 0;
    this.debugVisible = false;
    this.slotEls = [];
  }

  showScreen(name) {
    for (const s of SCREENS) {
      const node = this.el('screen-' + s);
      if (node) node.classList.toggle('hidden', s !== name);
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

  setCrosshairStyle(style) {
    const ch = this.el('crosshair');
    if (ch) ch.dataset.style = String(style | 0);
  }

  setFpsCounter(visible, fps, stats) {
    const badge = this.el('fps-badge');
    if (!badge) return;
    badge.classList.toggle('hidden', !visible);
    if (!visible) return;
    const rounded = Math.max(0, Math.round(fps || 0));
    const mode = stats && stats.engine ? 'PBR' : 'FAST';
    badge.textContent = `${rounded} FPS · ${mode}`;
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
      d.innerHTML = `<b class="ico"></b><i class="lbl"></i><div class="dur hidden"><em></em></div><span></span><em class="snum">${i + 1}</em>`;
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
      const ico = d.children[0];
      const lbl = d.children[1];
      const durWrap = d.children[2];
      const durFill = durWrap.firstChild;
      const cnt = d.children[3];

      if (s) {
        const iconUrl = resourcePack.getIconUrl(s.id);
        if (iconUrl) {
          ico.style.backgroundImage = `url(${iconUrl})`;
          ico.style.backgroundColor = 'transparent';
          lbl.textContent = '';
        } else {
          ico.style.backgroundImage = 'none';
          ico.style.backgroundColor = itemColor(s.id);
          lbl.textContent = itemName(s.id);
        }
        cnt.textContent = s.count > 1 ? s.count : '';
        if (s.dur !== undefined && ITEMS[s.id]) {
          const pct = Math.max(0, Math.min(1, s.dur / ITEMS[s.id].dur));
          durWrap.classList.remove('hidden');
          durFill.style.width = `${Math.round(pct * 100)}%`;
          durFill.style.background = pct > 0.5 ? '#5fd44b' : pct > 0.2 ? '#f5b82e' : '#f24848';
        } else {
          durWrap.classList.add('hidden');
        }
      } else {
        ico.style.backgroundImage = 'none';
        ico.style.backgroundColor = 'transparent';
        lbl.textContent = '';
        cnt.textContent = '';
        durWrap.classList.add('hidden');
      }
    });
    const sel = slots[selected];
    this.el('held-name').textContent = sel ? itemName(sel.id) + (sel.dur !== undefined && ITEMS[sel.id] ? ` (${sel.dur}/${ITEMS[sel.id].dur})` : '') : '';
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
    if (!input || !out) return () => {};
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
