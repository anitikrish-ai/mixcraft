// Forward-rendered transparent surfaces.
//  Water: multi-layer pixel-snapped waves, refraction, depth absorption, SSR + voxel/sky reflections, Fresnel, foam,
//         rain ripples, Snell-window handling when the camera is underwater. Replaces the pixel (it samples a copy of the scene).
//  Glass: connected panes, lit frame, Fresnel reflection, alpha-blended.

export const TRANSPARENT_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in float aLayer;
layout(location = 3) in float aLight;
layout(location = 4) in float aMeta;
uniform vec3 uOffset;
out vec3 vRel;
out vec2 vUV;
flat out float vLayer;
flat out int vFace;
flat out int vMask;
void main() {
  int meta = int(aMeta + 0.5);
  vFace = meta & 7;
  vMask = meta >> 3;
  vec3 rel = aPos + uOffset;
  gl_Position = uViewProj * vec4(rel, 1.0);
  vRel = rel; vUV = aUV; vLayer = aLayer;
}`;

export const FOG_FUNC = `
vec3 applyFog(vec3 col, vec3 rel) {
  float dist = length(rel);
  vec3 d = rel / max(dist, 1e-4);
  float g = uFog.y; float y0 = uCamPos.y - uFog.z;
  float dyc = d.y;
  float tauH = uFog.x * exp(-g * y0) * (abs(g * dyc) < 1e-4 ? dist : (1.0 - exp(-g * dyc * dist)) / (g * dyc));
  float T = exp(-(tauH + 0.0009 * dist * (1.0 + 2.0 * uWeather2.z)));
  vec3 fogCol = skyRadiance(d);
  fogCol = mix(fogCol, vec3(luma(fogCol)) * vec3(0.95, 0.98, 1.02), uWeather2.z * 0.55);
  T *= 1.0 - smoothstep(uNearFar.y * 0.74, uNearFar.y * 0.98, dist);
  return col * T + fogCol * (1.0 - T);
}`;

export const WATER_FS = `#version 300 es
in vec3 vRel;
in vec2 vUV;
flat in float vLayer;
flat in int vFace;
flat in int vMask;
uniform sampler2D uScene;
uniform sampler2D uDepthLin;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec2 oVel;
${FOG_FUNC}

float waveH(vec2 p, float t) {
  float h = 0.0;
  h += (vnoise(p * 0.9 + vec2(t * 0.30, t * 0.17)) - 0.5) * 0.9;
  h += (vnoise(p * 1.9 + vec2(-t * 0.42, t * 0.33)) - 0.5) * 0.45;
#if WATER_LAYERS > 2
  h += (vnoise(p * 3.9 + vec2(t * 0.7, -t * 0.55)) - 0.5) * 0.22;
  h += (vnoise(p * 7.7 + vec2(-t * 0.9, t * 0.8)) - 0.5) * 0.10;
#endif
  return h;
}

vec3 waveNormal(vec3 world, float dist) {
  // snap to the 32px texel grid so ripples keep the voxel look
  vec2 q = floor(world.xz * 32.0) / 32.0 + 0.5 / 32.0;
  float t = uCamPos.w;
  float e = 1.0 / 16.0;
  float h0 = waveH(q, t);
  float hx = waveH(q + vec2(e, 0.0), t);
  float hz = waveH(q + vec2(0.0, e), t);
  float amp = 0.34 * (1.0 - smoothstep(30.0, 110.0, dist)) + 0.04;
  amp *= 1.0 + uWeather2.w * 0.35 + uWeather.x * 0.4;
  vec2 g = vec2(hx - h0, hz - h0) / e * amp;
#ifdef WATER_RIPPLES
  if (uWeather.x > 0.05) {
    vec2 cell = floor(q * 0.9);
    for (int i = 0; i < 2; i++) {
      vec2 cc = cell + vec2(float(i)) * 0.5;
      vec2 c = hash22(cc + float(i) * 7.0);
      float ph = fract(t * (0.8 + c.x * 0.4) + c.y);
      vec2 ctr = (cc + c) / 0.9;
      float r = length(q - ctr);
      float ring = sin((r - ph * 0.9) * 26.0) * smoothstep(0.9, 0.0, ph) * smoothstep(0.35, 0.0, abs(r - ph * 0.9));
      g += normalize(q - ctr + 1e-4) * ring * 0.5 * uWeather.x;
    }
  }
#endif
  return normalize(vec3(-g.x, 1.0, -g.y));
}

void main() {
  float dist = length(vRel);
  vec3 V = -vRel / dist;
  vec3 world = uCamPos.xyz + vRel;
  bool top = vFace == 2;
  vec3 N = top ? waveNormal(world, dist) : FACE_NORMALS[vFace];
  bool camUnder = uWater.y > 0.5;
  if (dot(N, V) < 0.0) N = -N;
  float NoV = max(dot(N, V), 0.02);
  vec2 uv = gl_FragCoord.xy * uScreen.zw;
  float myZ = linearizeDepth(gl_FragCoord.z);

  vec4 lA = lightAt(world + vec3(0.0, -0.4, 0.0));
  vec3 L = uLightDir.xyz;
  vec3 sunC = uLightDir.w > 0.5 ? sunLightColor() : moonLightColor();
  vec3 R = reflect(-V, N);
  vec3 col;

  if (camUnder) {
    // looking at the surface from below: refract out through Snell's window, mirror the water volume outside it
    vec3 I = -V;
    vec3 Nd = -N;
    vec3 out_ = refract(I, Nd, 1.33);
    float F = pow(1.0 - NoV, 5.0) * 0.98 + 0.02;
    vec3 scatter = vec3(0.03, 0.2, 0.26) * ((probeAt(9) * max(uSunDir.y, 0.0) * 1.3 + skyAmbient(vec3(0, 1, 0)) * 0.9 + vec3(0.01)) * exp(-WATER_ABSORB * uWater.z * 0.8));
    if (dot(out_, out_) < 1e-4) col = scatter * 0.9;
    else col = mix(skyRadiance(normalize(out_)) * 0.9, scatter * 0.9, F);
    col *= exp(-WATER_ABSORB * dist * (1.6 - 0.6 * uWater.w));
    col += sunC * PI * pow(max(dot(normalize(out_ + 1e-4), L), 0.0), 300.0) * 0.4;
  } else {
    // refraction: bend the lookup by the wave normal, but never pull in geometry that is in front of the water
    float k = 0.05 / (1.0 + dist * 0.06);
    vec2 ruv = uv + N.xz * k;
    float zB = texelFetch(uDepthLin, ivec2(ruv * uScreen.xy), 0).r;
    if (zB < myZ) { ruv = uv; zB = texelFetch(uDepthLin, ivec2(ruv * uScreen.xy), 0).r; }
    ruv = clamp(ruv, 0.002, 0.998);
    vec3 behind = texture(uScene, ruv).rgb;
    float thick = zB >= 1e4 ? 60.0 : max(zB - myZ, 0.0);
    float path = thick * dist / max(myZ, 0.1);
    vec3 T = exp(-WATER_ABSORB * path * (1.6 - 0.6 * uWater.w));
    float sky = lA.a;
    vec3 envLight = probeAt(9) * max(uSunDir.y, 0.0) * 1.3 * (1.0 - 0.9 * uWeather2.z) + skyAmbient(vec3(0, 1, 0)) * 0.9 + vec3(0.008);
    vec3 scatter = mix(vec3(0.03, 0.2, 0.26), vec3(0.035, 0.12, 0.3), smoothstep(2.0, 24.0, path)) * envLight * (0.35 + 0.65 * sky);
    col = behind * T + scatter * (1.0 - T);

    // reflection: screen-space march, then voxel/sky fallback
    float F = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
    vec3 refl = vec3(0.0);
    float conf = 0.0;
#ifdef WATER_SSR
    {
      vec3 p0 = vRel + N * 0.02;
      float t = 0.2; float tPrev = 0.0;
      float jit = ignT(gl_FragCoord.xy);
      for (int i = 0; i < 28; i++) {
        float tt = t * (0.9 + 0.2 * jit);
        vec3 sp = p0 + R * tt; float w;
        vec3 q = projectRel(uViewProj, sp, w);
        if (w <= 0.05 || q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) break;
        float sz = texelFetch(uDepthLin, ivec2(q.xy * uScreen.xy), 0).r;
        float diff = w - sz;
        if (diff > 0.0 && diff < max(0.3, tt * 0.1) && sz < 1e4) {
          vec2 e = min(q.xy, 1.0 - q.xy);
          conf = smoothstep(0.0, 0.1, min(e.x, e.y));
          refl = texelFetch(uScene, ivec2(q.xy * uScreen.xy), 0).rgb;
          break;
        }
        tPrev = tt; t *= 1.18;
      }
    }
#endif
    vec3 skyR = skyRadiance(R) * (0.25 + 0.75 * sky);
    refl = mix(skyR, refl, conf);
    col = col * (1.0 - F) + refl * F;
    // sun glitter
    vec3 H = normalize(L + V);
    float NoH = max(dot(N, H), 0.0);
    float a = 0.045;
    col += sunC * PI * D_GGX(NoH, a) * V_SmithGGX(NoV, max(dot(N, L), 0.01), a) * F * max(dot(N, L), 0.0) * 0.8 * (1.0 - 0.8 * uWeather2.z);
#ifdef WATER_FOAM
    float foam = smoothstep(0.9, 0.05, path) * (0.45 + 0.55 * vnoise(floor(world.xz * 16.0) / 16.0 * 3.0 + uCamPos.w * 0.5));
    foam *= step(0.35, vnoise(floor(world.xz * 12.0) / 12.0 * 2.0 - uCamPos.w * 0.25) + foam * 0.3);
    col = mix(col, (skyAmbient(vec3(0, 1, 0)) + sunC * max(L.y, 0.0)) * 0.9 + vec3(0.02), clamp(foam, 0.0, 1.0) * 0.85);
#endif
    col = applyFog(col, vRel);
  }
  oColor = vec4(col, 1.0);
  float w0; float w1;
  vec3 cu = projectRel(uViewProjU, vRel, w0);
  vec3 pv = projectRel(uPrevViewProjU, vRel + uCamDelta.xyz, w1);
  oVel = cu.xy - pv.xy;
}`;

export const GLASS_FS = `#version 300 es
in vec3 vRel;
in vec2 vUV;
flat in float vLayer;
flat in int vFace;
flat in int vMask;
uniform sampler2DArray uAlbedoA;
uniform sampler2DArray uNormalA;
uniform sampler2DArray uPbrA;
layout(location = 0) out vec4 oColor;
${FOG_FUNC}

void main() {
  vec2 uv = vUV;
  // connected glass: a side that touches another pane has no frame
  float b = 3.0 / 32.0;
  if ((vMask & 1) != 0 && uv.x < b) uv.x = b;
  if ((vMask & 2) != 0 && uv.x > 1.0 - b) uv.x = 1.0 - b;
  if ((vMask & 4) != 0 && uv.y < b) uv.y = b;
  if ((vMask & 8) != 0 && uv.y > 1.0 - b) uv.y = 1.0 - b;
  vec4 alb = texture(uAlbedoA, vec3(uv, vLayer));
  vec3 N = FACE_NORMALS[vFace];
  float dist = length(vRel);
  vec3 V = -vRel / dist;
  if (dot(N, V) < 0.0) N = -N;
  float NoV = max(dot(N, V), 0.02);
  vec3 world = uCamPos.xyz + vRel;
  Surface s;
  s.albedo = alb.rgb; s.rough = 0.06; s.metal = 0.0; s.ao = 1.0; s.sss = 0.0; s.emis = 0.0;
  s.N = N; s.rel = vRel; s.viewDepth = dist; s.frag = gl_FragCoord.xy;
  vec3 envF;
  vec3 lit = shadeSurface(s, false, envF);
  float F = 0.04 + 0.96 * pow(1.0 - NoV, 5.0);
  vec3 R = reflect(-V, N);
  float sky = lightAt(world + N * 0.5).a;
  vec3 refl = skyRadiance(R) * (0.2 + 0.8 * sky * sky);
  float a = clamp(alb.a, 0.0, 1.0);
  vec3 tint = alb.rgb * vec3(0.85, 0.95, 1.0);
  vec3 col = lit * a + tint * 0.05 + refl * F;
  col = applyFog(col, vRel);
  float alpha = clamp(a + F * 0.7, 0.0, 1.0);
  oColor = vec4(col * (alpha > 0.001 ? 1.0 : 0.0) * min(1.0, 1.0), alpha);
  oColor.rgb *= min(alpha / max(a + F * 0.7, 1e-3), 1.0);
}`;
