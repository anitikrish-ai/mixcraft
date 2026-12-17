// Shader settings screen, generated from the quality SCHEMA so every control maps to a real engine option.

import { SCHEMA, PRESETS, PRESET_NAMES, sanitize, matchPreset, itemRange } from '../render/quality.js';

const KEY = 'mixcraft.shaders.v1';

export function loadShaderSettings(touch) {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw) return sanitize(raw);
  } catch (e) { /* ignore */ }
  return sanitize(PRESETS[touch ? 0 : 1]);
}

function save(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
}

/** Builds the panel in #shader-panel and keeps `renderer` in sync. Returns { refresh }. */
export function initShaderPanel(root, renderer, getState) {
  let s = loadShaderSettings(getState && getState.touch);
  renderer.setShaderSettings(s);
  const controls = new Map();
  const status = document.createElement('div');
  status.className = 'sp-status';
  const presetRow = document.createElement('div');
  presetRow.className = 'sp-presets';
  const presetBtns = PRESET_NAMES.map((name, i) => {
    const b = document.createElement('button');
    b.className = 'btn'; b.textContent = name;
    b.addEventListener('click', () => { s = sanitize({ ...PRESETS[i], timeOfDay: s.timeOfDay, timeLock: s.timeLock, weather: s.weather }); apply(); });
    presetRow.appendChild(b);
    return b;
  });
  root.append(status, presetRow);

  const fmt = (it, v) => (it.type === 'choice' ? it.labels[v] : it.type === 'toggle' ? (v ? 'On' : 'Off') : String(Math.round(v * 100) / 100));

  for (const g of SCHEMA) {
    const h = document.createElement('h3'); h.textContent = g.group; root.appendChild(h);
    for (const it of g.items) {
      const row = document.createElement('label');
      row.className = 'sp-row';
      const name = document.createElement('span'); name.textContent = it.label;
      const val = document.createElement('span'); val.className = 'sp-val';
      const [lo, hi, step] = itemRange(it);
      const input = document.createElement('input');
      input.type = 'range'; input.min = lo; input.max = hi; input.step = step;
      input.addEventListener('input', () => { s[it.key] = Number(input.value); s = sanitize(s, s); apply(true); });
      row.append(name, input, val);
      root.appendChild(row);
      controls.set(it.key, { it, input, val });
    }
  }

  function refresh() {
    const m = matchPreset(s);
    presetBtns.forEach((b, i) => b.classList.toggle('primary', i === m));
    for (const { it, input, val } of controls.values()) { input.value = s[it.key]; val.textContent = fmt(it, s[it.key]); }
    if (!renderer.engineSupported) status.textContent = 'Shader engine needs WebGL2 float render targets; using the basic renderer on this device.';
    else if (renderer.engineError) status.textContent = 'Shader engine disabled: ' + renderer.engineError;
    else status.textContent = m === 2 ? 'Ultra preset (Dynamic 120 FPS Min)' : m >= 0 ? PRESET_NAMES[m] + ' preset' : 'Custom settings';
  }

  function apply(custom) {
    save(s);
    renderer.setShaderSettings(s);
    refresh();
    void custom;
  }

  refresh();
  return { refresh, get settings() { return s; } };
}
