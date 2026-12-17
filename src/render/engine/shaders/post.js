// Post-processing: exposure (log-luminance mip chain + adaptation), bloom (dual filter), lens flare,
// filmic tone mapping, colour grading, sharpening, dithering, FXAA, plus rain/snow particles.

export const LUM_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uScene;
out vec4 o;
void main() {
  // centre-weighted: the middle of the screen counts more than the edges
  vec2 c = vUV - 0.5;
  float w = exp(-dot(c, c) * 5.0);
  vec3 col = textureLod(uScene, vUV, 0.0).rgb;
  float l = max(luma(min(col, vec3(60.0))), 1e-4);
  o = vec4(log2(l) * w, w, 0.0, 1.0);
}`;

export const ADAPT_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uLum;
uniform sampler2D uPrev;
uniform float uDt;
uniform float uMaxLevel;
uniform vec4 uExpo; // min EV, max EV, speed, compensation (EV)
uniform float uAuto;
out vec4 o;
void main() {
  vec4 m = textureLod(uLum, vec2(0.5), uMaxLevel);
  float avgLog = m.r / max(m.g, 1e-4);
  float lum = exp2(avgLog);
  float target = 0.16 / max(lum, 1e-4);          // map the average to middle grey
  target = clamp(target, exp2(uExpo.x), exp2(uExpo.y));
  float prev = texelFetch(uPrev, ivec2(0), 0).r;
  float cur = uAuto > 0.5 ? target : 0.35;
  float speed = cur > prev ? uExpo.z * 1.4 : uExpo.z; // eyes adapt to darkness faster than to brightness in games
  float e = prev <= 0.0 ? cur : mix(prev, cur, 1.0 - exp(-uDt * speed));
  o = vec4(e, lum, 0.0, 1.0);
}`;

export const BLOOM_DOWN_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uFirst;
out vec4 o;
vec3 kar(vec3 c) { return c / (1.0 + luma(c) * 0.25); }
void main() {
  vec3 a = texture(uSrc, vUV + uTexel * vec2(-2, 2)).rgb, b = texture(uSrc, vUV + uTexel * vec2(0, 2)).rgb, c = texture(uSrc, vUV + uTexel * vec2(2, 2)).rgb;
  vec3 d = texture(uSrc, vUV + uTexel * vec2(-2, 0)).rgb, e = texture(uSrc, vUV).rgb, f = texture(uSrc, vUV + uTexel * vec2(2, 0)).rgb;
  vec3 g = texture(uSrc, vUV + uTexel * vec2(-2, -2)).rgb, h = texture(uSrc, vUV + uTexel * vec2(0, -2)).rgb, i = texture(uSrc, vUV + uTexel * vec2(2, -2)).rgb;
  vec3 j = texture(uSrc, vUV + uTexel * vec2(-1, 1)).rgb, k = texture(uSrc, vUV + uTexel * vec2(1, 1)).rgb;
  vec3 l = texture(uSrc, vUV + uTexel * vec2(-1, -1)).rgb, m = texture(uSrc, vUV + uTexel * vec2(1, -1)).rgb;
  vec3 r;
  if (uFirst > 0.5) { // Karis average on the first level so single hot pixels do not flicker
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    r = kar(min(g0, vec3(40.0))) * 0.125 + kar(min(g1, vec3(40.0))) * 0.125 + kar(min(g2, vec3(40.0))) * 0.125 + kar(min(g3, vec3(40.0))) * 0.125 + kar(min(g4, vec3(40.0))) * 0.5;
  } else r = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  o = vec4(r, 1.0);
}`;

export const BLOOM_UP_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uTexel;
out vec4 o;
void main() {
  vec3 s = texture(uSrc, vUV + uTexel * vec2(-1, 1)).rgb + texture(uSrc, vUV + uTexel * vec2(0, 1)).rgb * 2.0 + texture(uSrc, vUV + uTexel * vec2(1, 1)).rgb
    + texture(uSrc, vUV + uTexel * vec2(-1, 0)).rgb * 2.0 + texture(uSrc, vUV).rgb * 4.0 + texture(uSrc, vUV + uTexel * vec2(1, 0)).rgb * 2.0
    + texture(uSrc, vUV + uTexel * vec2(-1, -1)).rgb + texture(uSrc, vUV + uTexel * vec2(0, -1)).rgb * 2.0 + texture(uSrc, vUV + uTexel * vec2(1, -1)).rgb;
  o = vec4(s / 16.0, 1.0);
}`;

export const FINAL_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uExposure;
uniform vec4 uPost;   // bloom amount, lens flare, sharpen, auto
uniform vec4 uSunScr; // sun uv (xy), visibility, on-screen flag
uniform float uTonemap;
out vec4 oColor;

vec3 aces(vec3 x) {
  // Hill's ACES fit with input/output transforms
  const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  vec3 v = inM * x;
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(outM * (a / b), 0.0, 1.0);
}
vec3 neutral(vec3 c) { // Khronos PBR neutral: keeps hue and saturation of base colours
  const float startC = 0.8 - 0.04; const float desat = 0.15;
  float x = min(c.r, min(c.g, c.b));
  float off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  c -= off;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < startC) return c;
  float d = 1.0 - startC;
  float np = 1.0 - d * d / (peak + d - startC);
  c *= np / peak;
  float g = 1.0 - 1.0 / (desat * (peak - np) + 1.0);
  return mix(c, vec3(np), g);
}
vec3 tonemap(vec3 c) { return mix(neutral(c), aces(c), 0.55); }
vec3 oetf(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

vec3 flare(vec2 uv) {
  vec2 c = vec2(0.5);
  vec2 dir = (c - uv);
  vec3 acc = vec3(0.0);
  for (int i = 1; i <= 4; i++) {
    vec2 p = uv + dir * float(i) * 0.38;
    float w = pow(1.0 - length(p - c) * 1.2, 2.0);
    vec3 s = vec3(textureLod(uBloom, p + dir * 0.004, 2.0).r, textureLod(uBloom, p, 2.0).g, textureLod(uBloom, p - dir * 0.004, 2.0).b);
    acc += s * max(w, 0.0) * 0.4;
  }
  vec2 hv = normalize(dir + 1e-5) * 0.45;
  vec2 hp = uv + hv;
  acc += vec3(textureLod(uBloom, hp * 0.9 + 0.05, 2.0).rgb) * pow(max(1.0 - abs(length(uv - c) - 0.35) * 5.0, 0.0), 2.0) * 0.25;
  return acc;
}

void main() {
  vec2 uv = vUV;
  vec2 px = 1.0 / vec2(textureSize(uScene, 0));
  vec3 c = texture(uScene, uv).rgb;
#ifdef SHARPEN
  if (uPost.z > 0.001) {
    vec3 n = texture(uScene, uv + vec2(0, -px.y)).rgb, s = texture(uScene, uv + vec2(0, px.y)).rgb;
    vec3 w = texture(uScene, uv + vec2(-px.x, 0)).rgb, e = texture(uScene, uv + vec2(px.x, 0)).rgb;
    vec3 mn = min(c, min(min(n, s), min(w, e))); vec3 mx = max(c, max(max(n, s), max(w, e)));
    vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, 1e-3), 0.0, 1.0)); // contrast adaptive: no halos on strong edges
    float k = -1.0 / mix(8.0, 5.0, uPost.z);
    vec3 sharp = (c + (n + s + w + e) * (amp * k)) / (1.0 + 4.0 * amp * k);
    c = mix(c, max(sharp, 0.0), 1.0);
  }
#endif
  vec3 bloom = texture(uBloom, uv).rgb;
  c += bloom * uPost.x * 0.18;
#ifdef FLARE
  if (uSunScr.z > 0.01) c += flare(uv) * uPost.y * uSunScr.z;
#endif
  float ex = texelFetch(uExposure, ivec2(0), 0).r * uGrade.x;
  c *= ex;
  c *= uGrade.y;
  // grading: contrast around middle grey, then saturation
  c = pow(max(c, 0.0), vec3(uGrade.z)) * pow(0.18, 1.0 - uGrade.z) ;
  vec3 t = tonemap(c);
  float l = luma(t);
  t = mix(vec3(l), t, uGrade.w);
  // gentle vignette
  vec2 vq = uv - 0.5;
  t *= 1.0 - dot(vq, vq) * 0.28;
  vec3 o = oetf(clamp(t, 0.0, 1.0));
  // triangular-PDF dither removes banding in smooth skies
  float n1 = ign(gl_FragCoord.xy); float n2 = ign(gl_FragCoord.xy + 17.0);
  o += (n1 + n2 - 1.0) / 255.0;
  oColor = vec4(o, 1.0);
}`;

export const FXAA_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uImg;
out vec4 oColor;
float lm(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec2 px = 1.0 / vec2(textureSize(uImg, 0));
  vec3 rgbM = texture(uImg, vUV).rgb;
  float lM = lm(rgbM);
  float lN = lm(texture(uImg, vUV + vec2(0, -px.y)).rgb), lS = lm(texture(uImg, vUV + vec2(0, px.y)).rgb);
  float lW = lm(texture(uImg, vUV + vec2(-px.x, 0)).rgb), lE = lm(texture(uImg, vUV + vec2(px.x, 0)).rgb);
  float mn = min(lM, min(min(lN, lS), min(lW, lE))); float mx = max(lM, max(max(lN, lS), max(lW, lE)));
  float range = mx - mn;
  if (range < max(0.0312, mx * 0.125)) { oColor = vec4(rgbM, 1.0); return; }
  float lNW = lm(texture(uImg, vUV + vec2(-px.x, -px.y)).rgb), lNE = lm(texture(uImg, vUV + vec2(px.x, -px.y)).rgb);
  float lSW = lm(texture(uImg, vUV + vec2(-px.x, px.y)).rgb), lSE = lm(texture(uImg, vUV + vec2(px.x, px.y)).rgb);
  float edgeH = abs(-2.0 * lW + lNW + lSW) + abs(-2.0 * lM + lN + lS) * 2.0 + abs(-2.0 * lE + lNE + lSE);
  float edgeV = abs(-2.0 * lN + lNW + lNE) + abs(-2.0 * lM + lW + lE) * 2.0 + abs(-2.0 * lS + lSW + lSE);
  bool horz = edgeH >= edgeV;
  float l1 = horz ? lN : lW; float l2 = horz ? lS : lE;
  float g1 = abs(l1 - lM); float g2 = abs(l2 - lM);
  float step_ = horz ? px.y : px.x;
  float gradScaled = 0.25 * max(g1, g2);
  float lAvg;
  if (g1 < g2) { step_ = -step_; lAvg = 0.5 * (l2 + lM); } else lAvg = 0.5 * (l1 + lM);
  vec2 posB = vUV; if (horz) posB.y += step_ * 0.5; else posB.x += step_ * 0.5;
  vec2 off = horz ? vec2(px.x, 0.0) : vec2(0.0, px.y);
  vec2 p1 = posB - off; vec2 p2 = posB + off;
  float e1 = lm(texture(uImg, p1).rgb) - lAvg; float e2 = lm(texture(uImg, p2).rgb) - lAvg;
  bool d1 = abs(e1) >= gradScaled; bool d2 = abs(e2) >= gradScaled;
  for (int i = 0; i < 8; i++) {
    if (!d1) { p1 -= off; e1 = lm(texture(uImg, p1).rgb) - lAvg; d1 = abs(e1) >= gradScaled; }
    if (!d2) { p2 += off; e2 = lm(texture(uImg, p2).rgb) - lAvg; d2 = abs(e2) >= gradScaled; }
  }
  float dist1 = horz ? vUV.x - p1.x : vUV.y - p1.y;
  float dist2 = horz ? p2.x - vUV.x : p2.y - vUV.y;
  bool dir1 = dist1 < dist2;
  float distF = min(dist1, dist2);
  float span = dist1 + dist2;
  bool ok = ((dir1 ? e1 : e2) < 0.0) != (lM < lAvg);
  float pixOff = ok ? -distF / span + 0.5 : 0.0;
  float sub = clamp((abs((lN + lS + lW + lE) * 0.25 - lM) / max(range, 1e-4)), 0.0, 1.0);
  sub = smoothstep(0.0, 1.0, sub); sub = sub * sub * 0.75;
  float fo = max(pixOff, sub);
  vec2 fuv = vUV; if (horz) fuv.y += fo * step_; else fuv.x += fo * step_;
  oColor = vec4(texture(uImg, fuv).rgb, 1.0);
}`;

// Rain streaks and snow flakes: positions come entirely from the instance id + time, so there is no CPU particle state.
export const PARTICLE_VS = `#version 300 es
uniform float uSnow;   // 0 rain, 1 snow
uniform float uAmount; // 0..1 intensity
out vec2 vQuad;
out float vAlpha;
out vec3 vLight;
flat out float vSnowF;
uniform sampler2D uProbeP;
void main() {
  int id = gl_InstanceID;
  int vid = gl_VertexID;
  vec2 corner = vec2(float(vid & 1), float((vid >> 1) & 1)) * 2.0 - 1.0;
  float fid = float(id);
  vec3 h = hash33(vec3(fid, fid * 0.37, 1.7));
  const vec3 BOX = vec3(28.0, 26.0, 28.0);
  float t = uCamPos.w;
  float speed = mix(17.0 + h.z * 5.0, 1.5 + h.z * 1.2, uSnow);
  vec3 base = h * BOX;
  vec3 world0 = base;
  world0.y -= t * speed;
  vec3 sway = vec3(sin(t * 0.9 + h.x * 30.0), 0.0, cos(t * 0.7 + h.y * 30.0)) * mix(0.0, 0.9, uSnow);
  world0.xz += uWind.xy * uWind.z * mix(0.6, 1.6, uSnow) * t * 0.0 + sway.xz + uWind.xy * mix(1.5, 0.6, uSnow) * (h.z + 0.4);
  vec3 cam = uCamPos.xyz;
  vec3 p = mod(world0 - cam, BOX) - BOX * 0.5; // camera-relative, wraps around the camera
  vec3 world = cam + p;
  vSnowF = uSnow;
  if (h.x > uAmount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // rain does not fall indoors / under trees: compare with the highest blocker in the column
  ivec2 w = ivec2(floor(world.xz));
  int vx = int(uVol.w);
  ivec2 o = ivec2(int(uVol.x), int(uVol.z));
  ivec2 l = w - o;
  float covered = 0.0;
  if (l.x >= 0 && l.y >= 0 && l.x < vx && l.y < vx) {
    uvec4 hh = texelFetch(uHeightP, ivec2(((w.x % vx) + vx) % vx, ((w.y % vx) + vx) % vx), 0);
    covered = world.y < float(hh.g) ? 1.0 : 0.0;
  }
  if (covered > 0.5 || world.y < uWater.x - 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 fwd = normalize(p);
  vec3 vel = normalize(vec3(uWind.x * 0.25, -1.0, uWind.y * 0.25));
  float len = mix(0.7, 0.05, uSnow);
  float wid = mix(0.012, 0.05, uSnow);
  vec3 right = normalize(cross(fwd, vel));
  vec3 q = p + right * corner.x * wid + vel * corner.y * len * 0.5;
  gl_Position = uViewProjU * vec4(q, 1.0);
  vQuad = corner;
  float d = length(p);
  vAlpha = mix(0.22, 0.85, uSnow) * (1.0 - smoothstep(10.0, 14.0, d)) * smoothstep(0.2, 1.2, d);
  vec4 lA = lightAt(world);
  vec3 amb = skyAmbient(vec3(0, 1, 0)) * lA.a * lA.a + pow(lA.rgb, vec3(1.45)) * BLOCK_LIGHT_GAIN;
  vec3 sun = (uLightDir.w > 0.5 ? sunLightColor() : moonLightColor()) * 0.5 * lA.a;
  vLight = (amb + sun) * mix(0.7, 1.4, uSnow) + vec3(0.02);
}`;

export const PARTICLE_FS = `#version 300 es
in vec2 vQuad;
in float vAlpha;
in vec3 vLight;
flat in float vSnowF;
out vec4 oColor;
void main() {
  float a = vSnowF > 0.5 ? (1.0 - max(abs(vQuad.x), abs(vQuad.y))) : (1.0 - abs(vQuad.x));
  a = clamp(a * 2.0, 0.0, 1.0) * vAlpha;
  oColor = vec4(vLight * a, a);
}`;
