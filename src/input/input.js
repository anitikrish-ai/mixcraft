// Input: keyboard + mouse (pointer lock) on desktop, floating joystick + touch look + buttons on touch devices.

const MOUSE_RAD_PER_PX = 0.0022;
const TOUCH_RAD_PER_PX = 0.0055;
const JOY_RADIUS = 58;

export function isTouchDevice() {
  return (
    (typeof window !== 'undefined' && 'ontouchstart' in window) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
  );
}

export class Input {
  /**
   * @param {HTMLElement} canvas element that receives pointer lock
   * @param {{touch:boolean, getSensitivity:()=>number}} opts
   */
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.touch = !!opts.touch;
    this.getSensitivity = opts.getSensitivity;
    this.keys = new Set();
    this.lookX = 0;
    this.lookY = 0;
    this.locked = false;
    this.everLocked = false;
    this.dragLook = false; // fallback when pointer lock is unavailable
    this.dragging = false;
    this.enabled = false; // game only reacts to input while enabled (playing)

    // virtual (touch) state
    this.joyX = 0;
    this.joyY = 0;
    this.touchJump = false;
    this.touchAttack = false;
    this.mouseAttack = false;
    this.useQueued = 0;
    this.wheel = 0;
    this.slotKey = -1;
    this.touchCrouch = false;
    this.touchSprint = false;

    /** Callbacks set by the game. */
    this.onLockLost = null;
    this.onToggleFly = null;
    this.onToggleDebug = null;
    this.onPauseButton = null;

    this._bindKeyboard();
    this._bindMouse();
    if (this.touch) this._bindTouch();
  }

  // ---------- desktop ----------

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      // With pointer lock the browser reports Esc itself (lock lost); in drag-look mode we pause directly.
      if (e.code === 'Escape' && this.dragLook) { this.onPauseButton?.(); return; }
      if (e.code === 'Space' || e.code === 'Tab' || e.code.startsWith('Arrow')) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (/^Digit[1-9]$/.test(e.code)) this.slotKey = Number(e.code[5]) - 1;
      if (e.code === 'KeyE') this.onToggleInventory?.();
      if (e.code === 'KeyF') this.onToggleFly?.();
      if (e.code === 'F3') { e.preventDefault(); this.onToggleDebug?.(); }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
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
        this.onLockLost?.();
      }
    });
    document.addEventListener('pointerlockerror', () => {
      this.locked = false;
      // If the very first lock attempt fails (sandboxed preview, unsupported browser) switch to drag-to-look.
      // A failure after a success is usually Chrome's short cooldown after Esc: the next click retries.
      if (!this.everLocked) this.dragLook = true;
    });
    this.canvas.addEventListener('mousedown', () => {
      if (!this.enabled || this.touch || this.locked) return;
      if (this.dragLook) this.dragging = true;
      else this.requestLock();
    });
    window.addEventListener('mouseup', (e) => { this.dragging = false; if (e.button === 0) this.mouseAttack = false; });
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled || this.touch || !(this.locked || this.dragLook)) return;
      if (e.button === 0) this.mouseAttack = true;
      if (e.button === 2) this.useQueued++;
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
      for (const t of e.changedTouches) {
        if (isButton(t.target)) continue;
        if (joyId === null && t.clientX < window.innerWidth * 0.45) {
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
    place.addEventListener('touchstart', (e) => { this.useQueued++; place.classList.add('down'); e.preventDefault(); e.stopPropagation(); }, { passive: false });
    place.addEventListener('touchend', () => place.classList.remove('down'));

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
    this.touchJump = false; this.touchCrouch = false; this.touchSprint = false; this.touchAttack = false; this.mouseAttack = false;
    const crouch = document.getElementById('btn-crouch');
    if (crouch) crouch.classList.remove('down');
    const base = document.getElementById('joy-base');
    if (base) base.classList.remove('active');
  }

  // ---------- per-frame polling ----------

  /** Returns the current movement intent and the accumulated look rotation (radians), then clears the look delta. */
  poll() {
    const k = this.keys;
    let moveX = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    let moveZ = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    if (this.touch) {
      moveX += this.joyX;
      moveZ += this.joyY;
    }
    const sens = this.getSensitivity();
    const out = {
      moveX,
      moveZ,
      jump: k.has('Space') || this.touchJump,
      sprint: k.has('ShiftLeft') || k.has('ShiftRight') || this.touchSprint,
      crouch: k.has('KeyC') || this.touchCrouch,
      attack: this.mouseAttack || this.touchAttack,
      use: this.useQueued,
      wheel: this.wheel,
      slot: this.slotKey,
      lookX: this.lookX * MOUSE_RAD_PER_PX * sens,
      lookY: this.lookY * MOUSE_RAD_PER_PX * sens,
    };
    this.lookX = 0;
    this.lookY = 0;
    this.useQueued = 0; this.wheel = 0; this.slotKey = -1;
    return out;
  }
}
