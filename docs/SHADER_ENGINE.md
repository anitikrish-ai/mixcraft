# Mixcraft Shader Engine

Original WebGL2 renderer (no third-party shader code; `rethinking-voxels` was not in the upload, so nothing was read or copied from it).
Pause menu → **Shaders: On** → **Shader settings…** (Low / High / Ultra + every feature individually; saved in localStorage).
**Shaders: Off** = original lightweight renderer (also automatic fallback).

## Build / run
- `node tools/build.js` → `dist/mixcraft.html` (single file). Or serve the folder and open `index.html`.
- Tests: `node --test tests/stage1.test.js tests/stage2.test.js tests/stage3.test.js tests/stage4.test.js`
- GPU test (real WebGL2 via SwiftShader): `cd tools/gpu-test && npm i && node shot.mjs out.png <preset 0-2> <hour> <weather 0-5> <frames>`

## Modules (src/render)
| Module | File |
|---|---|
| Facade / context / meshes / fallback | renderer.js, legacy.js |
| Graphics abstraction | gfx.js (programs + define permutations, std140 UBO, targets) |
| Settings, presets | quality.js, ../ui/shaderpanel.js |
| Environment (time, moon phases, weather) | engine/env.js |
| Frame graph | engine/engine.js |
| Cascaded shadows | engine/shadows.js |
| Voxel light + GI | engine/lightvol.js |
| Shader library | engine/shaders/{gbuffer,lightcore,atmosphere,screen,water,post}.js |
| Materials | world/textures.js (32px albedo+normal+height+rough/metal/emission/cavity) |

## Pipeline
shadow cascades (+glass tint) → G-buffer (POM, normals, wind, snow) → linear depth → SSAO → GPU voxel light flood-fill + bounce → sky LUTs + SH probe → deferred PBR lighting → sky (sun, moon phases, stars, aurora) → volumetric clouds → velocity → SSR (+voxel DDA fallback) → volumetric light → composite (height/distance fog, underwater) → water + glass → rain/snow particles → TAA → auto exposure → bloom → tonemap/grade/flare/sharpen/dither → FXAA.

## Implemented and verified (compiled + rendered in WebGL2)
Textures (32px, PBR maps, anisotropic filtering, pixel-art preserved) · cascaded soft shadows (PCF/PCSS, texel-snapped, cached cascades, coloured glass shadows, leaf wind shadows) · voxel block light (coloured) + sky light + multi-bounce GI · SSAO · contact shadows · caustics · SSR + voxel reflections · water (waves, refraction, absorption, Fresnel, foam, rain ripples, underwater, Snell window) · connected glass · atmosphere (Rayleigh/Mie/ozone) · volumetric clouds + cloud shadows · god rays + volumetric block light · day/night, moon phases, weather, lightning, wetness, snow cover, rain/snow · TAA, FXAA, bloom, lens flare, auto exposure, grading, dither, sharpen · adaptive resolution · quality presets.

## Known limits (honest)
- No compute shaders in WebGL2: light propagation is fragment-pass flood fill; SSR is linear-march + binary refine (no Hi-Z pyramid).
- Reference archive absent from upload; design is from known public techniques.
- No grass/plant geometry exists in the game, so wind moves leaves (and shadows); water/lava animate. No Nether/End, so no dimension-specific sky.
- Glass is alpha-blended (tint/Fresnel/reflection, no distortion); glass directly behind water draws over it.
- Aurora only on some clear nights. Rain turns to snow above y≈60 (no biomes).
- Ultra tested for compilation/execution in software GL only; performance numbers need a real GPU.
- Requires `EXT_color_buffer_float` and ≥16 texture units; otherwise falls back to the basic renderer and says so in the settings screen.
