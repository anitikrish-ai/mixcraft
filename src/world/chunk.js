import { CHUNK_SIZE, CHUNK_VOLUME } from '../config.js';

/** Index into Chunk.blocks for local coordinates (x, z in 0..15, y in 0..WORLD_HEIGHT-1). */
export function blockIndex(x, y, z) {
  return (y * CHUNK_SIZE + z) * CHUNK_SIZE + x;
}

/** A 16 x WORLD_HEIGHT x 16 column of blocks plus streaming/render state. */
export class Chunk {
  constructor(cx, cz) {
    this.cx = cx;
    this.cz = cz;
    this.blocks = new Uint8Array(CHUNK_VOLUME);
    this.maxY = 0; // highest non-air block, lets the mesher skip empty sky
    this.generated = false;
    this.needsMesh = true;
    this.gpu = null; // GPU buffers, owned by the renderer
  }
}
