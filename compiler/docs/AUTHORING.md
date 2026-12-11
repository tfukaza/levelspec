# StudioSpec asset authoring

Use LOD golf when making distance variants. Compare the original and each candidate at its switching size, and measure the texture and submission costs as well as geometry. The workflow includes commands to generate mesh and texture levels and compare exported scenes. [LOD golf](LOD.md#lod-golf)

Run `npm run dev` after building the Wasm module as described in the repository
README. Open `/material.html` for MaterialSpec, `/geometry.html` for mesh resources, `/?prefabs=1` for game objects, or `/`
for the AML editor. The packaged native Studio serves the same editor paths.
Its AML editor is also available at `/index.html`. Open `/native.html` for
the published asset viewer.

## Material workflow

Choose **Chipped concrete** or **Painted metal**, edit the source, and adjust the
controls generated from its public parameters. Compilation runs after edits;
**Compile** also starts it explicitly. The module selector lets you edit imported
helpers. **Add files** and **Add folder** load modules and companion images with
their relative names. **Use as entry** selects the material to build.

Use **Preview mesh** to switch between a flat plane, sphere, cube, large wall,
and Suzanne. The current material covers the whole mesh. Projects save the
selected shape. Open scene projects and custom geometry in StudioSpec.

Choose authored UVs, object projection or world projection. Set the flat
plane’s width and height in meters for previews such as decals and grime.
The large wall measures 5 m across, 3 m high and 25 cm deep.
The channel selector shows PBR channels and named `let` fields.
**Use preview top edge** supplies a runoff source on the plane or wall.
Runoff inputs contain finite world-space edge segments and a gravity vector.
Horizontal receivers have no
downhill runoff; this version does not simulate pooling or flow across curved
surfaces. Original geometry and collision are never displaced by material height.
The exposure control changes preview lighting without compiling or changing saved
material inputs. The material starter uses a 256-pixel atlas so its eight-centimeter
chips remain visible on the one-meter swatch.

The Suzanne preview uses the model by Norbert Nopper, © 2017 UX3D, under
CC0 1.0. The Studio copy retains the UVs and normals, uses a neutral finish,
and scales the mesh to 1.2 m wide. [Khronos Suzanne asset](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Suzanne)

Source errors identify the module and source range. A failed or superseded edit
keeps the last valid preview, selection and camera. Correcting the inputs resumes
publication. **Save project** writes source modules, parameter presets, original
scene input and companion bytes into a versioned `.studio.json` bundle. When the
companions exceed 64 MiB it writes a `.studio.zip` archive instead: `project.json`
plus one uncompressed entry per companion under `assets/`, with each `assets` value
in `project.json` naming its entry rather than holding base64. Open project and
`superspec-studio` read both forms, including archives re-zipped with deflate.
**Save source** writes only the selected module. **Download GLB** exports the accepted
project through the same Rust build used by the native command. It does not
export a failing draft or silently apply a newly inspected surface.

## Material language

```ts
import { defineMaterial, param, fbm, mix, mul, div, neg, seed, smoothstep, surface, vec3 } from "@superspec/material/v1";
import type { Scalar } from "@superspec/material/v1";

const featureSize = param.scalar({ default: 0.08, range: [0.005, 0.5], unit: "m" });
const tint = param.vec3({ default: vec3(0.43, 0.40, 0.35), range: [0, 1] });
const coverage = (value: Scalar): Scalar => smoothstep(0.4, 0.6, value);
const patches = coverage(fbm(div(surface, featureSize), seed("patches"), 4));

export default defineMaterial({
  base: {
    baseColor: mix(tint, mul(tint, 0.6), patches),
    roughness: mix(0.65, 0.95, patches),
    height: mul(neg(patches), 0.002),
  },
});
```

Materials are `.material.ts` recipes ([reference](material-typescript.md)). Modules import
helpers by name, relatively (`import { coverage } from "./common.material";`) or from a
library (`@standard/modules/noise.material`). Types are `Scalar`, `Vec2`, `Vec3` and
`Bool`. Functions compose expressions and fields;
recursive calls, ambiguous declarations, missing imports and import cycles are
diagnosed. Only the entry module declares outputs. Image names and named seeds
are string literals. Source modules are supplied explicitly by the host, without
language-level filesystem or network access.

`uv` is dimensionless; `surface`, `object`, `world`, height and sampling footprint
use meters. Colors in expressions are linear RGB. Bakes encode base color and
emissive maps in sRGB, normal maps in tangent space with positive Y, and packed
properties as R=1, G=roughness, B=metalness. HDR emission retains its intensity in
an emissive-strength factor. `sample_color` decodes sRGB; `sample_data` and
`sample_alpha` keep data channels linear. A physical texel footprint filters
procedural fields during baking. The preview's texture mipmaps respond to camera
distance without regenerating source programs or maps.

Use `"draftBlend":true` in the one-line MaterialSpec metadata for transparent
surfaces whose opacity is uniform at the intended settings. World Studio and
Level Builder sample just the opacity channel for the mesh geometry draft. Finished
preview evaluates the full receiver material, including authored spatial detail.

The version 1 backend produces portable textures for preview and export; the CPU
baker is the authority for both. It does not expose scene depth/color buffers, so
view-dependent shader operations are outside its capability; unknown operations are
compilation errors, not silent approximations. See the
[language and helper reference](../crates/engine/src/materialspec/program/README.md)
for units, ranges, input contracts and limits.

Studio also has two GPU previews, which are approximations and never authoritative:

- **Per-pixel shading.** `Program::shader` (`program/shader/glsl.rs`) compiles a checked
  program to GLSL ES 3.00 and `browser/renderer/shade.ts` evaluates it per fragment
  for scene projects, with no bake. Values are 32-bit floats, filtering follows
  screen derivatives, both branches of a `select` are evaluated, `runoff` reads no
  edges, and receiver features are supplied only for scene meshes.
- **GPU preview bake.** `browser/renderer/bake.ts` draws the same shader into render
  targets over a swatch's texel grid (base color, packed properties, emissive,
  height, then a normal pass), so an edit to a swatch shows a texture a few tens of
  milliseconds after it is made, before the CPU draft. Its output is labeled
  `gpu-preview`: it is never a ready revision, is never saved or exported, and is
  replaced by the CPU draft and then the full CPU bake. It is skipped, and the CPU
  path runs alone, when WebGL2 or float render targets are missing, after a lost
  context or a shader compile failure, and for programs the plan cannot place (below)
  and receivers other than the swatch. A swatch supplies
  its four rim edges as receiver features, so the crease queries work on it. The
  normal pass applies the `receiver_normal` and `normal_offset` outputs with the
  CPU's `orient_relief` and `bend_shaded` rules; a `receiver_normal` that faces away
  from the receiver is a bake error on the CPU, so the preview gives way to it.
  Live renderer operations follow the edit: the program's live arguments (fields the
  shader already computes) are evaluated on the GPU into half-float textures, four to
  a texel, and the viewer's lighting effects read those instead of the last CPU
  build's baked arguments. This makes the Kowloon concrete and rusted steel studies
  preview.
  Targets of 256 px or more show a
  quarter-size bake first and are drawn in bands (131072 texels each) so no draw
  approaches a driver watchdog; a newer edit cancels the refinement. The viewport
  shows "GPU preview" next to the title while these textures are displayed. GPU and
  CPU pixels are not compared or expected to match.
- **Hybrid lane (CPU fields on the GPU).** `Program::shader_plan` places a program's
  CPU-only operations (`runoff`, which reads the supplied source edges) on the CPU and
  the rest on the GPU, as a compile-time decision rather than a failure. Data flows
  from the CPU to the GPU only: a field that uses `runoff` is evaluated by the CPU with
  everything upstream of it (so that math is absent from the shader unless something
  else needs it), and the shader reads its value from a float texture, one texel per
  bake texel, fetched with exact nearest alignment. Everything downstream stays in
  the shader. The plan lists each CPU field with the parameters, seed, images and
  edges it reads, so the host knows when to bake it again: `Session::bake_fields`
  (Wasm `bake_fields`) evaluates it over the same atlas a full bake uses. A GPU-side
  edit reuses the cached field; an edit to what the field reads (the source edges,
  gravity, a parameter it reads) keeps showing the previous field until the new one
  arrives. The shader plan and the field bake run on a worker of their own, in
  parallel with the CPU build: the CPU build never cancels them and they never
  terminate the CPU build's worker (a newer edit abandons a stale request, whose
  reply is ignored). The caption and `data-gpu-preview` name the channels that rest
  on CPU data (`cpuChannels`) and those that are GPU only. A CPU-only operation
  inside a helper function the shader needs, or written directly in an output rather
  than in a named field, is not supported in this prototype: the preview falls back
  to the CPU build with that reason. Likewise a CPU field consumed at coordinates
  other than the plain bake texel (for example through a warped coordinate) is not
  supported and is refused, not approximated; `runoff` only reads the sample's world
  position, so today's CPU fields are always at the plain domain coordinates.
- **Cold programs, texture units and real GPUs.** A GPU program's first draw is where
  the driver finishes compiling it, which for the Kowloon concrete takes about 0.7-0.9 s
  on an idle RTX 5060 Ti (D3D11) and several seconds while the CPU build runs beside
  it. That cost scales with the number of inlined noise calls; none of the loops,
  derivatives or `select`s tried dominated it. The GPU value is in edits, so the CPU
  draft and full build always show first, a late first preview is dropped, and the
  program keeps compiling in the background: a bake that gave way still compiles and
  draws its program once at a tiny size, so the next parameter or seed edit shows its
  preview within a few frames with no compile left (the concrete: a parameter edit
  previewed 140-210 ms after the edit on the RTX once warm, with the viewer's default
  shadow style and ambient occlusion in the frame). A program the driver rejects is
  caught when it is compiled (its link status is read; three.js only logs that at a
  first draw), the preview falls back with the reason, and the source is not compiled
  again. The baking program and the viewer material must each fit
  `MAX_TEXTURE_IMAGE_UNITS` (16 on that GPU, not 32 as under SwiftShader). The viewer
  material binds one unit per sampler: base color, normal, roughness and metalness (the
  packed properties texture, once each), emissive, the environment and the sun's
  shadow map make seven, an occlusion map eight, plus one per packed live argument
  texture. The count is taken from the displayed material before anything is drawn
  and read back from the drawn program afterwards; a preview that would not fit falls
  back with that reason, and `data-gpu-preview` reports the units used. Headless Playwright defaults to
  SwiftShader, a software renderer, so timings there are order-of-magnitude only. To run
  the browser suites on a GPU set
  `BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist"` (PowerShell:
  `$env:BROWSER_ARGS=...`); `tests/browser/material-gpu-preview-browser.mjs` prints the WebGL
  renderer string, texture-unit and draw-buffer limits at its start.
- **Shadows.** The Studio viewer casts and receives shadows from its sun by default
  (a 2048 px PCF soft shadow map fitted to the loaded models, drawn when the models
  change rather than every frame). `?shadows=off` in the page URL turns them off for
  debugging.
- The scene lighting and style records define shadows and screen-space ambient
  occlusion. Each Studio view draws its records with any diagnostics from the
  URL. Material effects follow the authored material.
- **Camera grass blur.** Editable Studio's Camera group sets the filter radius
  in drawing-buffer pixels, from 0 to 16. Zero turns the filter off. The saved
  project's `style.camera.grassBlur` can also name a TreeSpec `patch` and a
  `minLevel` starting at zero. Both filters apply when specified together.
  A `grassblur` diagnostic URL supplies its own radius and selection for the
  view, and `grassblur=off` disables it. GLB delivery continues to use the
  existing published style.
- **Shadow style.** Shadows are styled by default: darker than three.js's plain shadow
  and nearly neutral gray with a slight cool cast, including faces turned from the sun;
  an edge that stays tight where the caster touches the receiver and widens a little
  with the distance between them; and a large-scale noise that makes the edge wobble
  and varies darkness and hue inside the shadow. `?shadowstyle=plain`
  returns three.js's plain shadows. The preset: `shadowdark` 0.25 (extra darkness,
  0-1), `shadowtint` 2f6fe0 and `shadowtint2` 3f4fd8 (the hue and the hue the noise
  drifts to, hex colors without `#`), `shadowtintstrength` 0.22 (saturation, 0-1),
  `shadowblur` 0.012 (penumbra radius at contact, meters), `shadowspread` 0.025 (radius
  gained per meter to the caster), `shadowblurmax` 0.06 (largest radius, meters),
  `shadowwrap` 0.3 (how far past the terminator a face starts to shade, as a cosine),
  `shadowedge` 0.07 (edge displacement, meters), `shadownoise` 0.6 (interior variation,
  0-1), `shadownoisescale` 1.1 (noise feature size, meters) and `shadowseed` 7. Each
  name is also a URL parameter that overrides the value.
- **Ambient occlusion.** The viewer darkens creases and contacts (where walls meet the
  floor, under and behind objects) with screen-space ambient occlusion, in neutral
  gray. `?ao=off` turns it off; the image is then drawn straight to the canvas,
  exactly as before the setting existed. `aoradius` (0.35, meters in the scene, so the
  look does not change with zoom) is how far around a point occluders count,
  `aointensity` (2) the strength: up to 1 it is the share of the occlusion blended in,
  above 1 creases deepen further while open surfaces stay as they are. `aothickness`
  (0.5, meters) is how thick surfaces are taken to be, so thin parts cast no halo on
  what is far behind them. It multiplies the finished image, direct light included,
  which is why open, lit surfaces are kept free of it instead of being dimmed. With it
  on, the scene is drawn into a multisampled linear target and tone mapped afterwards
  (same tone mapping, exposure and output as the canvas path; the background color is
  placed behind the image untouched). A material's relief does not affect it, alpha-cut
  parts occlude as if solid, and inspection overlays neither cast nor receive it.
  This is not the planned baked `occlusion()` material field.
- **Relief in the shader preview.** A scene project's materials are computed per pixel,
  and their relief normal comes from the height at the pixel and at the surface points
  one pixel across and one pixel down (two extra evaluations of only the fields the
  height reaches), not from screen derivatives of the height, which a GPU shares within
  each 2x2 pixel block and so step in blocks. The extra height code about doubles the
  compile of a scene's programs on a real GPU, so the first look uses the derivative
  relief and each program is swapped for the per-pixel one once it has compiled in the
  background (`data-relief` on the viewport turns from `quad` to `pixel`).
  `?relief=quad` keeps the derivative relief.
## TypeScript recipes

Materials can also be written as `.material.ts` files: strict TypeScript against a
generated SDK, parsed by the same Rust compiler and never executed. Studio offers
TypeScript starters, a Recipe panel for structured edits and an on-demand strict type check; `superspec-studio` adds
`inspect`, `edit`, `sdk`, `catalog` and `check --types` so agents can read, tune and
verify recipes without a browser. See [TypeScript material recipes](material-typescript.md).

## Prefab and mesh workflow

Open **Prefabs** to choose a catalog game object, edit its component configuration or generate a building. A prefab can share one mesh resource across placements. Open **Geometry** to edit that resource, including its material slots, shape parameters and distance variants.

**Geometry source → Standard asset library** opens a shipped prop or construction part
by family and name. Each entry edits the same catalog definition used by AML.

Choose **Geometry source → Standard** to open the concrete corners, weathered wall
variants, rusted steel pipe, and concrete yard. These projects package the mesh geometry
definitions, Standard material recipes, and companion files. The grime samples
keep their hosted wall zones, separate layers, and declared painterly LODs.
Toggle **Preview LODs** to bake and inspect the distance variants.

Choose **Geometry source → Industrial → Full-height window array** to open a
three-bay window in Ultra. The glazed mesh geometry assembly uses `bayCount` for the
number of panes, `width` for the pitch of each bay, and `height` for the full
frame height. The run spans `bayCount × width` and generates one shared mullion
at each interior joint. **Save project** packages the reusable item, its infill,
and the black metal and glass finishes.

**Add models** composes GLB and AML models. The **Scene** section lists each model
and material. Select a material to edit it, then assign it to a selected imported
mesh or a mesh slot. StudioSpec saves the assembled scene as a geometry
project. Single-base material projects retain their saved assignments. See
[scene projects](material-typescript.md#scene-projects).

Start with a pipe or duct, or **Open GLB** to author an imported static model.
Edit the versioned JSON definition and use its generated parameter controls.
Geometry controls change shape; finish controls resolve ordinary MaterialSpec
parameters while retaining compatible local geometry. The viewport shows bounds,
attachment points and optional collision inspection. Item coordinates are meters,
right-handed Z-up; pipe and duct length runs along local Z.

Use **Import material project** to bring in a saved material, including its imports,
presets and images. Select a mesh/material slot and **Assign material**. The source
records the assignment. A parameter reference such as `{"parameter":"paintColor"}`
can connect a public item control to a compatible material parameter. Hex color
controls use sRGB and are converted to linear RGB before material evaluation.

A mesh slot can use a shipped catalog material by setting its entry to an
ID such as `builtin:wall-posters`. Catalog slots keep the item's UVs and load the
catalog textures. The standalone Kowloon procedural wall uses this for its
concrete, service fittings and paper notices.
Save/reopen and GLB export use the same project actions as the Material editor.

Static GLB ingestion preserves hierarchy, transforms, local shared meshes, UVs,
material slots, supplied images and supported PBR factors. It converts glTF's Y-up
coordinates to Z-up. Supplied tangent bases are retained through preview and
export when normals are present. Missing normals become flat corners and supplied
tangents are ignored, as required by glTF. The current delivery adapter supports
UV0, repeat wrapping, linear magnification and trilinear minification. Unsupported material transforms,
samplers, per-vertex alpha, animation, skinning, morphs and compression fail
explicitly. The imported records retain additional UVs and material metadata for
future adapters. See the [mesh geometry definition reference](../crates/engine/src/geometry_recipes/definition/README.md)
for the schema, collision shapes and import boundaries.

## Native builds and WorldSpec

`cargo build -p superspec-cli --release --locked` also builds `superspec-studio`.
These commands accept a saved bundle, a raw `.material.ts` recipe,
or a raw `.geometry.json`:

```sh
superspec-studio check pipe.studio.json
superspec-studio scene pipe.studio.json > pipe.lsp
superspec-studio glb pipe.studio.json > pipe.glb
superspec-studio check concrete.material.ts --resolution 64 --seed 12 --parameters preset.json
superspec-studio glb pipe.studio.json --profile production --resolution 2048 > pipe.glb
```

`--profile production` bakes rows on native threads. The configured resolution
is the starting image envelope. A published chart can grow to preserve an
explicit density, up to 16,384 pixels per edge and 64 MiB of decoded RGBA per
image. Interactive Preview uses a bounded image up to 512 pixels per edge.
`glb` stores textures as KTX2 by default (see
[Native exports](EXPORTS.md#texture-formats)); `--textures png` writes PNG.

Production and Ultra honor `texelDensity`, per-mesh overrides, and mesh geometry
slot densities. A StudioSpec world material assignment can state
`texelDensity` beside its mapping and parameters. When the requested atlas
exceeds the image allocation or edge, the compiler reports the receiver and
requested density. An oversized surface needs multiple source receivers or a
shared metric repeat if the material is periodic. StudioSpec records any
inferred density shortfall and graphics-tier texture reductions in the saved
lighting build warnings. The viewer checks a published image against the
active renderer before upload.

Version 2 scene bundles with several models and materials build the same way. A bundle's
`texelDensity` (texels per meter) sizes each receiver's texture by its surface instead of giving
every receiver the full resolution. The [extended Test Scene](../tests/studio/test-scene/README.md) uses this setting. Scene and GLB
commands write binary stdout; use a shell or process API that preserves bytes. Check results and diagnostics are JSON. Raw-source mode admits
bounded sibling modules and relative companions inside the source folder. Bundles
use their embedded companions and the explicit shipped catalog, so moving a bundle
does not depend on its former working directory. Catalog images require the
packaged `libraries/standard/images/` directory beside the executable.

### Asset imports

Use `./file` or `../folder/file` for files that move with their declaring asset.
Keep those files at the same relative locations when handing someone a folder
or saving it in a Studio bundle. Use a fully qualified key such as
`@standard/metal/brushed.material.ts` for dependencies supplied by another
library. The first segment names the library and relative imports stay inside
it. Paths use forward slashes and stay inside the authoring root.
For a raw source, the native CLI uses the source's own folder by default.
Pass `--source-root <directory>` to let a nested source import siblings elsewhere
within its project. The standalone browser TreeSpec upload accepts one file
and can resolve companions from published libraries.

| Source | Where to declare a dependency |
| --- | --- |
| MaterialSpec | TypeScript `import … from "./helper.material.ts"` for recipe code and texture input literals such as `sampleColor("./grain.png", uv)` for images |
| mesh geometry | `parts[].generator.asset` for an imported model, `parts[].generator.entry` for a sub-item, `entry` in slots, slot choices and layers for MaterialSpec recipes, and `decals[].image` for decal images |
| TreeSpec | Texture fields such as `appearance.leaves.texture` and `appearance.hull.normalTexture`, including textures in material LODs |

glTF external buffers and images are relative to their glTF file. Existing
bare mesh geometry and image keys still resolve from the project root. An item's
child keeps its own base directory for its material and model imports.
The MaterialSpec compiler follows the recipe's imports to find shipped helper
modules and reports missing imports at their declarations. Imported model
files and their external glTF companions contribute their content hashes to the
item build. TreeSpec's dependency discovery and renderer use the same image
keys.
`superspec-studio inspect` shows an item's active material and layer imports
and geometry dependencies, or a foliage definition's image dependencies.
MaterialSpec check metadata lists imported modules and required inputs.

A world project combines ordinary AML with saved item definitions and material
modules. For example, this Node script converts a saved pipe project into a small
world bundle:

```js
import { readFileSync, writeFileSync } from "node:fs";
const item = JSON.parse(readFileSync("pipe.studio.json", "utf8"));
const world = {
  ...item,
  kind: "world",
  entry: "scene.aml",
  modules: {
    ...item.modules,
    "scene.aml": '<architecture version="1" id="example"><box id="floor" width="8" depth="8" height="0.2"/></architecture>',
  },
  base: { kind: "swatch" },
  target: { scope: "mesh", enabled: false },
  world: {
    projectPresets: { [item.entry]: item.parameters },
    items: [
      { id: "pipe-a", entry: item.entry, parameters: { length: 2 } },
      { id: "pipe-b", entry: item.entry, parameters: { length: 3 },
        transform: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [2, 0, 0]] },
    ],
    materials: [],
  },
};
writeFileSync("world.studio.json", JSON.stringify(world, null, 2));
```

Build it with `superspec-studio scene world.studio.json` or `glb`. Explicit item
parameters override project presets, then theme presets, then definition defaults.

`world.items[]` can override a fixed placement's receiver with
`"bakedLighting": "surface"` or `"probes"`. Set
`"dedicatedLightmap": { "texelsPerMeter": 88 }` to give that placement its own
lightmap pages at the specified density. An empty object uses the scene's
lighting density settings. [Baked lighting options](EXPORTS.md#hybrid-receivers-and-spatial-pages)

`world.projectPresets` and `world.themePresets` map item entry names to parameter
objects. An item's saved finishes remain authoritative unless a placement has an
explicit `slots` override. `world.materials` accepts assignments with `objects`,
`entry`, optional `parameters`, `seed` and `mapping`. Placed item object IDs are
`item/<placement-id>`. The browser editors reopen material/item bundles; world
composition is currently a native/API workflow.

Set `world.renderVisibility` in a WorldSpec project to set a minimum graphics
preset by object ID. Use the AML object ID for scene geometry and
`item/<placement-id>` for a saved item placement:

```json
{
  "renderVisibility": {
    "item/crate-display": "low",
    "item/wall-notice": "medium",
    "ornamental-duct-cover": "high"
  }
}
```

For example, `"low"` appears at Low and above. Untagged objects appear at every
preset. WorldSpec validates the IDs and writes each tag as
`extras.worldSpecMinGraphics` on the visual glTF node. The renderer applies the
tag when it loads the scene. A theme can also tag a separately exported
primitive, such as a batch of shop inventory. These visual choices leave the
canonical collision, navigation, and validation data intact.

The `superspec_engine` APIs include `materialspec::program::{compile, Program}`,
`geometry_recipes::definition::{parse, prepare}`, `Session::build_project` and
`studiospec::authored::build_model`. One session owns AML and authored artifact
lifetimes. Hosts provide bytes and cancellation; the engine owns deterministic
generation. `superspec_model::instances::Model` separates immutable local mesh
resources from placements. `composition::WorldModel` retains those resources and
ordered visual assignments; `ProjectOutput::scene` creates a fresh delivery view.
`superspec_export::world_glb` expands at export. Its `prepare_lightmap` and
`prepare_lightmap_sized` APIs derive independent scenes from immutable input.

Appending items invalidates the previous whole-scene validation report. A material
replacement retains that report when canonical physical triangles are unchanged.
Hosts requiring navigation or route checks call the compiler's validation API on
the assembled scene; a successful visual build does not claim navigation proof.

## Revision and resource contracts

The dependency runtime keys source/import, image, program, mapping, geometry and
bake jobs by their effective content and implementation identity. Equal jobs share
immutable results. A changed image retains compatible receiver mapping; a changed
finish retains compatible local geometry. Failed jobs are not cached as successes,
and canceled or obsolete consumers cannot publish. Dependency-graph producers
execute serially; concurrent consumers can join the same result. Existing native
theme batches retain their worker execution behind the shared artifact store.

Input sizes, nesting, evaluator work, image pixels, geometry and retained cache
bytes have independent admission bounds. The authoring cache is bounded at
128 MiB, with a separate 32 MiB/16-entry program lookup cache. The same session
retains theme rasters and bindings in independent 256 MiB and 384 MiB partitions.
Clearing it releases all these retained artifacts without changing live outputs.
An artifact larger
than a cache budget can be returned without being retained. Live outputs and
temporary build buffers have their own lifetimes and admission bounds; a cache
budget is not a total process-memory guarantee. No performance measurements or
tuning were undertaken for this milestone.

### Resource limits by stage

| Stage | What is counted | Default ceiling |
| --- | --- | --- |
| Studio project | Model inputs and material assignments | 16 models, 64 assignments |
| WorldSpec authoring document | Item placements and material assignments | 1,024 placements, 256 assignments |
| mesh geometry definition | Parameters, material slots, attachments and layers per slot | 160 parameters, 128 slots, 256 attachments, 16 layers per slot |
| MaterialSpec program | External inputs of one program and of a composed slot | 16 program inputs, 64 composite inputs |
| mesh geometry source | Local vertices and triangles for a GLB import | 500,000 vertices, 250,000 triangles |
| Generated item | Geometry counted for each placement of a source mesh | 1.5 million vertices, 1 million triangles |
| Expanded instance model | Ordinary vertices and indices after expanding placements | 1.5 million vertices, 9 million indices |
| Composed world | Ordinary geometry plus each batch template counted once | 6 million vertices, 18 million indices |
| Scene images | Encoded bytes and total base-level pixels | 1 GiB encoded, 512 Mi pixels |

Material assignments select a finish for a receiver. A slot can compose several
layers, and each program can read several fields. The mesh geometry schema and
MaterialSpec checker own those authoring rules. The Rust types crate owns the
shared model, world and packet limits. Its parity test checks the corresponding
browser and editor allowances. The browser also accepts legacy packets within
its own allocation ceiling.

The retained world's separate 1 GiB memory allowance includes superseded
layers. It counts shared resources once. Hosts can lower composition limits
with `WorldModel::with_limits`. Rejected edits leave the prior world intact.

## High-density material baking

Use `superspec bake room.aml --game --out generated/room` for a production
bake. Material assignments can span many
1024-texel page interiors at the requested texels per meter. A page also has a
filter border. Recipes with a usable physical repeat share one repeat tile.
The scene retains the original receiver for collision and gives the render pages
the original material frame, contact features and object ownership.

The CLI writes full-detail glTF. Use the lighting publisher to also produce
streamable texture companions for the viewer. Material density and
`bake --resolution` control different outputs. The latter sets the lighting
page size. The material bake receipt reports density shortfalls and cache work.
