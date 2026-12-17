// Global tuning constants. Data only, no logic.

export const CHUNK_SIZE = 16;
export const WORLD_HEIGHT = 96;
export const SEA_LEVEL = 28;
export const CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT;

export const DEFAULT_KEYBINDS = {
  forward: 'KeyW',
  backward: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  jump: 'Space',
  sprint: 'ShiftLeft',
  crouch: 'KeyC',
  inventory: 'KeyE',
  fly: 'KeyF',
  zoom: 'KeyZ',
  pickBlock: 'KeyQ',
};

export const DEFAULT_SETTINGS = {
  renderDistance: 6, // in chunks
  fov: 75,
  sensitivity: 1,
  shaders: 1, // post-processing on/off
  bloom: 1,
  targetFps: 1, // 0 = 60 FPS, 1 = 120 FPS, 2 = Uncapped
  dprCap: 1.0, // pixel ratio cap (0.5 - 2.0)
  dynamicFov: 1, // sprint kick + zoom
  viewBobbing: 1,
  showFps: 1,
  crosshairStyle: 0, // 0 = Vanilla MCB, 1 = Classic, 2 = Dot, 3 = Open Cross
  invertY: 0,
  toggleCrouch: 0,
  doubleTapSprint: 1,
  doubleTapFly: 1,
  autoJump: 0,
  touchScale: 1.0,
  leftHandedTouch: 0,
  packMode: 'mcb', // 'mcb' | 'procedural'
  woodStyle: 'oak', // 'oak' | 'spruce' | 'birch' | 'cherry'
  lumenStyle: 'glowstone', // 'glowstone' | 'sea_lantern' | 'redstone_lamp'
  stoneStyle: 'classic', // 'classic' | 'mossy_bricks'
  biomeTint: 'plains', // 'plains' | 'forest' | 'taiga' | 'savanna' | 'swamp'
};

export const SETTING_LIMITS = {
  renderDistance: [2, 16],
  fov: [50, 110],
  sensitivity: [0.2, 3],
  shaders: [0, 1],
  bloom: [0, 1],
  targetFps: [0, 2],
  dprCap: [0.5, 2.0],
  dynamicFov: [0, 1],
  viewBobbing: [0, 1],
  showFps: [0, 1],
  crosshairStyle: [0, 3],
  invertY: [0, 1],
  toggleCrouch: [0, 1],
  doubleTapSprint: [0, 1],
  doubleTapFly: [0, 1],
  autoJump: [0, 1],
  touchScale: [0.7, 1.4],
  leftHandedTouch: [0, 1],
};

export const PLAYER = {
  width: 0.6,
  height: 1.8,
  crouchHeight: 1.5,
  eyeHeight: 1.62,
  crouchEye: 1.27,
  walkSpeed: 4.5,
  sprintSpeed: 7.0,
  crouchSpeed: 1.8,
  flySpeed: 11,
  swimFactor: 0.55,
  gravity: 30,
  jumpSpeed: 8.7,
  terminalVelocity: 55,
  groundAccel: 14,
  airAccel: 3.5,
};

// Per-frame work budgets for chunk streaming (milliseconds).
export const STREAMING = {
  genBudgetMs: 5,
  meshBudgetMs: 6,
  maxMeshPerFrame: 3,
};
