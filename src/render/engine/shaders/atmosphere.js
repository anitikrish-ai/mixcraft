// Physically based atmosphere (after Hillaire 2020, simplified):
//  - transmittance LUT (Rayleigh + Mie + ozone extinction)
//  - sky-view LUT: single scattering raymarch + an isotropic multiple-scattering term
//  - sky probe: the LUT projected onto 9 spherical-harmonic coefficients (+ sun and moon colours), all on the GPU
//  - sky dome: LUT + sun disk + moon with phases + stars + aurora
//  - volumetric clouds: raymarched slab with dual-lobe phase, multi-octave scattering, temporal accumulation

export const ATMOS_CORE = `
const float RG = 6360.0;
const float RT = 6460.0;
const vec3 BETA_R = vec3(5.802, 13.558, 33.1) * 1e-3;
const float BETA_MS = 3.996e-3;
const float BETA_ME = 4.44e-3;
const vec3 BETA_OZ = vec3(0.650, 1.881, 0.085) * 1e-3;
const float SUN_I = 10.0;

float raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return -1.0;
  d = sqrt(d);
  float t0 = -b - d; float t1 = -b + d;
  return t0 > 0.0 ? t0 : (t1 > 0.0 ? t1 : -1.0);
}

void medium(float h, out vec3 sR, out float sM, out vec3 ext) {
  float dR = exp(-h / 8.0);
  float dM = exp(-h / 1.2);
  float dO = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  sR = BETA_R * dR; sM = BETA_MS * dM;
  ext = sR + BETA_ME * dM + BETA_OZ * dO;
}

vec2 transUV(float r, float mu) {
  float H = sqrt(RT * RT - RG * RG);
  float rho = sqrt(max(0.0, r * r - RG * RG));
  float disc = r * r * (mu * mu - 1.0) + RT * RT;
  float d = max(0.0, -r * mu + sqrt(max(disc, 0.0)));
  float dmin = RT - r; float dmax = rho + H;
  return vec2((d - dmin) / max(dmax - dmin, 1e-4), rho / H);
}

float phaseR(float c) { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
float phaseHG(float c, float g) { float k = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (4.0 * PI * pow(max(k, 1e-4), 1.5)); }
`;

export const TRANSMITTANCE_FS = `#version 300 es
${'' /* common is prepended by the engine */}
out vec4 o;
in vec2 vUV;
void main() {
  float H = sqrt(RT * RT - RG * RG);
  float rho = H * vUV.y;
  float r = sqrt(rho * rho + RG * RG);
  float dmin = RT - r; float dmax = rho + H;
  float d = dmin + vUV.x * (dmax - dmin);
  float mu = d < 1e-3 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 ro = vec3(0.0, r, 0.0);
  vec3 rd = vec3(sqrt(1.0 - mu * mu), mu, 0.0);
  float tmax = d;
  vec3 tau = vec3(0.0);
  const int N = 48;
  float dt = tmax / float(N);
  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * ((float(i) + 0.5) * dt);
    vec3 sR; float sM; vec3 ext;
    medium(length(p) - RG, sR, sM, ext);
    tau += ext * dt;
  }
  o = vec4(exp(-tau), 1.0);
}`;

export const SKYVIEW_FS = `#version 300 es
uniform sampler2D uTrans;
out vec4 o;
in vec2 vUV;
vec3 transAt(float r, float mu) { return textureLod(uTrans, transUV(r, mu), 0.0).rgb; }
void main() {
  float alt = max(uSky.x, 0.0001);
  vec3 ro = vec3(0.0, RG + alt, 0.0);
  float v = vUV.y * 2.0 - 1.0;
  float l = sign(v) * v * v * (PI * 0.5);
  float az = vUV.x * TAU;
  vec3 rd = vec3(cos(l) * cos(az), sin(l), cos(l) * sin(az));
  float sunEl = asin(clamp(uSunDir.y, -1.0, 1.0));
  vec3 sd = vec3(cos(sunEl), sin(sunEl), 0.0);

  float tPlanet = raySphere(ro, rd, RG);
  float tTop = raySphere(ro, rd, RT);
  float tmax = tPlanet > 0.0 ? tPlanet : tTop;
  if (tmax <= 0.0) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  const int N = 40;
  float cosT = dot(rd, sd);
  float pR = phaseR(cosT);
  float pM = phaseHG(cosT, 0.8);
  vec3 L = vec3(0.0);
  vec3 T = vec3(1.0);
  float tPrev = 0.0;
  for (int i = 0; i < N; i++) {
    float f = (float(i) + 0.4) / float(N);
    float t = tmax * f * f; // denser sampling near the viewer
    float dt = tmax * ((float(i) + 1.4) / float(N) * (float(i) + 1.4) / float(N) - f * f) ;
    dt = max(dt, 1e-4);
    vec3 p = ro + rd * t;
    float r = length(p);
    vec3 sR; float sM; vec3 ext;
    medium(r - RG, sR, sM, ext);
    vec3 st = exp(-ext * dt);
    float mu = dot(p / r, sd);
    vec3 sunT = (raySphere(p, sd, RG) > 0.0) ? vec3(0.0) : transAt(r, mu);
    vec3 S = SUN_I * sunT * (sR * pR + sM * pM);
    S += SUN_I * sunT * (sR + sM) * (1.0 / (4.0 * PI)) * 0.32 * (vec3(0.7, 0.85, 1.0)); // multiple-scattering approximation
    vec3 Sint = (S - S * st) / max(ext, vec3(1e-6));
    L += T * Sint;
    T *= st;
  }
  o = vec4(L, 1.0);
}`;

// Sky probe: 12 x 1 texels. 0..8 = SH coefficients (cosine-convolved, radiance units of a white diffuse surface),
// 9 = sun colour, 10 = moon colour.
export const PROBE_FS = `#version 300 es
${'' /* LIGHTCORE supplies skyViewLookup */}
uniform sampler2D uTrans;
out vec4 o;
in vec2 vUV;

vec3 nightSky(vec3 d) {
  float moonUp = clamp(uMoonDir.y * 4.0 + 0.5, 0.0, 1.0);
  return vec3(0.0042, 0.0062, 0.0125) * (0.45 + 0.9 * uMoonDir.w * moonUp) * (1.0 - uSunDir.w * 0.97);
}

vec3 sunTransmittance(vec3 dir) {
  float r = RG + max(uSky.x, 0.0001);
  float mu = dir.y;
  vec3 t = textureLod(uTrans, transUV(r, mu), 0.0).rgb;
  float shadow = smoothstep(-0.07, 0.02, dir.y);
  return t * shadow;
}

void main() {
  int i = int(gl_FragCoord.x);
  vec3 sunC = SUN_I * sunTransmittance(uSunDir.xyz) / PI;
  if (i == 9) { o = vec4(sunC, 1.0); return; }
  if (i == 10) { o = vec4(vec3(0.55, 0.72, 1.0) * 0.075 * uMoonDir.w * smoothstep(-0.05, 0.1, uMoonDir.y), 1.0); return; }
  if (i > 8) { o = vec4(0.0); return; }
  vec3 sum = vec3(0.0);
  const int N = 96;
  for (int k = 0; k < N; k++) {
    float y = 1.0 - 2.0 * (float(k) + 0.5) / float(N);
    float rad = sqrt(max(0.0, 1.0 - y * y));
    float ph = float(k) * 2.39996323;
    vec3 d = vec3(cos(ph) * rad, y, sin(ph) * rad);
    vec3 L;
    if (d.y >= 0.0) L = skyViewLookup(d) * 1.0 + nightSky(d);
    else {
      vec3 g = skyViewLookup(vec3(d.x, 0.02, d.z)) * 0.5 + sunC * max(uSunDir.y, 0.0) * 0.85 + vec3(0.0035, 0.005, 0.01) * (1.0 - uSunDir.w);
      L = g * 0.22 + nightSky(d) * 0.3;
    }
    float Y;
    if (i == 0) Y = 0.282095;
    else if (i == 1) Y = 0.488603 * d.y;
    else if (i == 2) Y = 0.488603 * d.z;
    else if (i == 3) Y = 0.488603 * d.x;
    else if (i == 4) Y = 1.092548 * d.x * d.y;
    else if (i == 5) Y = 1.092548 * d.y * d.z;
    else if (i == 6) Y = 0.315392 * (3.0 * d.z * d.z - 1.0);
    else if (i == 7) Y = 1.092548 * d.x * d.z;
    else Y = 0.546274 * (d.x * d.x - d.y * d.y);
    sum += L * Y;
  }
  sum *= 4.0 * PI / float(N);
  float conv = i == 0 ? 1.0 : (i < 4 ? 2.0 / 3.0 : 0.25); // cosine-lobe convolution / PI
  o = vec4(sum * conv, 1.0);
}`;

export const SKY_VS = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p;
  gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}`;

export const SKY_FS = `#version 300 es
in vec2 vUV;
out vec4 o;

vec3 nightSkyBase() {
  float moonUp = clamp(uMoonDir.y * 4.0 + 0.5, 0.0, 1.0);
  return vec3(0.0042, 0.0062, 0.0125) * (0.45 + 0.9 * uMoonDir.w * moonUp) * (1.0 - uSunDir.w * 0.97);
}

vec3 stars(vec3 d) {
  if (uSky.y < 0.01) return vec3(0.0);
  vec3 p = d * 90.0;
  vec3 cell = floor(p);
  vec3 h = hash33(cell);
  float present = step(0.86, hash13(cell + 3.7));
  vec3 local = fract(p) - 0.5;
  vec3 off = (h - 0.5) * 0.55;
  // distance to the star measured on the sphere around the view direction
  float dd = length(local - off - d * dot(local - off, d));
  float size = 0.05 + 0.1 * h.z * h.z;
  float b = smoothstep(size, 0.0, dd) * present;
  float tw = 0.75 + 0.25 * sin(uCamPos.w * (2.0 + h.x * 4.0) + h.y * 40.0);
  vec3 tint = mix(vec3(0.7, 0.8, 1.0), vec3(1.0, 0.85, 0.7), h.y);
  return tint * b * tw * (0.6 + 2.2 * h.z * h.z * h.z) * uSky.y;
}

vec3 aurora(vec3 d) {
  if (uSky.z < 0.01 || d.y < 0.04) return vec3(0.0);
  vec3 acc = vec3(0.0);
  float t = uCamPos.w * 0.04;
  for (int i = 0; i < 14; i++) {
    float fi = float(i);
    float hgt = 300.0 + fi * 28.0;
    vec2 p = d.xz / d.y * hgt * 0.0025;
    float w = vnoise(p * vec2(1.0, 0.45) + vec2(t, 0.0) + fi * 0.13) ;
    float curtain = smoothstep(0.42, 0.62, vnoise(vec2(p.x * 1.6 + sin(p.y * 1.3 + t) * 0.8, p.y * 0.35 - t * 0.5)));
    float band = pow(w, 3.0) * curtain;
    vec3 col = mix(vec3(0.1, 1.0, 0.45), vec3(0.55, 0.2, 0.95), smoothstep(0.35, 1.0, fi / 14.0 + w * 0.2));
    acc += col * band * (1.0 - fi / 16.0);
  }
  return acc * 0.07 * uSky.z * smoothstep(0.04, 0.3, d.y);
}

void main() {
  vec3 ray = viewRay(vUV);
  vec3 d = normalize(ray);
  vec3 col;
  float horizonFade = 1.0;
  if (d.y >= 0.0) col = skyViewLookup(d);
  else col = skyViewLookup(vec3(d.x, 0.002, d.z)) * 0.9;
  col += nightSkyBase() * (0.6 + 0.4 * (1.0 - abs(d.y)));
  float up = smoothstep(-0.02, 0.06, d.y);

  // stars (hidden behind the sun's glare and the moon)
  vec3 st = stars(d);
  float moonCos = dot(d, uMoonDir.xyz);
  col += st * up;

  // sun: disk with limb darkening plus a soft corona, tinted by atmospheric transmittance
  float cs = dot(d, uSunDir.xyz);
  vec3 sunC = probeAt(9) * PI;
  float sr = 0.0165;
  float ang = acos(clamp(cs, -1.0, 1.0));
  if (uSunDir.y > -0.1) {
    float disk = smoothstep(sr, sr * 0.85, ang);
    float limb = 0.6 + 0.4 * sqrt(max(0.0, 1.0 - (ang / sr) * (ang / sr)));
    col += sunC * 18.0 * disk * limb * (1.0 - 0.9 * uWeather2.z);
    col += sunC * (0.06 * exp(-ang * 26.0) + 0.012 * exp(-ang * 6.0)) * (1.0 - 0.6 * uWeather2.z);
  }

  // moon: lit sphere with maria, phase from the sun direction
  float mr = 0.034;
  float mang = acos(clamp(moonCos, -1.0, 1.0));
  if (mang < mr * 1.5 && uMoonDir.y > -0.2) {
    vec3 m = uMoonDir.xyz;
    vec3 r0 = normalize(cross(vec3(0.0, 1.0, 0.0), m));
    vec3 u0 = cross(m, r0);
    vec3 pd = d - m * moonCos;
    vec2 q = vec2(dot(pd, r0), dot(pd, u0)) / sin(mr);
    float q2 = dot(q, q);
    if (q2 < 1.0) {
      vec3 n = vec3(q, sqrt(1.0 - q2));
      vec3 sl = normalize(vec3(dot(uSunDir.xyz, r0), dot(uSunDir.xyz, u0), dot(uSunDir.xyz, m)));
      float lam = max(dot(n, sl), 0.0);
      float maria = smoothstep(0.42, 0.58, vnoise(q * 3.1 + 2.0) * 0.6 + vnoise(q * 7.3) * 0.4);
      float craters = vnoise(q * 14.0) * 0.12;
      vec3 alb = mix(vec3(0.62, 0.64, 0.7), vec3(0.3, 0.32, 0.38), maria) - craters;
      vec3 moonCol = alb * (lam * 2.4 + 0.03) * vec3(0.95, 0.97, 1.05);
      float edge = smoothstep(1.0, 0.94, q2);
      col = mix(col, moonCol * (1.0 - 0.8 * uWeather2.z), edge * up);
    }
    col += vec3(0.5, 0.6, 0.9) * 0.015 * exp(-mang * 30.0) * uMoonDir.w;
  }
  col += aurora(d) * up;
  col *= 1.0 + uWeather2.x * 0.0;
  // lightning illuminates the whole sky
  col += vec3(0.7, 0.75, 1.0) * uWeather2.x * 1.4 * (0.5 + uWeather2.z);
  o = vec4(col, 1.0);
}`;

export const CLOUD_FS = `#version 300 es
in vec2 vUV;
uniform sampler3D uNoise;
uniform sampler2D uDepthLin;
uniform sampler2D uHist;
uniform float uFirst;
out vec4 oCloud;

float cloudDensity(vec3 p, float lod) {
  float h = clamp((p.y - uClouds.x) / (uClouds.y - uClouds.x), 0.0, 1.0);
  float cover = cloudCover(p.xz);
  float prof = smoothstep(0.0, 0.14, h) * smoothstep(1.0, 0.5, h);
  vec3 q = vec3(p.x * 0.0071 + uWind.x * uWind.w * 0.0035, h * 0.55, p.z * 0.0071 + uWind.y * uWind.w * 0.0035);
  vec4 n = textureLod(uNoise, q, 0.0);
  float shape = n.r * 0.6 + n.g * 0.28 + n.b * 0.12;
  float d = cover * prof * 1.5 - (1.0 - shape) * 0.62 * (0.4 + 0.6 * prof);
#ifdef CLOUD_DETAIL
  if (lod < 0.5) {
    vec4 n2 = textureLod(uNoise, q * 3.7 + 0.31, 0.0);
    d -= (1.0 - n2.a) * 0.26 * (1.0 - 0.45 * h);
  }
#endif
  return clamp(d, 0.0, 1.0) * uClouds.w;
}

void main() {
  vec2 uv = vUV;
  ivec2 fullPx = ivec2(uv * uScreen.xy);
  float sceneZ = texelFetch(uDepthLin, clamp(fullPx, ivec2(0), ivec2(uScreen.xy) - 1), 0).r;
  if (sceneZ < 1e4 || uClouds.z < 0.01) { oCloud = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec3 d = normalize(viewRay(uv));
  vec3 ro = uCamPos.xyz;
  float y0 = uClouds.x; float y1 = uClouds.y;
  vec3 outc = vec3(0.0); float T = 1.0;
  if (abs(d.y) > 0.012) {
    float ta = (y0 - ro.y) / d.y; float tb = (y1 - ro.y) / d.y;
    float tmin = max(min(ta, tb), 0.0); float tmax = max(ta, tb);
    tmax = min(tmax, 6500.0);
    if (tmax > tmin && tmax > 0.0) {
      float len = tmax - tmin;
      float stepL = len / float(CLOUD_STEPS);
      float jit = ignT(gl_FragCoord.xy);
      vec3 sunDir = uSunDir.y > -0.05 ? uSunDir.xyz : uMoonDir.xyz;
      vec3 sunC = (uSunDir.y > -0.05 ? probeAt(9) * PI : probeAt(10) * PI * 6.0);
      float cosT = dot(d, sunDir);
      vec3 amb = skyAmbient(vec3(0.0, 1.0, 0.0)) * 1.15;
      float tt = tmin + stepL * jit;
      float dist = 0.0;
      for (int i = 0; i < CLOUD_STEPS; i++) {
        vec3 p = ro + d * tt;
        float dens = cloudDensity(p, 0.0);
        if (dens > 0.004) {
          float sigma = dens * 0.07;
          // light march toward the sun
          float tauL = 0.0;
          float ls = 10.0;
          for (int k = 1; k <= CLOUD_LIGHT_STEPS; k++) {
            vec3 lp = p + sunDir * (float(k) * ls);
            tauL += cloudDensity(lp, 1.0) * 0.07 * ls;
            ls *= 1.6;
          }
          float h = clamp((p.y - y0) / (y1 - y0), 0.0, 1.0);
          vec3 lum = vec3(0.0);
          float a = 1.0; float b = 1.0; float c = 1.0;
          for (int o = 0; o < 3; o++) {
            float ph = mix(phaseHG(cosT * c, 0.78), phaseHG(cosT * c, -0.25), 0.28);
            lum += a * ph * exp(-tauL * b);
            a *= 0.55; b *= 0.45; c *= 0.55;
          }
          float powder = 1.0 - exp(-tauL * 2.4 - 0.15);
          vec3 L = sunC * PI * lum * mix(1.0, powder, 0.7) + amb * (0.35 + 0.65 * h) * (1.0 - 0.35 * dens);
          float dt = stepL;
          float st = exp(-sigma * dt);
          outc += T * L * (1.0 - st);
          T *= st;
          if (T < 0.02) break;
          dist = tt;
        }
        tt += stepL;
      }
      // fade distant clouds into the horizon haze
      float fd = 1.0 - exp(-max(dist, tmin) * 0.00052);
      outc *= 1.0 - fd; T = mix(T, 1.0, fd);
    }
  }
  vec4 cur = vec4(outc, T);
  // temporal accumulation: reproject by camera rotation (clouds are far away)
  float w;
  vec3 prevRel = d * 4000.0 + uCamDelta.xyz;
  vec3 pp = projectRel(uPrevViewProjU, prevRel, w);
  vec4 res = cur;
  if (uFirst < 0.5 && w > 0.0 && pp.x > 0.0 && pp.x < 1.0 && pp.y > 0.0 && pp.y < 1.0) {
    vec4 h = texture(uHist, pp.xy);
    float k = 0.86;
    res = mix(cur, h, k);
  }
  oCloud = res;
}`;
