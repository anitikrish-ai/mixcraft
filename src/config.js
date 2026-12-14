// Global tuning constants. Data only, no logic.

export const CHUNK_SIZE = 16;
export const WORLD_HEIGHT = 96;
export const SEA_LEVEL = 28;
export const CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT;

export const DEFAULT_SETTINGS = {
  renderDistance: 6, // in chunks
  fov: 75,
  sensitivity: 1,
  shaders: 1, // post-processing on/off
  bloom: 1,
};

export const SETTING_LIMITS = {
  renderDistance: [2, 12],
  fov: [50, 110],
  sensitivity: [0.2, 3],
  shaders: [0, 1],
  bloom: [0, 1],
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
