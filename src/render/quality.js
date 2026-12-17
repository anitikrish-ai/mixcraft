// Shader-engine settings: three presets plus an independent option for every feature.
// The SCHEMA drives both the settings UI and validation, so a control can never exist without a rendering effect behind it.

export const PRESET_NAMES = ['Low', 'High', 'Ultra', '120 FPS'];

// type: 'choice' (labels) | 'range' ([min, max, step]) | 'toggle'
export const SCHEMA = [
  { group: 'Lighting', items: [
    { key: 'gi', label: 'Global illumination', type: 'choice', labels: ['Off (sun + block light only)', 'Voxel bounce light', 'Multi-bounce + coloured'] },
    { key: 'giRange', label: 'Light volume range', type: 'choice', labels: ['64 blocks', '96 blocks', '128 blocks'] },
    { key: 'giSpeed', label: 'Light update speed', type: 'range', range: [1, 4, 1] },
    { key: 'ssao', label: 'Ambient occlusion (SSAO)', type: 'choice', labels: ['Off', 'Low (8 taps)', 'High (16 taps)'] },
    { key: 'directionalAmbient', label: 'Directional ambient light', type: 'toggle' },
  ] },
  { group: 'Shadows', items: [
    { key: 'shadows', label: 'Shadow quality', type: 'choice', labels: ['Off', 'Low (1024, 2 cascades)', 'High (2048, 3 cascades)', 'Ultra (2048, 4 cascades)'] },
    { key: 'shadowSoft', label: 'Shadow softness', type: 'choice', labels: ['Hard (hardware PCF)', 'Soft PCF', 'Contact-hardening (PCSS)'] },
    { key: 'shadowDistance', label: 'Shadow distance', type: 'range', range: [48, 256, 16] },
    { key: 'contactShadows', label: 'Contact shadows', type: 'toggle' },
    { key: 'coloredShadows', label: 'Coloured glass shadows', type: 'toggle' },
  ] },
  { group: 'Materials', items: [
    { key: 'pom', label: 'Parallax occlusion', type: 'choice', labels: ['Off', 'Medium (8 steps)', 'High (16 steps)'] },
    { key: 'normalMaps', label: 'Normal maps', type: 'toggle' },
    { key: 'anisotropy', label: 'Anisotropic filtering', type: 'choice', labels: ['Off', '4x', '8x', '16x'] },
  ] },
  { group: 'Reflections', items: [
    { key: 'reflections', label: 'Reflection quality', type: 'choice', labels: ['Sky only', 'Screen space', 'Screen space + voxel trace'] },
    { key: 'reflectionRes', label: 'Reflection resolution', type: 'choice', labels: ['Half', 'Full'] },
  ] },
  { group: 'Water', items: [
    { key: 'water', label: 'Water quality', type: 'choice', labels: ['Simple', 'Waves + refraction + reflection', 'Plus caustics, foam, ripples'] },
  ] },
  { group: 'Atmosphere', items: [
    { key: 'clouds', label: 'Clouds', type: 'choice', labels: ['Off', 'Fast', 'Volumetric', 'Volumetric (high)'] },
    { key: 'fogDensity', label: 'Fog density', type: 'range', range: [0, 3, 0.1] },
    { key: 'volumetric', label: 'Volumetric lighting', type: 'choice', labels: ['Off', 'Low', 'Medium', 'High'] },
    { key: 'aurora', label: 'Aurora', type: 'toggle' },
  ] },
  { group: 'Image', items: [
    { key: 'aa', label: 'Anti-aliasing', type: 'choice', labels: ['Off', 'FXAA', 'Temporal (TAA)'] },
    { key: 'bloom', label: 'Bloom', type: 'range', range: [0, 1, 0.05] },
    { key: 'lensFlare', label: 'Lens flare', type: 'toggle' },
    { key: 'sharpen', label: 'Sharpening', type: 'range', range: [0, 1, 0.05] },
    { key: 'autoExposure', label: 'Auto exposure', type: 'toggle' },
    { key: 'exposure', label: 'Exposure (EV)', type: 'range', range: [-3, 3, 0.1] },
    { key: 'brightness', label: 'Brightness', type: 'range', range: [0.5, 1.5, 0.05] },
    { key: 'contrast', label: 'Contrast', type: 'range', range: [0.7, 1.4, 0.05] },
    { key: 'saturation', label: 'Saturation', type: 'range', range: [0.5, 1.5, 0.05] },
    { key: 'renderScale', label: 'Render resolution', type: 'range', range: [0.5, 1.5, 0.05] },
    { key: 'adaptiveRes', label: 'Adaptive resolution', type: 'toggle' },
  ] },
  { group: 'World', items: [
    { key: 'wind', label: 'Wind strength', type: 'range', range: [0, 2, 0.1] },
    { key: 'weather', label: 'Weather', type: 'choice', labels: ['Automatic', 'Clear', 'Cloudy', 'Rain', 'Storm', 'Snow'] },
    { key: 'timeLock', label: 'Freeze time of day', type: 'toggle' },
    { key: 'timeOfDay', label: 'Time of day (hours)', type: 'range', range: [0, 24, 0.25] },
    { key: 'dayLength', label: 'Day length (minutes)', type: 'range', range: [1, 60, 1] },
  ] },
];

const COMMON = {
  normalMaps: 1, directionalAmbient: 1, autoExposure: 1, exposure: 0, brightness: 1, contrast: 1, saturation: 1,
  fogDensity: 1, aurora: 1, wind: 1, weather: 0, timeLock: 0, timeOfDay: 9, dayLength: 20, adaptiveRes: 0,
};

export const PRESETS = [
  { // LOW: optimised shadows, simplified lighting, reduced volumetrics, cheap reflections, light post
    ...COMMON,
    gi: 0, giRange: 0, giSpeed: 1, ssao: 0, shadows: 1, shadowSoft: 0, shadowDistance: 64, contactShadows: 0, coloredShadows: 0,
    pom: 0, anisotropy: 1, reflections: 0, reflectionRes: 0, water: 0, clouds: 1, volumetric: 0,
    aa: 1, bloom: 0.3, lensFlare: 0, sharpen: 0, renderScale: 0.85, adaptiveRes: 1,
  },
  { // HIGH: enhanced shadows, GI, better reflections, volumetric atmosphere, improved water, TAA
    ...COMMON,
    gi: 1, giRange: 1, giSpeed: 2, ssao: 1, shadows: 2, shadowSoft: 1, shadowDistance: 128, contactShadows: 1, coloredShadows: 1,
    pom: 1, anisotropy: 2, reflections: 1, reflectionRes: 0, water: 1, clouds: 2, volumetric: 2,
    aa: 2, bloom: 0.4, lensFlare: 1, sharpen: 0.25, renderScale: 1,
  },
  { // ULTRA: maximum visual fidelity engineered with temporal half-res SSR & 120 FPS adaptive floor
    ...COMMON,
    gi: 2, giRange: 2, giSpeed: 3, ssao: 2, shadows: 3, shadowSoft: 2, shadowDistance: 192, contactShadows: 1, coloredShadows: 1,
    pom: 2, anisotropy: 3, reflections: 2, reflectionRes: 0, water: 2, clouds: 3, volumetric: 3,
    aa: 2, bloom: 0.45, lensFlare: 1, sharpen: 0.3, renderScale: 1, adaptiveRes: 1,
  },
  { // 120 FPS: crisp Vanilla PBR visuals tuned for high-refresh 120+ FPS stability
    ...COMMON,
    gi: 0, giRange: 0, giSpeed: 1, ssao: 0, shadows: 1, shadowSoft: 0, shadowDistance: 64, contactShadows: 0, coloredShadows: 0,
    pom: 0, anisotropy: 1, reflections: 0, reflectionRes: 0, water: 0, clouds: 1, volumetric: 0,
    aa: 1, bloom: 0.25, lensFlare: 0, sharpen: 0.15, renderScale: 0.85, adaptiveRes: 1,
  },
];

const ITEMS = SCHEMA.flatMap((g) => g.items);

export function itemRange(item) {
  if (item.type === 'choice') return [0, item.labels.length - 1, 1];
  if (item.type === 'toggle') return [0, 1, 1];
  return item.range;
}

/** Returns a complete, clamped settings object (unknown keys dropped, missing keys taken from `base`). */
export function sanitize(input, base = PRESETS[1]) {
  const out = {};
  for (const it of ITEMS) {
    const [lo, hi, step] = itemRange(it);
    let v = input && Number.isFinite(Number(input[it.key])) ? Number(input[it.key]) : base[it.key];
    v = Math.min(hi, Math.max(lo, v));
    if (step >= 1) v = Math.round(v);
    out[it.key] = v;
  }
  return out;
}

/** Finds which preset a settings object equals, or -1 when customised. */
export function matchPreset(s) {
  for (let i = 0; i < PRESETS.length; i++) {
    if (ITEMS.every((it) => Math.abs(PRESETS[i][it.key] - s[it.key]) < 1e-6 || ['weather', 'timeLock', 'timeOfDay', 'dayLength', 'exposure', 'brightness', 'contrast', 'saturation', 'wind', 'fogDensity', 'renderScale'].includes(it.key))) return i;
  }
  return -1;
}

/** Derives the low-level engine configuration (resolutions, step counts, shader defines) from user settings. */
export function resolve(s) {
  const shadowRes = [0, 1024, 2048, 2048][s.shadows];
  const cascades = [0, 2, 3, 4][s.shadows];
  return {
    shadowRes,
    cascades,
    shadowDistance: s.shadowDistance,
    pcfTaps: [1, 6, 10][s.shadowSoft],
    pcssTaps: [0, 0, 12][s.shadowSoft],
    volSize: [64, 96, 128][s.giRange],
    gi: s.gi,
    passesPerFrame: s.giSpeed * 2,
    ssaoTaps: [0, 8, 12][s.ssao],
    pomSteps: [0, 8, 10][s.pom],
    anisotropy: [1, 4, 8, 16][s.anisotropy],
    reflectionScale: s.reflectionRes ? 1 : 0.5,
    cloudSteps: [0, 12, 20, 28][s.clouds],
    cloudLightSteps: [0, 3, 4, 5][s.clouds],
    volSteps: [0, 8, 14, 20][s.volumetric],
    taa: s.aa === 2,
    fxaa: s.aa === 1,
  };
}
