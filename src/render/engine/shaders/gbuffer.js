// Geometry pass: writes albedo + AO, world-space normal and PBR material into the G-buffer.
// Handles wind, parallax occlusion mapping, normal mapping, lava flow and snow accumulation.

export const GBUFFER_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in float aLayer;
layout(location = 3) in float aLight;
layout(location = 4) in float aMeta;
uniform vec3 uOffset;      // chunk origin relative to the camera
uniform vec3 uChunkWorld;  // chunk origin in world space (for wind)
out vec3 vRel;
out vec2 vUV;
flat out float vLayer;
out float vAO;
flat out int vFace;
void main() {
  int face = int(aMeta + 0.5) & 7;
  vec3 p = aPos;
#ifdef WIND
  if (abs(aLayer - LAYER_LEAVES) < 0.5) p += windOffset(aPos + uChunkWorld, 0.045);
#endif
  vec3 rel = p + uOffset;
  gl_Position = uViewProj * vec4(rel, 1.0);
  vRel = rel;
  vUV = aUV;
  vLayer = aLayer;
  vFace = face;
  vAO = clamp(aLight / FACE_SHADE_TABLE[face], 0.0, 1.0);
}`;

export const GBUFFER_FS = `#version 300 es
in vec3 vRel;
in vec2 vUV;
flat in float vLayer;
in float vAO;
flat in int vFace;
uniform sampler2DArray uAlbedoA;
uniform sampler2DArray uNormalA;
uniform sampler2DArray uPbrA;
uniform usampler2D uHeight;   // per-column sky blockers of the light volume window
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oMat;

vec3 snapAxis(vec3 v) {
  vec3 a = abs(v);
  if (a.x >= a.y && a.x >= a.z) return vec3(sign(v.x), 0.0, 0.0);
  if (a.y >= a.z) return vec3(0.0, sign(v.y), 0.0);
  return vec3(0.0, 0.0, sign(v.z));
}

float skyOpen(vec3 world) {
  ivec2 w = ivec2(floor(world.xz));
  int vx = int(uVol.w);
  ivec2 o = ivec2(int(uVol.x), int(uVol.z));
  ivec2 l = w - o;
  if (l.x < 0 || l.y < 0 || l.x >= vx || l.y >= vx) return 1.0;
  ivec2 t = ivec2(((w.x % vx) + vx) % vx, ((w.y % vx) + vx) % vx);
  uvec4 h = texelFetch(uHeight, t, 0);
  return world.y + 0.5 >= float(h.g) ? 1.0 : 0.0;
}

void main() {
  vec3 N = FACE_NORMALS[vFace];
  vec3 V = -normalize(vRel);
  vec2 dx = dFdx(vUV);
  vec2 dy = dFdy(vUV);
  vec3 dp1 = dFdx(vRel);
  vec3 dp2 = dFdy(vRel);
  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = snapAxis(dp2perp * dx.x + dp1perp * dy.x);
  vec3 B = snapAxis(dp2perp * dx.y + dp1perp * dy.y);

  vec2 uv = vUV;
  float dist = length(vRel);
  bool lava = abs(vLayer - LAYER_LAVA) < 0.5;
  if (lava) {
    float t = uCamPos.w;
    uv.y += t * 0.025;
    uv.x += sin(uv.y * 6.2831 + t * 0.7) * 0.015 + t * 0.006;
    uv = fract(uv);
  }

#ifdef POM
  if (!lava) {
    float fade = 1.0 - smoothstep(5.0, 18.0, dist);
    if (fade > 0.01 && uFeat.x > 0.5) {
      vec3 vts = vec3(dot(V, T), dot(V, B), max(dot(V, N), 0.2));
      float scale = 0.085 * fade;
      vec2 duv = -vts.xy / vts.z * scale / float(POM);
      vec2 puv = uv;
      float cur = 0.0;
      float step1 = 1.0 / float(POM);
      float h = textureGrad(uNormalA, vec3(puv, vLayer), dx, dy).b;
      float prevH = h;
      vec2 prevUV = puv;
      for (int i = 0; i < POM; i++) {
        if (cur >= 1.0 - h) break;
        prevUV = puv; prevH = h;
        puv += duv;
        h = textureGrad(uNormalA, vec3(clamp(puv, 0.001, 0.999), vLayer), dx, dy).b;
        cur += step1;
      }
      float a = (1.0 - prevH) - (cur - step1);
      float b = (1.0 - h) - cur;
      float w = clamp(a / (a - b + 1e-5), 0.0, 1.0);
      uv = clamp(mix(prevUV, puv, w), 0.001, 0.999);
    }
  }
#endif

  vec4 alb = textureGrad(uAlbedoA, vec3(uv, vLayer), dx, dy);
  if (alb.a < 0.5) discard;
  vec4 nh = textureGrad(uNormalA, vec3(uv, vLayer), dx, dy);
  vec4 pbr = textureGrad(uPbrA, vec3(uv, vLayer), dx, dy);

  vec3 Nw = N;
  if (uFeat.y > 0.5) {
    vec2 nxy = (nh.rg * 2.0 - 1.0) * 1.15;
    float nz = sqrt(max(0.0, 1.0 - dot(nxy, nxy)));
    Nw = normalize(T * nxy.x + B * nxy.y + N * nz);
  }

  vec3 albedo = alb.rgb;
  float rough = pbr.r;
  float metal = pbr.g;
  float emis = pbr.b;

  // Snow settles on upward-facing surfaces that can see the sky, patchily and texel by texel.
  float snowCover = uWeather.w;
  vec3 world = uCamPos.xyz + vRel;
  if (snowCover > 0.01 && N.y > 0.5 && world.y > uWater.x + 0.2 && emis < 0.05) {
    float tn = hash12(floor(uv * 32.0) + vLayer * 7.13 + floor(world.xz) * 3.7);
    float open = skyOpen(world - N * 0.05);
    float s = open * smoothstep(tn - 0.08, tn + 0.08, snowCover * 1.15);
    vec3 snowCol = vec3(0.86, 0.9, 0.97) * (0.93 + 0.07 * hash12(floor(uv * 32.0)));
    albedo = mix(albedo, snowCol, s);
    rough = mix(rough, 0.55, s);
    metal = mix(metal, 0.0, s);
  }

  oAlbedo = vec4(albedo, clamp(vAO * nh.a, 0.0, 1.0));
  oNormal = vec4(Nw * 0.5 + 0.5, 1.0);
  oMat = vec4(rough, metal, emis, pbr.a);
}`;

export const SHADOW_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in float aLayer;
uniform mat4 uLightVP;
uniform vec3 uOffset;
uniform vec3 uChunkWorld;
out vec2 vUV;
flat out float vLayer;
void main() {
  vec3 p = aPos;
#ifdef WIND
  if (abs(aLayer - LAYER_LEAVES) < 0.5) p += windOffset(aPos + uChunkWorld, 0.045);
#endif
  gl_Position = uLightVP * vec4(p + uOffset, 1.0);
  vUV = aUV;
  vLayer = aLayer;
}`;

export const SHADOW_FS = `#version 300 es
in vec2 vUV;
flat in float vLayer;
uniform sampler2DArray uAlbedoA;
void main() {
  if (abs(vLayer - LAYER_LEAVES) < 0.5 && textureLod(uAlbedoA, vec3(vUV, vLayer), 0.0).a < 0.5) discard;
}`;

// Coloured transparent shadow casters (glass): writes the tint where light passes through.
export const TSHADOW_VS = SHADOW_VS;
export const TSHADOW_FS = `#version 300 es
in vec2 vUV;
flat in float vLayer;
uniform sampler2DArray uAlbedoA;
layout(location = 0) out vec4 oTint;
void main() {
  vec4 c = textureLod(uAlbedoA, vec3(vUV, vLayer), 0.0);
  float a = clamp(c.a * 1.6, 0.0, 1.0);
  // light that passes through is filtered by the glass colour; frame pixels block most of it
  oTint = vec4(mix(vec3(1.0), c.rgb * vec3(0.78, 0.92, 1.0), a), 1.0);
}`;

// Depth in view space + normal-independent copy of the opaque depth (R32F), used by every screen-space pass.
export const LINEARIZE_FS = `#version 300 es
in vec2 vUV;
uniform sampler2D uDepth;
out float oLin;
void main() {
  float d = texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r;
  oLin = d >= 1.0 ? 1e5 : linearizeDepth(d);
}`;
