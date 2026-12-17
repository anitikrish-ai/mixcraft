// Input: customizable keyboard + mouse (pointer lock / drag fallback) on desktop,
// customizable floating joystick + touch look + buttons on touch devices.

import { DEFAULT_KEYBINDS } from '../config.js';

const MOUSE_RAD_PER_PX = 0.0022;
const TOUCH_RAD_PER_PX = 0.0055;
const JOY_RADIUS = 58;
const DOUBLE_TAP_MS = 270;
const PLACE_REPEAT_SEC = 0.20;

export function isTouchDevice() {
  return (
    (typeof window !== 'undefined' && 'ontouchstart' in window) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
  );
}

export class Input {
  /**
   * @param {HTMLElement} canvas element that receives pointer lock
   * @param {{touch:boolean, getSensitivity:()=>number, getSettings?:()=>object, getKeybinds?:()=>object}} opts
   */
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.touch = !!opts.touch;
    this.getSensitivity = opts.getSensitivity;
    this.getSettings = opts.getSettings || (() => ({}));
    this.getKeybinds = opts.getKeybinds || (() => DEFAULT_KEYBINDS);
    this.keys = new Set();
    this.lookX = 0;
    this.lookY = 0;
    this.locked = false;
    this.everLocked = false;
    this.dragLook = false; // fallback when pointer lock is unavailable
    this.dragging = false;
    this.enabled = false; // game only reacts to input while enabled (playing)

    // Action toggles / double-tap tracking
    this.crouchToggled = false;
    this.sprintLatched = false;
    this._lastForwardTap = 0;
    this._lastJumpTap = 0;
    this._captureCb = null;

    // virtual (touch) + mouse hold states
    this.joyX = 0;
    this.joyY = 0;
    this.touchJump = false;
    this.touchAttack = false;
    this.mouseAttack = false;
    this.mouseUseHeld = false;
    this.touchUseHeld = false;
    this._placeTimer = 0;
    this.useQueued = 0;
    this.pickQueued = 0;
    this.wheel = 0;
    this.slotKey = -1;
    this.touchCrouch = false;
    this.touchSprint = false;

    /** Callbacks set by the game. */
    this.onLockLost = null;
    this.onToggleFly = null;
    this.onToggleDebug = null;
    this.onToggleInventory = null;
    this.onPauseButton = null;

    this._bindKeyboard();
    this._bindMouse();
    if (this.touch) this._bindTouch();
  }

  startKeyCapture(cb) {
    this._captureCb = cb;
  }

  cancelKeyCapture() {
    this._captureCb = null;
  }

  applyTouchLayout(settings) {
    const el = typeof document !== 'undefined' ? document.getElementById('touch') : null;
    if (!el || !settings) return;
    el.style.setProperty('--touch-scale', String(settings.touchScale ?? 1));
    el.classList.toggle('left-handed', !!settings.leftHandedTouch);
  }

  // ---------- desktop ----------

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (this._captureCb) {
        e.preventDefault();
        e.stopPropagation();
        const cb = this._captureCb;
        this._captureCb = null;
        cb(e.code === 'Escape' ? null : e.code);
        return;
      }
      if (!this.enabled) return;
      // With pointer lock the browser reports Esc itself (lock lost); in drag-look mode we pause directly.
      if (e.code === 'Escape' && this.dragLook) { this.onPauseButton?.(); return; }
      if (e.code === 'Space' || e.code === 'Tab' || e.code.startsWith('Arrow')) e.preventDefault();
      if (e.repeat) return;

      const kb = this.getKeybinds();
      const s = this.getSettings();
      const now = performance.now();

      this.keys.add(e.code);
      if (/^Digit[1-9]$/.test(e.code)) this.slotKey = Number(e.code[5]) - 1;
      if (e.code === kb.inventory) this.onToggleInventory?.();
      if (e.code === kb.fly) this.onToggleFly?.();
      if (e.code === kb.pickBlock) this.pickQueued++;
      if (e.code === 'F3') { e.preventDefault(); this.onToggleDebug?.(); }

      if (e.code === kb.crouch && s.toggleCrouch) {
        this.crouchToggled = !this.crouchToggled;
      }
      if (e.code === kb.forward && s.doubleTapSprint) {
        if (now - this._lastForwardTap <= DOUBLE_TAP_MS) this.sprintLatched = true;
        this._lastForwardTap = now;
      }
      if (e.code === kb.jump && s.doubleTapFly) {
        if (now - this._lastJumpTap <= DOUBLE_TAP_MS) {
          this.onToggleFly?.();
          this._lastJumpTap = 0;
        } else {
          this._lastJumpTap = now;
        }
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      const kb = this.getKeybinds();
      if (e.code === kb.forward) this.sprintLatched = false;
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.crouchToggled = false;
      this.sprintLatched = false;
      this.mouseAttack = false;
      this.mouseUseHeld = false;
    });
  }

  _bindMouse() {
    document.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      // Normal path: pointer lock. Fallback (lock never worked here): hold a mouse button and drag.
      if (!this.locked && !(this.dragLook && this.dragging)) return;
      if (Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return; // ignore browser spikes
      this.lookX += e.movementX;
      this.lookY += e.movementY;
    });
    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (this.locked) this.everLocked = true;
      if (was && !this.locked) {
        this.keys.clear();
        this.mouseAttack = false;
        this.mouseUseHeld = false;
        this.crouchToggled = false;
        this.sprintLatched = false;
        this.onLockLost?.();
      }
    });
    document.addEventListener('pointerlockerror', () => {
      this.locked = false;
      // If the very first lock attempt fails (sandboxed preview, unsupported browser) switch to drag-to-look.
      if (!this.everLocked) this.dragLook = true;
    });
    this.canvas.addEventListener('mousedown', () => {
      if (!this.enabled || this.touch || this.locked) return;
      if (this.dragLook) this.dragging = true;
      else this.requestLock();
    });
    window.addEventListener('mouseup', (e) => {
      this.dragging = false;
      if (e.button === 0) this.mouseAttack = false;
      if (e.button === 2) { this.mouseUseHeld = false; this._placeTimer = 0; }
    });
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled || this.touch || !(this.locked || this.dragLook)) return;
      if (e.button === 0) this.mouseAttack = true;
      if (e.button === 1) { e.preventDefault(); this.pickQueued++; }
      if (e.button === 2) {
        this.useQueued++;
        this.mouseUseHeld = true;
        this._placeTimer = PLACE_REPEAT_SEC;
      }
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => { if (this.enabled && e.deltaY) this.wheel += Math.sign(e.deltaY); }, { passive: true });
  }

  /** Must be called from a user gesture (click). Safe to call on touch devices (no-op). */
  requestLock() {
    if (this.touch || !this.canvas.requestPointerLock) return;
    try {
      const r = this.canvas.requestPointerLock();
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch (_) { /* ignored: the pause screen stays up and the player can click again */ }
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  // ---------- touch ----------

  _bindTouch() {
    const area = document.getElementById('touch');
    const base = document.getElementById('joy-base');
    const thumb = document.getElementById('joy-thumb');
    let joyId = null;
    let joyOx = 0;
    let joyOy = 0;
    let lookId = null;
    let lastX = 0;
    let lastY = 0;

    const isButton = (el) => el && el.closest && el.closest('.tbtn');

    window.addEventListener('touchstart', (e) => {
      if (!this.enabled) return;
      const leftHanded = !!this.getSettings().leftHandedTouch;
      const w = window.innerWidth;
      for (const t of e.changedTouches) {
        if (isButton(t.target)) continue;
        const onJoySide = leftHanded ? t.clientX > w * 0.55 : t.clientX < w * 0.45;
        if (joyId === null && onJoySide) {
          joyId = t.identifier;
          joyOx = t.clientX;
          joyOy = t.clientY;
          base.style.left = joyOx + 'px';
          base.style.top = joyOy + 'px';
          base.classList.add('active');
          thumb.style.transform = 'translate(-50%, -50%)';
        } else if (lookId === null) {
          lookId = t.identifier;
          lastX = t.clientX;
          lastY = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });

    window.addEventListener('touchmove', (e) => {
      if (!this.enabled) return;
      for (const t of e.changedTouches) {
        if (t.identifier === joyId) {
          let dx = t.clientX - joyOx;
          let dy = t.clientY - joyOy;
          const len = Math.hypot(dx, dy);
          if (len > JOY_RADIUS) { dx = (dx / len) * JOY_RADIUS; dy = (dy / len) * JOY_RADIUS; }
          this.joyX = dx / JOY_RADIUS;
          this.joyY = -dy / JOY_RADIUS;
          this.touchSprint = len > JOY_RADIUS * 1.15 && this.joyY > 0.7;
          thumb.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
        } else if (t.identifier === lookId) {
          this.lookX += ((t.clientX - lastX) * TOUCH_RAD_PER_PX) / MOUSE_RAD_PER_PX;
          this.lookY += ((t.clientY - lastY) * TOUCH_RAD_PER_PX) / MOUSE_RAD_PER_PX;
          lastX = t.clientX;
          lastY = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });

    const end = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === joyId) {
          joyId = null;
          this.joyX = 0;
          this.joyY = 0;
          this.touchSprint = false;
          base.classList.remove('active');
        } else if (t.identifier === lookId) {
          lookId = null;
        }
      }
    };
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', end);

    const hold = (id, setter) => {
      const el = document.getElementById(id);
      const on = (e) => { setter(true); el.classList.add('down'); e.preventDefault(); e.stopPropagation(); };
      const off = (e) => { setter(false); el.classList.remove('down'); e.preventDefault(); e.stopPropagation(); };
      el.addEventListener('touchstart', on, { passive: false });
      el.addEventListener('touchend', off, { passive: false });
      el.addEventListener('touchcancel', off, { passive: false });
    };
    hold('btn-jump', (v) => { this.touchJump = v; });
    hold('btn-attack', (v) => { this.touchAttack = v; });
    const inv = document.getElementById('btn-inv');
    inv.addEventListener('touchstart', (e) => { this.onToggleInventory?.(); e.preventDefault(); e.stopPropagation(); }, { passive: false });
    const place = document.getElementById('btn-place');
    place.addEventListener('touchstart', (e) => {
      this.useQueued++;
      this.touchUseHeld = true;
      this._placeTimer = PLACE_REPEAT_SEC;
      place.classList.add('down');
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });
    const placeOff = () => { this.touchUseHeld = false; this._placeTimer = 0; place.classList.remove('down'); };
    place.addEventListener('touchend', placeOff);
    place.addEventListener('touchcancel', placeOff);

    const crouch = document.getElementById('btn-crouch');
    crouch.addEventListener('touchstart', (e) => {
      this.touchCrouch = !this.touchCrouch;
      crouch.classList.toggle('down', this.touchCrouch);
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });

    const pause = document.getElementById('btn-pause');
    pause.addEventListener('touchstart', (e) => {
      this.onPauseButton?.();
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });
    void area;
  }

  resetTouchState() {
    this.joyX = 0; this.joyY = 0;
    this.touchJump = false; this.touchCrouch = false; this.touchSprint = false;
    this.touchAttack = false; this.mouseAttack = false;
    this.mouseUseHeld = false; this.touchUseHeld = false; this._placeTimer = 0;
    this.crouchToggled = false; this.sprintLatched = false;
    const crouch = document.getElementById('btn-crouch');
    if (crouch) crouch.classList.remove('down');
    const base = document.getElementById('joy-base');
    if (base) base.classList.remove('active');
  }

  // ---------- per-frame polling ----------

  /** Returns the current movement intent and the accumulated look rotation (radians), then clears deltas. */
  poll(dt = 0) {
    const k = this.keys;
    const kb = this.getKeybinds();
    const s = this.getSettings();

    if (this.mouseUseHeld || this.touchUseHeld) {
      this._placeTimer -= dt;
      if (this._placeTimer <= 0) {
        this.useQueued++;
        this._placeTimer = PLACE_REPEAT_SEC;
      }
    }

    const fwd = k.has(kb.forward) || k.has('ArrowUp');
    const back = k.has(kb.backward) || k.has('ArrowDown');
    const left = k.has(kb.left) || k.has('ArrowLeft');
    const right = k.has(kb.right) || k.has('ArrowRight');

    let moveX = (right ? 1 : 0) - (left ? 1 : 0);
    let moveZ = (fwd ? 1 : 0) - (back ? 1 : 0);
    if (this.touch) {
      moveX += this.joyX;
      moveZ += this.joyY;
    }

    const crouchHold = k.has(kb.crouch);
    const crouch = (s.toggleCrouch ? this.crouchToggled : crouchHold) || this.touchCrouch;
    const sprintKey = k.has(kb.sprint) || (kb.sprint === 'ShiftLeft' && k.has('ShiftRight'));
    const sprint = sprintKey || this.sprintLatched || this.touchSprint;

    const sens = this.getSensitivity();
    const invert = s.invertY ? -1 : 1;
    const out = {
      moveX,
      moveZ,
      jump: k.has(kb.jump) || this.touchJump,
      sprint,
      crouch,
      autoJump: !!s.autoJump,
      zoom: k.has(kb.zoom),
      attack: this.mouseAttack || this.touchAttack,
      use: this.useQueued,
      pickBlock: this.pickQueued,
      wheel: this.wheel,
      slot: this.slotKey,
      lookX: this.lookX * MOUSE_RAD_PER_PX * sens,
      lookY: this.lookY * MOUSE_RAD_PER_PX * sens * invert,
    };
    this.lookX = 0;
    this.lookY = 0;
    this.useQueued = 0; this.pickQueued = 0; this.wheel = 0; this.slotKey = -1;
    return out;
  }
}
