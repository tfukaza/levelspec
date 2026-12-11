# Industrial Courtyard

Industrial Courtyard is the built-in SuperSpec Standard demo.

The [Photographic project](projects/photographic/project.studio.json) and
[Painterly project](projects/painterly/project.studio.json) each have an editable
AML scene. Their matching layouts adapt the Stoa Industrial
Windows study from the ground-level view of the hanging cables. The
3.50 m courtyard datum, open lightwell and stacked glazed galleries are
retained. The courtyard has one walkable level. The inner garden is centered
under the open roof, with a clear
walking loop around the raised bed and open approaches on three sides.
The lightwell is 13.50 m wide between the gallery edges and 13.40 m clear
at the coping. Three additional window bays extend it to the south so the
original sun angle can reach the garden. The covered galleries retain their depth.

Use the project cameras for the 16:9 overview, plug detail, and
orthographic layout inspection. The overview uses `[0, -9.1, 5.1]` and a
64° field of view to frame the wider garden. Two vertical slots sit a quarter
of the wall span in from each end. Each has 1.75 m of clear width and a
0.34 m setback, with two vertically stacked plugs. Orange and blue cables
route west of the raised bed, with red and gold to the east. The floor is
smooth concrete with a short tile threshold at the south entrance.

Each plug and socket is a StudioSpec prefab mounted on its cable's coordinate
frame. The eight placements keep distinct game-object IDs in every published
tier. The window runs and curved walls use static mesh resources.

The Industrial courtyard-window mesh resource uses the study's parametric
frame, gasket, spacer and glass assembly. All runs use a 0.825 m bay pitch,
with three bays in the lower side openings, six on each side of the lower
rear wall, and fourteen in each elevated run. The
frame fronts face the court on all floors, giving the center panes roughly
0.739 m of clear width. The two elevated rows share their mullion grid and
glazing planes. The concrete edges project 0.33 m into the lightwell from
that glazing datum. Thin invisible panes provide collision independently
of the visual mesh. The lower plug-wall aperture looks through the
gallery to the far storey joint.
Two benches run along the east and west walls beside the north piers, with the two active
fixtures behind the saved overview camera.
An offset skylight above the opposite gallery admits daylight beyond the lower
aperture's sightline.

The first floor includes paired round concrete pillars and four curved inside
returns. The Standard circular-pillar generator sweeps a capped round shaft
and the curved-wall generator sweeps a closed wall section around an arc.
Their curved surfaces and ends have separate material slots. Pillar radius
and height, and wall radius, sweep, thickness and height, can be edited
through geometry parameters. The courtyard's visible assemblies use the
active theme's concrete finish. Native AML supplies canonical collision
from matching round pillars and a closed corner outline with two
circular arcs. The collision outline uses the scene's 4 mm curve
tolerance. The exported corner contours bound the visual-to-collision
offset below 4 mm at both wall faces.

## Build and publish

The projects share the same layout, camera framing and collision.
The Painterly project uses a 256-texel-per-meter MaterialSpec bake on the
lightwell fascia and the adjacent narrow bands of floor and soffit.
The broad gallery faces keep their standard bake budget. The garden curb uses
the shared concrete recipe with a narrower edge polish and sparse, shallow chips.
The fixed cable sweeps use the default architectural lightmaps so the floor
runs receive continuous lighting close to the slab.

In Studio, open Photographic or Painterly, then choose Day or Night in
**Lighting profile**. The selection changes the AML LightingSpec reference.
Build lighting to publish the lightmaps, irradiance and reflections and update
every real-time tier for the project. Each project retains its chosen profile
when reopened.

```sh
npm run lighting:build -- demos/industrial-courtyard/projects/painterly/project.studio.json
npm run lighting:screenshot -- generated/lighting-builds/industrial-courtyard/painterly/project.studio.json --graphics high
node demos/industrial-courtyard/verify.mjs --studio /path/to/superspec-studio
node demos/industrial-courtyard/verify.mjs --studio /path/to/superspec-studio --renderer webgl --compare
```

Run `npm run build:native-viewer` before running the browser
checks. Pass `--ui` to verify a different viewer build.
Omit the project path to build both projects using their saved lighting
profiles. The publisher creates an editable copy of each starter under
`generated/lighting-builds/industrial-courtyard/` on first use. Studio and
subsequent builds use those saved copies. The screenshot command follows the
selected project's latest successful generation and writes a 16:9 overview.
Use `--out` to keep separate stills after changing lighting.
Game delivery uses the production
MaterialSpec bake. The standard bake uses pages up to 2048 pixels per side,
1.5 m irradiance probes and 256-pixel reflection captures. Each real-time tier
publishes its own `tiers/<preset>/` directory. Very Low (`very-low`) targets
1.8 MB for Photographic and 2 MB for Painterly. It uses quantized geometry, simplified window frames and cable fittings, small leaf and surface maps, painted turf, and its own
1.5 texels/m lightmaps and 4 m probes. The piers and curved wall returns still
use surface lightmaps. Low ships the fuller foliage and connector geometry
with 3 texels/m lightmaps and 3 m probes. Medium uses reduced surface textures
with the standard light solution. High ships the full authored assets.
`--resolution` sets the preferred page size independently of
physical texel density. `--mobile-resolution` can override the page size for
the two lower deliveries.
`--probes` and `--reflections` override the probe and capture settings.
The checks open the game
record's visual entry at all four real-time presets and capture the same
two cameras in each. Collision geometry and the six sampled routes must
match across both projects. The second pass compares the photographic day
overview from the same visual GLB, checking the two glazed sides and the
daylight opening against the expected color ranges. The layout check verifies
open and shaded paths from the lawn through the gallery and roof geometry.

To compare Studio bake performance, save the before and after release
executables in separate folders with their matching `superspec-materials`
executables. Run this on an idle host. The benchmark uses fresh project copies
and records each cold Day build, first Night build, and return to Day. It
reports median build times and changed delivery payloads for both projects.

```sh
node --experimental-transform-types demos/industrial-courtyard/benchmark/bake.mjs --before /path/to/baseline/superspec --after /path/to/candidate/superspec
```

For a quick preview with real scene reflections, use
`superspec bake demos/industrial-courtyard/projects/photographic/sources/authored/scene.aml --reflections-only --out generated/courtyard-reflections`.
The glazing requests the capture through MaterialSpec. Use `--cache` to reuse
the result between identical builds. For a fully baked still, add `--ultra` to
`lighting:build` and select `--graphics ultra` when capturing. This uses the
offline material and lighting budgets and a supersampled image.
The Standard lighting profiles enable contact AO on Medium and High.
Use `--ao off` to compare without that pass. Both courtyard starters enable
Smooth AA with **Extra Smooth AA** at 1. Use `--aa msaa` for a coverage-only
comparison on WebGL or WebGPU.

The viewer bundles the two editable project folders directly. Set
`SUPERSPEC_COURTYARD_DEMO` to a directory with the same `projects/` layout to
bundle a specific revision. Studio opens Photographic by default.

## Runtime benchmark

```sh
npm run bench:courtyard
npm run bench:courtyard -- --project both --renderer both --resolution 1920x1080 --mode uncapped --runs 3
npm run bench:courtyard -- --route overhead
npm run bench:courtyard -- --serve
npm run bench:courtyard -- --package generated/super-render/superspec-render-1.0.0.tgz
```

The local benchmark packs and installs `@superspec/render` into a separate
npm project before building its browser host. Use `--package` to measure a
specific Super Render tarball. The host opens the latest matching published lighting build.
Run `npm run lighting:build` first if a project has no current build. Use
`--build-dir` to select a saved project in another directory. The benchmark
reads the game's tier GLBs directly with their external buffers and textures.
Each tier uses the corresponding SuperSpec graphics profile.
Runs use WebGPU through installed Chrome unless `--renderer webgl` or `both` is given, and fail if no
WebGPU device can be created. `--route overhead` replaces the ground loop with an orbit 70 m above the
site, where every object is in view at its farthest level; results record the route.
At Medium, the window delivery batches trim with simpler finishes and drops the
small jamb plug slots. The frame and reflective panes retain their authored
materials. High batches compatible opaque parts with their original
materials, textures, and geometry.
The host opens each scene with Super Render's `openScene` API and an independent camera
loop. Static mode uses baked shadows where the delivery supplies them and
reuses the live maps needed by other receivers. Use `--casters dynamic` or
the **Shadow casters** control to exercise the live shadow path a game uses
for moving actors. Gameplay, actor draws, networking and adaptive resolution
are outside this workload.

Open the printed URL with `--serve` to choose Photographic or Painterly, the
renderer, tier, viewport, render scale, lap duration and benchmark mode. The lighting and screen effects panel can
override shadows, fixtures, indirect lighting, reflection probes, AO,
contours, bloom and outlines. The post-processing panel uses the configured
profile by default and lets you disable or adjust display grading and AA.
Available effects follow the scene and the selected backend. Download the
run's JSON from the page. For automated comparisons use `--render-profile`
and `--post-profile` to supply JSON files in the shared
[graphics](../../docs/graphics-settings.md) and
[post-processing](../../docs/POST-PROCESSING.md) formats.
Use `--tiers` with the stable IDs `very-low,low,medium,high`. The menu labels
are Very Low, Low, Medium and High.

Each measured lap follows the same time-based route after one unmeasured
lap. The JSON records the Super Render version, delivery generation, published byte count, adapter,
graphics profile, actual drawing-buffer size, startup timings and raw samples.

- **Uncapped** measures GPU-completed frames per second with up to three frames
  in flight and includes the final GPU queue drain. The target is 100 FPS at
  an actual 1920×1080 drawing buffer. **Display paced** measures browser
  animation-frame cadence instead. Reports from version 3 onward verify that
  every sample redraws the scene camera, including WebGPU post-processing frames.
- **CPU time** measures camera updates and renderer submission on each measured
  frame. It excludes the benchmark's explicit GPU fence waits.
- **GPU time** comes from a separate, evenly spaced replay of the same route.
  WebGL records elapsed GPU time around the frame's commands. WebGPU sums
  render and compute pass timestamps. The report gives valid and requested
  sample counts. Use `--gpu-samples 0` to skip the timing replay.

Three's draw and triangle counts include the passes submitted by the backend.
Compare runs on the same device with the page visible. Keep resolution,
duration, mode, and overrides fixed, and use repeated runs for performance
conclusions.

The automated report goes under `generated/courtyard-benchmark/`. The runner
honors the existing `BROWSER_PATH`, `BROWSER_ARGS` and `SOFTWARE_RENDERING`
settings. On Windows, hardware WebGL can use
`BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"`. An installed Chrome
with `--enable-unsafe-webgpu` may be needed for hardware WebGPU in headless mode.

### WebGPU CPU submission investigation

These measurements use the Painterly High delivery (`high`, generation
`dd94c6c8-b34b-4263-8d59-c83580060fc5`) at 1920×1080 on a Ryzen 5 9600X
and RTX 5060 Ti, with Chrome 158, Three.js r186 and Super Render 1.0.0.
Both backends used static shadow casters and an explicit post-processing
profile `{"version":1,"antialiasing":"none"}`. The explicit profile matters
because the graphics-only AA override in the tested package left the WebGL
offscreen target at 4× MSAA. [Render-target sample counts](../../generated/courtyard-benchmark/webgpu-aa-check/verified-sample-counts.json)

Two warmed six-second laps per backend, with the order reversed, produced the
following ranges. CPU profiles used Chrome DevTools sampling at 150 µs. GPU
medians came from a separate replay and use backend-specific timing methods.

| Backend | Uncapped FPS | CPU submission p95 | GPU time p50 |
| --- | ---: | ---: | ---: |
| WebGL | 165.6–166.1 | 6.7–6.9 ms | 7.54–7.56 ms |
| WebGPU | 134.5–137.9 | 7.6–8.6 ms | 6.39–6.53 ms |

The slowest frames averaged about 1,050–1,100 draws on both backends. Shared
visibility and LOD selection took about 0.20–0.26 ms per slow frame. On
WebGPU, the sampled time per slow frame included about 2.0–2.5 ms in Three.js
nodes and bindings, 1.6–2.0 ms in material and geometry state checks, and
1.4–1.8 ms encoding draw commands. Three.js submission was the largest
measured source of CPU work on the WebGPU path in this workload. Each draw
submitted by Super Render contributes to that cost. [Shared view selection](../../adapters/three/src/publishedGeometry.ts) · [Local CPU profile summary](../../generated/courtyard-benchmark/cpu-investigation/summary.json)

**Shelved static-mesh trial.** A disposable benchmark build set Three.js
`Object3D.static` on 1,230 opaque meshes. In four separate four-second WebGPU
runs ordered control, static, static, control, CPU submission p95 went from
6.8–7.1 ms to 5.6 ms and throughput went from 141.3–143.7 to 149.7–150.2 FPS.
Draw counts were comparable, and all four sampled views matched the control
pixel for pixel in both static runs. The flag allows Three.js to skip state
checks after the first render. Shipping it would require a reliable way to
invalidate cached state when the host changes transforms, geometry, materials
or textures. The trial stayed outside the renderer and the benchmark entry
point. [Three.js `Object3D.static`](https://threejs.org/docs/pages/Object3D.html#static) · [Local trial results](../../generated/courtyard-benchmark/cpu-investigation/static-trial.json)

### Deferred Rust renderer port

Super Render uses Three.js for the courtyard benchmark, Studio and Klali.
The Rust/Wasm draw replay, material and geometry observer, and standalone
`threers` renderer were retired.

- [ ] Port the Three.js rendering stack used by Super Render to Rust. Keep
  the same published scenes and portable graphics, lighting and post-processing
  profiles for every host. Match instancing, LOD, baked and cached shadows,
  per-pixel directional GI and painted bounce, box-projected reflections,
  live MaterialSpec shading and finishing passes. Verify WebGPU and the WebGL
  fallback against Three.js on both courtyard scenes at matching settings.
  Measure cold startup, CPU submission and full-frame GPU time separately.

On the RTX 5060 Ti, the draw replay reached the same CPU p95 in both
languages (0.035 ms direct, 0.020 ms bundled). Moving the observer comparison
to Wasm increased full-scene CPU p95. Packing live Three.js state took
0.70–0.99 ms per batch, while the Wasm call including transfer took
0.025–0.037 ms. The standalone port approximated GI and reflections with
per-draw lighting and cubemaps. Its fixed-slot shadow experiment reached
229.6 FPS in the Photographic hard-shadow workload with probe GI and local
reflections disabled. These measurements have different workloads from the
production throughput benchmark.
[Draw replay](../../generated/courtyard-benchmark/wasm-replay-precise/summary.md)
· [Observer comparison](../../generated/courtyard-benchmark/wasm-observer-hardware/summary.md)
· [Shadow shader experiment](../../generated/courtyard-benchmark/rust-published/shader-probe/results.json)
· [Probe approximation](../../generated/courtyard-benchmark/rust-probe-lighting/enabled/results.json)

## Theme bindings

| Material role | Receivers |
| --- | --- |
| `wall-concrete` | Enclosure, gallery slabs, plug wall, smooth courtyard floor and garden kerb |
| `paving-tile` | South entry threshold |
| `service-metal` | Floor ports, bench supports and fixtures |
| `bench-wood` | Bench seat |
| `window-glass` | Clear architectural glazing in either Standard theme |

The window assemblies use the same Standard glass recipe through their
mesh slots. The connectors also resolve material slots from their mesh resources.
The cable jackets use the Industrial molded-rubber MaterialSpec
with independent pigments. Small local finishes cover the opening sill,
window shims, planting soil and fixture lenses.

The architectural concrete and paving use metric MaterialSpec projection.
The curved Standard items use authored meter UVs so a pattern follows the
shaft and the corner's inner and outer faces at the same physical scale.

The centered inner garden measures 4.00 m across by 6.00 m long. Its two tree
anchors follow the north–south overview axis at the 3.70 m soil datum. The mature
tree sits in the center and the young tree sits toward the front. TreeSpec grows
the two specimens to about 5.5–5.6 m and 3.2 m, with their own trunk and branch
proportions. Both are placed at unit scale. The widened opening admits direct
sun from the original Standard daylight rig to the main crown and north lawn.
`courtyard-mature-tree` and `courtyard-young-tree` bind Gaussian Birch specimens
in the Painterly project and sprig-based Street tree specimens in the
Photographic project. The Street trees use MaterialSpec bark and leaf transmission. Both themes
use Standard painted grass for `courtyard-grass`.
`garden-grass-origin` is the planting-bed center, and `garden-soil-plan`
defines its clipped polygon. The two bay lighting origins are
`service-bay-fixture-a` and `service-bay-fixture-b`.

## Physical checks

```sh
superspec validate demos/industrial-courtyard/projects/photographic/sources/authored/scene.aml --json
superspec build demos/industrial-courtyard/projects/photographic/sources/authored/scene.aml --out generated/industrial-courtyard/layout-check --json
```

The native validator finds six ground-level corridors covering the south
entry, both sides of the garden and the ground below the plug wall. The
delivery check compares all six route witnesses, the player dimensions and
the collision GLB across both projects.
