// Player physics: AABB collision against the voxel grid, gravity, jumping, sprinting, crouching,
// swimming and a debug fly mode. Only needs an object with getBlock(x, y, z).

import { PLAYER } from '../config.js';
import { B, IS_SOLID } from '../world/blocks.js';

const EPS = 1e-5; // shrink applied to the box when testing overlap
const GAP = 1e-4; // clearance left after snapping against a block face
const MAX_STEP = 0.35; // largest distance moved per collision sub-step (< 1 so we never tunnel)

export class Player {
  constructor() {
    this.pos = { x: 0, y: 40, z: 0 }; // feet position
    this.vel = { x: 0, y: 0, z: 0 };
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = false;
    this.flying = false;
    this.crouching = false;
    this.sprinting = false;
    this.inWater = false; // feet or body in water
    this.headInWater = false;
    this.height = PLAYER.height;
    this.eye = PLAYER.eyeHeight; // smoothed eye offset
    this.bobPhase = 0;
    this.bobAmount = 0;
  }

  teleport(x, y, z) {
    this.pos.x = x; this.pos.y = y; this.pos.z = z;
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.onGround = false;
  }

  eyePosition() {
    return { x: this.pos.x, y: this.pos.y + this.eye, z: this.pos.z };
  }

  look(dx, dy) {
    this.yaw -= dx;
    this.pitch -= dy;
    const lim = Math.PI / 2 - 0.01;
    if (this.pitch > lim) this.pitch = lim;
    if (this.pitch < -lim) this.pitch = -lim;
    const TAU = Math.PI * 2;
    if (this.yaw > TAU || this.yaw < -TAU) this.yaw %= TAU;
  }

  _collides(world, x, y, z, height) {
    const hw = PLAYER.width / 2;
    const x0 = Math.floor(x - hw + EPS);
    const x1 = Math.floor(x + hw - EPS);
    const y0 = Math.floor(y + EPS);
    const y1 = Math.floor(y + height - EPS);
    const z0 = Math.floor(z - hw + EPS);
    const z1 = Math.floor(z + hw - EPS);
    for (let by = y0; by <= y1; by++) {
      for (let bz = z0; bz <= z1; bz++) {
        for (let bx = x0; bx <= x1; bx++) {
          if (IS_SOLID[world.getBlock(bx, by, bz)]) return true;
        }
      }
    }
    return false;
  }

  _waterAt(world, x, y, z) {
    return world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z)) === B.WATER;
  }

  /**
   * Advances the player by dt seconds.
   * @param {number} dt
   * @param {{moveX:number, moveZ:number, jump:boolean, sprint:boolean, crouch:boolean}} c
   *   moveX: +1 = strafe right, moveZ: +1 = forward
   */
  update(dt, c, world) {
    const p = this.pos;
    const v = this.vel;

    // --- crouch / stand (only stand up when there is headroom) ---
    const wantCrouch = c.crouch && !this.flying;
    if (wantCrouch) {
      this.crouching = true;
    } else if (this.crouching && !this._collides(world, p.x, p.y, p.z, PLAYER.height)) {
      this.crouching = false;
    }
    this.height = this.crouching ? PLAYER.crouchHeight : PLAYER.height;
    const eyeTarget = this.crouching ? PLAYER.crouchEye : PLAYER.eyeHeight;
    this.eye += (eyeTarget - this.eye) * Math.min(1, dt * 14);

    // --- water state ---
    this.inWater = this._waterAt(world, p.x, p.y + 0.4, p.z) || this._waterAt(world, p.x, p.y + 1.0, p.z);
    this.headInWater = this._waterAt(world, p.x, p.y + this.eye, p.z);

    // --- horizontal movement ---
    let mx = c.moveX;
    let mz = c.moveZ;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    this.sprinting = c.sprint && c.moveZ > 0 && !this.crouching;

    let speed = this.crouching ? PLAYER.crouchSpeed : this.sprinting ? PLAYER.sprintSpeed : PLAYER.walkSpeed;
    if (this.flying) speed = this.sprinting ? PLAYER.flySpeed * 2 : PLAYER.flySpeed;
    else if (this.inWater) speed *= PLAYER.swimFactor;

    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // forward = (-sin, -cos), right = (cos, -sin)
    const wishX = (-sin * mz + cos * mx) * speed;
    const wishZ = (-cos * mz - sin * mx) * speed;
    const accel = this.flying || this.inWater ? 8 : this.onGround ? PLAYER.groundAccel : PLAYER.airAccel;
    const k = Math.min(1, accel * dt);
    v.x += (wishX - v.x) * k;
    v.z += (wishZ - v.z) * k;

    // --- vertical movement ---
    if (this.flying) {
      const target = (c.jump ? 1 : 0) - (c.crouch ? 1 : 0);
      v.y += (target * speed - v.y) * Math.min(1, 10 * dt);
    } else if (this.inWater) {
      let target = -2.2;
      if (c.jump) target = this.headInWater ? 3.6 : 6.5;
      v.y += (target - v.y) * Math.min(1, 6 * dt);
    } else {
      v.y -= PLAYER.gravity * dt;
      if (v.y < -PLAYER.terminalVelocity) v.y = -PLAYER.terminalVelocity;
      if (c.jump && this.onGround) {
        v.y = PLAYER.jumpSpeed;
        this.onGround = false;
      }
    }

    // --- move with collision, in small sub-steps ---
    const dx = v.x * dt;
    const dy = v.y * dt;
    const dz = v.z * dt;
    const steps = Math.min(24, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / MAX_STEP)));
    const sx = dx / steps;
    const sy = dy / steps;
    const sz = dz / steps;
    const wasGround = this.onGround;
    let grounded = false;
    let autoJumpTriggered = false;
    const guardEdges = this.crouching && wasGround && !this.flying;
    const hw = PLAYER.width / 2;

    for (let i = 0; i < steps; i++) {
      if (sx !== 0) {
        const old = p.x;
        p.x += sx;
        if (this._collides(world, p.x, p.y, p.z, this.height)) {
          if (c.autoJump && wasGround && !this.crouching && !this.flying && !this.inWater && !this._collides(world, p.x, p.y + 1.05, p.z, this.height)) {
            autoJumpTriggered = true;
          }
          p.x = sx > 0 ? Math.floor(p.x + hw) - hw - GAP : Math.floor(p.x - hw) + 1 + hw + GAP;
          v.x = 0;
        } else if (guardEdges && !this._collides(world, p.x, p.y - 0.12, p.z, this.height)) {
          p.x = old; // crouching: do not walk off ledges
          v.x = 0;
        }
      }
      if (sz !== 0) {
        const old = p.z;
        p.z += sz;
        if (this._collides(world, p.x, p.y, p.z, this.height)) {
          if (c.autoJump && wasGround && !this.crouching && !this.flying && !this.inWater && !this._collides(world, p.x, p.y + 1.05, p.z, this.height)) {
            autoJumpTriggered = true;
          }
          p.z = sz > 0 ? Math.floor(p.z + hw) - hw - GAP : Math.floor(p.z - hw) + 1 + hw + GAP;
          v.z = 0;
        } else if (guardEdges && !this._collides(world, p.x, p.y - 0.12, p.z, this.height)) {
          p.z = old;
          v.z = 0;
        }
      }
      if (sy !== 0) {
        p.y += sy;
        if (this._collides(world, p.x, p.y, p.z, this.height)) {
          if (sy > 0) p.y = Math.floor(p.y + this.height) - this.height - GAP;
          else { p.y = Math.floor(p.y) + 1 + GAP; grounded = true; }
          v.y = 0;
        }
      }
    }
    if (autoJumpTriggered && grounded) {
      v.y = PLAYER.jumpSpeed * 0.92;
      grounded = false;
    }
    this.onGround = grounded;

    // View bobbing state (purely visual; read by camera if viewBobbing enabled)
    const hSpeed = Math.hypot(v.x, v.z);
    const activeWalk = grounded && !this.flying && !this.inWater && hSpeed > 0.35;
    if (activeWalk) {
      this.bobPhase += dt * hSpeed * 2.15;
      this.bobAmount += (Math.min(1, hSpeed / PLAYER.sprintSpeed) - this.bobAmount) * Math.min(1, dt * 10);
    } else {
      this.bobAmount *= Math.max(0, 1 - dt * 10);
    }
  }
}
