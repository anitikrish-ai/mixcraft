// The per-frame uniform block shared by every engine shader, and the GLSL common library.

export const FRAME_BINDING = 0;

export const FRAME_FIELDS = [
  ['mat4', 'uViewProj'], // jittered, camera-relative (what the G-buffer was rendered with)
  ['mat4', 'uInvViewProj'], // inverse of the jittered matrix: depth -> camera-relative position
  ['mat4', 'uViewProjU'], // unjittered current
  ['mat4', 'uPrevViewProjU'], // unjittered previous (relative to the previous camera position)
  ['mat4[4]', 'uShadowVP'],
];
FRAME_FIELDS.push(
  ['vec4', 'uCamPos'], // xyz world position, w = time (s)
  ['vec4', 'uCamDelta'], // xyz = camPos - prevCamPos, w = frame index
  ['vec4', 'uScreen'], // render width, height, 1/w, 1/h
  ['vec4', 'uNearFar'], // near, far, tan(fov/2), aspect
  ['vec4', 'uJitter'], // jitter (uv units) current xy, previous zw
  ['vec4', 'uSunDir'], // xyz toward the sun, w = visible-sun factor (0 below horizon)
  ['vec4', 'uMoonDir'], // xyz toward the moon, w = moon illumination (phase)
  ['vec4', 'uLightDir'], // dominant shadow-casting light: xyz toward light, w = 1 sun / 0 moon
  ['vec4', 'uWeather'], // rain, snow, wetness, snow cover
  ['vec4', 'uWeather2'], // lightning flash, cloud coverage, overcast (0..1), wind strength
  ['vec4', 'uWater'], // water surface y, underwater factor, camera depth under surface, clarity
  ['vec4', 'uFog'], // density, height falloff, fog base y, haze
  ['vec4', 'uClouds'], // base y, top y, coverage, density
  ['vec4', 'uWind'], // dir x, dir z, speed, time
  ['vec4', 'uVol'], // light-volume window origin x, 0, z, size
  ['vec4', 'uVol2'], // atlas columns, GI scale, edge fade, enabled
  ['vec4', 'uGrade'], // exposure multiplier, brightness, contrast, saturation
  ['vec4', 'uSky'], // camera altitude (km), star brightness, aurora amount, moon phase angle
  ['vec4', 'uCascade'], // cascade split distances (view depth)
  ['vec4', 'uCascadeTexel'], // world size of one shadow texel per cascade
  ['vec4', 'uCascadeRange'], // depth range (world units) of each cascade's ortho box
  ['vec4', 'uShadowP'], // normal offset, depth bias, softness, cascade count
  ['vec4', 'uFeat'], // feature flags: x = pom steps, y = normal maps, z = ssao on, w = gi level
  ['vec4', 'uFeat2'], // x = contact shadows, y = coloured shadows, z = directional ambient, w = reflections level
  ['vec4', 'uDims'], // light-volume height, lens flare, bloom amount, sharpen
);

export const TEX_UNITS = {
  // fixed units for the shared lighting core
  shadowCmp: 8, shadowRaw: 9, tShadowColor: 10, tShadowCmp: 11, lvA: 12, lvB: 13, probe: 14, skyView: 15,
};

/** GLSL common library; `block` is the generated uniform block text. */
export function glslCommon(block) {
  return `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp sampler2DArray;
precision highp usampler2D;
precision highp usampler3D;
precision highp sampler2DShadow;
precision highp sampler2DArrayShadow;
${block}
#define PI 3.14159265359
#define TAU 6.28318530718
const float FACE_SHADE_TABLE[6] = float[6](0.7, 0.7, 1.0, 0.5, 0.86, 0.86);
const vec3 FACE_NORMALS[6] = vec3[6](vec3(1,0,0), vec3(-1,0,0), vec3(0,1,0), vec3(0,-1,0), vec3(0,0,1), vec3(0,0,-1));

float saturate(float x) { return clamp(x, 0.0, 1.0); }
vec3 saturate(vec3 x) { return clamp(x, 0.0, 1.0); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float sqr(float x) { return x * x; }

float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3 hash33(vec3 p3) { p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }

// Interleaved gradient noise (Jimenez): stable, cheap, temporally rotated by the frame index.
float ign(vec2 px) { return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715)))); }
float ignT(vec2 px) { return ign(px + 5.588238 * mod(uCamDelta.w, 64.0)); }

float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float vnoise3(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm2(vec2 p) { float a = 0.5; float s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }

// Low-frequency cloud coverage (0..1) at a world xz position; shared by the cloud renderer and cloud shadows.
float cloudCover(vec2 xz) {
  vec2 p = (xz + uWind.xy * uWind.w * 1.8) * 0.0035;
  float n = fbm2(p) * 0.62 + fbm2(p * 2.7 + 9.0) * 0.38;
  float thr = 1.0 - uClouds.z;
  return smoothstep(thr - 0.12, thr + 0.18, n);
}

float linearizeDepth(float d) {
  float n = uNearFar.x; float f = uNearFar.y;
  return 2.0 * n * f / (f + n - (2.0 * d - 1.0) * (f - n));
}

// Camera-relative position of the surface under uv with hardware depth d.
vec3 relFromDepth(vec2 uv, float d) {
  vec4 p = uInvViewProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}

// View ray direction (camera-relative) through uv, unnormalised, on the far side.
vec3 viewRay(vec2 uv) {
  vec4 p = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  return p.xyz / p.w;
}

vec3 projectRel(mat4 m, vec3 rel, out float w) {
  vec4 c = m * vec4(rel, 1.0);
  w = c.w;
  return vec3(c.xy / c.w * 0.5 + 0.5, c.z / c.w * 0.5 + 0.5);
}

// ---- wind: one continuous field of world position, so neighbouring blocks never tear apart ----
vec3 windOffset(vec3 world, float amount) {
  float t = uWind.w;
  vec2 w = mod(world.xz, 512.0);
  float gust = vnoise(w * 0.045 + uWind.xy * t * 0.35);
  float ph = dot(w, uWind.xy) * 0.9 + t * (1.4 + uWind.z * 1.3);
  vec3 o = vec3(sin(ph + world.y * 0.7) * 0.6 + sin(ph * 2.3 + w.y * 0.8) * 0.25,
                sin(ph * 1.7 + w.x * 0.5) * 0.25,
                cos(ph * 0.9 + world.y * 0.6) * 0.6 + cos(ph * 2.1 + w.x * 0.8) * 0.25);
  return o * (0.35 + gust) * amount * uWeather2.w;
}

// ---- BRDF ----
float D_GGX(float NoH, float a) { float a2 = a * a; float d = NoH * NoH * (a2 - 1.0) + 1.0; return a2 / (PI * d * d + 1e-5); }
float V_SmithGGX(float NoV, float NoL, float a) {
  float k = a * 0.5; float gv = NoV * (1.0 - k) + k; float gl = NoL * (1.0 - k) + k;
  return 0.25 / (gv * gl + 1e-5);
}
vec3 F_Schlick(vec3 f0, float VoH) { return f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0); }
vec3 F_SchlickRough(vec3 f0, float NoV, float rough) { return f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - NoV, 5.0); }
// Karis' analytic environment BRDF approximation (no LUT needed)
vec3 envBRDFApprox(vec3 f0, float rough, float NoV) {
  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = rough * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
  return f0 * ab.x + ab.y;
}
float glossWeight(float rough) { return 1.0 - smoothstep(0.5, 0.88, rough); }
`;
}
