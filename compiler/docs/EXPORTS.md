# Native exports

`superspec build` validates AML and publishes GLB, glTF, collision geometry,
runtime JSON, source-linked findings and a game manifest. Domain data uses
right-handed Z-up metres. glTF and the game manifest use Y-up metres.

```sh
superspec build projects/my-level/level.aml --out generated/my-level --json
superspec build projects/my-level/level.aml --out generated/portable --portable --json
superspec build projects/my-level/level.aml --out generated/fbx --fbx --json
superspec game-export projects/my-level/level.aml --out generated/game --json
```

Default artifacts include `scene.glb`, `scene.gltf`, `scene.bin`, `collision.glb`,
`scene.lsp`, `scene.json`, `scene.assets`, `manifest.json` and `game.json`.
`scene.json` references the sibling encoded image blob. `game.json` identifies
visual and collision files and supplies transformed markers and player dimensions.

For a live build directory, open `game.json` once and resolve its `visual`,
`collision` and `artifacts` paths relative to that file. The CLI publishes each
complete generation under `superspec-generations/<sha256>/`, then atomically
replaces `game.json`. A reader can finish loading a generation across the next
build. The CLI keeps older generations and reports all current generation files
and flat aliases in its JSON artifact list. The flat filenames remain available
for tools that consume completed builds. Opening independent flat aliases during
a build can span two generations.

UV1 generation runs by default for eligible surface receivers. Probe-lit
placements keep their shared mesh data. An explicit Lightmaps lighting
profile unwraps all eligible surfaces. `--no-uv` skips unwrapping entirely.
The portable unwrapper preserves geometry ownership and existing material UVs,
duplicates seam vertices and packs fixed-density charts into spatial lightmap
pages. If a source face exceeds the requested page dimensions, the exporter
reports it explicitly.

## Portable glTF

Pass `--portable` to `superspec glb` or `superspec build` when the importer
expects ordinary glTF mesh nodes and PNG or JPEG textures. Repeated placements
reference shared mesh data through ordinary nodes. An importer can apply its
own batching and LOD policy. The output uses standard PBR material channels,
with SuperSpec's additional lighting and render records available as optional data.

The Framed Window generator reuses binary geometry and encoded images across
matching part designs. Each placement carries a transform and source identity.
Receiver-specific shader frames can carry separate accessor records backed by
the same vertex bytes. This keeps bundle reuse independent of GPU draw batches.
Super Render checks geometry, material bindings and render state when merging
existing compatible instance batches.

Native game and Ultra visual bakes may store repeated node source records in
`extras.superspec.nodeProvenance`. Super Render restores each node name,
source location, object identity and mesh artifact identity before it loads the
scene. Delivery tools restore identity before rewriting nodes and rebuild the
table from the resulting node list before publication when the table saves
space. Reordered and filtered placements use their final node indices. The
table is optional glTF metadata and standard clients can draw the scene from
its ordinary nodes and materials. Portable authoring exports keep the source
records inline.

## Texture formats

GLB exports use KTX2 by default for Basis Universal textures with block-aligned dimensions.
Other textures retain their original dimensions and use PNG or JPEG. Color maps (base color, emissive) use
ETC1S in sRGB; data maps (normals, metallic-roughness, occlusion and MaterialSpec live channels)
use UASTC with Zstandard supercompression. KTX2 is several times smaller on disk and stays
compressed in GPU memory; the 8 x 3.2 m Kowloon study scene at 2048 px is 16.3 MB with KTX2 and
30.0 MB with PNG.

- `superspec glb`, `superspec build` and `superspec-studio glb` take `--textures ktx2|png`.
  This choice applies to glTF. FBX embeds PNG and JPEG images.
- Material Studio and the AML editor have a **KTX2 textures** checkbox beside **Download GLB**,
  checked by default. The browser loads the encoder (a separate 2 MB module) on the first KTX2
  export or GLB import only.
- Browser Wasm has no threads, so browser KTX2 exports run in three steps: the export worker
  bakes and stages the scene (`stage_project` / `stage_glb`), up to four short-lived workers
  (`browser/runtime/texture-encoder.ts`) encode the listed textures with `encodeTexture`, and
  `finish_project` / `finish_glb` write the GLB. The status line counts encoded textures.
  Native exports encode on up to 8 threads inside `glb`.
- Encoding is deterministic, and native and browser exports are byte-identical
  (`tests/browser/material-ktx2-browser.mjs` with `NATIVE_STUDIO`); KTX2 adds encoding time (about 36 s
  for the 24 maps of the study scene natively, on 8 threads).
- Super Render uses its Three.js peer's Basis decoder for KTX2, including HDR lightmap resources.
  Use `openScene` or `createRenderGltfLoader(renderer)` from `@superspec/render`.
  To serve decoder files at a custom URL, pass `transcoderPath` with the directory serving
  `basis_transcoder.js` and `basis_transcoder.wasm`.
  LevelSpec viewers use their own `src/viewer/gltf-loader.mjs`, which imports the transcoder as
  Vite asset URLs; other viewers built on a plain `GLTFLoader` need one of these before they can
  load default exports, or export with `--textures png`.
- Imported KTX2 GLBs keep their compressed textures: Studio uploads them as compressed GPU
  textures, a KTX2 re-export passes them through and a PNG export transcodes them.

The codec is the vendored `third_party/basisu_c_sys` (see its `PROVENANCE.md`): native builds need
a C++17 compiler; no other tools are required.

## Authored levels of detail

Geometry alternatives use `superspec_types::lod::GeometryLodGroup` in the shared
model and delivered `geometryLods` manifest record. Each level references actual
mesh placements or instance batches and carries its starting distance in metres.
The first level starts at zero. Missing, hidden, duplicated or overlapping
references fail validation; these records do not invent geometry or imply culling.

GLB export writes optional `MSFT_lod` node and material chains. Only near nodes
are reachable through the ordinary scene graph, and ordinary mesh primitives
retain their near material binding. Lower geometry nodes and material texture
companions stay in the file for supporting consumers. Node extras carry
`worldSpecLod: {version: 1, distances: [0, ...]}`; authored coverage thresholds
use `MSFT_screencoverage`. Additional render levels never add collision, even if
an input accidentally marks them collidable. Native and Wasm call the same model
and exporter code.

The Kowloon packer preserves declared native GLB graphs through its mesh merging
and material finishing stages. Each placement receives its own node/LOD graph
while sharing exact, content-addressed geometry and image bytes. This preservation
path accepts static, self-contained SuperSpec GLBs with PNG/JPEG textures, node
instancing, emissive strength and authored LODs. It rejects unsupported extensions,
animation, skins, morph targets and compressed-only images explicitly; use
`--textures png` for these city inputs. Authored prototypes keep their supplied
materials instead of receiving the packer's optional finish substitutions.
GI reads only the default scene, and automatic city index streams leave complete
authored chains alone. The illustrated street-tree pack keeps its existing bark
level 1 and painted canopy near, then uses authored bark level 2 at its recorded
distance; the portable painted canopy currently has one level.

For automatic Kowloon city index generation, a source mesh node or primitive
can declare `extras.superspec.geometryDetail` with `version: 1` and a `profile`.
`standard` selects the ordinary index schedule, `inventory` keeps disconnected
items through the detailed schedule, and `hardware` allows its small independent
parts to use the existing aggressive distant levels where they are eligible.
A primitive can override its node. A baked receiver's primitives must resolve
to one profile because the publisher bakes them together. The publisher carries
the choice on the resulting material binding so that draws and mobile atlas
pages can preserve it independently of their appearance. Existing protection
for signs, cutouts, emitters and geometry marked for full detail still applies
to distant hardware culling. Complete authored `MSFT_lod` chains take priority.
For an older untagged publication, keep its original entry and LOD companion
together. Republishing untagged inputs still uses the historical surface-based
fallback.

## Size limits

Shared allowances (`superspec_types::limits`, mirrored in `browser/model/limits.ts`): 512 MiB per
model or companion file, 64 MiB per encoded image, 1 GiB of companions per project, 1 GiB of
images per scene and 2 GiB per exported GLB. KTX2 images are validated structurally rather than
decoded. JSON projects embed companions as base64 in one string, which JavaScript limits to about
512 M characters, so Studio saves projects with more than 64 MiB of companions as `.studio.zip`
archives (see `docs/AUTHORING.md`).

## Text formats

`superspec obj SOURCE.aml --out DIRECTORY --json` writes `scene.obj`, `scene.mtl`
and referenced diffuse textures. Positions remain Z-up metres. Unsupported PBR
channels produce an explicit error so materials can be delivered through glTF.

`superspec plan SOURCE.aml --out PLAN.svg --json` writes an architectural SVG
with floor loops, holes, water and wall caps. Both encoders also build for Wasm.
## Brush delivery

```sh
superspec build projects/my-level/level.aml --out generated/quake --quake-palette palette.lmp --qbsp /path/to/qbsp --vis /path/to/vis --light /path/to/light --json
```

The palette contains exactly 768 RGB bytes. The exporter retains closed source
solids, splits convex pieces and face-material regions, writes MAP/WAD inputs and
runs the configured Quake tools. The resulting file uses BSP2 and 32 Quake units
per metre. Tool logs and warnings accompany the output. Open surfaces and material
channels unsupported by the brush format produce explicit errors.

The executable flags also accept `QBSP_PATH`, `VIS_PATH` and `LIGHT_PATH` defaults.

## FBX interchange

`superspec build --fbx` adds the binary `scene.fbx` to the same published
generation as the GLB and collision model. The native writer uses the
compiled visual scene in right-handed Y-up metres. It keeps normals,
vertex colors, UV sets, and shared mesh data for repeated placements.
Standard FBX material connections carry embedded images. SuperSpec render
programs are delivered in the GLB alongside the FBX.
`superspec-studio fbx project.json` writes the same FBX format to standard
output for an authored Studio project.

## Published static lighting

`superspec bake` compiles and bakes the AML scene with its selected
[LightingSpec profile](../crates/lightingspec/README.md). The same command
publishes the GLB and its lightmap companions.

```sh
superspec bake scene.aml --out generated/scene-baked
```

The lighting record selects the outputs:
- **A lightmap.** Irradiance from the sky, the record's local lights and emissive
  surfaces, and every bounce, plus the open share of the sky and the sun's
  visibility over its disk.
- **A probe field** under hybrid or probes-only GI, with grid spacing or placement from the profile,
  holding the light that has bounced, for receivers without texels.
- **Reflection panoramas.** Authored `reflection` volumes take precedence.
  In automatic mode, visible materials can request a default scene capture.
  Explicit `on` or `off` selects whether the bake should capture reflections.
  Captures in a field share the largest requested panorama width for the
  runtime texture array. A CLI width override applies to the entire field.

The viewer reads contact ambient occlusion from the published style and
applies it at render time. The bake's sky visibility is part of the physical
transport. The JSON report lists the scheduled lightmaps, irradiance probes,
reflection probes, sky visibility, and screen-space AO in `stages`.
The surface baker reconstructs noisy irradiance and sky visibility using nearby
samples on compatible chart geometry. Direct sun visibility keeps its own mask.
Set `bake.lightmapDenoise` to `false` in a LightingSpec profile for a raw-estimate
comparison. Convergence still reports the original path estimates.

New authored lightmap companions store full-resolution HDR luminance,
half-resolution chromaticity, and full-resolution byte sky and sun visibility.
Ordinary `bake` keeps luminance in binary16. `bake --game` publishes a
Zstandard-supercompressed UASTC HDR KTX2 luminance plane. The viewer uses the
scene loader's texture transcoder for that plane and retains the earlier
RGBA16F and interleaved luma/chroma readers. External viewers should supply
`transcoderPath` to `createRenderGltfLoader` when opening an HDR game bake.
Devices without HDR block texture support upload the decoded plane as R16F.

Medium and High use four hardware-linear samples to reconstruct bicubic
irradiance from new charts with four-texel gutters. Low and Very Low use
bilinear sampling. The direct sun mask keeps its separate bilinear path.
Use `--resolution`, `--probes` or `--reflections` to override size and spacing
without re-enabling a stage the profile disables. An explicit reflection
width also requests a capture in automatic mode.

Use `--reflections-only` for a visual GLB with fresh reflections and live
lighting. This skips lightmap packing and irradiance. With `--cache`, repeating
the same bake reuses its transport. The cache key follows the compiled geometry,
surface response, light rig and capture settings, so a relevant edit refreshes
the capture on the next bake.

Native production material baking on x64 Windows selects Vulkan compute when
available, then Direct3D 12. Each receiver can dispatch separate color, surface
properties, normal, emission and live-field passes from an ordinary MaterialSpec
recipe. Small jobs and expressions the device cannot evaluate retain the CPU
path. The pipeline preserves the requested atlas density, seed and alpha
coverage. F32 evaluation can change the final color, lighting or normal values.

The publication receipt's `materialBake.gpuMapsByGroup` counts completed GPU
maps and texels per group. It also reports transfer bytes and time spent preparing
samples, compiling programs and waiting for GPU work. For a CPU material reference
set `SUPERSPEC_MATERIAL_BACKEND=cpu`. The values `vulkan` and `d3d12` select
a specific backend for comparison. GPU map cache entries are specific to the
implementation and adapter. Existing exact CPU entries remain reusable.

On x64 Windows, native Studio builds and the CLI automatically use Direct3D 12
ray queries when the adapter supports DXR 1.1, Shader Model 6.5 and
double-precision accumulation. Each substantial request uploads one ray scene
for all lightmap pages, irradiance probes and reflection panoramas. A field-only
request also accounts for its path budget and scene complexity when selecting
the device. The CPU reconstructs and encodes lightmap pages, stitches seams,
smooths and encodes probe lobes, and converts linear panoramas to sRGB.

In a cold bake receipt, `lightmapPages[].traceDevice`, `probes.traceDevice`
and `reflections.traceDevices[]` report the selected backend. On the GPU they
include the adapter, dispatch and transfer times and CPU fence waits. A capture
with transmissive hits reports the reverse-hemisphere dispatches under
`transmission`. Fence waits overlap GPU work. Use the elapsed time of each
stage when comparing bakes. Thin triangles
use double-precision intersection tests on the GPU where needed. Unavailable
hardware, scenes outside the supported coordinate range and device failures
select the CPU estimator. A completed CPU transport remains reusable on a GPU host.
Set `SUPERSPEC_LIGHTMAP_BACKEND=cpu` to collect a reference with the same
settings. Use a separate empty transport cache for each cold comparison.
On a Windows build host, the Windows SDK supplies the DirectX Shader Compiler.
The resulting binary embeds the compiled shaders.

### Hybrid receivers and spatial pages

Authored bakes use hybrid receivers and spatial pages by default. Use
`--plan --json` to stop after receiver selection and packing. For a comparison
at the same physical density, run the plan with `--receivers all` and with
`--receivers hybrid`. Both use the lighting record's `bake.texelsPerMeter`.
`--resolution` selects the preferred page size. The report lists each page's
actual dimensions, chart area, padding estimates,
per-region pages, probe counts and receiver decisions.

```sh
superspec bake scene.aml --plan --receivers hybrid --resolution 512 --json
superspec bake scene.aml --out generated/hybrid --receivers hybrid --resolution 512 --cache generated/transport --json
```

Hybrid uses surface maps for fixed architecture and individually placed static
props, including procedural mesh resources and imported meshes. Each placement receives light
at its world-space surface, even when multiple placements use the same asset.
A geometry resource can request `"bakedLighting": "probes"` for its fixed placements.
A reusable AML `<profile>` can set `baked-lighting="probes"` for geometry built
from it, such as a cable cross-section. These static props still contribute to
the bake. Batched instances, foliage, and distant representations use probes.
Foliage keeps its specialized transport representation.

Use **Dedicated lightmap** in the Level Builder Prop settings or a selected
visual object's **Properties** when a fixed object needs its own surface lightmap
pages. Leave **Lightmap texels per meter** blank to inherit the scene and its
spatial density volumes. Enter a value to set the density for that placement
alone. The bake plan lists those pages in the `object:<id>` region.
Rebuild lighting with a profile that enables surface lightmaps to see the change.

In AML, put `dedicated-lightmap="true"` on a `<visual-item>` or
`<visual-mesh>` and optionally set `lightmap-texels-per-meter="88"`.
Use `baked-lighting="surface"` or `baked-lighting="probes"` to override an
asset's receiver without reserving separate pages. A dedicated lightmap
implies a static surface receiver.

Mark runtime-movable AML geometry `dynamic="true"` to keep it out of static
transport and use probes. A `density` volume tunes chart density on the part of
a surface inside it, with the highest priority winning at overlaps. The bake
splits derived charts along the volume boundary.

The paged GLB references immutable `lightmap-*.bin` files beside `scene.glb`.
Copy them with the GLB. Each draw supplies local UV1 and a page ID. The two
renderers load pages used by the delivered draws, and use local probes when a
page cannot load. The probe field stores local sky, sky visibility, diffuse
transport and directional clearance. Large authored scenes keep their requested
spacing in sparse regions. Authored irradiance and interior volumes add local
coverage. Valid probe samples replace ambient diffuse. Earlier single-grid and
additive probe volumes and single-page GLBs remain readable.

Where an interior receiver has weak directional coverage, both renderers blend
in diffuse bounce from nearby probes in the same interior volume. This fallback
uses zero direct sky contribution. Inspect Lighting identifies the fallback or
reports when the interior has no usable neighboring probes.
In both renderers, lightmap irradiance and valid directional GI samples also
supply a broad reflection where the distant sky is occluded. The material's
roughness and specular response shape this fallback. Local reflection captures
blend over it where available. This uses the existing baked resources.
An authored paged bake also lets tree bark and canopies contribute to the world
solution. `--no-tree-transport` isolates that contribution for comparisons.
A bake also binds receivers of one material class to shared sheets, so the
[draw plan](plans/draw-plan.md) can merge them. `--no-material-sheets` keeps
one material per receiver for comparisons.

### Resource versions and staged GLBs

`scene.glb` carries paged resources in `extras.superspec.lighting` version 1.
The document-level lighting
record describes the physical lights and bake inputs. The record's `bake`
settings control bounces, the target error and the sample cap. The report says
whether every texel converged (`converged`) or some stopped at the cap (`preview`).
`--lighting record.json` bakes under another record.
A bake with `--game` compiles both AML and saved Studio worlds with the
production material profile. `--ultra` uses the still-capture profile for
both inputs. Ultra's probe spacing, reflection width, and lightmap page size
defaults fill missing settings. Authored settings and explicit CLI options
take precedence. An ordinary bake uses the preview profile for AML and the saved
material profile for a Studio world. The report states the choice as `materialProfile`.
Production AML receivers fit their default 96 texels per meter within a
1024-pixel atlas target. Placed geometry resources use a 512-pixel target and can
specify their own slot densities.

A scene held only as a GLB is staged instead:

```sh
node tools/bake-world-lighting.mjs generated/scene.glb generated/scene-baked.glb --resolution 2048
```

The tool reads the GLB's static receivers and samples each one's diffuse color. It
writes them as a `superspec_types::bake::Stage`, runs `superspec bake --stage`
(`RUST_CLI`, or this tree's release build), and attaches page-local lighting UVs
and content-addressed companions for the lightmap pages and probes. The tool
requests regional coverage with `regionalProbes`. A staged host can still
provide an explicit single `probes` grid.

The staged command uses the same hybrid rules. Use `--receivers all` for a
fixed-density comparison. SuperSpec carries a reusable asset's default on the glTF
mesh as `extras.superspecBakedLighting` (`surface` or `probes`). A GLB without this
metadata defaults to surface lighting for fixed, eligible meshes. Animated,
skinned, instanced, and `dynamic` draws use probes. `superspecLightmapRegion` in
node or primitive extras associates charts with a spatial region. A primitive's
region takes precedence.
Re-export older SuperSpec GLBs from their source projects before rebaking to
pick up the new defaults. Staged bakes honor the receiver policy stored in the GLB.
Authored materials with a MaterialSpec `diffuseTransmission` operation split
their diffuse response between reflection and tinted transmission in the bake.
The staged GLB tool reads the same operation and packed linear values for its
static opaque surfaces. This affects indirect light and reflection captures.
SuperSpec viewers sample the opposite side of a transmitting material when a
directional probe volume is available. Direct sun uses live transmission and
shadow visibility. The AML route also samples the resolved leaf material before
reducing a generated crown to its coverage proxy.

When a large chart exceeds the preferred page size, the packer first tries
splitting it along source triangle edges. If the chart still needs more room,
the packer retries its region with the smallest supported page that fits.
Each receiver keeps its authored texel density. Above the 4096-pixel texture
limit, the packer subdivides oversized triangles in the derived lightmap mesh.
The authored geometry and collision are kept separately.
The number of pages and their total size follow the layout. Regions that exceed
the UV packer's working budget are packed in batches at the same density. The
native baker keeps encoded pages in scratch storage beside the output and
streams them into the cache and delivery. Allow disk space for the scratch
pages and output being written, plus a cache copy when using `--cache`.

**Probe settings.** Set **Probe samples** and **Probe smoothing** under **Indirect light
bake** in Studio, or `indirectLighting.probeSamples` and
`indirectLighting.probeSmoothing` in the lighting profile.
- Probe samples is the least number of paths per probe lobe, 16–512 (default 64).
- Smoothing is 0–1 (default 0). It blends irradiance between neighboring probes that
  can see each other.

The published WebGL and WebGPU viewers read these maps. The shared Three.js
adapter reads the same entry in Klali. Static surfaces use atlas samples for sky
and bounced light and the sun's visibility. Live fixture lights, moving
objects, and camera-dependent reflections keep their runtime paths. Blended
window panes pass direct light in both the live depth pass and the bake. The
opaque frame still casts a shadow. Tint applies to the visible glass.
A complete static viewer scene can skip rendering the sun depth map. The game retains its
cached sun map when moving actors need it. `gi=off`, `gistrength` and `shadows=off` apply to the corresponding baked effects.
### The scene's style

How the light is drawn is the scene's style (`superspec_types::style::Style`), apart
from the lighting record. A record names one by key, such as `"style":
"@standard/illustration"`. A record that names none is photoreal: physical shadows, no
screen-space occlusion, no lines and no painted passes. Styles are library assets
(`<name>.style.json`, in `crates/engine/src/style/assets/` and each theme's
`assets/styles/`). The export resolves the named style and writes it under
`extras.superspec.style`. A baked scene also carries it as `worldSpecRender` version 1
(`{ "version": 1, "style": …, "effects": […] }`), which the published viewers read.
A style never changes a bake.

The style's sections are `shadow` (look, cast filter, penumbra, darkness, tints, wrap,
noise, form light), `occlusion`, `indirect`, `finish` (painted materials' tone mapping
and occlusion), `edges` (contours, outline, specular outline mask, edge light),
`surfaces` (shop art, painted spots), `foliage` (the lawn) and `post` (bloom). A Studio
project may state its own style whole in its `style` field.

`indirect` says how baked indirect light is drawn. Its `look` is `smooth` or `painted`.
A painted bounce breaks into brush strokes `strokeMeters` long (0 is continuous), or
takes fine pigment contrast (`strokeDetail`) instead. It may also be edge-filtered
(`filter`: `strength`, `width`, `stroke`). `reflections: "painted"` filters each
reflection capture into flat planes of color (a Kuwahara filter) when the scene loads.
Published bakes stay physical: `worldSpecBounce` holds only the light, and
`worldSpecReflectionProbes` holds the traced captures.

Graphics tiers and links only turn a section's pass off (`ao=off`, `outline=off`,
`edgeboost=off`, `bloom=off`, `gi=smooth`, `shopart=off`). A diagnostic link may also
turn one on or replace single values (`shadowstyle`, `castshadowfilter`, `shadowdark`,
`contours`, …).

`shadow.cast: "painted"` uses the shared painted projection filter on live
directional, spot, and point light shadows. It uses each light's existing depth map and
keeps the atlas for indirect light. The published renderer offsets opaque caster depth
according to the rasterized slope, and fits the painted sun to the scene geometry when
the export has no playable bounds. The viewer's **Painted cast shadows** toggle or
`castshadowfilter=standard` overrides it for comparison.

If a baked wall or planter has regularly spaced dark marks where it meets
another surface, keep the camera still and compare the two cast filters.
Also compare with `ao=off`. When the marks remain with AO disabled and
disappear with standard cast shadows, inspect the live sun projection.
Divide its world-space width by its shadow-map width to get metres per
shadow texel. A wide skyline can make that spacing visible even on a dense
lightmap. Check the baked sun mask at the receiver before changing bake
density or material roughness.

The current baker uses one shared atlas for opaque static triangle meshes.
Dynamic objects, skinned or morphed meshes, glTF GPU instances, and alpha-cutout
meshes keep live directional lighting and read the probe volume. A staged
receiver's diffuse color uses its vertex color and supported PNG/JPEG
base-color and metalness textures. Other image formats use the material factors.
Rebake from the original GLB after editing geometry or moving the sun. Editable
AML and material previews continue to use their live lighting.

Build publication preserves earlier managed artifacts when compilation or an
external tool fails. Finite JSON commands write one result to stdout and progress
to stderr. Review the reported validation and tool warnings for each delivery.

## Paged material delivery

```sh
npm run lighting:publish -- room.aml --out generated/room-project
```

Studio lighting publication and production material baking enable paging by default.
The existing `--material-pages` spelling remains accepted. Add `--ultra` to
publish explicit Ultra source refinements alongside the four gameplay tiers.
An existing GLB can also be staged for texture streaming directly.

```sh
node --experimental-transform-types tools/world-delivery/stage-material-pages.mjs source.glb --out generated/paged/scene.glb
```

The published glTF binds each tier's finest surface images, or matching crops of a
spatially tiled image. Copy its referenced companions when moving the scene. Super Render
reads the optional `worldSpecTextureLod` scene record, starts with coarse images,
and promotes visible surfaces according to their projected texel demand.
Eligible textures have half-, quarter- and eighth-resolution images. A scene
with many small maps packs its starting images into shared, content-addressed
buffers. Fine image data stays independently addressable.
An ordinary glTF loader uses the core material binding.

The optional `worldSpecGeometryPages` record describes static mesh alternatives
and a spatial index over placements. A camera can display a compact overview
while visible regional meshes arrive. Repeated placements share mesh data and
can select different levels. Unsupported geometry retains its original glTF
binding. Mesh promotion leaves canonical collision, selection and shadow
geometry independent of the camera.

For static imported triangle meshes, the publisher can crop an oversized 8-bit
PNG, JPEG or WebP on its source grid. Tiles carry neighboring texels for filtering
and receive a separate UV channel. Other texture coordinates, including lighting
UVs, keep their original meaning. Unsupported source grids and mesh features
keep their full source binding and appear in the publication warnings. The native
AML importer can read large PNGs in scanlines. Its JPEG decoder accepts up to
16,777,216 pixels per image. For a larger JPEG in an AML project, export its
decoded pixels as PNG to retain the resolution and pass native admission.

The run profile's `memory.textureBudgetMB` controls the tracked texture working
set. The renderer also checks the device's maximum texture dimension. The viewer's
texture statistics report high and intermediate residency, allocated texture
estimates, and the reason when visible detail is constrained. These estimates
cover streamed bindings. Framebuffers, geometry and other GPU allocations use
separate memory. A publication whose tier uses reduced fidelity textures or a texture
cap still records that tier's texture reductions in its delivery report.

A page that leaves view stays in memory so that a camera cut back, or a turn of
the head, shows it again without a second download, decode or upload. Retained
pages use up to 256 MiB and only what the budget has left after visible detail;
the oldest go first. A download that outlasts a camera cut gives its streaming
slot to the new view at once and finishes into the same retention. The texture
statistics report `retainedBytes` and `pagesReused`.

Streaming is the default. To load a scene in full before its first frame, as a
game that loads a level does, open it with `?assets=upfront`, save
`{"diagnostics":{"loading":{"assets":"upfront"}}}` in a render profile, or pass
`{ assets: "upfront" }` to `createRenderRuntimeProfile`. The scene then loads
the full published textures its glTF names and every mesh level its graphics
tier allows, and keeps them: the camera requests nothing afterwards, and the
texture and geometry budgets do not apply. Distance levels still switch, on
meshes already in memory. Expect a longer load and more memory in exchange for
no pop-in. `assets=streamed` restores the default.

For example, a material authored at 512 texels/m is delivered at up to 64,
128, 256 and 512 texels/m on Very Low, Low, Medium and High. Each camera view
can use a lower available level. `delivery.json` records the published density
fraction, resized images and paging warnings. The scene's texture LOD metadata
records the fraction relative to the authored source so opening the Medium
delivery on Medium applies its half-density ceiling once. To keep full density on
Medium in a particular Studio project, set `tiers.medium.texelDensity` to `1`
in its graphics delivery companion. An explicit `textureMaxEdge` further
limits the longest edge of a page. Lighting atlases retain the lighting
profile's own resolution. Coverage-sensitive and shared shader inputs that
require their original data appear in the publication warnings.
