# World Studio projects

A version 1 World Studio project is a portable folder. `project.studio.json` is
the entry point. It keeps authoring inputs separate from the published builds,
so saving an edit is fast and the runtime can load only the files it needs.

Use **Show collision** in native Studio to inspect the assembled collision.
**Export collision** saves a separate GLB for a game or physics tool. For a
published game build, use the collision asset declared in `game.json`.
Its geometry is in glTF Y-up metres and stays the same across visual tiers.

```text
project.studio.json
sources/<revision>/
  .superspec-scene.aml
  <authored companions in their relative paths>
builds/<build>/
  lighting.json
  tiers/<preset>/
    scene.glb
    <this preset's lightmaps and visual companions>
  collision.glb
  game.json
  receipts/                      # Build records for tools and tests. A host need not serve them.
    manifest.json
    delivery.json
  ultra/                         # Present when the Ultra still bake was selected
```

| Record | Contents |
| --- | --- |
| `project.studio.json` | `schemaVersion: 1`, `kind: "world"`, a relative AML `entry`, an `assets` map from logical companion names to relative files, and `lighting` pointing to the published `lighting.json`. Before the first build, `lighting` is `null`. The assets retain their names relative to the AML entry. Installed library references such as `@standard` still resolve through the catalog. A composed project also has a `composition` reference to its StudioSpec settings and modules beside the AML. |
| `.superspec-project-settings.json` | An optional asset beside the AML. Its `lightingProfiles` list of `{ "label": "...", "entry": "..." }` choices supplies Studio's Lighting profile menu. The selected profile is the AML's `lighting-profile` attribute. Its `views` list holds saved cameras for Studio and capture. |
| `.superspec-post-processing.json` | An optional [post-processing profile](POST-PROCESSING.md) for AA and color adjustment. Studio saves it with the project and applies it to the editable viewport, baked viewer and captures. It can be edited independently of the lighting bake. |
| `.superspec-graphics-delivery.json` | An optional [graphics delivery profile](LOD.md#project-delivery-profiles) with per-tier bake budgets and named entity LOD profiles. Changes make the build stale. |
| `builds/<build>/lighting.json` | `version: 1`, a relative `generation` directory, an `inputs` fingerprint, and `tiers` mapping stable graphics preset IDs to files within the generation. `inputs` contains the SHA-256 of the LF-normalized AML without a UTF-8 BOM, the composition digest when present, and the digests of local companions read during the bake. |
| Build generation | Each real-time preset has a self-contained visual bundle. A web client fetches the selected tier directory only. Medium and High can use identical authored payloads when their profiles ask for the same content. Collision, navigation and gameplay markers live at the generation root. |

The editor saves sources by publishing a new source revision and updating
`project.studio.json`. An edit to scene inputs makes the existing bake stale.
Studio warns after a move or other input change and restores access to the bake
if the inputs match again. Each successful build updates the project's
lighting reference only after all requested tiers and companions are ready. Earlier generations
remain readable for viewers that opened them before the update. The
`lighting-cache/` directory is optional when sharing a project.

Production and Ultra builds keep completed MaterialSpec maps under
`lighting-cache/materials/`, with a default 1 GiB disk budget per project. For a larger working set, pass
`--material-cache-mib 4096` to the lighting publisher or to `superspec bake`
with `--cache`. The `materialCache` receipt records the compiler bake revision,
configured budget, initial and final pack counts and bytes, lookup failures and
evictions. It covers every bake namespace occupying that cache directory. Switching lighting
profiles reuses maps whose material inputs match. Returning to a previously
baked profile can also reuse its matching lightmaps, probes, and reflections.
Each generation's `delivery.json` reports material map reuse and the time
spent evaluating and encoding maps, tracing lighting, and packing each tier.
If a tier exceeds its visual delivery or whole-map byte budget, Studio publishes
it and shows the measured size and target beside **Open baked scene**. The same
warnings are saved in `lighting.json` and `delivery.json`.
Offline bakes use the authored world at its requested fidelity with no default
retained-world memory quota. An operator sharing a memory-constrained build host
can supply `--world-memory-mib` to budget the composition base, placements, indexes
and prior visual layers. Peak process memory also includes compiler and bake workspaces.

To time offline material preparation twice without repeating light transport, run
`superspec bake project.studio.json --game --materials-only --cache <directory> --json`
first with a fresh cache directory and again with the same one. Both runs compile
the composed project and audit the result. Compare their input receipts and
`materialAndImageSha256` before comparing times.

For cold material jobs run in parallel across receivers, `atlasBatchSeconds`
reports combined evaluation and encoding time and `batchedReceivers` counts
the receivers baked that way.

## Use the project

World Studio and Level Builder share the **Preview materials** control.
**Automatic** shows geometry and base finishes first, then generates procedural
materials in the background for the current edit. A new edit supersedes the
previous preview. **Draft** defers that second pass and **Finished** requests
it directly. Preview refinement is available through native Studio and through
the Rust compiler in the static browser build's Wasm worker. The [hosted
editor build](../README.md#host-level-builder-online) also runs validation, Walk,
and visual GLB export in the browser. The native publisher builds production
lightmaps and complete game tiers from a saved source snapshot. A static host
can serve the published files alongside the editor. A web control for requesting
a production bake would submit the snapshot to a build service.

In repository-backed native World Studio, use **Save Studio project** to save the draft and
**Build lighting** to save the draft with a new set of real-time graphics
builds. **Open baked scene** follows the latest generation for the selected
graphics profile. An open baked viewer switches when a complete build is
published from Studio or the command line, retaining the camera and graphics
settings. Background tabs check for the latest bake when revisited. An editable
draft keeps its own source and reports stale lighting until its inputs match a
complete bake again. New projects are saved under
`generated/lighting-builds/world/<scene-id>/` by default. The built-in courtyard
uses `generated/lighting-builds/industrial-courtyard/<project>/`.

For a composed StudioSpec world, open the JSON or ZIP project in the native
viewer with **Open scene or project**. **Build lighting** includes independently
placed items and project finish overrides at the composition's material settings.
Lighting quality follows the project's LightingSpec and tier budgets. The default saved folder is
`generated/lighting-builds/world-composed/<scene-id>/`. Start Studio with
`--project` to reopen that folder, or open a standalone composition again to
compare its current inputs with the last complete build.

Choose **Inspect lighting** and click a surface in Studio or the baked viewer
to see where it gets direct sun, indirect light, and reflections. The live
geometric sun check uses the sun's centre ray. A baked surface can report its
stored sun visibility or use live shadows, depending on the lighting profile.

### Camera sequences and video

Open a baked perspective view and choose a camera sequence JSON file. A
project can also save a default sequence in `cameraSequence` inside
`.superspec-project-settings.json`. Select **Play sequence**, **Export video**
for a WebM recording of the viewport, or **Benchmark sequence** for a
SuperRender viewport profile per shot. The video contains the rendered image
without audio. The benchmark includes animation and camera changes during the
run and profiles frame completion, CPU and GPU times, render passes, draw
counts, and instancing diagnostics. GPU timings depend on browser support.

A sequence has `version: 1`, an `id` and an ordered `shots` array. Each shot has
an `id` and at least two `keyframes` with `time` in seconds, `position` and
`target` in Studio's Z-up metres, and vertical `fov` in degrees. Start each
shot at zero. Cut points fall between shots. A shot can also include a
`title` with `text`, a WOFF2 `font` asset and `tracking` in pixels on a
1920 × 1080 reference canvas. Titles go through the view's post-processing.
An optional `actors` array uses companion `asset` GLBs with embedded
resources and an animation in the first clip. Specify `space` as `world`
or `camera`, `position`, and optional `scale` and glTF-frame Euler
`rotation` in degrees. Camera space looks along negative Z. Stage fonts
and actor clips in the saved project's asset list beside the AML.

For unattended export or matched CRT benchmarks, use the same baked
project and choose a graphics tier and backend.

```sh
node tools/capture-video.mjs generated/my-world/project.studio.json --out generated/my-world/trailer.mp4 --crt 1
node tools/capture-video.mjs generated/my-world/project.studio.json --benchmark --out generated/my-world/benchmark.json --trials 3 --budget-ms 18
```

Use `node tools/studio-camera-sequence.mjs PROJECT.studio.json SEQUENCE.json`
to save the sequence and its companions in the project. The command reuses
registered project companions or imports them from beside the sequence JSON.

The CLI checks the bake's source and catalog fingerprints. Supply
`--source-project PROJECT.studio.json` to require that a copied or staged
bake matches a designated authoring project and its composition.
An MP4 advances
at a fixed frame rate even when the map takes longer to render. A WebM records
the live viewport instead. The CLI runs the
benchmark without the video encoder, once through the route before each set
of warm trials, at CRT strengths zero and one. The optional frame budget
checks CPU and GPU p95 where available and mean completed frame time.
For a trailer performance baseline, add `--saved-look` to measure the project's own
post-processing throughout. Benchmark mode disables Chromium's frame limiter and
GPU VSync and checks both launch flags. Each traversal reports completed frames
divided by total measured shot time. Warm-up, pass attribution and video encoding
are excluded. Per-shot results retain the authored camera motion and animated
companions. Use the desktop GPU mutex for hardware comparisons.
Use `--draft` to capture or profile the native editable view. Draft results
carry that label and use the open composition without a published bake.
Provide `--draft-packet` to use an already compiled preview packet from the
same composition. The report records the packet's SHA-256 digest.

Move or copy the whole folder to reopen it, then start native Studio with that
folder or its entry file. The project can also be rebaked from the command line.

```sh
superspec-studio serve --project path/to/project.studio.json
npm run lighting:publish -- path/to/project.studio.json
npm run lighting:publish -- path/to/project.studio.json --ultra
npm run lighting:publish -- path/to/world.studio.zip --out generated/composed-world
npm run lighting:screenshot -- path/to/project.studio.json --graphics high
```

Select a lighting profile in Studio and build lighting to capture that look.
Capture uses the first saved camera unless you pass `--view`, and accepts
`--out` for keeping stills from multiple profiles. The camera settings travel
with the project as an authored companion.

For a planar reflection study, set `"planarReflectionFloor": "ground"` in
`.superspec-project-settings.json`, using the object ID of a rectangular,
horizontal floor. **Open baked scene** and still capture use the WebGL preview
of that floor. Capture also accepts `--planar-reflection off` for a matched
probe-only comparison. The game delivery uses the authored material and probe
response.

To start from AML on the command line, pass `--out` with the folder where the
project will live. The native publisher uses the existing mobile pack tools.
Install their dependencies once with `npm ci --prefix tools/world-delivery`.
Standalone native Studio can open a saved folder and use the existing bake.
To save or build from that installation, configure `SUPERSPEC_LIGHTING_PUBLISHER`
to the repository's `tools/lighting/publish.mjs`.
All graphics tiers stream material and mesh detail around the camera. Very Low through
High favor smooth movement. Live Ultra prioritizes visible detail and uses
the dedicated Ultra assets when the project was published with `--ultra`.
For a four-tier publication, Ultra runs against the High assets. Still
capture waits for the current view to reach its allowed detail.
The standalone `superspec bake` command remains available for one-off or
staged bakes.

### Review the current edit from the command line

```sh
npm run studio:review -- path/to/project.studio.json --view meeting-wall-lettering
npm run studio:review -- path/to/project.studio.json --view meeting-wall-lettering --game
```

The first command renders the current project's geometry and base finishes from
the saved camera. It writes a PNG to `generated/reviews/`. Omit `--view` to use
the first saved camera, or pass `--out` to choose the PNG path. `--json` emits a
receipt for scripts. Draft snapshots defer procedural surface maps and baked
lighting. Use `--game` for a finished lighting check. Game review reuses a
matching complete build when available and retains the previous screenshot if
the new capture fails.

Build the native viewer once with `npm run build:native-viewer`. The review can
reuse a matched native compiler and Studio installation. In a checkout, edits
to mesh geometry definitions and companions are read from the current catalog. Use
`--rebuild-native` after changing Rust code. Review output and its lighting
cache stay under `generated/reviews/` and the project stays editable in place.
