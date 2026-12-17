// Environment simulation: time of day, sun and moon (with phases), weather, wetness, snow cover, lightning.
// Pure logic (no GL), so it is unit-testable in Node.

import { SEA_LEVEL } from '../../config.js';

export const WEATHER_STATES = [
  // name, cloud coverage, overcast, rain, snow, thunder
  { name: 'auto' },
  { name: 'clear', cover: 0.38, overcast: 0.0, rain: 0, snow: 0, thunder: 0 },
  { name: 'cloudy', cover: 0.62, overcast: 0.5, rain: 0, snow: 0, thunder: 0 },
  { name: 'rain', cover: 0.82, overcast: 0.85, rain: 1, snow: 0, thunder: 0 },
  { name: 'storm', cover: 0.92, overcast: 1.0, rain: 1, snow: 0, thunder: 1 },
  { name: 'snow', cover: 0.78, overcast: 0.7, rain: 0, snow: 1, thunder: 0 },
];

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

export const WATER_LEVEL = SEA_LEVEL + 0.875;
const TILT = 0.38;

/** Sun direction for a time of day t in [0,1): 0.25 sunrise, 0.5 noon, 0.75 sunset. Orbit is tilted off the east-west axis. */
export function sunDirection(t) {
  const a = (t - 0.25) * Math.PI * 2;
  return norm3([Math.cos(a), Math.sin(a), Math.cos(a) * TILT]);
}

export class Environment {
  constructor(rng = Math.random) {
    this.rng = rng;
    this.time = 9 / 24; // fraction of the day
    this.day = 0;
    this.clock = 0; // seconds, drives animation
    this.target = WEATHER_STATES[1];
    this.cur = { cover: 0.38, overcast: 0, rain: 0, snow: 0, thunder: 0 };
    this.wetness = 0;
    this.snowCover = 0;
    this.autoTimer = 90;
    this.flash = 0;
    this.flashTimer = 6;
    this.underwater = 0;
    this.cold = 0;
    this.sun = [0, 1, 0];
    this.moon = [0, -1, 0];
    this.moonPhase = 0;
    this.moonIllum = 1;
    this.sunVisible = 1;
    this.light = { dir: [0, 1, 0], isSun: 1 };
    this.wind = { dx: 1, dz: 0.3, strength: 1 };
    this.precip = { rain: 0, snow: 0 };
  }

  /** s: shader settings. opts: { underwater, camY, groundY } */
  update(dt, s, opts = {}) {
    this.clock += dt;
    if (!s.timeLock) {
      this.time += dt / (s.dayLength * 60);
      if (this.time >= 1) { this.time -= 1; this.day++; }
    } else {
      this.time = (((s.timeOfDay / 24) % 1) + 1) % 1;
    }

    // --- weather target ---
    let want = WEATHER_STATES[s.weather] || WEATHER_STATES[0];
    if (want.name === 'auto') {
      this.autoTimer -= dt;
      if (this.autoTimer <= 0) {
        const r = this.rng();
        this.target = r < 0.5 ? WEATHER_STATES[1] : r < 0.72 ? WEATHER_STATES[2] : r < 0.9 ? WEATHER_STATES[3] : WEATHER_STATES[4];
        this.autoTimer = 120 + this.rng() * 240;
      }
      want = this.target;
    } else this.target = want;
    const k = 1 - Math.exp(-dt * 0.35);
    for (const key of ['cover', 'overcast', 'rain', 'snow', 'thunder']) this.cur[key] = lerp(this.cur[key], want[key], k);

    // Precipitation falls as snow in cold (high) places and as rain elsewhere.
    const groundY = opts.groundY ?? opts.camY ?? SEA_LEVEL;
    this.cold = smooth(54, 66, groundY);
    const precip = Math.max(this.cur.rain, this.cur.snow);
    this.precip.snow = Math.max(this.cur.snow, this.cur.rain * this.cold);
    this.precip.rain = Math.max(0, precip - this.precip.snow) * (1 - this.cold) + this.cur.rain * (1 - this.cold) * 0;
    this.precip.rain = this.cur.rain * (1 - this.cold);

    // Surfaces get wet while it rains and dry slowly; snow builds up while it snows and melts slowly.
    this.wetness = clamp01(this.wetness + (this.precip.rain > 0.2 ? dt * 0.06 * this.precip.rain : -dt * 0.012));
    const sn = this.precip.snow;
    this.snowCover = clamp01(this.snowCover + (sn > 0.2 ? dt * 0.03 * sn : -dt * 0.004 * (1 + (1 - this.cold) * 3)));

    // Thunderstorm lightning: sharp flash with a quick second pulse.
    this.flash = Math.max(0, this.flash - dt * 3.2);
    if (this.cur.thunder > 0.5) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) {
        this.flash = 1;
        this.flashTimer = 3 + this.rng() * 11;
        this.secondFlash = 0.12 + this.rng() * 0.12;
      }
      if (this.secondFlash > 0) { this.secondFlash -= dt; if (this.secondFlash <= 0) this.flash = 0.8; }
    }

    // --- sun and moon ---
    this.sun = sunDirection(this.time);
    const phaseIndex = this.day % 8;
    const offset = (phaseIndex / 8) * Math.PI * 2; // 0 = full moon (opposite the sun), PI = new moon
    this.moonPhase = offset;
    this.moonIllum = 0.5 * (1 + Math.cos(offset));
    const a = (this.time - 0.25) * Math.PI * 2 + Math.PI + offset;
    this.moon = norm3([Math.cos(a), Math.sin(a), Math.cos(a) * TILT]);
    this.sunVisible = smooth(-0.06, 0.04, this.sun[1]);
    // Shadow-casting light: the sun by day, the moon by night. Both fade through zero at the swap, so nothing pops.
    const useSun = this.sun[1] > -0.04 || this.moon[1] < 0.02;
    this.light = useSun ? { dir: this.sun, isSun: 1 } : { dir: this.moon, isSun: 0 };

    // --- wind ---
    const ang = 0.6 + Math.sin(this.clock * 0.013) * 0.5;
    this.wind = { dx: Math.cos(ang), dz: Math.sin(ang), strength: (0.7 + this.cur.overcast * 1.2 + this.cur.thunder * 1.2) * s.wind };

    // --- underwater transition (smooth over ~0.15 s so crossing the surface never snaps) ---
    const uw = opts.underwater ? 1 : 0;
    this.underwater += (uw - this.underwater) * (1 - Math.exp(-dt * 14));
    this.camDepth = Math.max(0, WATER_LEVEL - (opts.camY ?? 64));
  }

  /** Mist is thickest around dawn. */
  dawnMist() {
    const d = (this.time - 0.27) / 0.035;
    return Math.exp(-d * d);
  }
}
