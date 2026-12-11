# Test Scene

Run `npm run test:render:smoke` for the compact [render fixture](quick.aml). The extended
fixture adds a tiled wall, galvanized duct and vent, rusted pipe, wooden bench, and floor
drain for receiver-specific material, lighting, and foliage tests. The [mesh geometry variant](items/README.md)
reuses the extended geometry and material definitions where applicable.

| File | Purpose |
| --- | --- |
| `quick.aml` | Small default render fixture for the smoke runs. |
| `lighting-budget.aml` | Doorway, roofed room and repeated hardware for matched-density lightmap and probe comparisons. |
| `lighting-trees.aml` | Two identical trees, one under cover and one in the open, with neutral bounce receivers. |
| `tree-growth.aml` | Street tree placed by its catalog key and by the photographic theme role. |
| `painterly-planting.aml` | Painterly foliage starters at planting scale with raised beds, paving and a wall for shadow and silhouette review. |
| `geometry.mjs` | Mesh helpers (boxes, bars, tubes, ducts, tori) and a GLB writer. |
| `model.mjs` | The scene: 11 meshes, one per material receiver, in meters with Z up, and the bolts: one instanced batch of a twelfth mesh, the bolt template. |
| `build.mjs` | Writes `generated/test-scene/extended/test-scene.glb` and `test-scene.studio.json`, a Studio project. |
| `materials/` | Recipes for the painted slab, lawn, grass, bark, and canopy. |
| `../../browser/material-test-scene-browser.mjs` | Opens the extended project in Studio and times it. |

## Materials

Seven of the eight materials are parameter sets of shipped recipes. Wear, broken edges and
standing water are left to the materials rather than modeled:

- `@standard/concrete/weathered.material.ts` on the walls and, with `ground`, the slab.
- `@standard/metal/rusted-steel.material.ts` for the galvanized duct, the rusted pipe, the flat steel brackets and
  drain, and the dark openings: four parameter sets of one recipe.
- `tiled-courtyard` for the wall and floor tile.

## Concrete runoff

Set `WEATHERING` to `roof-overhang`, `pipe-leak`, or `damp-joint` for heavy
streaks below a roof edge, a wet plume below the pipe penetration, or olive-gray
seepage with mineral deposits. The material measures down from the wall top.
`sourceDrop` moves the source down in meters. For a separate horizontal Studio
swatch, enable `flatSwatch` and match `swatchWidth` to its domain width.

```powershell
$env:WEATHERING = "pipe-leak"
node tests/studio/test-scene/build.mjs 512 128
$env:SCREENSHOT = "generated/test-scene/extended/pipe-leak/preview.png"
npm run test:scene:extended
```

Open the generated `test-scene.studio.json` for the preset in the StudioSpec geometry editor.

## Clerestory daylight

Set `DAYLIGHT=1` to raise the bench wall and add a recessed steel clerestory with
three open lights and a concrete soffit. The window has real jambs, a sill and a
lintel, so the shallow sun can light the floor through the openings and cast
shadows from the frame. The profile lowers ambient fill to make the light and
shade easier to compare across concrete, tile, wood and metal.

```powershell
$env:DAYLIGHT = "1"
node tests/studio/test-scene/build.mjs 256 128
$env:SCREENSHOT = "generated/test-scene/extended/daylight/preview.png"
npm run test:scene:extended
```

Open `generated/test-scene/extended/daylight/test-scene.studio.json` in the StudioSpec geometry editor.
The Studio preview shows direct sun, shadows and ambient fill. A bounced-light
comparison would use WorldSpec's separate probe-bake and playback path.

## Painted slab

`buildProject(resolution, density, { painted: true })`, `PAINTED=1` for `build.mjs` or for the browser
benchmark, gives the slab `materials/painted-ground.material.ts` instead of concrete: a painted ground
(roadmap stage 5) whose shade boundary follows the sun of the lighting record, with the room's cast
shadows folded in. The browser benchmark then moves the sun and checks that the boundary moves with no
rebuild and no bake (it adds `gpuprobe` and `ao=off` to the page's query).

## Lawn and painted grass

The grass test uses `buildProject(resolution, density, { grass: true })`, or `GRASS=1` for `build.mjs`.
It adds an L of gently rolling lawn around the room's open
sides (mesh `lawn`, last in the model, 3 cm below the slab's top at the slab and rolling by up to 25 cm a meter away)
and the meadow grown on it. Both come from one TreeSpec document, `generated/verification/treespec/test-scene-lawn.json`
(`cargo test --release -p superspec-engine --test treespec_batches -- --ignored write_washroom_lawn`; `LAWN` names
another), so the grass stands on the ground it was grown on. The lawn is painted (`materials/painted-lawn.material.ts`);
the grass is 12 instanced batches (4 clump variants at 3 levels of detail) whose foliage look names
`materials/painted-grass.material.ts`, a material assigned to no mesh, which the grass shader families evaluate at each
blade's root. Without `grass` the model and project are byte for byte what they were. `tests/browser/grass-test-scene-browser.mjs`
measures and pictures it: on an RTX 5060 Ti at 256 px without ambient occlusion (2026-11-16) the grass added 0.26 to
0.32 ms (painted) and 0.48 ms (lit) of GPU time to a frame seen from close by, 8 draw calls, and a sun move cost 0.06 ms of GPU
time for its boundary field with nothing scattered again (details in docs/plans/tree-item-roadmap.md, phase 4).

## Shrub and tree

`buildProject(resolution, density, { trees: true })`, or `TREES=1` for `build.mjs`, adds two plants standing on the lawn
(and with them the lawn and its grass): the TreeSpec shrub fixture and its broadleaf fixture at 0.6 of its size, from
`generated/verification/treespec/test-scene-trees.json` (`write_washroom_trees` beside `write_washroom_lawn`;
`TREES_DOCUMENT` names another). They change no mesh of the model: each plant is 9 instanced batches of the plant
families (bark, leaves and canopy hull per level of detail, one shadow proxy), whose bark names
`materials/painted-bark.material.ts` and whose leaves and hulls name `materials/painted-canopy.material.ts`, materials
assigned to no mesh. Without `trees` the model and project are byte for byte what they were (and the model with trees is
the model with grass). `tests/browser/tree-test-scene-browser.mjs` measures and pictures both profiles under
`generated/verification/trees/` (numbers in docs/plans/tree-item-roadmap.md, phase 5).

## Instanced batch

Every bolt of the scene (the pipe's two flanges, the bracket anchors, the vent's screws: 32) is an instance of one
mesh, `bolt`, listed in the project's `batches` (see `superspec_model::batches::of_project`). The template is an
ordinary mesh with the flat steel material, standing 5 m below the slab where it touches and shades nothing; the
project bakes its material once, there, and the delivered scene holds the batch in its place: one mesh, one material,
32 placements with a tint and an `instance` value each. `buildProject(resolution, density, { batches: false })`, or
`BATCHES=0` for the browser benchmark, builds the scene without them, as it was before.

On an RTX 5060 Ti at 256 px (2026-11-16, three runs each): the batch adds one draw call per pass (27 to 29 with
ambient occlusion, 11 to 12 without), 2,112 triangles per pass and nothing measurable to the frame's GPU time with
ambient occlusion (fastest frames 0.86 to 0.88 ms either way; run medians 0.87 to 2.0 ms without the batch and 0.87 to
1.33 ms with it); without ambient occlusion the median went from 0.34 to 0.42 ms in one run each. `?batchstress=10000` (tests only) draws the batch
with 10,000 instances on a lattice through the room: 2.2 ms of GPU time a frame with ambient occlusion (1.3 million
triangles in two passes), 1.5 ms without, still 29 and 12 draw calls.

## Running it

```bash
node tests/studio/test-scene/build.mjs 512 128
```

writes the project at 512 px with 128 texels per meter (0 for no density). Build it natively with
`superspec-studio glb generated/test-scene/extended/test-scene.studio.json > test-scene.glb`, or open
`test-scene.studio.json` in the StudioSpec geometry editor with **Open project**.

```bash
npm run test:scene:extended
```

runs the browser benchmark against `generated/rust-editor` (build the Wasm module and
`npm run build:viewer` first). `RESOLUTION` sets the texture size and `SCREENSHOT` saves the
loaded viewport. Use this extended scene when a test needs its additional receivers or effects.
Headless Chromium renders on
SwiftShader unless `BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"` selects the GPU
(the test prints the WebGL renderer in its frame-time line). On an RTX 5060 Ti at 512 px:
first preview and loaded about 4.4 s, 33 ms per frame.

## Measurements

One development machine (12 threads), release builds, headless Chromium for the browser rows.
"First preview" is the 64 px draft; "loaded" is the full-size build ready in the viewport.
Treat these as a record of what changed, not as a specification.

| Step | Native 512 px | Browser first preview | Browser loaded |
| --- | --- | --- | --- |
| Start | failed: feature queries exceeded the sample budget | n/a | n/a |
| Feature queries search a grid | 19.6 s | never (bakes evicted each other) | never |
| Material variants share decoded images | 19.0 s | 13.1 s | 13.9 s |
| Texel density of 128 per meter | 11.0 s | 8.8 s | 9.5 s |
| Repeated samples copied, small faces sampled at density | 9.7 s | 7.9 s | 8.6 s |
| One build reports every bake; opening shows the draft first | 9.7 s | 2.5 s | 8.7 s |

Native builds use one thread at the preview profile; the browser spreads bakes over up to six
helper workers. The table was measured with 17 meshes, before the modeled pebbles and puddle were
removed. Native peak memory at 512 px fell from 220 MB to 119 MB. The two concrete
materials account for about three quarters of the remaining bake time.
