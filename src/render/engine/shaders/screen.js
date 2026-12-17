// Fullscreen passes. All read the G-buffer / linear depth; camera-relative positions are rebuilt from
// linear depth: rel = viewRay(uv) * (z / far), because viewRay() lands on the far plane.

export const POS_FROM_Z = `
vec3 relFromLin(vec2 uv, float z) { return viewRay(uv) * (z / uNearFar.y); }
vec2 pxUV(ivec2 p) { return (vec2(p) + 0.5) * uScreen.zw; }
`;

export const LIGHTING_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uGAlbedo;
uniform sampler2D uGNormal;
uniform sampler2D uGMat;
uniform sampler2D uDepthLin;
uniform sampler2D uAO;
out vec4 oColor;
${POS_FROM_Z}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float z = texelFetch(uDepthLin, p, 0).r;
  if (z >= 1e4) { oColor = vec4(0.0); return; }
  vec2 uv = pxUV(p);
  vec4 a = texelFetch(uGAlbedo, p, 0);
  vec3 N = normalize(texelFetch(uGNormal, p, 0).rgb * 2.0 - 1.0);
  vec4 m = texelFetch(uGMat, p, 0);
  vec3 rel = relFromLin(uv, z);
  float ao = a.a;
#ifdef SSAO
  ao *= texture(uAO, uv).r;
#endif
#ifdef CONTACT
  {
    vec3 L = uLightDir.xyz;
    float jit = ignT(gl_FragCoord.xy);
    float occ = 0.0;
    for (int i = 1; i <= 10; i++) {
      float s = (float(i) - 1.0 + jit) / 10.0;
      vec3 sp = rel + N * 0.03 + L * (0.04 + s * s * 0.9);
      float w;
      vec3 q = projectRel(uViewProj, sp, w);
      if (w <= 0.0 || q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) break;
      float sz = texelFetch(uDepthLin, ivec2(q.xy * uScreen.xy), 0).r;
      float diff = w - sz;
      if (diff > 0.025 && diff < 0.45) { occ = 1.0; break; }
    }
    gContact = 1.0 - occ * 0.85;
  }
#endif
  Surface s;
  s.albedo = a.rgb; s.rough = m.r; s.metal = m.g; s.emis = m.b; s.sss = m.a; s.ao = ao;
  s.N = N; s.rel = rel; s.viewDepth = z; s.frag = gl_FragCoord.xy;
  vec3 envF;
  vec3 col = shadeSurface(s, SSR_ON != 0, envF);
  oColor = vec4(col, 1.0);
}`;

export const SSAO_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uGNormal;
uniform sampler2D uDepthLin;
uniform float uScale;
out float oAO;
${POS_FROM_Z}
void main() {
  ivec2 fp = ivec2((gl_FragCoord.xy) / uScale);
  float z = texelFetch(uDepthLin, fp, 0).r;
  if (z >= 1e4) { oAO = 1.0; return; }
  vec2 uv = pxUV(fp);
  vec3 N = normalize(texelFetch(uGNormal, fp, 0).rgb * 2.0 - 1.0);
  vec3 rel = relFromLin(uv, z);
  float rot = ignT(gl_FragCoord.xy) * TAU;
  vec3 up = abs(N.y) < 0.99 ? vec3(0, 1, 0) : vec3(1, 0, 0);
  vec3 T = normalize(cross(up, N));
  vec3 B = cross(N, T);
  float radius = 0.75;
  float occ = 0.0;
  for (int i = 0; i < SSAO_TAPS; i++) {
    float u = (float(i) + 0.5) / float(SSAO_TAPS);
    float phi = float(i) * 2.39996 + rot;
    float rr = sqrt(1.0 - u);
    vec3 h = vec3(cos(phi) * rr, sin(phi) * rr, sqrt(u));
    float sc = mix(0.12, 1.0, fract(float(i) * 0.618 + rot));
    vec3 sp = rel + (T * h.x + B * h.y + N * h.z) * radius * sc;
    float w;
    vec3 q = projectRel(uViewProj, sp, w);
    if (w <= 0.0 || q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) continue;
    float sz = texelFetch(uDepthLin, ivec2(q.xy * uScreen.xy), 0).r;
    float diff = w - sz;
    if (diff > 0.05) occ += smoothstep(0.0, 1.0, radius / max(abs(z - sz), 1e-3)) * (diff < radius * 2.0 ? 1.0 : 0.0);
  }
  oAO = pow(clamp(1.0 - occ / float(SSAO_TAPS) * 1.35, 0.0, 1.0), 1.3);
}`;

export const SSAO_BLUR_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uAOIn;
uniform sampler2D uDepthLin;
uniform float uScale;
out float oAO;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float zc = texelFetch(uDepthLin, ivec2(vec2(p) / uScale), 0).r;
  float sum = 0.0; float ws = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 q = p + ivec2(x, y);
    float zq = texelFetch(uDepthLin, ivec2(vec2(q) / uScale), 0).r;
    float w = exp(-abs(zq - zc) * 3.0 / max(zc * 0.05, 0.05));
    sum += texelFetch(uAOIn, q, 0).r * w; ws += w;
  }
  oAO = sum / max(ws, 1e-4);
}`;

export const VELOCITY_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uDepthLin;
out vec2 oVel;
${POS_FROM_Z}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float z = texelFetch(uDepthLin, p, 0).r;
  vec2 uv = pxUV(p);
  vec3 rel = z >= 1e4 ? normalize(viewRay(uv)) * 2000.0 : relFromLin(uv, z);
  float w0; float w1;
  vec3 c = projectRel(uViewProjU, rel, w0);
  vec3 q = projectRel(uPrevViewProjU, rel + uCamDelta.xyz, w1);
  oVel = c.xy - q.xy;
}`;

export const SSR_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uGAlbedo;
uniform sampler2D uGNormal;
uniform sampler2D uGMat;
uniform sampler2D uDepthLin;
uniform sampler2D uScene;
uniform usampler3D uVoxels;
uniform sampler2D uLut;
uniform float uScale;
out vec4 oRefl;
${POS_FROM_Z}

#ifdef VOXEL_TRACE
bool voxelTrace(vec3 ro, vec3 rd, out vec3 prevCenter, out vec3 hitN, out uint hitId) {
  int vx = int(uVol.w); int hh = int(uDims.x);
  ivec2 o = ivec2(int(uVol.x), int(uVol.z));
  ivec3 cell = ivec3(floor(ro));
  vec3 stp = sign(rd);
  ivec3 si = ivec3(stp);
  vec3 inv = 1.0 / (abs(rd) + 1e-6);
  vec3 tMax = (vec3(cell) + max(stp, 0.0) - ro) / (rd + sign(rd) * 1e-6 + vec3(equal(rd, vec3(0.0))) * 1e-6);
  vec3 tDelta = inv;
  prevCenter = vec3(cell) + 0.5;
  for (int i = 0; i < VOX_STEPS; i++) {
    prevCenter = vec3(cell) + 0.5;
    if (tMax.x < tMax.y && tMax.x < tMax.z) { cell.x += si.x; tMax.x += tDelta.x; hitN = vec3(-stp.x, 0, 0); }
    else if (tMax.y < tMax.z) { cell.y += si.y; tMax.y += tDelta.y; hitN = vec3(0, -stp.y, 0); }
    else { cell.z += si.z; tMax.z += tDelta.z; hitN = vec3(0, 0, -stp.z); }
    ivec2 l = ivec2(cell.x, cell.z) - o;
    if (l.x < 1 || l.y < 1 || l.x >= vx - 1 || l.y >= vx - 1 || cell.y < 0) return false;
    if (cell.y >= hh) return false;
    ivec3 t = ivec3(((cell.x % vx) + vx) % vx, ((cell.z % vx) + vx) % vx, cell.y);
    uint id = texelFetch(uVoxels, t, 0).r;
    if (texelFetch(uLut, ivec2(int(id), 0), 0).a > 0.5) { hitId = id; return true; }
  }
  return false;
}
#endif

void main() {
  ivec2 fp = ivec2(gl_FragCoord.xy / uScale);
  float z = texelFetch(uDepthLin, fp, 0).r;
  oRefl = vec4(0.0);
  if (z >= 1e4) return;
  vec4 mat = texelFetch(uGMat, fp, 0);
  float rough = mat.r;
  float gw = glossWeight(rough);
  if (gw < 0.01) return;
  vec2 uv = pxUV(fp);
  vec3 N = normalize(texelFetch(uGNormal, fp, 0).rgb * 2.0 - 1.0);
  vec3 alb = texelFetch(uGAlbedo, fp, 0).rgb;
  vec3 rel = relFromLin(uv, z);
  vec3 V = -normalize(rel);
  float NoV = max(dot(N, V), 1e-3);
  vec3 f0 = mix(vec3(0.04), alb, mat.g);
  vec3 world = uCamPos.xyz + rel;
  vec4 lA = lightAt(world + N * 0.5);
  float specOcc = lA.a * lA.a;

  vec2 rnd = hash22(gl_FragCoord.xy + uCamDelta.w * 1.7);
  vec3 R = reflect(-V, N);
  R = normalize(R + (vec3(rnd, hash12(rnd * 19.0)) - 0.5) * rough * rough * 1.6);
  if (dot(R, N) < 0.0) R = reflect(R, N);

  vec3 rad = vec3(0.0);
  bool hit = false;
  float conf = 0.0;
  // --- screen-space march (exponential steps, thickness test, binary refinement) ---
  vec3 p0 = rel + N * 0.03;
  float t = 0.12;
  float jitter = ignT(gl_FragCoord.xy);
  float tPrev = 0.0;
  for (int i = 0; i < SSR_STEPS; i++) {
    float tt = t * (0.85 + 0.3 * jitter);
    vec3 sp = p0 + R * tt;
    float w;
    vec3 q = projectRel(uViewProj, sp, w);
    if (w <= 0.05 || q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) break;
    float sz = texelFetch(uDepthLin, ivec2(q.xy * uScreen.xy), 0).r;
    float diff = w - sz;
    float thick = max(0.22, tt * 0.09);
    if (diff > 0.0 && diff < thick) {
      float lo = tPrev; float hi = tt;
      for (int k = 0; k < 5; k++) {
        float mid = 0.5 * (lo + hi);
        vec3 mp = p0 + R * mid; float mw;
        vec3 mq = projectRel(uViewProj, mp, mw);
        float ms = texelFetch(uDepthLin, ivec2(mq.xy * uScreen.xy), 0).r;
        if (mw - ms > 0.0) hi = mid; else lo = mid;
      }
      vec3 hp = p0 + R * hi; float hw;
      vec3 hq = projectRel(uViewProj, hp, hw);
      vec2 edge = min(hq.xy, 1.0 - hq.xy);
      float ef = smoothstep(0.0, 0.1, min(edge.x, edge.y));
      float facing = smoothstep(-0.2, 0.3, dot(R, V) * -1.0 + 0.2);
      rad = texelFetch(uScene, ivec2(hq.xy * uScreen.xy), 0).rgb;
      conf = ef * (1.0 - smoothstep(30.0, 60.0, hi)) * (1.0 - 0.0 * facing);
      hit = true;
      break;
    }
    tPrev = tt;
    t *= 1.0 + 1.35 / float(SSR_STEPS) * 6.0 * (SSR_STEPS > 24 ? 0.6 : 1.0);
  }
  vec3 fallback;
#ifdef VOXEL_TRACE
  bool vhit = false;
  if (!hit || conf < 0.5) {
    vec3 pc; vec3 hn; uint hid;
    if (voxelTrace(world + N * 0.05, R, pc, hn, hid)) {
      vec4 la = lightAt(pc);
      vec3 va = texelFetch(uLut, ivec2(int(hid), 2), 0).rgb;
      float sun = max(dot(hn, uLightDir.xyz), 0.0) * (la.a > 0.85 ? 1.0 : 0.0);
      vec3 sc = uLightDir.w > 0.5 ? sunLightColor() : moonLightColor();
      vec3 vr = va * (skyAmbient(hn) * la.a * la.a + pow(la.rgb, vec3(1.45)) * BLOCK_LIGHT_GAIN + sc * sun * 0.8);
      vr += va * texelFetch(uLut, ivec2(int(hid), 0), 0).rgb * EMISSION_GAIN;
      rad = mix(vr, rad, conf);
      conf = 1.0; hit = true; vhit = true;
    }
  }
#endif
  if (!hit || conf < 1.0) {
    vec3 sky = skyRadiance(R) * specOcc;
    rad = hit ? mix(sky, rad, conf) : sky;
  }
  vec3 F = envBRDFApprox(f0, rough, NoV);
  oRefl = vec4(rad * F * gw, 1.0);
}`;

export const SSR_TEMPORAL_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uRaw;
uniform sampler2D uHist;
uniform sampler2D uVel;
uniform float uFirst;
out vec4 oOut;
void main() {
  vec2 uv = vUV;
  ivec2 sz = textureSize(uRaw, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 cur = texelFetch(uRaw, p, 0).rgb;
  vec3 mn = cur; vec3 mx = cur; vec3 sum = cur;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    vec3 c = texelFetch(uRaw, clamp(p + ivec2(x, y), ivec2(0), sz - 1), 0).rgb;
    mn = min(mn, c); mx = max(mx, c); sum += c;
  }
  vec3 blur = sum / 9.0;
  vec2 vel = texture(uVel, uv).rg;
  vec2 hu = uv - vel;
  vec3 res = mix(cur, blur, 0.35);
  if (uFirst < 0.5 && hu.x > 0.0 && hu.x < 1.0 && hu.y > 0.0 && hu.y < 1.0) {
    vec3 h = clamp(texture(uHist, hu).rgb, mn, mx);
    res = mix(res, h, 0.82);
  }
  oOut = vec4(res, 1.0);
}`;

export const VOLUMETRIC_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uDepthLin;
uniform sampler2D uHist;
uniform sampler2D uVel;
uniform float uFirst;
out vec4 oVol;

float fogSigma(float y) {
  float base = uFog.x * 1.0 + uFog.w * 0.004;
  return base * exp(-max(y - uFog.z, 0.0) * uFog.y);
}

void main() {
  ivec2 fp = ivec2(vUV * uScreen.xy);
  float z = texelFetch(uDepthLin, clamp(fp, ivec2(0), ivec2(uScreen.xy) - 1), 0).r;
  vec3 ray = viewRay(vUV);
  vec3 rel = z >= 1e4 ? ray : ray * (z / uNearFar.y);
  float dist = min(length(rel), z >= 1e4 ? 160.0 : 160.0);
  vec3 d = normalize(ray);
  float uw = uWater.y;
  vec3 L = uLightDir.xyz;
  vec3 Lc = (uLightDir.w > 0.5 ? sunLightColor() : moonLightColor()) * PI;
  float cosT = dot(d, L);
  float ph = mix(phaseHG(cosT, 0.72), phaseHG(cosT, -0.2), 0.2);
  vec3 amb = skyAmbient(vec3(0.0, 1.0, 0.0)) * 0.55;
  float jit = ignT(gl_FragCoord.xy * 2.0);
  vec3 acc = vec3(0.0);
  float T = 1.0;
  float dt = dist / float(VOL_STEPS);
  for (int i = 0; i < VOL_STEPS; i++) {
    float t = (float(i) + jit) * dt;
    vec3 pr = d * t;
    vec3 wp = uCamPos.xyz + pr;
    float sigma = fogSigma(wp.y);
    float underHere = step(wp.y, uWater.x);
    sigma = mix(sigma, 0.028 * uWater.w, underHere);
    if (sigma < 1e-5) continue;
    float vz = dot(pr, normalize(viewRay(vec2(0.5))));
    int c = 0;
    int cnt = int(uShadowP.w);
    for (int k = 0; k < 3; k++) { if (k + 1 < cnt && vz > uCascade[k]) c = k + 1; }
    float vis = 1.0;
    if (cnt > 0) {
      vec4 lp = uShadowVP[c] * vec4(pr, 1.0);
      vec3 sc = lp.xyz * 0.5 + 0.5;
      if (sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0)
        vis = texture(uShadowCmp, vec4(sc.xy, float(c), sc.z - 0.002));
    }
    float cs = cloudShadow(wp, L);
    vec3 light = Lc * ph * vis * cs;
    if (underHere > 0.5) light *= exp(-WATER_ABSORB * max(uWater.x - wp.y, 0.0) / max(L.y, 0.15));
    light += amb;
    vec3 bl = lvFetch(uLvA, ivec3(floor(wp))).rgb;
    light += pow(bl, vec3(1.45)) * BLOCK_LIGHT_GAIN * 0.35;
    float st = exp(-sigma * dt);
    acc += T * light * sigma * dt * (1.0 - 0.0);
    T *= st;
  }
  vec4 cur = vec4(acc, T);
  vec2 hu = vUV - texture(uVel, vUV).rg;
  if (uFirst < 0.5 && hu.x > 0.0 && hu.x < 1.0 && hu.y > 0.0 && hu.y < 1.0) {
    vec4 h = texture(uHist, hu);
    cur = mix(cur, h, 0.88);
  }
  oVol = cur;
}`;

// Fog, underwater absorption, volumetrics, clouds, reflections -> final HDR scene (before transparent passes).
export const COMPOSITE_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uScene;
uniform sampler2D uDepthLin;
uniform sampler2D uRefl;
uniform sampler2D uCloud;
uniform sampler2D uVolTex;
out vec4 oColor;
${POS_FROM_Z}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 uv = pxUV(p);
  float z = texelFetch(uDepthLin, p, 0).r;
  bool sky = z >= 1e4;
  vec3 col = texelFetch(uScene, p, 0).rgb;
  vec3 ray = viewRay(uv);
  vec3 d = normalize(ray);
  vec3 rel = sky ? d * uNearFar.y : ray * (z / uNearFar.y);
  float dist = length(rel);
#ifdef REFL
  if (!sky) col += texture(uRefl, uv).rgb;
#endif
  if (sky) {
#ifdef CLOUDS
    vec4 cl = texture(uCloud, uv);
    col = col * cl.a + cl.rgb;
#endif
  } else {
    // exponential height fog + distance haze, coloured by the sky in the view direction
    float g = uFog.y; float y0 = uCamPos.y - uFog.z;
    float sigma0 = uFog.x;
    float dyc = d.y;
    float tauH = sigma0 * exp(-g * y0) * (abs(g * dyc) < 1e-4 ? dist : (1.0 - exp(-g * dyc * dist)) / (g * dyc));
    float tau = tauH + 0.0009 * dist * (1.0 + 2.0 * uWeather2.z);
    float T = exp(-tau);
    vec3 fogCol = skyRadiance(d);
    fogCol = mix(fogCol, vec3(luma(fogCol)) * vec3(0.95, 0.98, 1.02), uWeather2.z * 0.55);
    float edge = smoothstep(uNearFar.y * 0.74, uNearFar.y * 0.98, dist);
    T *= 1.0 - edge;
    col = col * T + fogCol * (1.0 - T);
  }
#ifdef VOLUMETRIC
  vec4 v = texture(uVolTex, uv);
  col = col * v.a + v.rgb;
#endif
  float uw = uWater.y;
  if (uw > 0.001) {
    float dd = sky ? min(uWater.z / max(d.y, 0.05), 160.0) : dist;
    float camD = uWater.z;
    vec3 T = exp(-WATER_ABSORB * dd * (1.6 - 0.6 * uWater.w));
    vec3 lightAtCam = (probeAt(9) * max(uSunDir.y, 0.0) * 1.3 + skyAmbient(vec3(0, 1, 0)) * 0.9 + vec3(0.01)) * exp(-WATER_ABSORB * camD * 0.8);
    vec3 scatter = vec3(0.03, 0.2, 0.26) * lightAtCam;
    vec3 under = col * T + scatter * (1.0 - T);
    if (sky) {
      // Snell's window: only steep rays see out of the water; the rest reflect the dark water volume
      float win = smoothstep(0.6, 0.72, d.y);
      under = mix(scatter * 0.9, col * exp(-WATER_ABSORB * camD / max(d.y, 0.3)), win);
    }
    col = mix(col, under, uw);
  }
  oColor = vec4(col, 1.0);
}`;

export const TAA_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uScene;
uniform sampler2D uHist;
uniform sampler2D uVel;
uniform sampler2D uDepthLin;
uniform float uFirst;
out vec4 oOut;
vec3 toY(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 fromY(vec3 y) { return vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uScene, 0);
  vec3 cur = texelFetch(uScene, p, 0).rgb;
  cur = min(cur, vec3(60.0));
  vec3 m1 = vec3(0.0); vec3 m2 = vec3(0.0);
  float zMin = 1e9; ivec2 zp = p;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), sz - 1);
    vec3 c = toY(min(texelFetch(uScene, q, 0).rgb, vec3(60.0)) / (1.0 + luma(texelFetch(uScene, q, 0).rgb)));
    m1 += c; m2 += c * c;
    float zz = texelFetch(uDepthLin, q, 0).r;
    if (zz < zMin) { zMin = zz; zp = q; }
  }
  vec3 mu = m1 / 9.0;
  vec3 sd = sqrt(max(m2 / 9.0 - mu * mu, 0.0));
  vec2 vel = texelFetch(uVel, zp, 0).rg;
  vec2 hu = (vec2(p) + 0.5) / vec2(sz) - vel;
  vec3 outc = cur;
  if (uFirst < 0.5 && hu.x > 0.0 && hu.x < 1.0 && hu.y > 0.0 && hu.y < 1.0) {
    vec3 h = texture(uHist, hu).rgb;
    vec3 hy = toY(min(h, vec3(60.0)) / (1.0 + luma(h)));
    vec3 lo = mu - sd * 1.3; vec3 hi = mu + sd * 1.3;
    vec3 dirv = hy - mu;
    vec3 inv = 1.0 / max(abs(dirv) / max(hi - mu, vec3(1e-4)), vec3(1.0));
    hy = mu + dirv * min(min(inv.x, inv.y), inv.z);
    vec3 hc = fromY(hy);
    hc = hc / max(1.0 - luma(hc), 0.02);
    float speed = length(vel * vec2(sz));
    float k = clamp(0.1 + speed * 0.03, 0.1, 0.6);
    float wc = k / (1.0 + luma(cur)); float wh = (1.0 - k) / (1.0 + luma(hc));
    outc = (cur * wc + hc * wh) / (wc + wh);
  }
  oOut = vec4(outc, 1.0);
}`;
