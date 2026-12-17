// Tabbed Options & Customization screen: Video & FPS, Controls & Keybinds, and MCB Resource Pack & Browser.

import { DEFAULT_KEYBINDS } from '../config.js';
import { PRESETS } from '../render/quality.js';
import { resourcePack } from '../world/resourcepack.js';

const KEYBIND_LABELS = [
  ['forward', 'Move Forward'],
  ['backward', 'Move Backward'],
  ['left', 'Strafe Left'],
  ['right', 'Strafe Right'],
  ['jump', 'Jump'],
  ['sprint', 'Sprint'],
  ['crouch', 'Crouch / Descend'],
  ['inventory', 'Open Inventory'],
  ['fly', 'Toggle Fly'],
  ['zoom', 'Opti-Zoom'],
  ['pickBlock', 'Pick Block'],
];

const FPS_LABELS = ['60 FPS (Locked)', '120 FPS (Smooth)', 'Uncapped'];
const CROSSHAIR_LABELS = ['Vanilla Cross', 'Classic Thin', 'Center Dot', 'Open Cross'];

function formatKeyCode(code) {
  if (!code) return '?';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'ShiftLeft') return 'L-Shift';
  if (code === 'ShiftRight') return 'R-Shift';
  if (code === 'ControlLeft') return 'L-Ctrl';
  return code;
}

export function initOptionsPanel(root, ctx) {
  const { settings, keybinds, input, renderer, shaderPanel, onSettingsChanged, onKeybindsChanged, onPackChanged, onBack } = ctx;
  let activeTab = 'video';
  let capturingKey = null;
  let catalogState = { loaded: false, loading: false, category: 'textures/blocks', query: '', page: 0, selectedPath: null };

  const container = document.createElement('div');
  container.className = 'opt-wrap';

  const tabs = document.createElement('div');
  tabs.className = 'opt-tabs';
  const body = document.createElement('div');
  body.className = 'opt-body';
  const footer = document.createElement('div');
  footer.className = 'opt-footer';
  const backBtn = document.createElement('button');
  backBtn.className = 'btn primary';
  backBtn.textContent = 'Back';
  backBtn.addEventListener('click', () => {
    input.cancelKeyCapture();
    capturingKey = null;
    onBack();
  });
  footer.appendChild(backBtn);
  container.append(tabs, body, footer);
  root.textContent = '';
  root.appendChild(container);

  const tabDefs = [
    ['video', 'Video & FPS'],
    ['controls', 'Controls & Keys'],
    ['pack', 'Resource Pack'],
  ];

  const tabBtns = {};
  for (const [id, label] of tabDefs) {
    const b = document.createElement('button');
    b.className = 'btn mini';
    b.textContent = label;
    b.addEventListener('click', () => {
      activeTab = id;
      capturingKey = null;
      input.cancelKeyCapture();
      render();
    });
    tabBtns[id] = b;
    tabs.appendChild(b);
  }

  function makeToggleRow(label, key, note = '') {
    const row = document.createElement('div');
    row.className = 'opt-row';
    const left = document.createElement('div');
    left.className = 'opt-label';
    left.innerHTML = `${label}${note ? `<small>${note}</small>` : ''}`;
    const btn = document.createElement('button');
    btn.className = 'btn mini opt-toggle';
    const sync = () => {
      btn.textContent = settings[key] ? 'On' : 'Off';
      btn.classList.toggle('primary', !!settings[key]);
    };
    sync();
    btn.addEventListener('click', () => {
      settings[key] = settings[key] ? 0 : 1;
      sync();
      onSettingsChanged(key, settings[key]);
    });
    row.append(left, btn);
    return row;
  }

  function makeChoiceRow(label, key, options, onPick) {
    const row = document.createElement('div');
    row.className = 'opt-row';
    const left = document.createElement('div');
    left.className = 'opt-label';
    left.textContent = label;
    const btn = document.createElement('button');
    btn.className = 'btn mini opt-toggle';
    const sync = () => {
      const idx = settings[key] | 0;
      btn.textContent = options[idx] ?? options[0];
    };
    sync();
    btn.addEventListener('click', () => {
      settings[key] = ((settings[key] | 0) + 1) % options.length;
      sync();
      onSettingsChanged(key, settings[key]);
      if (onPick) onPick(settings[key]);
    });
    row.append(left, btn);
    return row;
  }

  function makeSelectRow(label, key, choices, onSelect) {
    const row = document.createElement('div');
    row.className = 'opt-row';
    const left = document.createElement('div');
    left.className = 'opt-label';
    left.textContent = label;
    const sel = document.createElement('select');
    sel.className = 'opt-select';
    for (const [val, text] of choices) {
      const o = document.createElement('option');
      o.value = val;
      o.textContent = text;
      sel.appendChild(o);
    }
    sel.value = settings[key];
    sel.addEventListener('change', () => {
      settings[key] = sel.value;
      onSettingsChanged(key, sel.value);
      if (onSelect) onSelect(sel.value);
    });
    row.append(left, sel);
    return row;
  }

  function makeRangeRow(label, key, min, max, step, fmt) {
    const row = document.createElement('label');
    row.className = 'opt-range';
    const top = document.createElement('div');
    top.className = 'opt-range-head';
    const title = document.createElement('span');
    title.textContent = label;
    const out = document.createElement('output');
    out.textContent = fmt(settings[key]);
    top.append(title, out);
    const inp = document.createElement('input');
    inp.type = 'range';
    inp.min = String(min);
    inp.max = String(max);
    inp.step = String(step);
    inp.value = String(settings[key]);
    inp.addEventListener('input', () => {
      settings[key] = Number(inp.value);
      out.textContent = fmt(settings[key]);
      onSettingsChanged(key, settings[key]);
    });
    row.append(top, inp);
    return row;
  }

  function renderVideoTab() {
    const wrap = document.createElement('div');
    wrap.className = 'opt-section';

    const quick = document.createElement('div');
    quick.className = 'opt-quick';

    const bUltra120 = document.createElement('button');
    bUltra120.className = 'btn mini primary';
    bUltra120.textContent = 'Ultra (120 FPS Min)';
    bUltra120.addEventListener('click', () => {
      settings.shaders = 1;
      settings.bloom = 1;
      settings.targetFps = 1;
      settings.dprCap = 1.0;
      if (shaderPanel) {
        Object.assign(shaderPanel.settings, PRESETS[2]);
        renderer.setShaderSettings(shaderPanel.settings);
        shaderPanel.refresh();
      }
      onSettingsChanged('shaders', settings.shaders);
      onSettingsChanged('bloom', settings.bloom);
      onSettingsChanged('targetFps', settings.targetFps);
      onSettingsChanged('dprCap', settings.dprCap);
      render();
    });

    const b120 = document.createElement('button');
    b120.className = 'btn mini';
    b120.textContent = '120 FPS Boost';
    b120.addEventListener('click', () => {
      settings.targetFps = 1;
      settings.dprCap = 1.0;
      if (shaderPanel) {
        Object.assign(shaderPanel.settings, PRESETS[3]);
        renderer.setShaderSettings(shaderPanel.settings);
        shaderPanel.refresh();
      }
      onSettingsChanged('targetFps', settings.targetFps);
      onSettingsChanged('dprCap', settings.dprCap);
      render();
    });

    const b60 = document.createElement('button');
    b60.className = 'btn mini';
    b60.textContent = '60 FPS Quality';
    b60.addEventListener('click', () => {
      settings.targetFps = 0;
      settings.dprCap = 1.25;
      if (shaderPanel) {
        Object.assign(shaderPanel.settings, PRESETS[1]);
        renderer.setShaderSettings(shaderPanel.settings);
        shaderPanel.refresh();
      }
      onSettingsChanged('targetFps', settings.targetFps);
      onSettingsChanged('dprCap', settings.dprCap);
      render();
    });
    quick.append(bUltra120, b120, b60);

    wrap.append(
      quick,
      makeChoiceRow('Target Frame Rate', 'targetFps', FPS_LABELS),
      makeRangeRow('Resolution DPR Cap', 'dprCap', 0.5, 2.0, 0.25, (v) => `${v.toFixed(2)}x`),
      makeRangeRow('Render Distance', 'renderDistance', 2, 16, 1, (v) => `${v} chunks`),
      makeRangeRow('Field of View', 'fov', 50, 110, 1, (v) => `${v}°`),
      makeToggleRow('Show Live FPS Badge', 'showFps', 'Top-right HUD performance readout'),
      makeToggleRow('Dynamic FOV', 'dynamicFov', 'Sprint speed kick + Z zoom'),
      makeToggleRow('View Bobbing', 'viewBobbing', 'Subtle camera stride motion'),
      makeChoiceRow('Crosshair Style', 'crosshairStyle', CROSSHAIR_LABELS),
    );
    body.appendChild(wrap);
  }

  function renderControlsTab() {
    const wrap = document.createElement('div');
    wrap.className = 'opt-section';

    wrap.append(
      makeRangeRow('Mouse / Look Sensitivity', 'sensitivity', 0.2, 3.0, 0.1, (v) => `${v.toFixed(1)}x`),
      makeToggleRow('Invert Y-Axis', 'invertY'),
      makeToggleRow('Toggle Crouch', 'toggleCrouch', 'Tap Crouch to toggle instead of holding'),
      makeToggleRow('Double-Tap Forward Sprint', 'doubleTapSprint'),
      makeToggleRow('Double-Tap Space Fly', 'doubleTapFly', 'Double-tap Jump to toggle flight'),
      makeToggleRow('Auto-Jump Ledges', 'autoJump', 'Automatically hop up 1-block steps'),
      makeRangeRow('Touch Controls Scale', 'touchScale', 0.7, 1.4, 0.1, (v) => `${Math.round(v * 100)}%`),
      makeToggleRow('Left-Handed Touch', 'leftHandedTouch', 'Swaps joystick & action buttons'),
    );

    const h = document.createElement('h3');
    h.textContent = 'Keybinds (Click any button, then press a key)';
    wrap.appendChild(h);

    const kgrid = document.createElement('div');
    kgrid.className = 'opt-kgrid';
    for (const [k, label] of KEYBIND_LABELS) {
      const row = document.createElement('div');
      row.className = 'opt-krow';
      const span = document.createElement('span');
      span.textContent = label;
      const btn = document.createElement('button');
      btn.className = 'btn mini opt-kbtn' + (capturingKey === k ? ' primary' : '');
      btn.textContent = capturingKey === k ? 'Press key...' : formatKeyCode(keybinds[k]);
      btn.addEventListener('click', () => {
        capturingKey = k;
        render();
        input.startKeyCapture((code) => {
          capturingKey = null;
          if (code) {
            keybinds[k] = code;
            onKeybindsChanged();
          }
          render();
        });
      });
      row.append(span, btn);
      kgrid.appendChild(row);
    }
    wrap.appendChild(kgrid);

    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn mini';
    resetBtn.textContent = 'Reset Default Keybinds';
    resetBtn.addEventListener('click', () => {
      Object.assign(keybinds, DEFAULT_KEYBINDS);
      capturingKey = null;
      input.cancelKeyCapture();
      onKeybindsChanged();
      render();
    });
    wrap.appendChild(resetBtn);
    body.appendChild(wrap);
  }

  function renderPackTab() {
    const wrap = document.createElement('div');
    wrap.className = 'opt-section';

    wrap.append(
      makeSelectRow('Texture Pack', 'packMode', [
        ['mcb', 'MCB Vanilla Resource Pack'],
        ['procedural', 'Mixcraft Procedural'],
      ], () => onPackChanged()),
      makeSelectRow('Tree & Plank Variant', 'woodStyle', [
        ['oak', 'Oak (Classic Vanilla)'],
        ['spruce', 'Spruce (Taiga Pine)'],
        ['birch', 'Birch (Pale Bark)'],
        ['cherry', 'Cherry Blossom (Pink Leaves)'],
      ], () => onPackChanged()),
      makeSelectRow('Light Block Style', 'lumenStyle', [
        ['glowstone', 'Glowstone'],
        ['sea_lantern', 'Sea Lantern'],
        ['redstone_lamp', 'Redstone Lamp (Lit)'],
      ], () => onPackChanged()),
      makeSelectRow('Stone & Brick Variant', 'stoneStyle', [
        ['classic', 'Cobblestone & Clay Bricks'],
        ['mossy_bricks', 'Mossy Cobble & Stone Bricks'],
      ], () => onPackChanged()),
      makeSelectRow('Biome Foliage Tint', 'biomeTint', [
        ['plains', 'Plains (Balanced)'],
        ['forest', 'Lush Forest'],
        ['taiga', 'Cold Taiga'],
        ['savanna', 'Golden Savanna'],
        ['swamp', 'Swampland'],
      ], () => onPackChanged()),
    );

    const browserBox = document.createElement('div');
    browserBox.className = 'rp-browser';

    if (!catalogState.loaded && !catalogState.loading) {
      catalogState.loading = true;
      resourcePack.loadCatalog().then(() => {
        catalogState.loaded = true;
        catalogState.loading = false;
        if (activeTab === 'pack') render();
      }).catch(() => {
        catalogState.loading = false;
      });
    }

    const rep = resourcePack.importReport;
    const idx = resourcePack.assetIndex;
    const statsDiv = document.createElement('div');
    statsDiv.className = 'rp-stats';
    if (rep && rep.counts) {
      const c = rep.counts;
      const totalVisual = c.copiedPng + c.copiedJpg + c.convertedTgaToPng + c.convertedHdrToPng;
      statsDiv.innerHTML =
        `<strong>MCB Vanilla Complete Asset Inventory</strong><br>` +
        `Visual Textures: <b>${totalVisual.toLocaleString()}</b> (${c.copiedPng.toLocaleString()} PNG, ${c.convertedTgaToPng.toLocaleString()} TGA→PNG PBR/Textures, ${c.copiedJpg} JPG, ${c.convertedHdrToPng} HDR→PNG)<br>` +
        `Definitions / JSON: <b>${c.copiedJson.toLocaleString()}</b> · Skipped Non-Visual (Audio/Fonts/Text): <b>${c.skippedNonVisual.toLocaleString()}</b> · Incompatible: <b>${c.incompatible}</b> (.pdn)`;
    } else {
      statsDiv.textContent = 'Loading complete MCB Vanilla asset catalog…';
    }
    browserBox.appendChild(statsDiv);

    if (idx && idx.categories) {
      const cats = Object.keys(idx.categories);
      if (!cats.includes(catalogState.category)) catalogState.category = cats[0];

      if (catalogState.category === 'textures/blocks' && (!resourcePack.catalogs.blocks)) {
        resourcePack.ensureCatalogSheet('blocks').then(() => { if (activeTab === 'pack') render(); });
      } else if (catalogState.category === 'textures/items' && (!resourcePack.catalogs.items)) {
        resourcePack.ensureCatalogSheet('items').then(() => { if (activeTab === 'pack') render(); });
      }

      const bar = document.createElement('div');
      bar.className = 'rp-bar';
      const catSel = document.createElement('select');
      catSel.className = 'opt-select';
      for (const cat of cats) {
        const o = document.createElement('option');
        o.value = cat;
        o.textContent = `${cat} (${idx.categories[cat].length})`;
        catSel.appendChild(o);
      }
      catSel.value = catalogState.category;
      catSel.addEventListener('change', () => {
        catalogState.category = catSel.value;
        catalogState.page = 0;
        render();
      });

      const search = document.createElement('input');
      search.type = 'search';
      search.placeholder = 'Filter textures/JSON...';
      search.className = 'rp-search';
      search.value = catalogState.query;
      search.addEventListener('input', () => {
        catalogState.query = search.value;
        catalogState.page = 0;
        renderAssetGrid(grid, pager);
      });
      bar.append(catSel, search);
      browserBox.appendChild(bar);

      const grid = document.createElement('div');
      grid.className = 'rp-grid';
      const pager = document.createElement('div');
      pager.className = 'rp-pager';
      const preview = document.createElement('div');
      preview.className = 'rp-preview';

      const renderAssetGrid = (g, pg) => {
        const listAll = idx.categories[catalogState.category] || [];
        const q = catalogState.query.trim().toLowerCase();
        const filtered = q ? listAll.filter((p) => p.toLowerCase().includes(q)) : listAll;
        const perPage = 36;
        const maxPage = Math.max(0, Math.ceil(filtered.length / perPage) - 1);
        if (catalogState.page > maxPage) catalogState.page = maxPage;
        const slice = filtered.slice(catalogState.page * perPage, (catalogState.page + 1) * perPage);

        g.textContent = '';
        for (const rel of slice) {
          const card = document.createElement('button');
          card.className = 'rp-card' + (catalogState.selectedPath === rel ? ' sel' : '');
          const name = rel.split('/').pop();
          const isImg = /\.(png|jpg|jpeg)$/i.test(rel);
          const readySheet = rel.startsWith('textures/blocks/') ? !!resourcePack.catalogs.blocks
            : rel.startsWith('textures/items/') ? !!resourcePack.catalogs.items : true;
          if (isImg && readySheet) {
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.src = resourcePack.getAssetUrl(rel);
            img.alt = name;
            card.appendChild(img);
          } else {
            const badge = document.createElement('div');
            badge.className = 'rp-json';
            badge.textContent = rel.endsWith('.json') ? 'JSON' : (isImg ? '…' : 'FILE');
            card.appendChild(badge);
          }
          const lbl = document.createElement('span');
          lbl.textContent = name;
          card.appendChild(lbl);
          card.addEventListener('click', () => {
            catalogState.selectedPath = rel;
            updatePreview();
            for (const cNode of g.children) cNode.classList.remove('sel');
            card.classList.add('sel');
          });
          g.appendChild(card);
        }

        pg.textContent = '';
        const prevBtn = document.createElement('button');
        prevBtn.className = 'btn mini';
        prevBtn.textContent = 'Prev';
        prevBtn.disabled = catalogState.page <= 0;
        prevBtn.addEventListener('click', () => { catalogState.page--; renderAssetGrid(g, pg); });

        const info = document.createElement('span');
        info.textContent = `${filtered.length} assets · Page ${catalogState.page + 1}/${maxPage + 1}`;

        const nextBtn = document.createElement('button');
        nextBtn.className = 'btn mini';
        nextBtn.textContent = 'Next';
        nextBtn.disabled = catalogState.page >= maxPage;
        nextBtn.addEventListener('click', () => { catalogState.page++; renderAssetGrid(g, pg); });
        pg.append(prevBtn, info, nextBtn);
      };

      const updatePreview = () => {
        const rel = catalogState.selectedPath;
        preview.textContent = '';
        if (!rel) return;
        const pTitle = document.createElement('div');
        pTitle.className = 'rp-pmeta';
        pTitle.textContent = rel;
        preview.appendChild(pTitle);
        if (/\.(png|jpg|jpeg)$/i.test(rel)) {
          const img = document.createElement('img');
          img.src = resourcePack.getAssetUrl(rel);
          preview.appendChild(img);
        }
      };

      renderAssetGrid(grid, pager);
      updatePreview();
      browserBox.append(grid, pager, preview);
    }

    wrap.appendChild(browserBox);
    body.appendChild(wrap);
  }

  function render() {
    for (const [id] of tabDefs) tabBtns[id].classList.toggle('primary', activeTab === id);
    body.textContent = '';
    if (activeTab === 'video') renderVideoTab();
    else if (activeTab === 'controls') renderControlsTab();
    else renderPackTab();
  }

  render();
  return {
    refresh: () => render(),
    openTab: (tab) => { activeTab = tab; render(); },
  };
}
