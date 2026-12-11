# Test Scene mesh geometry variant

The extended [Test Scene](../README.md) also builds from geometry definitions to exercise
part geometry, attachment rules, decals, and slot bindings.

| File | Purpose |
| --- | --- |
| `items.mjs` | Seven definitions (slab, tall wall, low wall, duct, pipe, bench, drain) and where each stands. |
| `build.mjs` | Writes `generated/test-scene/items/test-scene-items.studio.json`, the definitions and the decal images. |
| `../../../browser/item-test-scene-browser.mjs` | Opens the project in Studio and runs mesh geometry acceptance checks. |
| `../../../item-scene-parity.mjs` | Compares native and Wasm output from an item scene byte for byte. |

```bash
node tests/studio/test-scene/items/build.mjs 512 128
npm run test:items:browser
```

The materials reuse the extended fixture's parameter sets and add `glass` for the window.
With `weathering` (the default) the walls, duct and pipe use copies of the shipped
concrete and steel recipes to which the build script adds layers that follow named
features (`base`, `sill`, `joint`); `WEATHERING=0` uses the shipped recipes as they are.
The brackets and vent reuse the extended fixture's bolt batch. The pipe item builds its own flange bolts.

## Mesh geometry coverage

- The tall wall has a framed, glazed window with a sill; the low wall an arched recess.
- A notice on the tile, a stencilled number under the window and a label on the pipe.
- The pipe bends with a 0.1 m radius (0.2 m in the GLB), its flanges carry six modeled
  bolts each (eight instanced ones in the GLB) and its couplings stand 18 mm proud.
- The duct's wall brackets are the route's `bracket` fittings; the bench's are three
  boxes each. The drain's rim is a flat ring, not a torus.
- 115 receivers (one per part and face group) instead of 12, each with its own atlas.
