// Shared lighting library: cascaded shadows, voxel light volume, sky spherical harmonics, PBR evaluation.
// Included by the deferred lighting pass and by the forward water/glass passes.

export const LIGHTCORE = `
uniform sampler2DArrayShadow uShadowCmp;
uniform sampler2DArray uShadowRaw;
uniform sampler2DArray uTShadowColor;
uniform sampler2DArrayShadow uTShadowCmp;
uniform sampler2D uLvA;
uniform sampler2D uLvB;
uniform sampler2D uProbe;
uniform sampler2D uSkyView;

const vec3 WATER_ABSORB = vec3(0.34, 0.085, 0.04);
const float BLOCK_LIGHT_GAIN = 5.5;
const float EMISSION_GAIN = 7.0;

// ---------------- sky ----------------
vec3 skyViewLookup(vec3 d) {
  float l = asin(clamp(d.y, -1.0, 1.0));
  float v = 0.5 + 0.5 * sign(l) * sqrt(abs(l) / (PI * 0.5));
  vec2 sh = uSunDir.xz;
  float shl = length(sh);
  sh = shl > 1e-4 ? sh / shl : vec2(1.0, 0.0);
  float az = atan(d.z, d.x) - atan(sh.y, sh.x);
  return textureLod(uSkyView, vec2(fract(az / TAU), clamp(v, 0.003, 0.997)), 0.0).rgb;
}

vec3 nightFloor() {
  float moonUp = clamp(uMoonDir.y * 4.0 + 0.5, 0.0, 1.0);
  return vec3(0.0042, 0.0062, 0.0125) * (0.45 + 0.9 * uMoonDir.w * moonUp) * (1.0 - uSunDir.w * 0.97);
}
vec3 skyRadiance(vec3 d) {
  vec3 dd = vec3(d.x, max(d.y, 0.003), d.z);
  return skyViewLookup(dd) + nightFloor();
}

vec3 probeAt(int i) { return texelFetch(uProbe, ivec2(i, 0), 0).rgb; }

vec3 shIrradiance(vec3 n) {
  vec3 c = probeAt(0) * 0.282095
    + probeAt(1) * 0.488603 * n.y + probeAt(2) * 0.488603 * n.z + probeAt(3) * 0.488603 * n.x
    + probeAt(4) * 1.092548 * n.x * n.y + probeAt(5) * 1.092548 * n.y * n.z
    + probeAt(6) * 0.315392 * (3.0 * n.z * n.z - 1.0)
    + probeAt(7) * 1.092548 * n.x * n.z + probeAt(8) * 0.546274 * (n.x * n.x - n.y * n.y);
  return max(c, vec3(0.0));
}

vec3 sunLightColor() { return probeAt(9) * (1.0 - 0.9 * uWeather2.z) * uSunDir.w; }
vec3 moonLightColor() { return probeAt(10) * (1.0 - 0.6 * uWeather2.z) * uMoonDir.w; }

// Diffuse sky light for a surface normal. Under overcast the sky turns into an even dome and the direct sun's energy goes into it.
vec3 skyAmbient(vec3 n) {
  vec3 sh = shIrradiance(n);
  float over = uWeather2.z;
  if (over > 0.001) {
    vec3 flatC = probeAt(0) * 0.282095 * 1.0 + sunLightColor() * 0.0 + probeAt(9) * max(uSunDir.y, 0.0) * 0.22 * uSunDir.w;
    flatC = flatC * (0.8 + 0.2 * n.y);
    sh = mix(sh, flatC, over * 0.9) * (1.0 - 0.25 * over);
  }
  return sh;
}

// ---------------- voxel light volume ----------------
vec4 lvFetch(sampler2D tex, ivec3 w) {
  int vx = int(uVol.w);
  ivec2 o = ivec2(int(uVol.x), int(uVol.z));
  int x = clamp(w.x, o.x, o.x + vx - 1);
  int z = clamp(w.z, o.y, o.y + vx - 1);
  int y = clamp(w.y, 0, int(uDims.x) - 1);
  int cols = int(uVol2.x);
  ivec2 tile = ivec2(y % cols, y / cols);
  ivec2 t = ivec2(((x % vx) + vx) % vx, ((z % vx) + vx) % vx);
  return texelFetch(tex, tile * vx + t, 0);
}

vec4 lvSample(sampler2D tex, vec3 wp) {
  vec3 q = wp - 0.5;
  ivec3 i0 = ivec3(floor(q));
  vec3 f = fract(q);
  vec4 c00 = mix(lvFetch(tex, i0), lvFetch(tex, i0 + ivec3(1, 0, 0)), f.x);
  vec4 c10 = mix(lvFetch(tex, i0 + ivec3(0, 1, 0)), lvFetch(tex, i0 + ivec3(1, 1, 0)), f.x);
  vec4 c01 = mix(lvFetch(tex, i0 + ivec3(0, 0, 1)), lvFetch(tex, i0 + ivec3(1, 0, 1)), f.x);
  vec4 c11 = mix(lvFetch(tex, i0 + ivec3(0, 1, 1)), lvFetch(tex, i0 + ivec3(1, 1, 1)), f.x);
  return mix(mix(c00, c10, f.y), mix(c01, c11, f.y), f.z);
}

float lvFade(vec3 wp) {
  float half_ = uVol.w * 0.5;
  vec2 c = vec2(uVol.x, uVol.z) + half_;
  float d = max(abs(wp.x - c.x), abs(wp.z - c.y));
  return 1.0 - smoothstep(half_ - 14.0, half_ - 3.0, d);
}

// Block light (rgb), sky light (a) at a world position; outside the volume it fades to "open sky, no lamps".
vec4 lightAt(vec3 wp) {
  float fade = lvFade(wp);
  vec4 v = fade > 0.001 ? lvSample(uLvA, wp) : vec4(0.0, 0.0, 0.0, 1.0);
  return mix(vec4(0.0, 0.0, 0.0, 1.0), v, fade);
}

// ---------------- shadows ----------------
vec2 diskSample(int i, int n, float rot) {
  float r = sqrt((float(i) + 0.5) / float(n));
  float th = float(i) * 2.39996323 + rot;
  return r * vec2(cos(th), sin(th));
}

float shadowTap(int c, vec3 sc, float radiusUV, float rot, int taps) {
  if (taps <= 1) return texture(uShadowCmp, vec4(sc.xy, float(c), sc.z));
  float s = 0.0;
  for (int i = 0; i < 16; i++) {
    if (i >= taps) break;
    s += texture(uShadowCmp, vec4(sc.xy + diskSample(i, taps, rot) * radiusUV, float(c), sc.z));
  }
  return s / float(taps);
}

// Visibility of the dominant light at a camera-relative position for one cascade (1 = lit).
float cascadeShadow(int c, vec3 rel, vec3 N, float NoL, float rot, out vec3 tint) {
  tint = vec3(1.0);
  float texel = uCascadeTexel[c];
  float range = uCascadeRange[c];
  float slope = sqrt(max(1.0 - NoL * NoL, 0.0)) / max(NoL, 0.2);
  vec3 p = rel + N * (uShadowP.x * texel * (1.0 + min(slope, 3.0)));
  vec4 lp = uShadowVP[c] * vec4(p, 1.0);
  vec3 sc = lp.xyz * 0.5 + 0.5;
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
  float bias = (uShadowP.y * texel * (1.0 + min(slope, 4.0))) / range;
  sc.z -= bias;
  float resUV = 1.0 / (texel * float(textureSize(uShadowRaw, 0).x));
  float texelUV = 1.0 / float(textureSize(uShadowRaw, 0).x);
  float vis;
#if PCSS_TAPS > 0
  // contact-hardening: find the average blocker depth, then widen the filter with the receiver-blocker distance
  float searchR = texelUV * 7.0 * (1.0 + 0.6 * float(c));
  float sum = 0.0; float cnt = 0.0;
  for (int i = 0; i < 8; i++) {
    float d = texture(uShadowRaw, vec3(sc.xy + diskSample(i, 8, rot) * searchR, float(c))).r;
    if (d < sc.z) { sum += d; cnt += 1.0; }
  }
  if (cnt < 0.5) vis = 1.0;
  else {
    float avg = sum / cnt;
    float distWorld = (sc.z - avg) * range;
    float pen = clamp(distWorld * 0.03 * uShadowP.z * resUV, texelUV * 1.4, texelUV * 12.0);
    vis = shadowTap(c, sc, pen, rot, PCSS_TAPS);
  }
#else
  vis = shadowTap(c, sc, texelUV * 1.6 * uShadowP.z, rot, PCF_TAPS);
#endif
  if (uFeat2.y > 0.5 && c < TSHADOW_LAYERS) {
    float t = texture(uTShadowCmp, vec4(sc.xy, float(c), sc.z));
    if (t < 0.5) tint = texture(uTShadowColor, vec3(sc.xy, float(c))).rgb;
  }
  return vis;
}

float sunVisibility(vec3 rel, vec3 N, float NoL, float viewDepth, vec2 frag, out vec3 tint) {
  tint = vec3(1.0);
  int count = int(uShadowP.w);
  if (count == 0) return 1.0;
  float rot = ignT(frag) * TAU;
  int c = 0;
  for (int i = 0; i < 3; i++) { if (i + 1 < count && viewDepth > uCascade[i]) c = i + 1; }
  vec3 t0;
  float v = cascadeShadow(c, rel, N, NoL, rot, t0);
  tint = t0;
  // blend into the next cascade near the split so the transition is invisible
  float split = uCascade[c];
  if (c + 1 < count) {
    float k = smoothstep(split * 0.88, split, viewDepth);
    if (k > 0.001) { vec3 t1; float v1 = cascadeShadow(c + 1, rel, N, NoL, rot, t1); v = mix(v, v1, k); tint = mix(tint, t1, k); }
  }
  float last = uCascade[count - 1];
  float fadeOut = smoothstep(last * 0.85, last, viewDepth);
  tint = mix(tint, vec3(1.0), fadeOut);
  return mix(v, 1.0, fadeOut);
}

float cloudShadow(vec3 worldPos, vec3 L) {
  if (uClouds.z < 0.02 || L.y < 0.03) return 1.0;
  float t = (uClouds.x - worldPos.y) / L.y;
  float c = cloudCover(worldPos.xz + L.xz * t);
  return 1.0 - 0.8 * c * uClouds.w;
}

// ---------------- caustics (procedural, projected along the light under the water plane) ----------------
float causticPattern(vec2 p, float t) {
  float s = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 q = p * (0.55 + 0.35 * fi) + vec2(t * (0.21 + 0.05 * fi), -t * 0.17 * (1.0 + fi * 0.3));
    vec2 w = vec2(vnoise(q * 1.7 + fi * 5.0), vnoise(q * 1.7 + 11.0 + fi * 3.0)) * 2.0 - 1.0;
    q += w * 0.9;
    float d = abs(vnoise(q * 2.3) - 0.5);
    s += pow(1.0 - clamp(d * 4.0, 0.0, 1.0), 6.0);
  }
  return s;
}

// ---------------- surface lighting ----------------
struct Surface {
  vec3 albedo; float rough; float metal; float ao; float sss; float emis;
  vec3 N; vec3 rel; float viewDepth; vec2 frag;
};

float glossFor(float rough) { return 1.0 - smoothstep(0.5, 0.88, rough); }

float gContact = 1.0; // set by the caller (screen-space contact shadow), multiplies direct light

// Returns lit radiance. When ssrOn, glossy ambient specular is left to the reflection pass.
vec3 shadeSurface(Surface s, bool ssrOn, out vec3 specOut) {
  vec3 V = -normalize(s.rel);
  vec3 world = uCamPos.xyz + s.rel;
  vec3 N = s.N;
  float NoV = max(dot(N, V), 1e-3);

  float underY = uWater.x - world.y;
  bool under = underY > 0.0 && uWater.y < 2.0; // below the sea surface

  vec3 al = s.albedo;
  float rough = max(s.rough, 0.045);
  vec4 lA = lightAt(world + N * 0.5);
  float skyVis = lA.a;

  // rain wets exposed upward surfaces: darker, glossier
  float wet = uWeather.z * smoothstep(0.55, 0.95, skyVis) * smoothstep(0.2, 0.9, N.y) * (under ? 0.0 : 1.0);
  al *= 1.0 - 0.38 * wet;
  rough = mix(rough, rough * 0.22 + 0.04, wet);
  float metal = s.metal;

  vec3 f0 = mix(vec3(0.04), al, metal);
  vec3 diffC = al * (1.0 - metal);

  // ---- direct light (sun by day, moon by night) ----
  vec3 L = uLightDir.xyz;
  vec3 Lc = uLightDir.w > 0.5 ? sunLightColor() : moonLightColor();
  float NoL = dot(N, L);
  float NoLw = s.sss > 0.01 ? mix(NoL, clamp(NoL * 0.5 + 0.5, 0.0, 1.0), 0.6 * s.sss) : NoL;
  vec3 direct = vec3(0.0);
  vec3 spec = vec3(0.0);
  if (max(NoLw, s.sss > 0.01 ? -NoL : 0.0) > 0.0 && luma(Lc) > 1e-4) {
    vec3 tint;
    float vis = sunVisibility(s.rel, N, max(NoL, 0.05), s.viewDepth, s.frag, tint);
    vis *= cloudShadow(world, L) * gContact;
    vec3 lightCol = Lc * tint;
    if (under) {
      float path = underY / max(L.y, 0.12);
      lightCol *= exp(-WATER_ABSORB * path);
      float c = causticPattern(world.xz + L.xz * (underY / max(L.y, 0.2)), uCamPos.w);
#ifdef CAUSTICS
      lightCol *= 1.0 + c * 1.4 * exp(-underY * 0.08);
#endif
    }
    direct = lightCol * vis * diffC * max(NoLw, 0.0);
    if (s.sss > 0.01) direct += lightCol * vis * al * s.sss * max(-NoL, 0.0) * 0.45; // light through leaves
    if (NoL > 0.0) {
      vec3 H = normalize(L + V);
      float NoH = max(dot(N, H), 0.0); float VoH = max(dot(V, H), 0.0);
      float a = rough * rough;
      spec = lightCol * vis * PI * NoL * D_GGX(NoH, a) * V_SmithGGX(NoV, NoL, a) * F_Schlick(f0, VoH);
    }
#ifdef CONTACT
    // (contact shadows are applied by the caller: it owns the depth buffer)
#endif
  }

  // ---- ambient: sky dome * sky visibility, voxel block light, voxel GI ----
  vec3 sky = skyAmbient(N) * (skyVis * skyVis);
  vec3 blockC = pow(lA.rgb, vec3(1.45)) * BLOCK_LIGHT_GAIN;
#ifdef DIR_AMBIENT
  if (uFeat2.z > 0.5 && luma(lA.rgb) > 0.01) {
    vec3 wc = world + N * 0.5;
    ivec3 ic = ivec3(floor(wc));
    float gx = luma(lvFetch(uLvA, ic + ivec3(1, 0, 0)).rgb) - luma(lvFetch(uLvA, ic - ivec3(1, 0, 0)).rgb);
    float gy = luma(lvFetch(uLvA, ic + ivec3(0, 1, 0)).rgb) - luma(lvFetch(uLvA, ic - ivec3(0, 1, 0)).rgb);
    float gz = luma(lvFetch(uLvA, ic + ivec3(0, 0, 1)).rgb) - luma(lvFetch(uLvA, ic - ivec3(0, 0, 1)).rgb);
    vec3 g = vec3(gx, gy, gz);
    float gl = length(g);
    if (gl > 0.002) {
      float facing = clamp(dot(N, g / gl), -1.0, 1.0);
      blockC *= mix(1.0, 0.45 + 0.85 * smoothstep(-0.6, 0.9, facing), clamp(gl * 7.0, 0.0, 1.0));
    }
  }
#endif
  vec3 gi = vec3(0.0);
#ifdef GI
  if (uFeat.w > 0.5) {
    float fade = lvFade(world);
    gi = lvSample(uLvB, world + N * 0.55).rgb * uVol2.y * fade;
  }
#endif
  float ao = s.ao;
  vec3 ambient = (sky + gi) * ao + blockC * mix(1.0, ao, 0.6);

  vec3 col = diffC * ambient + direct;

  // ---- ambient specular fallback (sky only); the reflection pass replaces it for glossy surfaces ----
  vec3 R = reflect(-V, N);
  vec3 envF = envBRDFApprox(f0, rough, NoV);
  vec3 env = mix(skyViewLookup(vec3(R.x, max(R.y, 0.02), R.z)), skyAmbient(R), rough * rough);
  float specOcc = clamp(pow(NoV + ao, exp2(-16.0 * rough - 1.0)) - 1.0 + ao, 0.0, 1.0) * skyVis * skyVis;
  float amb = ssrOn ? (1.0 - glossFor(rough)) : 1.0;
  col += env * envF * specOcc * amb * (under ? 0.0 : 1.0);
  col += spec;
  col += al * s.emis * EMISSION_GAIN;

  specOut = envF; // used by the reflection pass (Fresnel/BRDF weight)
  return col;
}
`;
