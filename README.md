# MIXCRAFT

A **Minecraft Java Edition inspired** voxel sandbox that runs in your browser. Plain JavaScript (ES modules) + WebGL2, **no dependencies and no build step needed to develop**. It plays on desktop (keyboard and mouse) and on phones (touch controls).

> **Status: Stage 3 of 10.** World generation, movement, block breaking and placing, inventory, crafting, tools and optional shaders work. Mobs, furnaces, save/load and multiplayer are still on the roadmap.
>
> **This is a simplified, Java-inspired simulation, not the real game.** It has 23 blocks and 17 items, not the full Java registry (1,311 blocks, 1,685 items). Mixcraft is an independent project and is not affiliated with or endorsed by Mojang or Microsoft. All textures are generated in code and no Minecraft assets are used.

## Screenshots

All screenshots below were captured from the game itself (1280x720 desktop, 844x390 phone).

| | |
|---|---|
| ![Title screen](docs/screenshots/01-title.png) | ![Forest gameplay](docs/screenshots/02-gameplay-forest.png) |
| **Title screen** over a live fly-over of the generated world | **Exploring** a forest biome with the creative hotbar |

### Shaders: off vs on

| Shaders off | Shaders on (bloom, tone curve, vignette) |
|---|---|
| ![Shaders off](docs/screenshots/03-shaders-off.png) | ![Shaders on](docs/screenshots/04-shaders-on.png) |

### Building, mining and crafting

| | |
|---|---|
| ![A house built from blocks](docs/screenshots/05-build-house.png) | ![Mining a block](docs/screenshots/06-mining.png) |
| **Building** a house from planks, cobblestone, glass, bricks and Lumen Blocks | **Mining** in Survival: block outline and break-progress bar |
| ![Crafting table](docs/screenshots/07-crafting-table.png) | ![Pause menu](docs/screenshots/08-pause-menu.png) |
| **Crafting** a wooden pickaxe on the 3x3 crafting table grid | **Pause menu** with settings, Shaders, Bloom, Fullscreen and Survival/Creative |

### Phone layout

![Mobile touch controls](docs/screenshots/09-mobile-touch.png)

Touch layout: floating joystick on the left, look by dragging on the right, plus JUMP, SNEAK, BREAK, PLACE, INV and pause buttons and a tappable hotbar.

## Play

- **Quickest:** open `dist/mixcraft.html` in a browser. It is one self-contained file and needs no server.
- **Dev server:** `node server/server.js`, then open http://localhost:8080
- **GitHub Pages:** the repo root `index.html` works as-is over HTTPS (ES modules do not load from `file://`, so use Pages or the dev server for the unbundled version).

URL options: `?seed=12345` fixed world, `?creative=1` start in Creative, `?debug=1` info overlay (also F3), `?autostart=1` skip the title screen.

## Controls

| Action | PC | Touch |
|---|---|---|
| Move | W A S D | left thumb (floating joystick, push to the edge to sprint) |
| Look | mouse (click Play to capture) | right thumb drag |
| Jump | Space | JUMP |
| Sprint | Shift | joystick edge |
| Sneak | C (does not walk off ledges) | SNEAK |
| Break (hold) | left mouse | BREAK |
| Place / open Crafting Table | right mouse | PLACE |
| Select hotbar slot | 1-9 or mouse wheel | tap the hotbar |
| Inventory / crafting | E | INV |
| Survival / Creative | pause menu | pause menu |
| Pause | Esc | II |
| Fly (debug) | F (Space up, C down) | - |

If the browser refuses pointer lock, hold a mouse button and drag to look.

## How it works

**World generation.** Terrain is a pure function of `(seed, x, z)`: layered seeded noise makes continents, hills, mountains, beaches, snow caps, ores and trees. Because nothing depends on generation order, chunks can be generated in any order and trees cross chunk borders seamlessly. The same property will let a multiplayer server and its clients agree on a world from a seed plus a list of edits.

**Chunks and meshing.** The world is split into 16 x 96 x 16 chunks. Only visible block faces are meshed (hidden faces are culled) and each vertex gets ambient occlusion. Chunks stream in nearest-first under a per-frame time budget and far chunks are unloaded, which keeps frame times steady on phones.

**Rendering.** WebGL2 with one texture array for all 16x16 tiles, frustum culling, distance fog, a procedural sky, and a separate blended water pass. Rendering is camera-relative, so there is no vertex jitter far from the origin. All textures are generated procedurally in `src/world/textures.js`.

**Player.** An axis-aligned bounding box with gravity, collision, sprinting, sneaking (does not walk off edges), swimming and a debug fly mode. The player is simulated separately from the UI.

**Block interaction.** A voxel raycast (Amanatides-Woo traversal) finds the block you look at, within 4.5 blocks in Survival and 5 in Creative. Break time follows Java's formula: hardness x 1.5, or x 5 if the block needs a pickaxe you are not using, divided by the tool's speed. Blocks cannot be placed inside the player.

**Inventory, crafting and tools.** 36 slots (9 hotbar) with stacks capped at 64. Recipes are data in `src/items.js`: shaped recipes match anywhere in the grid and shapeless recipes match by contents. The inventory has a 2x2 grid and the Crafting Table a 3x3 grid. Tools use Java values for mining speed, durability (wood 59, stone 131, iron 250, diamond 1,561) and harvest tiers, so stone drops nothing without a pickaxe and diamond ore needs an iron pickaxe.

**Survival and Creative.** Survival collects drops and consumes placed blocks. Creative has an infinite palette and instant breaking.

**Shaders (optional).** The pause menu has **Shaders** and **Bloom** switches, saved in settings (off by default on phones). When on, the scene is drawn to an off-screen framebuffer, bright areas are extracted and blurred at half resolution, and a final pass adds bloom, saturation and contrast, a filmic tone curve, a warm tint and a vignette. When off, the game draws straight to the screen with no extra cost. These are original shaders written for this project.

**Touch controls.** A floating joystick, drag-to-look and large buttons map onto the same input state as the keyboard and mouse, so gameplay logic does not know which device is in use.

## Project layout

```
index.html, css/style.css   UI shell (title, loading, pause, inventory, HUD, touch controls)
docs/screenshots/           screenshots used in this README
src/config.js               tuning constants and default settings
src/util/                   seeded noise, hashing, matrix + frustum math
src/world/textures.js       procedural 16x16 pixel-art tiles (no image assets)
src/world/blocks.js         block registry + flat lookup tables
src/world/terrain.js        continents, hills, mountains, beaches, snow, ores, trees
src/world/chunk.js          16 x 96 x 16 block storage
src/world/mesher.js         face culling + ambient occlusion mesher
src/world/world.js          chunk streaming (load/mesh/unload under a time budget), block access
src/items.js                item registry, tool stats, crafting recipes and matching
src/render/renderer.js      WebGL2: texture array, sky, fog, culling, water, post-process shaders
src/player/player.js        AABB collision, gravity, sprint, sneak, swimming, fly
src/player/interact.js      raycast, break timing, drops, placing, Survival/Creative
src/player/inventory.js     slot clicking and crafting-output logic
src/input/input.js          keyboard, mouse (pointer lock) and touch
src/ui/                     HUD hotbar, block outline overlay, inventory/crafting screen
src/main.js                 game state machine and frame loop
server/server.js            static server (multiplayer server is added in Stage 8)
tools/build.js              bundles everything into dist/mixcraft.html
tests/                      48 tests (node --test)
```

## Develop

```
node --test tests/stage1.test.js tests/stage2.test.js tests/stage3.test.js   # run the tests
node tools/build.js                                                         # rebuild dist/mixcraft.html
```

Needs Node 18+ only for the dev server, tests and bundler. The game itself needs just a browser with WebGL2.

## Roadmap

1. World, terrain, player movement (done)
2. Block breaking and placing (done)
3. Inventory and hotbar (done)
4. Crafting and tools (done; furnaces and smelting still to do, so iron tools cannot be made yet)
5. Survival health/hunger and Creative flight
6. Animals, mobs, caves, ores
7. Save and load
8. Multiplayer (Node WebSocket server, room codes)
9. Mobile optimization and custom touch layout
10. Polish, sound, bug fixing

## Known limits

Simulated simplifications: 23 blocks only; no furnace yet; items left in the crafting grid are lost if the inventory is full when you close the screen; no mobs, health or day/night cycle yet.
