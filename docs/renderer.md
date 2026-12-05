### Working with the renderer

The renderer lives in `packages/rewild-renderer`. WGSL shader files support `#include "path"` directives processed at build time by the esbuild plugin. The `GameManager` in `src/core/GameManager.ts` orchestrates the renderer, physics, and input.

### Key documents

- BVH: The Bounding Volume Hierarchy. Used to speed up culling, picking and scene queries. See [bvh.md](./bvh.md) for more
- Sky rendering: Multi-pass rendering of sky, atmosphere and weather. Please read [sky-rendering.md](./sky-rendering.md)
- Weather system: Dynamic weather including precipitation, lightning and overcast sky response. See [weather.md](./weather.md)
- Materials & shading: The PBR material model, colour spaces, exposure and sky-driven ambient. See [lichen.md](./milestones/lichen.md)
- Particles: `renderer.particles.burst(effect, x, y, z, scale)` throws a burst of camera-facing puffs (`ParticleSystem`, `particles.wgsl`). An effect names its texture and sets its count, life, size, spread, speed, drag, lift, colour and opacity; each texture gets a pool, and a burst takes its oldest slots. A particle's motion is worked out from its age, so nothing is simulated. With the camera above the water, particles under the sea draw before the refraction capture, so the water refracts them, and add their depth, weighed by their opacity, to a second target; the capture blends it into the scene's depth, so the water absorbs them by their own depth rather than the bed's and their edges stay soft. Those above the sea draw after the atmosphere composite, unfogged. An `underSea` effect, such as blood, never rises above the sea's rest level. With the camera under water all draw after the composite and fog themselves with the water. Game effects live in `src/core/effects/ParticleEffects.ts`.
- Surface foam: `terrainRenderer.surfaceFoam.splat(x, z, radius, amount)` adds foam where something breaks the water (`SurfaceFoam`, `surface-foam.wgsl`). The map covers 128 m around the camera at 0.5 m a texel, stored wrapped so it follows the camera without a copy. Foam fades to 1/e in 5 s, and the update stops once the map has stood idle long enough to be clear. The water adds it to the crest foam's coverage, so it takes the same lace and thins into it as it fades. Swimmers splat it through `SurfaceChurn` (`src/core/creatures`).
- Debugging: The perf panel (backquote), and every console command the engine registers — material channels, the PBR reference grid, IBL viewer, shadows. See [debug-commands.md](./debug-commands.md)
