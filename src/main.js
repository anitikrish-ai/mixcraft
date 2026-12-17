// MIXCRAFT entry point: boots the engine, owns the game state machine and the frame loop.
//
// States: title (live fly-over of the world) -> loading -> playing <-> paused -> title

import { CHUNK_SIZE as CS, DEFAULT_SETTINGS, DEFAULT_KEYBINDS, SETTING_LIMITS } from './config.js';
import { B } from './world/blocks.js';
import { World } from './world/world.js';
import { resourcePack } from './world/resourcepack.js';
import { Renderer } from './render/renderer.js';
import { initShaderPanel } from './ui/shaderpanel.js';
import { initOptionsPanel } from './ui/optionspanel.js';
import { Player } from './player/player.js';
import { Input, isTouchDevice } from './input/input.js';
import { UI } from './ui/ui.js';
import { Interaction } from './player/interact.js';
import { drawOverlay } from './ui/overlay.js';
import { InvScreen } from './ui/invscreen.js';

const SETTINGS_KEY = 'mixcraft.settings.v2';
const KEYBINDS_KEY = 'mixcraft.keybinds.v1';
const touch = isTouchDevice();
const params = new URLSearchParams(location.search);

function clampSetting(key, v) {
  const [lo, hi] = SETTING_LIMITS[key];
  return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : DEFAULT_SETTINGS[key]));
}

function loadSettings() {
  const s = { ...DEFAULT_SETTINGS };
  if (touch) { s.renderDistance = 4; s.shaders = 0; } // gentler defaults for phones and tablets
  try {
    const raw = localStorage.getItem(SETTINGS_KEY) || localStorage.getItem('mixcraft.settings.v1');
    if (raw) Object.assign(s, JSON.parse(raw));
  } catch (_) { /* storage unavailable: use defaults */ }
  for (const k of Object.keys(SETTING_LIMITS)) s[k] = clampSetting(k, s[k]);
  if (!['mcb', 'procedural'].includes(s.packMode)) s.packMode = 'mcb';
  if (!['oak', 'spruce', 'birch', 'cherry'].includes(s.woodStyle)) s.woodStyle = 'oak';
  if (!['glowstone', 'sea_lantern', 'redstone_lamp'].includes(s.lumenStyle)) s.lumenStyle = 'glowstone';
  if (!['classic', 'mossy_bricks'].includes(s.stoneStyle)) s.stoneStyle = 'classic';
  if (!['plains', 'forest', 'taiga', 'savanna', 'swamp'].includes(s.biomeTint)) s.biomeTint = 'plains';
  return s;
}

function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (_) { /* ignore */ }
}

function loadKeybinds() {
  const k = { ...DEFAULT_KEYBINDS };
  try {
    const raw = localStorage.getItem(KEYBINDS_KEY);
    if (raw) Object.assign(k, JSON.parse(raw));
  } catch (_) { /* ignore */ }
  return k;
}

function saveKeybinds(k) {
  try { localStorage.setItem(KEYBINDS_KEY, JSON.stringify(k)); } catch (_) { /* ignore */ }
}

function pickSeed() {
  const q = params.get('seed');
  if (q !== null && q !== '') {
    const n = Number(q);
    if (Number.isFinite(n)) return n | 0;
    let h = 0;
    for (let i = 0; i < q.length; i++) h = (Math.imul(h, 31) + q.charCodeAt(i)) | 0;
    return h;
  }
  return (Math.random() * 0x7fffffff) | 0;
}

class Game {
  constructor() {
    this.settings = loadSettings();
    this.keybinds = loadKeybinds();
    this.state = 'boot';
    this.ui = new UI();
    this.canvas = document.getElementById('gl');
    this.errorCount = 0;
    this.lastTime = 0;
    this._lastFrameT = 0;
    this.fps = 0;
    this.hudTimer = 0;
    this.orbit = 0;
    this.cam = { x: 0, y: 40, z: 0, yaw: 0, pitch: -0.3, fov: this.settings.fov };
    this.currentFov = this.settings.fov;
    this.autostart = params.get('autostart') === '1';
    this.inter = new Interaction();
    this.inter.setCreative(params.get('creative') === '1');
    this.overlay = document.getElementById('overlay');
    this.optionsReturn = 'title';
  }

  boot() {
    try {
      this.renderer = new Renderer(this.canvas);
    } catch (e) {
      console.error(e);
      this.ui.showError(
        'MIXCRAFT needs WebGL 2, which is not available here.\n\n' +
        'Try an up-to-date Chrome, Edge, Firefox or Safari, and make sure hardware acceleration is turned on.\n\n' +
        '(' + (e && e.message ? e.message : e) + ')',
      );
      return;
    }

    this.renderer.setShaders({ enabled: !!this.settings.shaders, bloom: !!this.settings.bloom });
    this.seed = pickSeed();
    this.world = new World(this.seed);
    this.world.onChunkMeshed = (chunk, data) => {
      chunk.quadCount = data.quads;
      this.renderer.setChunkMesh(chunk, data);
    };
    this.world.onChunkRemoved = (chunk) => this.renderer.freeChunk(chunk);
    this.renderer.onContextRestored = () => {
      this.applyResourcePack();
      this.world.invalidateAllMeshes();
    };

    this.player = new Player();
    this.spawnHint = this.world.terrain.findSpawn();
    this.input = new Input(this.canvas, {
      touch,
      getSensitivity: () => this.settings.sensitivity,
      getSettings: () => this.settings,
      getKeybinds: () => this.keybinds,
    });
    this.input.onLockLost = () => { if (this.state === 'playing') this.pause(); };
    this.input.onPauseButton = () => { if (this.state === 'playing') this.pause(); };
    this.input.onToggleFly = () => this.toggleFly();
    this.input.onToggleInventory = () => this.openInventory(2, 'craft');
    this.inter.onOpenTable = () => this.openInventory(3, 'table');
    this.inter.onOpenFurnace = () => this.openInventory(3, 'furnace');
    const invRoot = document.getElementById('inv-panel');
    this.invScreen = new InvScreen(invRoot, this.inter);
    invRoot.addEventListener('close-inv', () => this.closeInventory());
    window.addEventListener('keydown', (e) => {
      if (this.state === 'inventory' && (e.code === 'Escape' || (e.code === this.keybinds.inventory && e.target.tagName !== 'INPUT'))) {
        e.preventDefault();
        this.closeInventory();
      }
    });
    this.input.onToggleDebug = () => this.ui.setDebugVisible(!this.ui.debugVisible);

    this.bindUi();
    this.applyGraphicsSettings();
    this.applyResourcePack();
    resourcePack.loadCore().then((ok) => {
      if (ok) this.applyResourcePack();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.pause();
    });
    window.addEventListener('resize', () => this.renderer.resize());
    window.addEventListener('error', (e) => console.error('Uncaught error:', e.error || e.message));

    this.ui.setDebugVisible(params.get('debug') === '1');
    this.enterTitle();
    this._frame = (t) => this.frame(t);
    requestAnimationFrame(this._frame);

    if (this.autostart) this.play();
  }

  applyGraphicsSettings() {
    const s = this.settings;
    const fpsGoals = [60, 120, 144];
    this.renderer.setPixelRatioCap(s.dprCap);
    this.renderer.setTargetFps(fpsGoals[s.targetFps] || 120);
    this.ui.setCrosshairStyle(s.crosshairStyle);
    this.input.applyTouchLayout(s);
    this.ui.setFpsCounter(s.showFps, this.fps, this.renderer.stats);
  }

  applyResourcePack() {
    const set = resourcePack.getTileSet(this.settings);
    this.renderer.updateTileSet(set);
    resourcePack.buildIcons(this.settings);
    this.refreshHotbar();
    if (this.state === 'inventory') this.invScreen.render();
  }

  bindUi() {
    const ui = this.ui;
    const s = this.settings;
    const persist = (key, value) => {
      saveSettings(s);
      if (key === 'fov') { this.cam.fov = value; this.currentFov = value; }
      this.applyGraphicsSettings();
      if (this._syncPauseSliders) this._syncPauseSliders();
    };
    const syncRd = ui.bindSlider('set-rd', 'out-rd', 'renderDistance', s, (v) => `${v} chunks`, persist);
    const syncFov = ui.bindSlider('set-fov', 'out-fov', 'fov', s, (v) => `${v}°`, persist);
    const syncSens = ui.bindSlider('set-sens', 'out-sens', 'sensitivity', s, (v) => `${v.toFixed(1)}x`, persist);
    this._syncPauseSliders = () => { syncRd(); syncFov(); syncSens(); };

    ui.buildHotbar((i) => { this.inter.selected = i; this.refreshHotbar(); });
    const fsBtns = document.querySelectorAll('.js-fs');
    const fsRoot = document.documentElement;
    const fsOk = !!(document.fullscreenEnabled && fsRoot.requestFullscreen);
    const syncFs = () => fsBtns.forEach((b) => { b.textContent = 'Fullscreen: ' + (document.fullscreenElement ? 'On' : 'Off'); });
    if (!fsOk) {
      fsBtns.forEach((b) => { b.disabled = true; b.textContent = 'Fullscreen: not supported'; });
    } else {
      fsBtns.forEach((b) => b.addEventListener('click', async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await fsRoot.requestFullscreen();
        } catch (_) { this.ui.toast('Fullscreen was blocked by the browser'); }
      }));
      document.addEventListener('fullscreenchange', syncFs);
      syncFs();
    }
    const shBtn = ui.el('btn-shaders'); const bloomBtn = ui.el('btn-bloom');
    const syncShaders = () => {
      shBtn.textContent = 'Shaders: ' + (s.shaders ? 'On' : 'Off');
      bloomBtn.textContent = 'Bloom: ' + (s.bloom ? 'On' : 'Off');
      bloomBtn.disabled = !s.shaders;
      this.renderer.setShaders({ enabled: !!s.shaders, bloom: !!s.bloom });
    };
    this.shaderPanel = initShaderPanel(ui.el('shader-panel'), this.renderer, { touch });
    ui.el('btn-shader-settings').addEventListener('click', () => { this.shaderPanel.refresh(); ui.showScreen('shaders'); });
    ui.el('btn-shaders-back').addEventListener('click', () => ui.showScreen('pause'));
    shBtn.addEventListener('click', () => { s.shaders = s.shaders ? 0 : 1; saveSettings(s); syncShaders(); });
    bloomBtn.addEventListener('click', () => { s.bloom = s.bloom ? 0 : 1; saveSettings(s); syncShaders(); });
    syncShaders();

    this.optionsPanel = initOptionsPanel(ui.el('options-panel'), {
      settings: s,
      keybinds: this.keybinds,
      input: this.input,
      renderer: this.renderer,
      shaderPanel: this.shaderPanel,
      onSettingsChanged: (key, value) => persist(key, value),
      onKeybindsChanged: () => saveKeybinds(this.keybinds),
      onPackChanged: () => { saveSettings(s); this.applyResourcePack(); },
      onBack: () => ui.showScreen(this.optionsReturn),
    });

    ui.el('btn-title-options').addEventListener('click', () => {
      this.optionsReturn = 'title';
      this.optionsPanel.refresh();
      ui.showScreen('options');
    });
    ui.el('btn-options').addEventListener('click', () => {
      this.optionsReturn = 'pause';
      this.optionsPanel.refresh();
      ui.showScreen('options');
    });

    const modeBtn = ui.el('btn-mode');
    const syncMode = () => { modeBtn.textContent = 'Mode: ' + (this.inter.creative ? 'Creative' : 'Survival'); this.refreshHotbar(); };
    modeBtn.addEventListener('click', () => { this.inter.setCreative(!this.inter.creative); syncMode(); });
    syncMode();
    ui.el('btn-play').addEventListener('click', () => this.play());
    ui.el('btn-resume').addEventListener('click', () => this.resume());
    ui.el('btn-quit').addEventListener('click', () => this.enterTitle());
    ui.el('btn-reload').addEventListener('click', () => location.reload());
    ui.el('title-hint').textContent = touch
      ? 'Touch: left thumb moves, right thumb looks'
      : 'WASD move · Space jump · Shift sprint · C crouch · Q pick · Z zoom';
  }

  // ---------- state transitions ----------

  setState(state) {
    this.state = state;
    document.body.dataset.state = state;
  }

  enterTitle() {
    this.input.enabled = false;
    this.clearOverlay();
    this.input.exitLock();
    this.input.resetTouchState();
    this.player.flying = false;
    this.setState('title');
    this.ui.showScreen('title');
    this.ui.showHud(false);
    this.ui.showTouchControls(false);
    this.ui.setUnderwater(false);
  }

  play() {
    if (this.state !== 'title') return;
    this.input.requestLock(); // needs the click gesture, so do it immediately
    this.spawned = false;
    this.setState('loading');
    this.ui.showScreen('loading');
    this.ui.setLoading(0, 1);
  }

  pause() {
    if (this.state !== 'playing') return;
    this.setState('paused');
    this.input.enabled = false;
    this.input.resetTouchState();
    this.ui.showScreen('pause');
    this.ui.showTouchControls(false);
  }

  resume() {
    if (this.state !== 'paused') return;
    this.input.requestLock();
    this.input.enabled = true;
    this.setState('playing');
    this.ui.hideScreens();
    this.ui.showTouchControls(touch);
  }

  openInventory(n, mode = 'craft') {
    if (this.state !== 'playing') return;
    this.setState('inventory'); // set first so the lost pointer lock does not trigger the pause menu
    this.input.enabled = false;
    this.input.resetTouchState();
    this.input.exitLock();
    this.clearOverlay();
    this.invScreen.open(n, mode);
    this.ui.showScreen('inventory');
    this.ui.showTouchControls(false);
  }

  closeInventory() {
    if (this.state !== 'inventory') return;
    this.invScreen.close();
    this.setState('playing');
    this.input.requestLock();
    this.input.enabled = true;
    this.ui.hideScreens();
    this.ui.showTouchControls(touch);
    this.refreshHotbar();
  }

  refreshHotbar() { this.ui.renderHotbar(this.inter.slots, this.inter.selected); }
  clearOverlay() { drawOverlay(this.overlay, this.cam, null, 0); }

  toggleFly() {
    if (this.state !== 'playing') return;
    this.player.flying = !this.player.flying;
    this.ui.toast(this.player.flying ? 'Fly mode on' : 'Fly mode off');
  }

  // ---------- frame loop ----------

  frame(t) {
    requestAnimationFrame(this._frame); // schedule first: one bad frame must never stop the game
    if (this.settings.targetFps === 0 && this._lastFrameT && (t - this._lastFrameT) < 15.5) {
      return; // cleanly lock to 60 FPS on high-refresh displays when 60 FPS mode is chosen
    }
    this._lastFrameT = t;
    try {
      this.tick(t);
      this.errorCount = 0;
    } catch (e) {
      console.error('Frame error:', e);
      if (++this.errorCount >= 30) this.ui.showError('The game hit a repeated error and had to stop.\n\n' + (e && e.message ? e.message : e));
    }
  }

  tick(t) {
    let dt = (t - this.lastTime) / 1000;
    this.lastTime = t;
    if (!(dt > 0)) return;
    if (dt > 0.1) dt = 0.1;
    this.fps += (1 / dt - this.fps) * 0.1;
    if (this.errorCount >= 30) return;

    const world = this.world;
    const radius = this.settings.renderDistance;
    let focus;
    let underwater = false;

    switch (this.state) {
      case 'title': {
        this.orbit += dt * 0.07;
        const c = this.spawnHint;
        const r = 44;
        this.cam.x = c.x + Math.sin(this.orbit) * r;
        this.cam.z = c.z + Math.cos(this.orbit) * r;
        this.cam.y = c.y + 26;
        this.cam.yaw = this.orbit;
        this.cam.pitch = -0.32;
        this.cam.fov = this.settings.fov;
        focus = c;
        world.update(focus.x, focus.z, Math.min(radius, 5));
        break;
      }

      case 'loading': {
        focus = this.spawnHint;
        world.update(focus.x, focus.z, radius, { genBudgetMs: 14, meshBudgetMs: 14, maxMesh: 6 });
        const need = world.readiness(focus.x, focus.z, 3);
        this.ui.setLoading(need.done, need.total);
        if (need.done >= need.total) this.spawnPlayer();
        break;
      }

      case 'playing': {
        const p = this.player;
        const inp = this.input.poll(dt);
        p.look(inp.lookX, inp.lookY);
        p.update(dt, inp, world);
        if (p.pos.y < -30) this.respawn();
        const e = p.eyePosition();
        let camY = e.y;
        if (this.settings.viewBobbing && !p.flying && !p.inWater && p.bobAmount > 0.01) {
          camY += Math.abs(Math.sin(p.bobPhase)) * 0.045 * p.bobAmount;
        }
        const targetFov = inp.zoom
          ? 32
          : (p.sprinting && this.settings.dynamicFov ? this.settings.fov + 8 : this.settings.fov);
        this.currentFov += (targetFov - this.currentFov) * Math.min(1, dt * 14);
        this.cam.x = e.x; this.cam.y = camY; this.cam.z = e.z;
        this.cam.yaw = p.yaw; this.cam.pitch = p.pitch;
        this.cam.fov = this.currentFov;
        if (this.inter.update(dt, inp, world, p, e)) this.refreshHotbar();
        drawOverlay(this.overlay, this.cam, this.inter.target, this.inter.progress);
        focus = p.pos;
        world.update(focus.x, focus.z, radius);
        underwater = p.headInWater;
        this.ui.setUnderwater(underwater);
        break;
      }

      case 'paused':
      default:
        focus = this.player.pos;
        world.update(focus.x, focus.z, radius);
        underwater = this.player.headInWater;
        break;
    }

    this.renderer.render(this.cam, world.chunks.values(), { renderDistance: this.state === 'title' ? Math.min(radius, 5) : radius, underwater });

    this.hudTimer += dt;
    if (this.hudTimer > 0.25) {
      this.hudTimer = 0;
      this.ui.setFpsCounter(this.settings.showFps && this.state === 'playing', this.fps, this.renderer.stats);
      this.updateDebug();
    }
  }

  spawnPlayer() {
    const c = this.spawnHint;
    const spot = this.world.findSpawnNear(c.x, c.z) || c;
    this.player.teleport(spot.x, spot.y + 0.01, spot.z);
    this.player.yaw = this.orbit;
    this.player.pitch = 0;
    this.spawnPoint = spot;
    this.input.enabled = true;
    this.setState('playing');
    this.ui.hideScreens();
    this.ui.showHud(true);
    this.ui.showTouchControls(touch);
  }

  respawn() {
    const s = this.spawnPoint;
    this.player.teleport(s.x, s.y + 0.01, s.z);
    this.ui.toast('Respawned');
  }

  updateDebug() {
    if (!this.ui.debugVisible) return;
    const p = this.player.pos;
    const w = this.world;
    let meshed = 0;
    let quads = 0;
    for (const c of w.chunks.values()) {
      if (c.generated && !c.needsMesh) meshed++;
      quads += c.quadCount || 0;
    }
    const r = this.renderer.stats;
    this.ui.setDebugText(
      `MIXCRAFT  ${this.fps.toFixed(0)} fps\n` +
      `XYZ ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}\n` +
      `Chunk ${Math.floor(p.x / CS)}, ${Math.floor(p.z / CS)}  seed ${this.seed}\n` +
      `Loaded ${w.chunks.size}  meshed ${meshed}  visible ${r.visibleChunks}\n` +
      `Draws ${r.drawCalls}  tris ${Math.round(r.triangles)}  quads ${quads}\n` +
      `${this.player.onGround ? 'ground' : 'air'}${this.player.flying ? ' fly' : ''}${this.player.headInWater ? ' underwater' : ''}`,
    );
  }
}

const game = new Game();
window.mixcraft = game; // debugging / automated tests
game.boot();
void B;
